import { describe, expect, it, vi } from "vitest";
import { binaryBytes, concatBytes, sendInOrder, textBytes } from "../../../engines/terminal/sendInOrder";

/** A send whose calls resolve only when the test says so. */
function heldSend<T>() {
  const calls: { value: T; resolve: () => void; reject: (e: unknown) => void }[] = [];
  const send = (value: T) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ value, resolve, reject });
    });
  return { calls, send };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("sendInOrder", () => {
  it("sends one call at a time and merges what arrives meanwhile into the next", async () => {
    const { calls, send } = heldSend<string>();
    const q = sendInOrder(send, (a, b) => a + b);
    q.push("a");
    q.push("b");
    q.push("c");
    expect(calls.map((c) => c.value)).toEqual(["a"]);
    calls[0].resolve();
    await flush();
    expect(calls.map((c) => c.value)).toEqual(["a", "bc"]);
    calls[1].resolve();
    await q.idle();
    expect(calls).toHaveLength(2);
  });

  it("keeps only the latest value when merge says so (a resize)", async () => {
    const { calls, send } = heldSend<number>();
    const q = sendInOrder(send, (_, next) => next);
    q.push(1);
    q.push(2);
    q.push(3);
    calls[0].resolve();
    await flush();
    expect(calls.map((c) => c.value)).toEqual([1, 3]);
  });

  it("reports a failed call and carries on", async () => {
    const { calls, send } = heldSend<string>();
    const onError = vi.fn();
    const q = sendInOrder(send, (a, b) => a + b, onError);
    q.push("a");
    q.push("b");
    calls[0].reject(new Error("gone"));
    await flush();
    expect(onError).toHaveBeenCalledWith(new Error("gone"));
    expect(calls.map((c) => c.value)).toEqual(["a", "b"]);
    calls[1].resolve();
    await q.idle();
  });

  it("is idle at once with nothing sent", async () => {
    await expect(sendInOrder(async () => {}, (a) => a).idle()).resolves.toBeUndefined();
  });
});

describe("bytes", () => {
  it("encodes typed text as UTF-8", () => {
    expect([...textBytes("é\r")]).toEqual([0xc3, 0xa9, 0x0d]);
  });

  it("keeps a binary string's bytes as they are, not re-encoded", () => {
    expect([...binaryBytes("\x1b[M\xff")]).toEqual([0x1b, 0x5b, 0x4d, 0xff]);
  });

  it("concatenates two runs", () => {
    expect([...concatBytes(new Uint8Array([1, 2]), new Uint8Array([3]))]).toEqual([1, 2, 3]);
  });
});
