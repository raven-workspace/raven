import type { CommandSet } from "../../../engines/credentials/index";
import { SHORTCUTS } from "../../../lib/shortcuts";
import { Button, CommandBlock, useFlash, useSurfaceShortcuts, type Hint } from "../../../ui/index";
import { copySecret } from "../../../lib/clipboard";
import { useSendToTerminal } from "../../terminal/sendToTerminal";
import "./TestCommands.scss";

const NOTICE: Record<NonNullable<CommandSet["notice"]>, string> = {
  "no-services": "No host has the needed service open.",
  "nothing-left": "Nothing left to try: every host already has a result.",
  "not-sprayable": "This credential can't be sprayed.",
};

/** What Send to terminal's ⌘↵ lists under the Shortcuts button while the commands are on screen (design spec §3.1). */
const SEND_HINTS: Hint[] = [
  { keys: SHORTCUTS.copy, label: "copy command", priority: 1 },
  { keys: SHORTCUTS.sendToTerminal, label: "send command to terminal", priority: 1 },
];

function CopyUsersButton({ text }: { text: string }) {
  const [copied, flash] = useFlash(1500);
  return (
    <Button size="sm" aria-label="Copy users.txt for spray" onClick={() => void copySecret(text).then(flash)}>
      {copied ? "Copied" : "Copy users.txt"}
    </Button>
  );
}

/**
 * A work tab's commands, each a command block with Send to terminal (⌘↵) where there is a terminal panel, and Copy.
 * `shown` is the same build with the secret masked; Copy and Send use the real one, and the screen never shows it.
 */
export function TestCommands({ set, shown }: { set: CommandSet & { usersFile?: string }; shown: CommandSet }) {
  const sendToTerminal = useSendToTerminal();
  useSurfaceShortcuts("Command blocks", SEND_HINTS, sendToTerminal !== null && set.commands.length > 0);
  if (set.commands.length === 0) {
    return <p className="test-commands__notice">{set.notice ? NOTICE[set.notice] : "Nothing to run."}</p>;
  }
  return (
    <div className="test-commands">
      {set.commands.map((c, i) => (
        <CommandBlock
          key={i}
          text={shown.commands[i]?.command ?? ""}
          copyText={c.command}
          copyLabel={`Copy ${c.service} ${c.authMode} command`}
          {...(sendToTerminal
            ? { onSend: () => sendToTerminal.type(c.command), sendLabel: `Send ${c.service} ${c.authMode} command to terminal` }
            : {})}
        />
      ))}
      {set.usersFile && (
        <div className="test-commands__users">
          <span>users.txt ({set.usersFile.split("\n").length} usernames)</span>
          <CopyUsersButton text={set.usersFile} />
        </div>
      )}
    </div>
  );
}
