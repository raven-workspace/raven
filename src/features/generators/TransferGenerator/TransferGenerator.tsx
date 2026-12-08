import { Fragment, useCallback, useId, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "../../../lib/cx";
import { examList } from "../../../engines/exam";
import { isHttp, transferMethods, TRANSFER_CARD, withToolsDirs } from "../../../engines/generators/transfer";
import { useLibrary } from "../../../engines/library/store";
import { isDialogOpen, useKeydown } from "../../../lib/keys";
import { shortHostName } from "../../../lib/hostName";
import { reportError } from "../../../lib/lockSignal";
import { Input, Kbd, Select, labelClass, KeyText } from "../../../ui/index";
import { copyTo, useCommandCopy } from "../../commands/useCommandCopy";
import { useSendToTerminal } from "../../terminal/sendToTerminal";
import { CommandList } from "../../checklist/CommandList/CommandList";
import { ReadItem } from "../../payloads/ReadItem/ReadItem";
import { fillLibraryCommand, joinCommands } from "../../commands/filledCommand";
import { useFillBase } from "../../commands/fillData";
import { FilePicker } from "../FilePicker/FilePicker";
import { RavenError } from "../../../types/errors";
import "./TransferGenerator.scss";
import { keyLabel, matches, SHORTCUTS } from "../../../lib/shortcuts";

type Os = "windows" | "linux";
const DEFAULT_DIR: Record<Os, string> = { windows: "C:\\Windows\\Temp", linux: "/tmp" };
/** The methods list's two groups, each under its own section-label row. */
const METHOD_GROUPS = [
  { label: "HTTP", test: isHttp },
  { label: "Other", test: (g: string) => !isHttp(g) },
];
/** The status the target half's fetch shows at its right once ⌘↵ has copied and logged it. */
const LOGGED = "Copied and logged";
const dirKey = (os: Os) => `raven.transfer.dir.${os}`;
const readDir = (os: Os): string => {
  try {
    return localStorage.getItem(dirKey(os)) ?? "";
  } catch {
    return "";
  }
};
const saveDir = (os: Os, dir: string) => {
  try {
    if (dir.trim()) localStorage.setItem(dirKey(os), dir.trim());
    else localStorage.removeItem(dirKey(os));
  } catch {
    // Remembering the folder is a convenience.
  }
};

/**
 * "Transfer a file": pick a Toolkit file, a host and folder, and a method; get the Kali command and the target command
 * as a copy-ready pair. The methods come from the transfer cards in the library (imported cards win), so editing a
 * card changes the generator. ⌘↵ copies and logs the target half against the host, except inside a command block where
 * there is a terminal panel: there it sends that block's command to the terminal (RAV-163). Copy and ⌘↵ go through the copy
 * guard: an unfilled token (a blank LHOST) copies nothing on the first try and focuses its field.
 * It runs inside Payloads, which supplies the OS and LHOST it settled on and the field for a token this has none for.
 */
export function TransferGenerator({ engagementId, hostId: viewHostId, os: contextOs, lhost, focusToken: focusOuter, autoFocus = true, fieldsIn, lhostInput }: {
  engagementId: string; hostId: string | null;
  /** Payloads' OS for the host (inferred or overridden); null asks here. */
  os: Os | null;
  /** Payloads' LHOST (session value over Settings); "" leaves {LHOST} unfilled. */
  lhost: string;
  /** Focus the field for a token this generator has no input for (LHOST). */
  focusToken: (token: string) => void;
  /** Start in the File field (off while you move through the Workbench's generator tabs). */
  autoFocus?: boolean;
  /**
   * The Workbench's Raven's read (design spec §5.5): File, Folder, then LHOST and Port side by side go there. The read's OS choice stands in for this one's. Undefined keeps
   * the fields in a row at the top, as the drawer has them.
   */
  fieldsIn?: HTMLElement | null;
  /** The Workbench's LHOST field, beside Port in the read. */
  lhostInput?: ReactNode;
}) {
  const inRead = fieldsIn !== undefined;
  const library = useLibrary();
  // The host is the screen's own (the browse bar's HostChip); there is no second host control here.
  const hostId = viewHostId;
  const { d, host, makeInput, exam } = useFillBase(engagementId, hostId);
  const [osPick, setOsPick] = useState<Os>("windows");
  const os: Os = contextOs ?? osPick;
  const [dirs, setDirs] = useState<Record<Os, string>>(() => ({ windows: readDir("windows"), linux: readDir("linux") }));
  const dir = dirs[os];
  const [file, setFile] = useState("");
  const [port, setPort] = useState("9000");
  const [methodId, setMethodId] = useState<string>();
  const [status, setStatus] = useState<string>();
  /** The exact fetch ⌘↵ last copied and logged (its method and text): "Copied and logged" shows only while it is in view. */
  const [logged, setLogged] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const uid = useId();
  const [startFocused] = useState(autoFocus);
  // In the Workbench the File field mounts once the read's slot is there.
  useEffect(() => {
    if (startFocused) fileRef.current?.focus();
  }, [startFocused, fieldsIn]);

  const methods = useMemo(() => {
    const cardId = TRANSFER_CARD[os];
    // A list under the exam rules (until the engagement's kind is known, no command that needs a verdict).
    const pool = examList(library.commands.filter((c) => c.cardId === cardId), exam).shown;
    // HTTP first, so arrow keys follow the order the pills are drawn in.
    const all = transferMethods(library.cards, pool, os).filter((m) => m.kali.length + m.target.length > 0);
    return [...all.filter((m) => isHttp(m.group)), ...all.filter((m) => !isHttp(m.group))];
  }, [os, exam, library]);
  const method = methods.find((m) => m.id === methodId) ?? methods[0];

  const effectiveDir = dir.trim() || DEFAULT_DIR[os];
  const overrides: Record<string, string> = { DEST_DIR: effectiveDir, PORT: port, LHOST: lhost.trim() };
  if (file.trim()) {
    overrides.FILE = file.trim();
    overrides.SCRIPT = file.trim().replace(/\.ps1$/i, "");
  }
  const input = makeInput(overrides);
  const usesPort = !!method && [...method.kali, ...method.target].some((c) => c.template.includes("{PORT}"));
  const fill = (cmds: NonNullable<typeof method>["kali"]) => cmds.map((c) => fillLibraryCommand(c, input));
  const hostName = host?.name || "the target";
  const shortName = host ? shortHostName(host.name) : null;
  // The serve command runs from the tool folders set in Settings.
  const toolsDirs = { windows: d.settings?.windowsToolsDir, linux: d.settings?.linuxToolsDir };
  const kali = method ? fill(method.kali.map((c) => ({ ...c, template: withToolsDirs(c.template, toolsDirs) }))) : [];
  const target = method ? fill(method.target) : [];
  // Each command's why under its block; the fetch's is already its method's reason in the list, so it is not repeated.
  const whys: Record<string, string> = {};
  for (const c of method ? [...method.kali, ...method.target] : []) if (c.why && c.why !== method?.why) whys[c.id] = c.why;

  // The target half as one command, a line each, so the cleanup list sees every line; it runs on the target.
  const targetCmd = method && target.length > 0 ? joinCommands(`transfer:${method.id}`, method.label, target) : null;
  const focusToken = useCallback((t: string) => (t === "FILE" || t === "SCRIPT" ? fileRef.current?.focus() : focusOuter(t)), [focusOuter]);
  // With a terminal panel, ⌘↵ inside a command block is Send to terminal (the block takes it first); the note says so.
  const terminal = useSendToTerminal() !== null;
  const guard = useCommandCopy({ to: copyTo({ d, host }), focusToken, repeatKey: `${keyLabel(SHORTCUTS.copyAndLog)} or Copy` });
  // Another method, file, folder, host or LHOST is another fetch: it was never logged.

  const loggedKey = targetCmd ? `${targetCmd.id}|${targetCmd.copied}` : null;
  const logTarget = async () => {
    setStatus(undefined);
    setLogged(null);
    if (!targetCmd || !guard.canLog) return;
    try {
      const title = `Transfer ${file.trim() || "a file"} with ${targetCmd.title}`;
      if ((await guard.copy(targetCmd, { log: true, logAs: { title } })) !== "copied") return;
      setLogged(`${targetCmd.id}|${targetCmd.copied}`);
    } catch (e) {
      reportError(e);
      setStatus(RavenError.from(e).message);
    }
  };
  useKeydown((e) => {
    if (!matches(SHORTCUTS.copyAndLog, e) || e.isComposing || isDialogOpen() || e.defaultPrevented) return;
    e.preventDefault();
    void logTarget();
  });

  /**
   * ↓ or → moves to the next method, ↑ or ← to the one before (wrapping), Home/End jump; the list is one Tab stop. ↑↓
   * as the fit list beside it and a vertical tablist take them; ←→ as develop's chips did.
   */
  const onTabKey = (e: KeyboardEvent, i: number) => {
    const last = methods.length - 1;
    const fwd = e.key === "ArrowDown" || e.key === "ArrowRight";
    const back = e.key === "ArrowUp" || e.key === "ArrowLeft";
    const next = fwd ? (i === last ? 0 : i + 1) : back ? (i === 0 ? last : i - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    setMethodId(methods[next]!.id);
    tabRefs.current[next]?.focus();
  };

  const folder = (
    <Input
      mono aria-label="Folder" className={cx("transfer-generator__folder", inRead && "transfer-generator__fill")} placeholder={DEFAULT_DIR[os]} value={dir}
      onChange={(e) => {
        setDirs((x) => ({ ...x, [os]: e.target.value }));
        saveDir(os, e.target.value);
      }}
    />
  );
  const osSelect = (
    <Select
      aria-label="Target OS" value={osPick} onValueChange={(v) => setOsPick(v as Os)} className="transfer-generator__os"
      options={[{ value: "windows", label: "Windows" }, { value: "linux", label: "Linux" }]}
    />
  );
  const portInput = <Input mono aria-label="Port" className={cx("transfer-generator__port", inRead && "transfer-generator__fill")} value={port} onChange={(e) => setPort(e.target.value)} />;

  return (
    <section aria-label="Transfer a file" className="transfer-generator">
      {!inRead && (
        <div className={`transfer-generator__fields transfer-generator__fields--${2 + Number(!contextOs) + Number(usesPort)}`}>
          <label className="transfer-generator__field">
            <span>File</span>
            <FilePicker ref={fileRef} name="FILE" os={os} caret className="transfer-generator__file" value={file} onChange={setFile} />
          </label>
          {!contextOs && (
            <div className="transfer-generator__field">
              <span>OS</span>
              {osSelect}
            </div>
          )}
          <label className="transfer-generator__field">
            <span>Folder</span>
            {folder}
          </label>
          {usesPort && (
            <label className="transfer-generator__field">
              <span>Port</span>
              {portInput}
            </label>
          )}
        </div>
      )}
      {fieldsIn && createPortal(
        <>
          <ReadItem field label="File">
            <FilePicker ref={fileRef} name="FILE" os={os} caret className="transfer-generator__file" value={file} onChange={setFile} />
          </ReadItem>
          {/* With no OS known, Transfer's own OS (Windows until picked) shows here, as it did beside the fields. */}
          {!contextOs && <ReadItem label="OS">{osSelect}</ReadItem>}
          <ReadItem field label="Folder">{folder}</ReadItem>
          <div className="transfer-generator__read-listen">
            <ReadItem field label="LHOST">{lhostInput}</ReadItem>
            {usesPort && <ReadItem field label="Port">{portInput}</ReadItem>}
          </div>
        </>,
        fieldsIn,
      )}

      <div className="transfer-generator__methods">
        <p className="transfer-generator__note">Methods for {os === "windows" ? "Windows" : "Linux"}</p>
        {methods.length > 0 ? (
          <div role="tablist" aria-label="Methods" aria-orientation="vertical" className="transfer-generator__box">
            {METHOD_GROUPS.map(({ label, test }) => {
              const group = methods.map((m, i) => ({ m, i })).filter(({ m }) => test(m.group));
              if (group.length === 0) return null;
              return (
                <Fragment key={label}>
                  <div role="presentation" className="transfer-generator__group"><span id={`${uid}-g${label}`} className={labelClass}>{label}</span></div>
                  {group.map(({ m, i }) => (
                    <button
                      key={m.id}
                      ref={(el) => {
                        tabRefs.current[i] = el;
                      }}
                      type="button"
                      role="tab"
                      aria-selected={m.id === method?.id}
                      tabIndex={m.id === method?.id ? 0 : -1}
                      onKeyDown={(e) => onTabKey(e, i)}
                      onClick={() => setMethodId(m.id)}
                      title={m.why ? `${m.label}: ${m.why}` : m.label}
                      // Named by its group and the method ("HTTP iwr"); its why describes it.
                      aria-labelledby={`${uid}-g${label} ${uid}-m${i}`}
                      {...(m.why ? { "aria-describedby": `${uid}-w${i}` } : {})}
                      className="transfer-generator__method"
                    >
                      <span id={`${uid}-m${i}`} className="transfer-generator__method-name">{m.label}</span>
                      {m.why && <span id={`${uid}-w${i}`} className="transfer-generator__method-why">{m.why}</span>}
                    </button>
                  ))}
                </Fragment>
              );
            })}
          </div>
        ) : (
          <p className="transfer-generator__note">No transfer methods are allowed here.</p>
        )}
      </div>

      {method && (
        <>
          {kali.length > 0 && (
            <div className="transfer-generator__half">
              <h3 className={labelClass}>1. On Kali</h3>
              <CommandList commands={kali} hostName={shortName} focusToken={focusToken} headingTitles whys={whys} />
            </div>
          )}
          {target.length > 0 && (
            <div className="transfer-generator__half">
              <h3 title={hostName} className={cx(labelClass, "transfer-generator__half-title")}>{kali.length > 0 ? "2" : "1"}. On {shortName ?? hostName}</h3>
              <CommandList
                commands={target} hostName={shortName} focusToken={focusToken} guard={guard} {...(targetCmd ? { guardAs: targetCmd } : {})}
                headingTitles whys={whys} status={logged !== null && logged === loggedKey ? LOGGED : null}
              />
              <p className="transfer-generator__note">
                {terminal && "Outside a command block, "}<Kbd><KeyText keys={SHORTCUTS.copyAndLog} /></Kbd> copies the {host ? shortName : "target"} half and logs it{host ? "" : " (pick a host)"}.
                {terminal && " In one, it sends that command to the terminal."}
              </p>
            </div>
          )}
          {target.length === 0 && <p className="transfer-generator__note">Kali only: nothing to run on {shortName ?? hostName}.</p>}
        </>
      )}
      {status && <p role="status" className="transfer-generator__note">{status}</p>}
    </section>
  );
}

