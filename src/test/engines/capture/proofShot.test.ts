import { describe, expect, it } from "vitest";
import { missingIp, proofIp, proofNoticeText, proofOnWindows, proofWarning, proofWarningText } from "../../../engines/capture/proofShot";

const hosts = [
  { id: "h1", ip: "10.10.11.42" },
  { id: "h2", ip: "10.10.11.7" },
  { id: "h3", ip: null },
];

describe("proofIp (design spec §2.3)", () => {
  it("is the Target host's IP", () => {
    expect(proofIp(hosts, "h2", ["h1"])).toBe("10.10.11.7");
  });

  it("is the flag entry's host's with no Target", () => {
    expect(proofIp(hosts, null, ["h1"])).toBe("10.10.11.42");
  });

  it("is null when the host has no IP, or there is no host", () => {
    expect(proofIp(hosts, "h3", ["h1"])).toBeNull();
    expect(proofIp(hosts, null, [])).toBeNull();
  });
});

describe("missingIp", () => {
  it("is null when the pane shows the IP whole", () => {
    expect(missingIp("    inet 10.10.11.42/24 brd 10.10.11.255 scope global eth0", "10.10.11.42")).toBeNull();
  });

  it("is the IP when the pane shows only a longer or shorter address", () => {
    expect(missingIp("inet 10.10.11.420/24", "10.10.11.42")).toBe("10.10.11.42");
    expect(missingIp("inet 10.10.11.4/24", "10.10.11.42")).toBe("10.10.11.42");
    expect(missingIp("0123456789abcdef0123456789abcdef", "10.10.11.42")).toBe("10.10.11.42");
  });

  it("is null with no IP to check", () => {
    expect(missingIp("anything", null)).toBeNull();
  });
});

describe("the proof notice's words", () => {
  it("names the flag file and where it went, as drawn", () => {
    expect(proofNoticeText("proof", "forge")).toBe("proof.txt captured to forge, with a screenshot");
    expect(proofNoticeText("local", "web02")).toBe("local.txt captured to web02, with a screenshot");
    expect(proofNoticeText("proof", null)).toBe("proof.txt captured, with a screenshot");
  });

  it("warns with the IP and how to fix it", () => {
    expect(proofWarningText("10.10.11.42", false)).toBe("The screenshot doesn\u2019t show 10.10.11.42. Run ip a, then retake.");
  });

  it("names ipconfig on a Windows host (RAV-311)", () => {
    expect(proofWarningText("10.10.11.42", true)).toBe("The screenshot doesn\u2019t show 10.10.11.42. Run ipconfig, then retake.");
    expect(proofWarning("10.10.11.42", true).command).toBe("ipconfig");
    expect(proofWarning("10.10.11.42", false).command).toBe("ip a");
  });
});

describe("proofOnWindows (RAV-311)", () => {
  const byOs = [
    { id: "win", os: "windows" as const },
    { id: "lin", os: "linux" as const },
    { id: "other", os: "other" as const },
    { id: "none", os: null },
  ];

  it("is true only for the proof host whose OS is Windows", () => {
    expect(proofOnWindows(byOs, "win", [])).toBe(true);
    expect(proofOnWindows(byOs, "lin", [])).toBe(false);
    expect(proofOnWindows(byOs, "other", [])).toBe(false);
    expect(proofOnWindows(byOs, "none", [])).toBe(false);
  });

  it("follows the same host as the IP: the Target's, else the flag entry's", () => {
    expect(proofOnWindows(byOs, "lin", ["win"])).toBe(false);
    expect(proofOnWindows(byOs, null, ["win"])).toBe(true);
  });

  it("is false when the host isn't known", () => {
    expect(proofOnWindows(byOs, "gone", [])).toBe(false);
    expect(proofOnWindows(byOs, null, [])).toBe(false);
  });
});
