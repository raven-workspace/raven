import { describe, expect, it } from "vitest";
import type { CaptureEvent } from "../../../features/capture/useCaptureStore";
import { noticeFor, noticeText, type FiledEvent } from "../../../features/terminal/captureNotice";

const filed = (commandId: number, over: Partial<FiledEvent> = {}): FiledEvent => ({
  commandId, sessionId: "s1", engagementId: "e1", outcome: "filed", entryId: `l${commandId}`, hostIds: ["h1"], summary: null, error: null, ...over,
});
const skipped = (commandId: number, sessionId = "s1"): CaptureEvent => ({ commandId, sessionId, engagementId: "e1", outcome: "skipped", reason: "housekeeping" });

describe("noticeFor (design spec §2.3)", () => {
  it("is the session's newest command, while Capture filed it", () => {
    const events = [filed(1), filed(2), skipped(3, "s2")];
    expect(noticeFor(events, "s1", undefined)?.commandId).toBe(2);
    expect(noticeFor(events, "s2", undefined)).toBeNull();
  });

  it("is none once a later command was skipped", () => {
    expect(noticeFor([filed(1), skipped(2)], "s1", undefined)).toBeNull();
  });

  it("doesn't bring back an older notice once a newer one was undone", () => {
    // Undo took l2 out of the store; l1 is still there.
    expect(noticeFor([filed(1)], "s1", 2)).toBeNull();
    expect(noticeFor([filed(1), filed(3)], "s1", 2)?.commandId).toBe(3);
  });
});

describe("noticeText", () => {
  const names = new Map([["h1", "zzweb01"], ["h2", "zzdb02"]]);

  it("says where the entry went, then what its output filed", () => {
    const summary = { wins: ["zoe:Winter2024 works on SMB, zzweb01"], counts: ["3 services updated on zzweb01"], ticks: [] };
    expect(noticeText(filed(1, { summary }), names)).toBe(
      "Captured to zzweb01: zoe:Winter2024 works on SMB, zzweb01, 3 services updated on zzweb01",
    );
    expect(noticeText(filed(1, { hostIds: ["h1", "h2"] }), names)).toBe("Captured to zzweb01, zzdb02");
  });

  it("names the engagement's log for an entry on no host", () => {
    expect(noticeText(filed(1, { hostIds: [] }), names)).toBe("Captured to the engagement log");
  });

  it("names no place while the hosts load, or for a host since deleted", () => {
    expect(noticeText(filed(1), null)).toBe("Captured");
    expect(noticeText(filed(1, { hostIds: ["gone"] }), names)).toBe("Captured");
  });
});
