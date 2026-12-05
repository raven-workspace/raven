import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { reportError } from "../../lib/lockSignal";
import { useEngagement } from "./queries";

/**
 * One of the engagement's own on/off settings: Capture to engagement in the terminal panel's header (design spec §2.3,
 * RAV-130), turned over by a click or ⌘⇧C, and Clear terminal history on lock in Settings › Security (§6.2, RAV-83),
 * by a click. Each press turns over what the control shows, which is what was last asked for until the vault has it,
 * and the calls go one at a time in that order, so quick presses each count. A failed call shows the stored setting
 * again. `on` is null until the engagement loads.
 */
export function useEngagementToggle(
  engagementId: string,
  setting: "captureOn" | "clearTerminalOnLock",
  save: (qc: ReturnType<typeof useQueryClient>, engagementId: string, on: boolean) => Promise<void>,
) {
  const qc = useQueryClient();
  const stored = useEngagement(engagementId).data?.[setting] ?? null;
  // What the last press asked for, while its call is out: state to draw it, a ref so a second press before the
  // redraw turns over the first press's value.
  const [asked, setAsked] = useState<{ engagementId: string; on: boolean } | null>(null);
  const askedRef = useRef(asked);
  const calls = useRef({ chain: Promise.resolve(), out: 0 });
  const ask = (next: { engagementId: string; on: boolean } | null) => {
    askedRef.current = next;
    setAsked(next);
  };
  const toggle = () => {
    const was = askedRef.current?.engagementId === engagementId ? askedRef.current.on : stored;
    if (was === null) return;
    const on = !was;
    ask({ engagementId, on });
    const c = calls.current;
    c.out++;
    c.chain = c.chain
      .then(() => save(qc, engagementId, on))
      .catch((e: unknown) => {
        reportError(e);
        ask(null);
      })
      .finally(() => {
        // The last call is in, and the engagement refetched with it: the stored setting is what to show.
        if (--c.out === 0) ask(null);
      });
  };
  return { on: asked?.engagementId === engagementId ? asked.on : stored, toggle };
}
