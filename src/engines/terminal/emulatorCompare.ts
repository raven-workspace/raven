import { rowDifferences, type RowDifference } from "./screenRows";

/**
 * The hidden developer setting that compares xterm.js's screen with libghostty-vt's while a session runs (RAV-72,
 * docs/adr/0003). Evidence follows libghostty-vt, so a difference means the pane shows something other than what
 * Raven files. It has no control in the app: turn it on from the webview's console with
 * `localStorage.setItem("raven.dev.compareEmulators", "1")` and reopen the session's pane. It is off by default, and a
 * release build ignores it (`import.meta.env.DEV`), as Rust's `terminal_screen_rows` exists only in debug builds.
 */
export const COMPARE_EMULATORS_KEY = "raven.dev.compareEmulators";

/** Whether the setting is set to "1". The caller checks `import.meta.env.DEV` first, so a release build drops it. */
export function compareEmulatorsOn(storage: Pick<Storage, "getItem"> = localStorage) {
  return storage.getItem(COMPARE_EMULATORS_KEY) === "1";
}

/** How long a session's output must be quiet before the two screens are compared: Rust sends output in batches. */
export const COMPARE_QUIET_MS = 500;

export interface EmulatorSources {
  /** xterm.js's active screen, once it has drawn everything it was given. */
  xterm: () => Promise<string[]>;
  /** libghostty-vt's active screen, from Rust. */
  libghosttyVt: () => Promise<string[]>;
  /** Called with every row the two read differently, when any do. */
  differ: (differences: RowDifference[]) => void;
}

/**
 * Compare the two screens each time a session's output goes quiet. `output` is called as output arrives; a comparison
 * that more output overtakes is dropped, since the two may then be at different points in the stream.
 */
export function watchEmulators(sources: EmulatorSources, quietMs = COMPARE_QUIET_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let outputs = 0;
  let disposed = false;

  const compare = async (at: number) => {
    try {
      const xterm = await sources.xterm();
      const libghosttyVt = await sources.libghosttyVt();
      if (disposed || outputs !== at) return;
      const differences = rowDifferences(libghosttyVt, xterm);
      if (differences.length > 0) sources.differ(differences);
    } catch {
      // The session ended, or the vault locked: there is nothing to compare.
    }
  };

  return {
    output() {
      if (disposed) return;
      outputs += 1;
      clearTimeout(timer);
      const at = outputs;
      timer = setTimeout(() => void compare(at), quietMs);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
