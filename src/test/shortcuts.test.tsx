import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_SHORTCUTS,
  ariaKeys,
  chordFor,
  editorKey,
  keyLabel,
  matches,
  paneKeyRoute,
  parseLinux,
  parseMac,
  setOs,
  shortcut,
  shortcutLabel,
  SHORTCUTS,
  type Os,
} from "../lib/shortcuts";
import { HintUnit, type Hint } from "../ui/HintLine";
import { usePageShortcutsStore } from "../ui/pageShortcuts";
import { IconButton } from "../ui/IconButton";
import { TitleBarIconButton, TitleBarShortcuts } from "../ui/TitleBar";
import { TooltipProvider } from "../ui/Tooltip";
import { Lock } from "@phosphor-icons/react";

/** A keydown as the browser reports it. */
const press = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}, code = "") => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

const label = (mac: string, os: Os, scope: "app" | "terminal" = "app") => shortcutLabel(shortcut(mac), os, scope);

describe("the Linux key map (terminal.md §3)", () => {
  it("outside a terminal, Ctrl replaces ⌘", () => {
    expect(label("⌘K", "linux")).toBe("Ctrl+K");
    expect(label("⌘L", "linux")).toBe("Ctrl+L");
    expect(label("⌘↵", "linux")).toBe("Ctrl+Enter");
    expect(label("⌘[", "linux")).toBe("Ctrl+[");
    expect(label("⌥⌘1", "linux")).toBe("Ctrl+Alt+1");
  });

  it("a ⌘ chord that already has Shift is Ctrl+Alt, in and out of a terminal", () => {
    for (const key of ["C", "S", "W", "L"]) {
      expect(label(`⌘⇧${key}`, "linux")).toBe(`Ctrl+Alt+${key}`);
      expect(label(`⌘⇧${key}`, "linux", "terminal")).toBe(`Ctrl+Alt+${key}`);
    }
  });

  it("Ctrl chords are the same on both", () => {
    for (const os of ["mac", "linux"] as const) {
      for (const scope of ["app", "terminal"] as const) {
        expect(chordFor(shortcut("^`"), os, scope)).toEqual({ meta: false, ctrl: true, alt: false, shift: false, key: "`" });
        expect(chordFor(shortcut("^⇧`"), os, scope)).toEqual({ meta: false, ctrl: true, alt: false, shift: true, key: "`" });
        expect(chordFor(shortcut("^⇧M"), os, scope)).toEqual({ meta: false, ctrl: true, alt: false, shift: true, key: "M" });
      }
    }
    expect(label("^⇧M", "linux")).toBe("Ctrl+Shift+M");
  });

  it("keys without ⌘ don't change", () => {
    for (const key of ["A", "M", "P", "L", "N", "1", "7", "Esc"]) expect(label(key, "linux")).toBe(key);
    for (const key of ["A", "1", "⌥H", "^`", "Esc"]) expect(chordFor(shortcut(key), "linux")).toEqual(chordFor(shortcut(key), "mac"));
  });

  it("inside a terminal, Raven's chords take Ctrl+Shift so plain Ctrl reaches the shell", () => {
    expect(label("⌘K", "linux", "terminal")).toBe("Ctrl+Shift+K");
    expect(label("⌘C", "linux", "terminal")).toBe("Ctrl+Shift+C");
    expect(label("⌘V", "linux", "terminal")).toBe("Ctrl+Shift+V");
    expect(label("^`", "linux", "terminal")).toBe("Ctrl+`");
    // macOS is the same in a terminal: ⌘ never reaches the shell.
    expect(label("⌘K", "mac", "terminal")).toBe("⌘K");
  });

  it("a definition can override the rule, for the app and the terminal apart", () => {
    const sc = shortcut("⌘⇧K", { app: "Ctrl+Shift+K", terminal: "Ctrl+Alt+Shift+K" });
    expect(shortcutLabel(sc, "mac")).toBe("⌘⇧K");
    expect(shortcutLabel(sc, "linux")).toBe("Ctrl+Shift+K");
    expect(shortcutLabel(sc, "linux", "terminal")).toBe("Ctrl+Alt+Shift+K");
  });

  it("the report editor's own Shift keys stay Ctrl+Shift, as ProseKit binds them", () => {
    expect(shortcutLabel(SHORTCUTS.link, "linux")).toBe("Ctrl+Shift+K");
    expect(shortcutLabel(SHORTCUTS.strikethrough, "linux")).toBe("Ctrl+Shift+S");
    expect(shortcutLabel(SHORTCUTS.redo, "linux")).toBe("Ctrl+Shift+Z");
    expect(editorKey(SHORTCUTS.link, "mac")).toBe("Mod-Shift-k");
    expect(editorKey(SHORTCUTS.link, "linux")).toBe("Ctrl-Shift-k");
    expect(editorKey(SHORTCUTS.heading1)).toBe("Mod-Alt-1");
    expect(editorKey(SHORTCUTS.subscript)).toBe("Mod-,");
  });

  it("Lock and clear is ⌥⌘L and Ctrl+Alt+Shift+L, a chord no other shortcut has on either OS, in or out of a pane", () => {
    expect(shortcutLabel(SHORTCUTS.lockAndClear, "mac")).toBe("⌥⌘L");
    expect(shortcutLabel(SHORTCUTS.lockAndClear, "linux")).toBe("Ctrl+Alt+Shift+L");
    expect(shortcutLabel(SHORTCUTS.lockAndClear, "linux", "terminal")).toBe("Ctrl+Alt+Shift+L");
    const others = ALL_SHORTCUTS.filter((sc) => sc !== SHORTCUTS.lockAndClear);
    for (const os of ["mac", "linux"] as const) {
      for (const scope of ["app", "terminal"] as const) {
        const mine = JSON.stringify(chordFor(SHORTCUTS.lockAndClear, os, scope));
        for (const sc of others) expect(JSON.stringify(chordFor(sc, os, scope)), `${sc.mac} on ${os} (${scope})`).not.toBe(mine);
      }
    }
    // Ctrl+Alt+L, the rule's key for it, stays copy LHOST on Linux.
    expect(shortcutLabel(SHORTCUTS.copyLhost, "linux")).toBe("Ctrl+Alt+L");
    const ctrlAltL = { key: "l", code: "KeyL", metaKey: false, ctrlKey: true, altKey: true, shiftKey: false };
    expect(matches(SHORTCUTS.copyLhost, ctrlAltL, "app", "linux")).toBe(true);
    expect(matches(SHORTCUTS.lockAndClear, ctrlAltL, "app", "linux")).toBe(false);
    expect(matches(SHORTCUTS.lockAndClear, { ...ctrlAltL, key: "L", shiftKey: true }, "app", "linux")).toBe(true);
    // ⌥ changes the character on macOS (⌥L is ¬): the physical key still counts, and plain ⌘L stays Lock.
    const optCmdL = { key: "¬", code: "KeyL", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false };
    expect(matches(SHORTCUTS.lockAndClear, optCmdL, "app", "mac")).toBe(true);
    expect(matches(SHORTCUTS.lock, optCmdL, "app", "mac")).toBe(false);
    // From a terminal pane it reaches Raven, never the shell.
    expect(paneKeyRoute(optCmdL, "mac")).toBe("raven");
    expect(paneKeyRoute({ ...ctrlAltL, key: "L", shiftKey: true }, "linux")).toBe("raven");
  });

  it("every shortcut has a key on both OSes, and the two never clash on Linux where they clash nowhere on macOS", () => {
    const flat = Object.values(SHORTCUTS).flat();
    const macs = new Map<string, string>();
    const linuxes = new Map<string, string>();
    for (const sc of flat) {
      expect(() => chordFor(sc, "linux")).not.toThrow();
      const mac = JSON.stringify(chordFor(sc, "mac"));
      const linux = JSON.stringify(chordFor(sc, "linux"));
      // Same Linux chord only for shortcuts that already share their macOS chord (⌘↵, ⌘B, ⌘E, ⌘.).
      if (linuxes.has(linux)) expect(linuxes.get(linux)).toBe(mac);
      linuxes.set(linux, mac);
      macs.set(mac, linux);
    }
  });
});

describe("parsing", () => {
  it("reads macOS glyphs in any order and Linux words", () => {
    expect(parseMac("⇧⌘Z")).toEqual(parseMac("⌘⇧Z"));
    expect(parseMac("⌘k").key).toBe("K");
    expect(parseLinux("ctrl+alt+c")).toEqual({ meta: false, ctrl: true, alt: true, shift: false, key: "C" });
    expect(parseLinux("Ctrl++").key).toBe("+");
    expect(() => parseLinux("Hyper+K")).toThrow(/unknown modifier/);
  });
});

describe("matching a key event", () => {
  it("⌘K on macOS, Ctrl+K on Linux, and not the other way round", () => {
    expect(matches(SHORTCUTS.search, press("k", { metaKey: true }), "app", "mac")).toBe(true);
    expect(matches(SHORTCUTS.search, press("k", { ctrlKey: true }), "app", "mac")).toBe(false);
    expect(matches(SHORTCUTS.search, press("k", { ctrlKey: true }), "app", "linux")).toBe(true);
    expect(matches(SHORTCUTS.search, press("k", { metaKey: true }), "app", "linux")).toBe(false);
  });

  it("extra modifiers are a different chord", () => {
    expect(matches(SHORTCUTS.search, press("K", { metaKey: true, shiftKey: true }), "app", "mac")).toBe(false);
    expect(matches(SHORTCUTS.search, press("k", { ctrlKey: true, altKey: true }), "app", "linux")).toBe(false);
    expect(matches(SHORTCUTS.copyAndLog, press("Enter", { ctrlKey: true, shiftKey: true }), "app", "linux")).toBe(false);
  });

  it("a ⌘⇧ chord is pressed as Ctrl+Alt on Linux", () => {
    const capture = shortcut("⌘⇧C");
    expect(matches(capture, press("C", { metaKey: true, shiftKey: true }), "app", "mac")).toBe(true);
    expect(matches(capture, press("c", { ctrlKey: true, altKey: true }), "app", "linux")).toBe(true);
    expect(matches(capture, press("C", { ctrlKey: true, shiftKey: true }), "app", "linux")).toBe(false);
  });

  it("in a terminal on Linux, Ctrl+Shift is Raven's and plain Ctrl is the shell's", () => {
    expect(matches(SHORTCUTS.search, press("K", { ctrlKey: true, shiftKey: true }), "terminal", "linux")).toBe(true);
    expect(matches(SHORTCUTS.search, press("k", { ctrlKey: true }), "terminal", "linux")).toBe(false);
    expect(matches(shortcut("^`"), press("`", { ctrlKey: true }, "Backquote"), "terminal", "linux")).toBe(true);
  });

  it("⌥ changes the character on macOS: the physical key still counts", () => {
    expect(matches(SHORTCUTS.heading1, press("¡", { metaKey: true, altKey: true }, "Digit1"), "app", "mac")).toBe(true);
    expect(matches(SHORTCUTS.heading1, press("1", { ctrlKey: true, altKey: true }, "Digit1"), "app", "linux")).toBe(true);
  });

  it("a symbol by its character ignores Shift; by its physical key, Shift must agree", () => {
    // A layout that needs Shift for "/".
    expect(matches(SHORTCUTS.toggleThread, press("/", { ctrlKey: true, shiftKey: true }, "Digit7"), "app", "linux")).toBe(true);
    // Canadian CSA types "é" on the US "/" key.
    expect(matches(SHORTCUTS.toggleThread, press("é", { metaKey: true }, "Slash"), "app", "mac")).toBe(true);
    // Shift on the "/" key is ⌘?, left to macOS Help.
    expect(matches(SHORTCUTS.toggleThread, press("?", { metaKey: true, shiftKey: true }, "Slash"), "app", "mac")).toBe(false);
    expect(matches(SHORTCUTS.flipSplit, press("\\", { ctrlKey: true }, "Backslash"), "app", "linux")).toBe(true);
  });
});

describe("keys inside a terminal pane (FR-18, design spec §3.2, RAV-88)", () => {
  const route = (os: Os, key: string, mods: Parameters<typeof press>[1] = {}, code = "") => paneKeyRoute(press(key, mods, code), os);

  it("letters, digits, ?, Esc and every plain Ctrl key go to the shell, on both OSes", () => {
    for (const os of ["mac", "linux"] as const) {
      for (const k of ["a", "L", "1", "7", "?", "Escape", "Tab", "Enter"]) expect(route(os, k), `${os} ${k}`).toBe("shell");
      // ^C, ^R, ^W, ^L, ^K, ^N, ^D: the shell's, though ⌘W, ⌘L, ⌘K and ⌘N are Ctrl+W… outside a pane on Linux.
      for (const k of ["c", "r", "w", "l", "k", "n", "d"]) expect(route(os, k, { ctrlKey: true }), `${os} ^${k}`).toBe("shell");
      // ⌥ keys too (readline's Meta-b, Meta-f).
      expect(route(os, "b", { altKey: true }, "KeyB")).toBe("shell");
    }
  });

  it("^`, ^⇧` and ^⇧M reach Raven on both OSes", () => {
    for (const os of ["mac", "linux"] as const) {
      expect(route(os, "`", { ctrlKey: true }, "Backquote")).toBe("raven");
      expect(route(os, "~", { ctrlKey: true, shiftKey: true }, "Backquote")).toBe("raven");
      expect(route(os, "M", { ctrlKey: true, shiftKey: true }, "KeyM")).toBe("raven");
    }
  });

  it("on macOS every ⌘ chord reaches Raven but ⌘C, which copies, and ⌘V, left to the webview's paste", () => {
    for (const [key, shiftKey] of [["k", false], ["n", false], ["w", false], ["C", true], ["L", true], ["l", false], [",", false], ["b", false]] as const) {
      expect(route("mac", key, { metaKey: true, shiftKey }), `⌘${shiftKey ? "⇧" : ""}${key}`).toBe("raven");
    }
    expect(route("mac", "c", { metaKey: true })).toBe("copy");
    expect(route("mac", "v", { metaKey: true })).toBe("native");
  });

  it("on Linux Raven's chords are Ctrl+Shift, or Ctrl+Alt where macOS has ⇧, and Ctrl+Shift+C/V copy and paste", () => {
    for (const k of ["K", "N", "W", "L", "B"]) expect(route("linux", k, { ctrlKey: true, shiftKey: true }), `Ctrl+Shift+${k}`).toBe("raven");
    expect(route("linux", "<", { ctrlKey: true, shiftKey: true }, "Comma")).toBe("raven");
    expect(route("linux", "c", { ctrlKey: true, altKey: true })).toBe("raven");
    expect(route("linux", "l", { ctrlKey: true, altKey: true })).toBe("raven");
    expect(route("linux", "C", { ctrlKey: true, shiftKey: true })).toBe("copy");
    expect(route("linux", "V", { ctrlKey: true, shiftKey: true })).toBe("paste");
  });

  it("on Linux Shift tells Raven's chord from the shell's key, on symbols too: Ctrl+\\ and Ctrl+[ stay the shell's", () => {
    // ⌘\ (flip the finding split), ⌘[ (previous note), ⌘/ (thread), ⌘, and ⌘. are Ctrl+Shift in a pane.
    for (const [key, shifted, code] of [["\\", "|", "Backslash"], ["[", "{", "BracketLeft"], ["/", "?", "Slash"], [",", "<", "Comma"], [".", ">", "Period"]] as const) {
      expect(route("linux", key, { ctrlKey: true }, code), `Ctrl+${key}`).toBe("shell");
      expect(route("linux", shifted, { ctrlKey: true, shiftKey: true }, code), `Ctrl+Shift+${key}`).toBe("raven");
    }
    // ⌘E (Notes scope) is Ctrl+Shift+E; ^E is the shell's.
    expect(route("linux", "E", { ctrlKey: true, shiftKey: true })).toBe("raven");
    expect(route("linux", "e", { ctrlKey: true })).toBe("shell");
  });

  it("on Linux any other Ctrl+Shift key stays the shell's, as readline's undo (Ctrl+_) does", () => {
    expect(route("linux", "_", { ctrlKey: true, shiftKey: true }, "Minus")).toBe("shell");
    expect(route("linux", "R", { ctrlKey: true, shiftKey: true })).toBe("shell");
  });

  it("no key goes to both: whatever any of Raven's shortcuts matches from a pane never reaches the shell, on either OS", () => {
    const root = document.createElement("div");
    root.setAttribute("data-terminal", "");
    const textarea = document.createElement("textarea");
    root.append(textarea);
    // A US layout: each key's character, with and without Shift, and its physical key.
    const SHIFTED: Record<string, string> = { "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(", "0": ")", "/": "?", "\\": "|", "[": "{", "]": "}", ",": "<", ".": ">", "`": "~", ";": ":", "'": '"', "-": "_", "=": "+" };
    const CODES: Record<string, string> = { "/": "Slash", "\\": "Backslash", "[": "BracketLeft", "]": "BracketRight", ",": "Comma", ".": "Period", "`": "Backquote", ";": "Semicolon", "'": "Quote", "-": "Minus", "=": "Equal", Enter: "Enter", Escape: "Escape" };
    const keys = [..."abcdefghijklmnopqrstuvwxyz", ..."0123456789", ...Object.keys(CODES)];
    const mods = ["", "c", "cs", "ca", "cas", "m", "ms", "ma", "mas", "a", "s"];
    let checked = 0;
    for (const os of ["mac", "linux"] as const) {
      for (const k of keys) {
        for (const m of mods) {
          const shiftKey = m.includes("s");
          const key = /^[a-z]$/.test(k) ? (shiftKey ? k.toUpperCase() : k) : shiftKey ? (SHIFTED[k] ?? k) : k;
          const code = /^[a-z]$/.test(k) ? `Key${k.toUpperCase()}` : /^[0-9]$/.test(k) ? `Digit${k}` : CODES[k]!;
          const e = { key, code, metaKey: m.includes("m"), ctrlKey: m.includes("c"), altKey: m.includes("a"), shiftKey, target: textarea };
          const bound = ALL_SHORTCUTS.filter((sc) => matches(sc, e, undefined, os)).map((sc) => sc.mac);
          const to = paneKeyRoute(e, os);
          const label = `${os} ${m}+${k} → ${to}; bound to ${bound.join(" ") || "nothing"}`;
          // A key a handler acts on is Raven's, or the copy or paste the pane does itself.
          if (bound.length > 0) expect(to, label).not.toBe("shell");
          // A key Raven is given is one a shortcut binds, or on macOS an unbound ⌘ chord (⌘ is never the shell's).
          if (to === "raven") expect(bound.length > 0 || (os === "mac" && e.metaKey), label).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("a key from inside a terminal pane is matched in the terminal's scope", () => {
    const root = document.createElement("div");
    root.setAttribute("data-terminal", "");
    const textarea = document.createElement("textarea");
    root.append(textarea);
    const fromPane = (key: string, mods: Parameters<typeof press>[1]) => ({ ...press(key, mods), target: textarea });
    expect(matches(SHORTCUTS.search, fromPane("k", { ctrlKey: true }), undefined, "linux")).toBe(false);
    expect(matches(SHORTCUTS.search, fromPane("K", { ctrlKey: true, shiftKey: true }), undefined, "linux")).toBe(true);
    expect(matches(SHORTCUTS.search, { ...press("k", { ctrlKey: true }), target: document.body }, undefined, "linux")).toBe(true);
    expect(matches(SHORTCUTS.search, fromPane("k", { metaKey: true }), undefined, "mac")).toBe(true);
  });
});

describe("the network map's zoom keys (design spec §5.2)", () => {
  const inPane = () => {
    const root = document.createElement("div");
    root.setAttribute("data-terminal", "");
    const textarea = document.createElement("textarea");
    root.append(textarea);
    return textarea;
  };

  it("⌘−, ⌘= and ⌘0 are pressed as -, = and 0, Ctrl on Linux", () => {
    expect(matches(SHORTCUTS.zoomOut, press("-", { metaKey: true }, "Minus"), "app", "mac")).toBe(true);
    expect(matches(SHORTCUTS.zoomIn, press("=", { metaKey: true }, "Equal"), "app", "mac")).toBe(true);
    expect(matches(SHORTCUTS.zoomReset, press("0", { ctrlKey: true }, "Digit0"), "app", "linux")).toBe(true);
    expect(keyLabel(SHORTCUTS.zoomOut, "mac")).toBe("⌘−");
    expect(ariaKeys(SHORTCUTS.zoomOut, "mac")).toBe("Meta+-");
  });

  it("⇧1 is Shift on the 1 key, never a plain 1 (Board's key)", () => {
    expect(matches(SHORTCUTS.zoomToFit, press("!", { shiftKey: true }, "Digit1"), "app", "mac")).toBe(true);
    expect(matches(SHORTCUTS.zoomToFit, press("1", {}, "Digit1"), "app", "mac")).toBe(false);
  });

  it("none of them fires from a terminal pane, and none takes a key from the shell", () => {
    const target = inPane();
    for (const os of ["mac", "linux"] as const) {
      expect(matches(SHORTCUTS.zoomToFit, { ...press("!", { shiftKey: true }, "Digit1"), target }, undefined, os)).toBe(false);
      expect(paneKeyRoute({ ...press("!", { shiftKey: true }, "Digit1"), target }, os), os).toBe("shell");
    }
    expect(matches(SHORTCUTS.zoomIn, { ...press("=", { metaKey: true }, "Equal"), target }, undefined, "mac")).toBe(false);
    // On Linux ⌘− in a pane would be Ctrl+Shift+-, readline's undo (Ctrl+_): it stays the shell's.
    expect(paneKeyRoute({ ...press("_", { ctrlKey: true, shiftKey: true }, "Minus"), target }, "linux")).toBe("shell");
    expect(paneKeyRoute({ ...press("+", { ctrlKey: true, shiftKey: true }, "Equal"), target }, "linux")).toBe("shell");
  });
});

describe("showing the keys", () => {
  it("several shortcuts are one hint, a cap each", () => {
    const keys = [SHORTCUTS.bold, SHORTCUTS.italic, SHORTCUTS.underline];
    expect(keyLabel(keys, "mac")).toBe("⌘B ⌘I ⌘U");
    expect(keyLabel(keys, "linux")).toBe("Ctrl+B Ctrl+I Ctrl+U");
    expect(keyLabel("⌥H ⌥C", "linux")).toBe("⌥H ⌥C");
  });

  it("aria-keyshortcuts names the real modifier", () => {
    expect(ariaKeys(SHORTCUTS.lock, "mac")).toBe("Meta+L");
    expect(ariaKeys(SHORTCUTS.lock, "linux")).toBe("Control+L");
    expect(ariaKeys(SHORTCUTS.copyAndLog, "linux")).toBe("Control+Enter");
  });

  it("hints, tooltips and the Shortcuts popover show the Linux key on Linux", () => {
    setOs("linux");
    const everywhere = [
      { keys: "A", label: "Arsenal", priority: 1 },
      { keys: SHORTCUTS.search, label: "search", priority: 1 },
    ];
    render(
      <TooltipProvider>
        <HintUnit hint={{ keys: [SHORTCUTS.heading1, SHORTCUTS.paragraph], label: "heading", priority: 1 }} />
        <IconButton icon={Lock} label="Find" shortcut={SHORTCUTS.find} />
        <TitleBarIconButton icon={Lock} label="Lock" shortcut={SHORTCUTS.lock} />
        <TitleBarShortcuts everywhere={everywhere} />
      </TooltipProvider>,
    );
    expect(screen.getByText("Ctrl+Alt+1")).toBeInTheDocument();
    expect(screen.getByText("Ctrl+Alt+0")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lock" })).toHaveAttribute("aria-keyshortcuts", "Control+L");
    fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));
    const popover = screen.getByRole("region", { name: "Everywhere" });
    expect(popover).toHaveTextContent("Ctrl+K");
    expect(popover).not.toHaveTextContent("⌘");
  });

  it("and the macOS key on macOS, as drawn", () => {
    render(<HintUnit hint={{ keys: SHORTCUTS.redo, label: "redo", priority: 1 }} />);
    // Shift is drawn as an icon (KeyText); the text around it is the rest of the key.
    expect(screen.getByText("⌘Z")).toBeInTheDocument();
  });
});

describe("the Shortcuts popover (design §6.6)", () => {
  afterEach(() => act(() => usePageShortcutsStore.setState({ page: null, surfaces: [] })));

  const row = (keys: string, label: string): Hint => ({ keys, label, priority: 1 });
  const everywhere = ["1–6", "7", "A", "P", "M", "N", "L", "⌘W", "⌘K", "⌘N", "⌘L", "?"].map((k) => row(k, `do ${k}`));
  everywhere[6] = row("L", "log entry");

  const search = everywhere[8]!;

  function open(keys = everywhere, continueAt: Hint | undefined = search) {
    render(
      <TooltipProvider>
        <TitleBarShortcuts everywhere={keys} continueAt={continueAt} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));
    return document.querySelector<HTMLElement>(".shortcuts-popover")!;
  }

  it("lays the page's group with its surfaces' groups under it, then a surface's own column, then Everywhere", () => {
    act(() => {
      const store = usePageShortcutsStore.getState();
      store.set({ title: "This host", hints: [row("J", "next step"), row("L", "log entry")] });
      store.mount("Command blocks", [row("⌘C", "copy command")]);
      store.mount("Terminal", [row("⌃⇧`", "new terminal")], "own");
    });
    const panel = open();
    const columns = [...panel.children].map((c) => [...c.querySelectorAll("section")].map((s) => s.getAttribute("aria-label")));
    expect(columns).toEqual([["This host", "Command blocks"], ["Terminal"], []]);
    expect(panel.lastElementChild).toHaveAttribute("aria-label", "Everywhere");
    // ⌃⇧` is one cap.
    expect(within(screen.getByRole("region", { name: "Terminal" })).getAllByRole("listitem")[0]!.querySelectorAll("kbd")).toHaveLength(1);
  });

  const everywhereLists = () =>
    within(screen.getByRole("region", { name: "Everywhere" }))
      .getAllByRole("list")
      .map((l) => within(l).getAllByRole("listitem").map((li) => li.textContent));

  it("runs Everywhere on into a second list at ⌘K, and leaves out a row the page's group already lists", () => {
    act(() => usePageShortcutsStore.getState().set({ title: "This host", hints: [row("L", "log entry")] }));
    open();
    expect(everywhereLists()).toEqual([
      ["1–6do 1–6", "7do 7", "Ado A", "Pdo P", "Mdo M", "Ndo N", "⌘Wdo ⌘W"],
      ["⌘Kdo ⌘K", "⌘Ndo ⌘N", "⌘Ldo ⌘L", "?do ?"],
    ]);
  });

  it("lists L in Everywhere off the host page, and still breaks at ⌘K", () => {
    open();
    const lists = everywhereLists();
    expect(lists[0]).toContain("Llog entry");
    expect(lists[0]!.at(-1)).toBe("⌘Wdo ⌘W");
    expect(lists[1]![0]).toBe("⌘Kdo ⌘K");
  });

  it("keeps a short Everywhere in one list, and draws no empty columns", () => {
    const panel = open(everywhere.slice(0, 5), undefined);
    expect(within(screen.getByRole("region", { name: "Everywhere" })).getAllByRole("list")).toHaveLength(1);
    expect(panel.children).toHaveLength(1);
  });
});
