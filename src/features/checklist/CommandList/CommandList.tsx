import { useEffect, useRef, useState } from "react";
import { cx } from "../../../lib/cx";
import { Link, useParams } from "react-router";
import { ChipSet, Chip, COMMAND_BLOCK_HINTS, CommandBlock, useSurfaceShortcuts } from "../../../ui/index";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { sectionPath } from "../../engagements/sections/sections";
import { copyKey } from "../../commands/copyCommand";
import type { FilledCommand } from "../../commands/filledCommand";
import { useCommandCopy, type CommandCopy } from "../../commands/useCommandCopy";
import { useSendToTerminal } from "../../terminal/sendToTerminal";
import "./CommandList.scss";

/** What a page with Send to terminal's ⌘↵ lists under the Shortcuts button (design spec §3.1). */
const noToken = () => {};
const noCred = () => {};

/**
 * A press held back with no field or chip taking focus: the block's own button gets it, so the key the note names is
 * that block's second press. A clicked button is not focused in WKWebView, so focus may have gone nowhere.
 */
function keepFocus(button: HTMLElement | null) {
  const a = document.activeElement;
  if (button && (!a || a === document.body || a === button)) button.focus();
}

/**
 * Filled command blocks (one `CommandBlock` each). Copy goes through the copy guard: a command with an unresolved token
 * focuses it first (`focusToken` / `focusCred`; a surface with no such field passes nothing and the hint still shows).
 * Where there is a terminal panel (the workspace shell), each block also has Send to terminal, which types the text Copy
 * would copy into the focused pane, without Enter (design spec §2.2). Its ⌘↵ is listed under the Shortcuts button while
 * the list is on screen. Send goes through the same copy guard: a command with an unresolved token is held back once
 * and focuses it, as Copy does (RAV-156); a multi-line command for a shell with bracketed paste off is held back once
 * more, the block's note warning that each line would run as it arrives (RAV-157). A second Send of the same command
 * sends it anyway, ⌘↵ included from the field the guard focused. A hold-back of either with no field or chip to take
 * focus leaves it on the button pressed (`keepFocus`), so its key is the block's second press (RAV-170).
 */
export function CommandList({ commands, hostName = null, focusToken = noToken, focusCred = noCred, hideDcNote = false, strongTitles = false, headingTitles = false, whys, status, number, guard: shared, guardAs, repeatKey }: {
  commands: FilledCommand[];
  /** The short name of the host in view, for "Copied for <host>". */
  hostName?: string | null;
  focusToken?: (token: string) => void; focusCred?: () => void;
  /** A fill bar above already notes "(by name)" once, on DC_IP: no chip per block. */
  hideDcNote?: boolean;
  /** Titles read as headings over their blocks (the Arsenal), not as quiet labels (a checklist goal's commands). */
  strongTitles?: boolean;
  /** Titles in heading (15/22 600), as Transfer's steps have them (design spec §5.5, Transfer steps). */
  headingTitles?: boolean;
  /** Why to run a command, by its id: meta --muted under its block. */
  whys?: Readonly<Record<string, string>>;
  /**
   * A status for the block the shared guard last spoke for ("Copied and logged"), at the right of its title. The guard's
   * hold-back wins over it; it wins over the guard's confirmation. Null once it no longer describes the block.
   */
  status?: string | null;
  /**
   * A card's numbered command (design spec §5.4): the number in a 20px gutter before the title, the block and its chips
   * indented under the title. "" keeps the gutter with no number (a card's "Also in Raven" commands).
   */
  number?: string;
  /** One copier shared with another copy control (Transfer's ⌘↵), instead of this list's own. */
  guard?: CommandCopy;
  /** Guard every Copy here as this one command (its id and unresolved tokens), so a shared guard has one arm. */
  guardAs?: Pick<FilledCommand, "id" | "unresolved">;
  /** What the hint tells the user to press for the second try. */
  repeatKey?: string;
}) {
  // Always called (hooks rule), even when a shared guard replaces it.
  const own = useCommandCopy({ hostName, focusToken, focusCred, ...(repeatKey ? { repeatKey } : {}) });
  const guard = shared ?? own;
  // With one guard over several blocks, its status shows on the block last pressed (the first until one is).
  const [pressed, setPressed] = useState<string | null>(null);
  const statusId = guardAs ? (commands.some((x) => x.id === pressed) ? pressed : commands[0]?.id) : null;

  const engagementId = useParams().id;
  const sendToTerminal = useSendToTerminal();
  // The Send held back: which block, the command it held, its note, and the field or chip the guard sent focus to (null
  // when focus stayed in the block or went nowhere). It shows only while the guard's arm is still this Send's: a Copy
  // from any control sharing the guard (Transfer's ⌘↵ copy and log), or a Send that goes, spends it and the note goes.
  const [heldSend, setHeldSend] = useState<{ id: string; text: string; hint: string; at: Element | null } | null>(null);
  const isHeld = (c: FilledCommand) => heldSend !== null && heldSend.id === c.id && heldSend.text === c.copied && guard.sendHeld(c);
  const heldFor = (c: FilledCommand) => (heldSend && isHeld(c) ? heldSend.hint : null);
  const items = useRef(new Map<string, HTMLLIElement>());
  /** The field or chip focus is in, when it is outside block `id` (a real focus target, never the page's body). */
  const focusedOutside = (id: string): Element | null => {
    const a = document.activeElement;
    return a && a !== document.body && !items.current.get(id)?.contains(a) ? a : null;
  };
  /**
   * Send goes through the copy guard (RAV-156): an unfilled token holds it back once and takes focus to its field, then
   * a multi-line command for a shell that may run each line as it arrives holds it back once more (RAV-157).
   */
  const send = (to: NonNullable<typeof sendToTerminal>, c: FilledCommand, button: HTMLElement | null) => {
    const lines = to.hold(c.copied);
    const warning = lines
      ? { warn: `${lines.lines} lines, and this shell ${lines.known ? "would" : "may"} run each as it arrives`, warnKey: `lines|${c.copied}` }
      : undefined;
    // The field an earlier hold-back of this Send focused, while focus is still there: a later hold-back (the lines)
    // moves focus nowhere, so ⌘↵ there stays this Send's next press.
    const was = heldSend && isHeld(c) && heldSend.at?.contains(document.activeElement) ? heldSend.at : null;
    const r = guard.send(c, { warning }, () => to.type(c.copied));
    setHeldSend(r ? { id: c.id, text: c.copied, hint: r.hint, at: (r.focus ? focusedOutside(c.id) : null) ?? was } : null);
    if (r) keepFocus(button);
  };
  // ⌘↵ in the field or chip a held-back Send took focus to is that Send's next press (the hint names ⌘↵), ahead of the
  // page's own ⌘↵ there (Transfer's copy and log). Anywhere else, ⌘↵ is not this Send's.
  const heldAt = heldSend?.at ?? null;
  const heldCmd = heldSend ? commands.find((c) => isHeld(c)) : undefined;
  useEffect(() => {
    if (!heldAt || !heldCmd || !sendToTerminal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !matches(SHORTCUTS.sendToTerminal, e) || !heldAt.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      send(sendToTerminal, heldCmd, null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  useSurfaceShortcuts("Command blocks", COMMAND_BLOCK_HINTS, sendToTerminal !== null && commands.length > 0);

  const copy = (c: FilledCommand, button: HTMLElement) => {
    setPressed(c.id);
    setHeldSend(null);
    return guard.copy(c, guardAs ? { guardAs } : {}).then((r) => {
      if (r === "guarded") keepFocus(button);
      return r;
    });
  };

  return (
    <ul className="command-list">
      {commands.map((c) => {
        // The block's note: a held-back Send's, else the copy guard's hold-back, else the caller's status, else the guard's
        // confirmation, each when it belongs here. Both hold-backs warn; the caller's status never does.
        const held = heldFor(c);
        const mine = guard.forKey === copyKey(guardAs ?? c) && (!guardAs || statusId === c.id);
        const hint = mine ? guard.hint : null;
        const shown = !!status && !!guardAs && statusId === c.id && held === null && hint === null;
        const note = held ?? hint ?? (shown ? status : mine ? guard.confirm : null);
        const warn = !shown && (held !== null || guard.hint !== null || c.unresolved.length > 0);
        return (
          <li
            key={c.id}
            ref={(el) => {
              if (el) items.current.set(c.id, el);
              else items.current.delete(c.id);
            }}
            className={cx("command-list__item", number !== undefined && "command-list__item--numbered", headingTitles && "command-list__item--spaced")}
          >
            <div className="command-list__head">
              {number !== undefined && <span aria-hidden="true" className="command-list__number">{number}</span>}
              <span data-testid="command-desc" className={cx("command-list__desc", strongTitles && "command-list__desc--strong", headingTitles && "command-list__desc--heading")}>{c.title}</span>
              {note && <span role="status" className={cx("command-list__status", warn && "command-list__status--warn")}>{note}</span>}
            </div>
            <div data-testid="command-block" className="command-list__block">
              <CommandBlock
                text={c.shown}
                tokens={c.tokens ?? []}
                name={c.title}
                copyLabel={`Copy command: ${c.title}`}
                onCopyAction={(button) => copy(c, button)}
                {...(sendToTerminal ? { onSend: (button: HTMLButtonElement | null) => send(sendToTerminal, c, button), sendLabel: `Send to terminal: ${c.title}` } : {})}
              />
            </div>
            {whys?.[c.id] && <p className="command-list__why">{whys[c.id]}</p>}
            {(c.msfMarker || c.viaTunnel || c.portClash || (c.dcByName && !hideDcNote)) && (
              <ChipSet className="command-list__chips">
                {c.dcByName && !hideDcNote && <Chip title="No Kerberos/LDAP seen: the DC was picked by its host name">DC (by name)</Chip>}
                {c.msfMarker && <Chip>uses your one Metasploit host</Chip>}
                {c.portClash && (
                  <Chip variant="warn" title={`A listener on ${c.portClash.port} is already in the log; a second reverse shell on it will clash`}>
                    port {c.portClash.port} already has a listener; try {c.portClash.suggested}
                  </Chip>
                )}
                {c.viaTunnel && (() => {
                  const label = c.viaTunnel.down ? `via tunnel on ${c.viaTunnel.viaHostName} (down)` : `via tunnel on ${c.viaTunnel.viaHostName}`;
                  const variant = c.viaTunnel.down ? "warn" : "default";
                  // Outside an engagement there is no Network to open: the note stays a plain chip.
                  if (!engagementId) return <Chip variant={variant}>{label}</Chip>;
                  return (
                    <Link to={sectionPath(engagementId, "network")} state={{ hostId: c.viaTunnel.viaHostId }} className="command-list__tunnel-link">
                      <Chip variant={variant}>{label}</Chip>
                    </Link>
                  );
                })()}
              </ChipSet>
            )}
          </li>
        );
      })}
    </ul>
  );
}
