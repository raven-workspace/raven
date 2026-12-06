import { describe, expect, it } from "vitest";
import { storedDate } from "../../../engines/report";

describe("storedDate", () => {
  it("stores a date as it prints, or ISO, as ISO; anything else as typed; empty as none", () => {
    expect(storedDate("2 December 2026")).toBe("2026-12-02");
    expect(storedDate(" 14 march 2027 ")).toBe("2027-03-14");
    expect(storedDate("2026-12-02")).toBe("2026-12-02");
    expect(storedDate("Winter 2026")).toBe("Winter 2026");
    expect(storedDate("  ")).toBeUndefined();
  });
});
