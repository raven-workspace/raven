import { Button } from "../../../ui/index";
import "./MismatchNotice.scss";

/** The names the notice shows: each host by its short name, the full one in the tooltip (README, Owner overrides). */
export type Mismatch = { pinned: string; pinnedFull: string; target: string; targetFull: string };

/**
 * The mismatch notice (RAV-138): the active pane's session is pinned to a host other than Target, so `$RHOST` in it
 * isn't Target. Target has no session to select, or it changed while this one stayed (a command still running). Its
 * pin never changes; the action opens a session for Target. It sits under the active pane only (RAV-195): the pane the
 * selected tab, ^` and Send to terminal act on. Its parent places it and sets its left inset to the pane's.
 */
export function MismatchNotice({ mismatch, onOpen, className }: { mismatch: Mismatch; onOpen: () => void; className: string }) {
  return (
    <div className={`mismatch-notice ${className}`}>
      <p role="status" className="mismatch-notice__text">
        Pinned to <span title={mismatch.pinnedFull}>{mismatch.pinned}</span> · Target is{" "}
        <span title={mismatch.targetFull}>{mismatch.target}</span>
      </p>
      <Button size="sm" onClick={onOpen}>
        New terminal for {mismatch.target}
      </Button>
    </div>
  );
}
