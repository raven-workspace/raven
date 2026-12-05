import { describe, expect, it } from "vitest";
import { noticeText, screenshotNoticeText } from "../../../engines/terminal/captureNotice";

describe("noticeText (design spec §2.3: what was captured, and where, once)", () => {
  const names = new Map([["h1", "zzweb01"], ["h2", "zzdb02"]]);
  const entry = (hostIds: string[], lines: string[] = []) => ({ hostIds, summary: lines.length ? { wins: [], counts: lines, ticks: [] } : null });

  it("is what the output filed, which already names its host, a scan's count said as captured to it (the artboards)", () => {
    expect(noticeText(entry(["h1"], ["3 services updated on zzweb01"]), names)).toBe("3 services captured to zzweb01");
    expect(noticeText(entry(["h1"], ["1 service updated on zzweb01", "Identity updated on zzweb01"]), names)).toBe(
      "1 service captured to zzweb01, Identity updated on zzweb01",
    );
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

describe("a pane screenshot's notice text (design spec §2.3)", () => {
  const names = new Map([["h1", "zzweb01"]]);
  it("names where it was saved", () => {
    expect(screenshotNoticeText(["h1"], names)).toBe("Screenshot saved to zzweb01");
    expect(screenshotNoticeText([], names)).toBe("Screenshot saved to the engagement log");
  });
  it("names no place until the hosts load, or for a host since deleted", () => {
    expect(screenshotNoticeText(["h1"], null)).toBe("Screenshot saved");
    expect(screenshotNoticeText(["gone"], names)).toBe("Screenshot saved");
  });
});
