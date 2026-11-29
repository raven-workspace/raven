import { describe, expect, it } from "vitest";
import { noticeFor, noticeText } from "../../../engines/terminal/captureNotice";

const filed = (commandId: number, sessionId = "s1") => ({ commandId, sessionId, outcome: "filed" as const });
const skipped = (commandId: number, sessionId = "s1") => ({ commandId, sessionId, outcome: "skipped" as const });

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
    // Undo took 2 out of the store; 1 is still there.
    expect(noticeFor([filed(1)], "s1", 2)).toBeNull();
    expect(noticeFor([filed(1), filed(3)], "s1", 2)?.commandId).toBe(3);
  });
});

describe("noticeText (design spec §2.3: what was captured, and where, once)", () => {
  const names = new Map([["h1", "zzweb01"], ["h2", "zzdb02"]]);
  const entry = (hostIds: string[], lines: string[] = []) => ({ hostIds, summary: lines.length ? { wins: [], counts: lines, ticks: [] } : null });

  it("is what the output filed, which already names its host", () => {
    expect(noticeText(entry(["h1"], ["3 services updated on zzweb01"]), names)).toBe("3 services updated on zzweb01");
    const summary = { wins: ["zoe:Winter2024 works on SMB, zzweb01"], counts: ["2 hashes added"], ticks: [] };
    expect(noticeText({ hostIds: ["h1"], summary }, names)).toBe("zoe:Winter2024 works on SMB, zzweb01, 2 hashes added");
  });

  it("says where the entry went when its output filed nothing", () => {
    expect(noticeText(entry(["h1", "h2"]), names)).toBe("Captured to zzweb01, zzdb02");
    expect(noticeText(entry([]), names)).toBe("Captured to the engagement log");
  });

  it("names no place while the hosts load, or for a host since deleted", () => {
    expect(noticeText(entry(["h1"]), null)).toBe("Captured");
    expect(noticeText(entry(["gone"]), names)).toBe("Captured");
  });
});
