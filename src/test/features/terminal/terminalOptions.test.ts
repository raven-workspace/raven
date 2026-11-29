import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TERMINAL_GLYPH_PX, TERMINAL_OPTIONS, TERMINAL_ROW_PX, TERMINAL_THEME, THEME_TOKENS } from "../../../features/terminal/terminalOptions";

const tokens = readFileSync(join(__dirname, "../../../styles/tokens.css"), "utf8");
/** A token's value from tokens.css, as six-digit lowercase hex. */
function token(name: string): string {
  const value = new RegExp(`${name}:\\s*(#[0-9a-fA-F]+);`).exec(tokens)?.[1];
  if (!value) throw new Error(`no ${name} in tokens.css`);
  const hex = value.slice(1).toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}`;
}

describe("terminal options (design spec §2.4)", () => {
  it("draws as the spec says", () => {
    expect(TERMINAL_OPTIONS).toMatchObject({
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 13,
      cursorStyle: "block",
      cursorBlink: false,
      minimumContrastRatio: 4.5,
      macOptionIsMeta: true,
      scrollback: 10000,
    });
  });

  it("draws 20px rows over JetBrains Mono's 17px glyph (RAV-124)", () => {
    expect(TERMINAL_ROW_PX).toBe(20);
    expect(TERMINAL_GLYPH_PX).toBe(17);
    // xterm.js's cell height is floor(device glyph height × lineHeight): whole rows at 1×, 2× and 3×, never a pixel short.
    for (const scale of [1, 2, 3]) {
      expect(Math.floor(TERMINAL_GLYPH_PX * scale * TERMINAL_OPTIONS.lineHeight) / scale, `at ${scale}×`).toBe(20);
    }
  });

  it("uses Raven's tokens where the palette names one", () => {
    for (const [key, name] of Object.entries(THEME_TOKENS)) {
      expect(TERMINAL_THEME[key as keyof typeof TERMINAL_THEME], `${key} is ${name}`).toBe(token(name!));
    }
  });

  it("keeps the terminal's green apart from the accent", () => {
    const accent = token("--accent");
    expect(TERMINAL_THEME.green).not.toBe(accent);
    expect(TERMINAL_THEME.brightGreen).not.toBe(accent);
  });

  it("has the spec's sixteen ANSI colours", () => {
    expect(TERMINAL_THEME).toMatchObject({
      red: "#f2685c", brightRed: "#ff8f80",
      green: "#7fd88f", brightGreen: "#a6f0b0",
      yellow: "#e0a030", brightYellow: "#f2c26b",
      blue: "#6aa8ff", brightBlue: "#9cc4ff",
      magenta: "#d68cf0", brightMagenta: "#e8b4fa",
      cyan: "#5fd4d4", brightCyan: "#93e6e6",
      white: "#c4c4c4", brightWhite: "#ffffff",
      black: "#000000", brightBlack: "#8a8a8a",
    });
  });
});
