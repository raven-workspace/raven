import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FINE_STEPS_PX, ROOT, TOKEN_STEPS_PX, breaks, files, importsLibraryStore, placeholderRegexes } from "./conventionsRules";

const F = "src/features/x/X.tsx";
const U = "src/ui/X.tsx";

const FS = "src/features/x/X.scss";
const US = "src/ui/X.scss";

describe("feature-flex matcher", () => {
  it("flags a flex container, its direction or wrapping, growth and space-between in feature sheets", () => {
    for (const d of ["display: flex", "display: inline-flex", "flex-direction: column", "flex-wrap: wrap", "flex: 1", "flex-grow: 1", "justify-content: space-between"])
      expect(breaks("feature-flex", FS, `.a { ${d}; }`), d).toBe(true);
  });
  it("allows grid, flex-shrink, flex: none, and flex in src/ui", () => {
    expect(breaks("feature-flex", FS, ".a { display: grid; flex-shrink: 0; flex: none; justify-content: center; }")).toBe(false);
    expect(breaks("feature-flex", US, ".a { display: flex; }")).toBe(false);
  });
  it("ignores comments and markup files", () => {
    expect(breaks("feature-flex", FS, "// display: flex;\n.a { display: grid; }")).toBe(false);
    expect(breaks("feature-flex", "src/features/x/X.tsx", 'const BOX = "display: flex;";')).toBe(false);
  });
});

describe("hand-hint matcher", () => {
  it("flags two cap Kbds in one parent, however long the labels", () => {
    const long = "word ".repeat(80);
    expect(
      breaks("hand-hint", F, `<div><Kbd>a</Kbd> ${long} <Kbd>b</Kbd></div>`),
    ).toBe(true);
  });
  it("flags a cap Kbd rendered in .map", () => {
    expect(
      breaks("hand-hint", F, "<>{keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</>"),
    ).toBe(true);
  });
  it("exempts inline Kbds in separate controls", () => {
    const src = `<div><Button>Save <Kbd variant="inline">⌘↵</Kbd></Button><Button>Cancel <Kbd variant="inline">esc</Kbd></Button></div>`;
    expect(breaks("hand-hint", F, src)).toBe(false);
  });
  it("allows cap Kbds in different parents and a lone cap", () => {
    expect(
      breaks(
        "hand-hint",
        F,
        "<div><p><Kbd>a</Kbd></p><p><Kbd>b</Kbd></p></div>",
      ),
    ).toBe(false);
    expect(breaks("hand-hint", F, "<Kbd>a</Kbd>")).toBe(false);
  });
  it("does not trip on arrow functions in attributes or generics", () => {
    const src = `const [a] = useState<string>(""); <div><Kbd onClick={() => go()}>a</Kbd></div>`;
    expect(breaks("hand-hint", F, src)).toBe(false);
  });
  it("exempts HintLine itself", () => {
    expect(
      breaks(
        "hand-hint",
        "src/ui/HintLine.tsx",
        "<div><Kbd>a</Kbd><Kbd>b</Kbd></div>",
      ),
    ).toBe(false);
  });
});

describe("esc-close matcher", () => {
  it("catches text, expression children and props with =>", () => {
    expect(breaks("esc-close", U, "<Kbd>esc</Kbd>")).toBe(true);
    expect(breaks("esc-close", U, '<Kbd>{"esc"}</Kbd>')).toBe(true);
    expect(breaks("esc-close", U, "<Kbd>{'Esc'}</Kbd>")).toBe(true);
    expect(breaks("esc-close", U, "<Kbd onClick={() => x()}> ESC </Kbd>")).toBe(
      true,
    );
  });
  it("ignores other keys", () => {
    expect(breaks("esc-close", U, "<Kbd>⌘K</Kbd>")).toBe(false);
  });
  it("ignores an inline key: text in a row, not a cap", () => {
    expect(breaks("esc-close", U, '<Kbd variant="inline" aria-hidden="true">Esc</Kbd>')).toBe(false);
    expect(breaks("esc-close", U, '<Kbd variant="cap">Esc</Kbd>')).toBe(true);
  });
});

describe("tiny-type and joined-strings", () => {
  it("tiny-type: font sizes come only from the type roles", () => {
    expect(breaks("tiny-type", US, ".a { font-size: var(--text-meta); } .b { font-size: inherit; } .c { font-size: 1em; }")).toBe(false);
    for (const d of ["font-size: 11px", "font-size: 0.7rem", "font-size: var(--text-xs)", "font-size: calc(var(--text-meta) - 1px)", "font: 12px/1 sans-serif"])
      expect(breaks("tiny-type", US, `.a { ${d}; }`), d).toBe(true);
    expect(breaks("tiny-type", US, "// font-size: 11px;\n.a { color: var(--fg); }")).toBe(false);
  });
  it("joined-strings skips <p> prose", () => {
    expect(breaks("joined-strings", U, "<p>a — b</p>")).toBe(false);
    expect(breaks("joined-strings", U, "<span>a · b</span>")).toBe(true);
  });
  it("joined-strings catches a separator between two expressions, even inside <p>", () => {
    expect(breaks("joined-strings", U, "<p>{a} · {b}</p>")).toBe(true);
    expect(breaks("joined-strings", U, "<p>{a} — {b}</p>")).toBe(true);
    expect(breaks("joined-strings", U, "<p>{a} → {b}</p>")).toBe(true);
    expect(breaks("joined-strings", U, "<p>{a} and {b}</p>")).toBe(false);
  });
  it("joined-strings allows a native title of a name and its key, as the artboards draw it, and nothing wider", () => {
    expect(breaks("joined-strings", U, "<button title={`${g.label} · ⌥${i + 1}`} />")).toBe(false);
    expect(breaks("joined-strings", U, "<button title={`Notes · ⌘N`} />")).toBe(false);
    expect(breaks("joined-strings", U, "<button title={`${a} · ${b}`} />")).toBe(true);
    expect(breaks("joined-strings", U, "<button title={`${a} · ⌥1 · ${b}`} />")).toBe(true);
    expect(breaks("joined-strings", U, "<button aria-label={`${g.label} · ⌥1`} />")).toBe(true);
  });
  it("joined-strings catches escaped separators", () => {
    for (const j of ["\\u00B7", "\\u2014", "\\u2192", "&middot;", "&mdash;", "&rarr;"])
      expect(breaks("joined-strings", U, `const s = \`a ${j} b\`;`)).toBe(true);
  });
});

describe("unknown-color matcher", () => {
  const bad = (scss: string) => breaks("unknown-color", FS, scss);
  it("accepts tokens, color-mix of tokens and the special values", () => {
    expect(bad(".a { color: var(--fg-2); background-color: color-mix(in oklab, var(--accent) 10%, transparent); border-color: currentColor; }")).toBe(false);
    expect(bad(".a { box-shadow: inset 2px 0 0 var(--accent); outline-color: transparent; fill: inherit; }")).toBe(false);
  });
  it("flags raw colours anywhere: hex, colour functions and named colours", () => {
    for (const d of ["color: #fff", "background: rgb(1, 2, 3)", "border-color: hsl(0 0% 50%)", "outline-color: oklch(0.5 0.1 120)", "color: red", "border: 1px solid white", "--pane-bg: #123456", "box-shadow: 0 0 0 1px #fff"])
      expect(bad(`.a { ${d}; }`), d).toBe(true);
  });
  it("allows black only as a shadow's or a mask's darkness", () => {
    expect(bad(".a { box-shadow: 0 12px 32px rgba(0, 0, 0, 0.6); mask-image: linear-gradient(to right, #000 80%, transparent); }")).toBe(false);
    expect(bad(".a { background: #000; }")).toBe(true);
  });
  it("flags var() references nothing declares, but not library or locally set ones", () => {
    expect(bad(".a { color: var(--nope); }")).toBe(true);
    expect(bad(".a { max-height: var(--radix-select-content-available-height); width: var(--sidebar-width); }")).toBe(false);
  });
  it("skips url() and non-colour words", () => {
    expect(bad('.a { background-image: url("/red.png"); grid-template-areas: "tan"; }')).toBe(false);
  });
});

describe("off-scale-spacing matcher", () => {
  const bad = (scss: string, file = FS) => breaks("off-scale-spacing", file, scss);
  it("flags lengths off the scale and its fine steps", () => {
    for (const d of ["padding: 5px", "gap: 0.375rem", "margin-top: 11px", "padding-inline: var(--space-sm) 5px", "column-gap: 1.25rem", "margin: calc(var(--space-sm) + 2px)", "padding: 7px", "gap: 40px", "margin: -5px", "margin-top: -40px"])
      expect(bad(`.a { ${d}; }`), d).toBe(true);
  });
  it("accepts the space tokens and their negatives, 0, auto and 1px, with !important", () => {
    expect(bad(".a { padding: 0 var(--space-md); margin: auto; gap: var(--space-xs); margin-block: calc(var(--space-xs) * -1); margin-top: -1px; padding: var(--space-sm) !important; }")).toBe(false);
  });
  it("accepts each of the artboards' fine steps (2 3 6 10 14 18 20 28 48 56 64px) and its negative", () => {
    for (const n of [2, 3, 6, 10, 14, 18, 20, 28, 48, 56, 64])
      for (const v of [`${n}px`, `-${n}px`]) expect(bad(`.a { margin: ${v}; }`), v).toBe(false);
    expect(bad(".a { padding: 3px var(--space-xs); padding: 0 var(--space-xs) 0 10px; padding: 20px 28px; }")).toBe(false);
  });
  it("still wants a token for a value on the scale, and for its negative", () => {
    expect(bad(".a { padding: 4px; }")).toBe(true);
    expect(bad(".a { margin: -4px; }")).toBe(true);
    expect(bad(".a { margin: calc(var(--space-xs) * -1); }")).toBe(false);
  });
  it("does not judge non-spacing lengths", () => {
    expect(bad(".a { width: 28px; height: 1.75rem; inset: 2px; border-width: 3px; }")).toBe(false);
  });
  it("allows the title bar's 94px traffic-light inset, only in TitleBar", () => {
    expect(bad(".a { padding-left: 94px; }", "src/ui/TitleBar.scss")).toBe(false);
    expect(bad(".a { padding-left: 78px; }", "src/ui/TitleBar.scss")).toBe(true);
    expect(bad(".a { padding-left: 94px; }")).toBe(true);
  });
});

describe("off-scale-spacing in the runtime audit", () => {
  it("allows exactly the tokens' px values and the fine steps (RAV-267)", () => {
    const src = readFileSync(join(ROOT, "audit", "checks", "ux.ts"), "utf8");
    const m = /const SCALE_PX = \[([\d, ]+)\]/.exec(src);
    expect(m, "audit/checks/ux.ts declares SCALE_PX").not.toBeNull();
    const audit = m![1].split(",").map((n) => Number(n.trim()));
    expect(audit).toEqual([...TOKEN_STEPS_PX, ...FINE_STEPS_PX].sort((a, b) => a - b));
  });
});

describe("scan scope", () => {
  it("covers .ts, .tsx and .scss under features and ui, App.tsx, and engines", () => {
    expect(files).toContain("src/App.tsx");
    expect(files).toContain("src/ui/Button.scss");
    expect(files).toContain("src/features/credentials/TestGrid/TestGrid.scss");
    expect(files).toContain("src/features/palette/suggest.ts");
    expect(files).toContain("src/ui/controlStyles.ts");
    expect(files).toContain("src/engines/stuck/engagementStuck.ts");
    expect(files.filter((f) => f.startsWith("src/engines/") && !f.endsWith(".ts"))).toEqual([]);
  });
  it("style rules read only stylesheets, markup rules only markup", () => {
    expect(breaks("tiny-type", U, '<i style={{ fontSize: "11px" }} />')).toBe(false);
    expect(breaks("esc-close", US, ".a { content: '<Kbd>esc</Kbd>'; }")).toBe(false);
  });
  it("joined-strings sees UI strings in .ts files", () => {
    expect(breaks("joined-strings", "src/features/x/x.ts", "const s = { hint: `${dc.name} · DC` };")).toBe(true);
    expect(breaks("joined-strings", "src/ui/x.ts", 'export const T = "Close — Esc";')).toBe(true);
  });
});

describe("joined-strings in engines (narrow)", () => {
  const E = "src/engines/x/x.ts";
  it("flags a separator joined to an interpolation", () => {
    expect(breaks("joined-strings", E, "const t = `${host} — no foothold`;")).toBe(true);
    expect(breaks("joined-strings", E, "const t = `${a} · ${b}`;")).toBe(true);
    expect(breaks("joined-strings", E, "const t = `from → ${b}`;")).toBe(true);
  });
  it("leaves prose fields, comments and separators away from interpolations alone", () => {
    expect(breaks("joined-strings", E, 'const p = { text: "Note your tun0 IP → this is `{LHOST}` — always" };')).toBe(false);
    expect(breaks("joined-strings", E, "// `${a} — ${b}` was the old title\nconst a = 1;")).toBe(false);
    expect(breaks("joined-strings", E, "const w = `${n} hosts detected — primary target ports mapped.`;")).toBe(false);
  });
  it("flags a separator string concatenated with + or passed to .join() (RAV-23)", () => {
    expect(breaks("joined-strings", E, 'const t = a + " — " + b;')).toBe(true);
    expect(breaks("joined-strings", E, 'const t = " · " + x;')).toBe(true);
    expect(breaks("joined-strings", E, "const t = x + ' → ';")).toBe(true);
    expect(breaks("joined-strings", E, 'const t = parts.join(" · ");')).toBe(true);
    expect(breaks("joined-strings", E, 'const t = [a, b].join(" → ");')).toBe(true);
    expect(breaks("joined-strings", E, 'const t = a + " \\u2014 " + b;')).toBe(true);
    // Only a separator that is the argument itself: a computed one is the caller's to check.
    expect(breaks("joined-strings", E, 'const t = parts.join(sep(" — "));')).toBe(false);
  });
  it("leaves a prose string with a separator alone, and the same in a comment (RAV-23)", () => {
    expect(breaks("joined-strings", E, 'const p = "Run it — then check";')).toBe(false);
    expect(breaks("joined-strings", E, 'const p = { text: "Run it — then check", n: 1 + 2 };')).toBe(false);
    expect(breaks("joined-strings", E, '// a + " — " + b was the old title\nconst a = 1;')).toBe(false);
    expect(breaks("joined-strings", E, '/* parts.join(" · ") */ const a = 1;')).toBe(false);
    expect(breaks("joined-strings", E, 'const t = parts.join(", ");')).toBe(false);
    // A quote inside a template literal is not a string's start.
    expect(breaks("joined-strings", E, 'const t = `it\'s ${a}` + " done";')).toBe(false);
  });
  it("applies no markup rules to engines", () => {
    for (const r of ["tiny-type", "feature-flex", "hand-hint", "esc-close", "unknown-color", "off-scale-spacing"] as const)
      expect(breaks(r, E, 'const c = ".a { font-size: 9px; display: flex; color: #fff; padding: 6px; }"; <div><Kbd>a</Kbd><Kbd>esc</Kbd></div>'), r).toBe(false);
  });
});

describe("placeholder regexes (RAV-48)", () => {
  it("finds each shape the old copies used", () => {
    for (const line of [
      "const PLACEHOLDER = /\\{[A-Za-z][A-Za-z0-9_]*\\}/;",
      "const TOKEN_RE = /(?<![$%])\\{([A-Z][A-Z0-9_-]+)\\}|<([A-Z][A-Z0-9_]+)>/g;",
      "const fileTok = /(?<![$%])\\{(FILE|SCRIPT)\\}/.exec(t);",
      "if (/(?<![$%])\\{LPORT\\}/.test(t)) go();",
      'const p = ["\\\\{[A-Za-z0-9_]+\\\\}"];',
      "const w = /\\{(\\w+)\\}/g;",
      "const a = /<([A-Z_]+)>/g;",
    ]) expect(placeholderRegexes(line), line).toHaveLength(1);
  });

  it("leaves Windows paths, template strings and comments alone", () => {
    for (const line of [
      'const NOTE = "rundll32 C:\\\\path\\\\to\\\\{FILE_NAME},x";',
      "const s = `${host}:${port}`;",
      "// was /\\{[A-Z]+\\}/",
      "const css = /\\.a \\{[^}]*gap/;",
    ]) expect(placeholderRegexes(line), line).toEqual([]);
  });
});

describe("library store imports (RAV-49)", () => {
  const KIND = "src/engines/capture/kind.ts";
  it("finds every way an engine can import the store", () => {
    for (const line of [
      "import { useLibrary } from '../library/store';",
      'import type { LibrarySnapshot } from "../library/store";',
      'import { currentLibrary } from "@/engines/library/store";',
      "import { currentLibrary } from '../library/store.ts';",
      'export { useLibrary } from "../library/store";',
      'const s = await import("../library/store");',
      'import "../library/store";',
    ]) expect(importsLibraryStore(KIND, line), line).toBe(true);
    expect(importsLibraryStore("src/engines/library/categories.ts", 'import { useLibrary } from "./store";')).toBe(true);
  });

  it("leaves other modules, other stores and comments alone", () => {
    for (const line of [
      "import type { LibraryCommand } from '../library/types';",
      'import { create } from "zustand";',
      'import { useStore } from "../capture/store";',
      "// the library comes from '../library/store' in the caller",
    ]) expect(importsLibraryStore(KIND, line), line).toBe(false);
  });
});
