import { useEffect, useState } from "react";
import { cx } from "../../../lib/cx";
import { Link, useParams } from "react-router";
import { ChipSet, Chip, CommandBlock, useSurfaceShortcuts, type Hint } from "../../../ui/index";
import { matches, SHORTCUTS } from "../../../lib/shortcuts";
import { sectionPath } from "../../engagements/sections/sections";
import { copyKey } from "../../commands/copyCommand";
import type { FilledCommand } from "../../commands/filledCommand";
import { useCommandCopy, type CommandCopy } from "../../commands/useCommandCopy";
import { useSendToTerminal } from "../../terminal/sendToTerminal";
import "./CommandList.scss";

/** What a page with Send to terminal's ⌘↵ lists under the Shortcuts button (design spec §3.1). */
const SEND_HINTS: Hint[] = [{ keys: SHORTCUTS.sendToTerminal, label: "send command to terminal", priority: 1 }];

const noToken = () => {};
const noCred = () => {};

/**
 * Filled command blocks (one `CommandBlock` each). Copy goes through the copy guard: a command with an unresolved token
 * focuses it first (`focusToken` / `focusCred`; a surface with no such field passes nothing and the hint still shows).
 * Where there is a terminal panel (the workspace shell), each block also has Send to terminal, which types the text Copy
 * would copy into the focused pane, without Enter (design spec §2.2). Its ⌘↵ is listed under the Shortcuts button while
 * the list is on screen. Send goes through the same copy guard: a command with an unresolved token is held back once
 * and focuses it, as Copy does (RAV-156); a multi-line command for a shell with bracketed paste off is held back once
 * more, the block's note warning that each line would run as it arrives (RAV-157). A second Send of the same command
 * sends it anyway, ⌘↵ included from the field the guard focused.
 */
export function CommandList({ commands, hostName = null, focusToken = noToken, focusCred = noCred, hideDcNote = false, strongTitles = false, guard: shared, guardAs, repeatKey }: {
  commands: FilledCommand[];
  /** The short name of the host in view, for "Copied for <host>". */
  hostName?: string | null;
  focusToken?: (token: string) => void; focusCred?: () => void;
  /** A fill bar above already notes "(by name)" once, on DC_IP: no chip per block. */
  hideDcNote?: boolean;
  /** Titles read as headings over their blocks (the Arsenal), not as quiet labels (a checklist goal's commands). */
  strongTitles?: boolean;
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
  // when focus stayed in the block). A Copy, or a Send that goes, drops it.
  const [heldSend, setHeldSend] = useState<{ id: string; text: string; hint: string; at: Element | null } | null>(null);
  const heldFor = (c: FilledCommand) => (heldSend && heldSend.id === c.id && heldSend.text === c.copied ? heldSend.hint : null);
  /**
   * Send goes through the copy guard (RAV-156): an unfilled token holds it back once and takes focus to its field, then
   * a multi-line command for a shell that may run each line as it arrives holds it back once more (RAV-157).
   */
  const send = (to: NonNullable<typeof sendToTerminal>, c: FilledCommand) => {
    const lines = to.hold(c.copied);
    const warning = lines
      ? { warn: `${lines.lines} lines, and this shell ${lines.known ? "would" : "may"} run each as it arrives`, warnKey: `lines|${c.copied}` }
      : undefined;
    const r = guard.send(c, { warning }, () => to.type(c.copied));
    setHeldSend(r ? { id: c.id, text: c.copied, hint: r.hint, at: r.focus ? document.activeElement : null } : null);
  };
  // ⌘↵ in the field or chip a held-back Send took focus to is that Send's second press (the hint names ⌘↵), ahead of the
  // page's own ⌘↵ there (Transfer's copy and log).
  const heldAt = heldSend?.at ?? null;
  const heldCmd = heldSend ? commands.find((c) => c.id === heldSend.id && c.copied === heldSend.text) : undefined;
  useEffect(() => {
    if (!heldAt || !heldCmd || !sendToTerminal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !matches(SHORTCUTS.sendToTerminal, e) || !heldAt.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      send(sendToTerminal, heldCmd);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  useSurfaceShortcuts("Command blocks", SEND_HINTS, sendToTerminal !== null && commands.length > 0);

  const copy = (c: FilledCommand, button: HTMLElement) => {
    setPressed(c.id);
    setHeldSend(null);
    return guard.copy(c, guardAs ? { guardAs } : {}).then((r) => {
      // Held back with no field or chip to take focus here: the Copy button keeps it, so Enter is the second press.
      const a = document.activeElement;
      if (r === "guarded" && (!a || a === document.body || a === button)) button.focus();
      return r;
    });
  };

  return (
    <ul className="command-list">
      {commands.map((c) => {
        // The block's note: a held-back Send's, else the copy guard's when it belongs here. Both hold-backs warn.
        const held = heldFor(c);
        const guarded = guard.forKey === copyKey(guardAs ?? c) && (!guardAs || statusId === c.id) ? (guard.hint ?? guard.confirm) : null;
        const note = held ?? guarded;
        const warn = held !== null || guard.hint !== null || c.unresolved.length > 0;
        return (
          <li key={c.id} className="command-list__item">
            <div className="command-list__head">
              <span data-testid="command-desc" className={strongTitles ? "command-list__desc command-list__desc--strong" : "command-list__desc"}>{c.title}</span>
              {note && <span role="status" className={cx("command-list__status", warn && "command-list__status--warn")}>{note}</span>}
            </div>
            <div data-testid="command-block">
              <CommandBlock
                text={c.shown}
                tokens={c.tokens ?? []}
                name={c.title}
                copyLabel={`Copy command: ${c.title}`}
                onCopyAction={(button) => copy(c, button)}
                {...(sendToTerminal ? { onSend: () => send(sendToTerminal, c), sendLabel: `Send to terminal: ${c.title}` } : {})}
              />
            </div>
            {(c.msfMarker || c.viaTunnel || c.portClash || (c.dcByName && !hideDcNote)) && (
              <ChipSet>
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
