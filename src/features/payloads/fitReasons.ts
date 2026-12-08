import type { PayloadDef } from "../../engines/payloads/types";

export type Require = PayloadDef["requires"][number];

/** What each `requires` entry means for a fit, as its row's reason. */
const REQUIRE_REASON: Record<Require, string> = {
  nc: "uses nc",
  "nc-e": "needs nc with -e",
  python3: "uses python3",
  powershell: "uses PowerShell",
  bash: "uses bash",
  php: "uses PHP",
  perl: "uses perl",
  socat: "uses socat",
  curl: "uses curl",
  wget: "uses wget",
  awk: "uses awk",
  busybox: "uses busybox",
  "served-file": "serves a file from Kali",
};

/** The same reason said once for every fit, in the Fits line ("all serve a file from Kali"). */
export const SHARED_REASON: Record<Require, string> = {
  nc: "all use nc",
  "nc-e": "all need nc with -e",
  python3: "all use python3",
  powershell: "all use PowerShell",
  bash: "all use bash",
  php: "all use PHP",
  perl: "all use perl",
  socat: "all use socat",
  curl: "all use curl",
  wget: "all use wget",
  awk: "all use awk",
  busybox: "all use busybox",
  "served-file": "all serve a file from Kali",
};

const SHAPE_REASON: Record<NonNullable<PayloadDef["shape"]>, string> = { bind: "bind", webshell: "web shell" };

/** The exam's marker on a Meterpreter row: muted, amber (`warn`) only when another host has the Metasploit lock. */
export type MsfRow = { warn: boolean };
const MSF_REASON = "uses your one Metasploit host";

/** What every fit requires: said once in the Fits line, not on each row (design spec §5.5, msfvenom fit reasons). */
export const sharedRequires = (fits: PayloadDef[]): Require[] =>
  fits.length < 2 ? [] : fits[0]!.requires.filter((r) => fits.every((f) => f.requires.includes(r)));

/**
 * A fit row's reasons after its marks: a bind or web shell says so, then what it requires less what every fit requires
 * (`shared`), then the exam's Metasploit marker. Each says whether it is amber.
 */
export function fitReasons(def: PayloadDef, shared: Require[], msf: MsfRow | null): { text: string; warn: boolean }[] {
  return [
    ...(def.shape ? [{ text: SHAPE_REASON[def.shape], warn: false }] : []),
    ...def.requires.filter((r) => !shared.includes(r)).map((r) => ({ text: REQUIRE_REASON[r], warn: false })),
    ...(msf ? [{ text: MSF_REASON, warn: msf.warn }] : []),
  ];
}
