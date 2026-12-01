import { beforeEach, describe, expect, it } from "vitest";
import { TARGET_HISTORY, useTargetStore } from "../../../features/workspace/useTargetStore";

const store = () => useTargetStore.getState();
const target = (engagementId = "e1") => store().byEngagement[engagementId];

beforeEach(() => store().reset());

describe("Target history (RAV-98)", () => {
  it("keeps the picks most recent first, each host once, up to its cap", () => {
    for (const id of ["h1", "h2", "h1", "h3"]) store().pick("e1", id);
    expect(store().history.e1).toEqual(["h3", "h1", "h2"]);
    for (let i = 0; i < TARGET_HISTORY + 5; i++) store().pick("e1", `x${i}`);
    expect(store().history.e1).toHaveLength(TARGET_HISTORY);
    expect(target()).toBe(`x${TARGET_HISTORY + 4}`);
  });

  it("picking Target again changes nothing", () => {
    store().pick("e1", "h1");
    const was = store();
    store().pick("e1", "h1");
    expect(store()).toBe(was);
  });
});

describe("deleting the Target host (owner decision, RAV-98)", () => {
  it("moves Target to the host that was Target before it", () => {
    store().pick("e1", "h1");
    store().pick("e1", "h2");
    store().forget("e1", "h2");
    expect(target()).toBe("h1");
    expect(store().history.e1).toEqual(["h1"]);
  });

  it("with no earlier Target, leaves the engagement with none", () => {
    store().pick("e1", "h1");
    store().forget("e1", "h1");
    expect(target()).toBeUndefined();
    expect(store().history.e1).toEqual([]);
  });

  it("skips an earlier Target that was deleted too, for the one before it", () => {
    for (const id of ["h1", "h2", "h3"]) store().pick("e1", id);
    store().forget("e1", "h2");
    expect(target()).toBe("h3");
    store().forget("e1", "h3");
    expect(target()).toBe("h1");
  });

  it("stays blank when every earlier Target was deleted too", () => {
    store().pick("e1", "h1");
    store().pick("e1", "h2");
    store().forget("e1", "h1");
    store().forget("e1", "h2");
    expect(target()).toBeUndefined();
  });

  it("skips an earlier Target the host list no longer has, though it was never forgotten here", () => {
    for (const id of ["h1", "h2", "h3"]) store().pick("e1", id);
    store().forget("e1", "h3", (id) => id !== "h2");
    expect(target()).toBe("h1");
    expect(store().history.e1).toEqual(["h1"]);
  });

  it("deleting another host leaves Target where it is", () => {
    store().pick("e1", "h1");
    store().pick("e1", "h2");
    store().forget("e1", "h1");
    expect(target()).toBe("h2");
    expect(store().history.e1).toEqual(["h2"]);
  });

  it("each engagement keeps its own Target and history", () => {
    store().pick("e1", "h1");
    store().pick("e2", "h9");
    store().pick("e1", "h2");
    store().forget("e1", "h2");
    expect(store().byEngagement).toEqual({ e1: "h1", e2: "h9" });
    expect(store().history.e2).toEqual(["h9"]);
  });
});
