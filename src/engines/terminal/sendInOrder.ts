/**
 * Sends values one call at a time, in the order they were pushed. Tauri runs async commands concurrently, so two
 * `terminal_write` calls in flight at once could reach the shell out of order; here a value pushed while a call is out
 * waits, merged with anything else that arrives meanwhile, and goes in the next call.
 *
 * `merge(waiting, next)` folds a new value into the one waiting: keystrokes concatenate, a resize keeps the latest.
 * A failed call is reported to `onError` and the queue carries on.
 */
export function sendInOrder<T>(
  send: (value: T) => Promise<unknown>,
  merge: (waiting: T, next: T) => T,
  onError: (error: unknown) => void = () => {},
): { push: (value: T) => void; idle: () => Promise<void> } {
  let waiting: { value: T } | null = null;
  let running: Promise<void> | null = null;

  async function drain() {
    while (waiting) {
      const { value } = waiting;
      waiting = null;
      try {
        await send(value);
      } catch (error) {
        onError(error);
      }
    }
    running = null;
  }

  return {
    push(value: T) {
      waiting = waiting ? { value: merge(waiting.value, value) } : { value };
      running ??= drain();
    },
    /** Resolves once nothing is waiting or in flight. */
    idle: () => running ?? Promise.resolve(),
  };
}

/** Two byte runs as one. */
export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

const encoder = new TextEncoder();

/** What xterm's `onData` hands over (text, as typed or pasted) as the UTF-8 bytes the shell reads. */
export const textBytes = (data: string): Uint8Array => encoder.encode(data);

/**
 * What xterm's `onBinary` hands over (a string with one byte per character, used for some mouse reports) as those
 * bytes. Encoding it as UTF-8 would turn each byte over 127 into two.
 */
export const binaryBytes = (data: string): Uint8Array => Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff);
