import type { ITerminalOptions, ITheme } from "@xterm/xterm";

/**
 * The session renderer's palette (design spec §2.4). Where a colour is one of Raven's tokens the token is named;
 * xterm.js needs concrete colours, so they are written out here and `terminalOptions.test.ts` holds them to
 * `src/styles/tokens.css`. Rust gives the 16 ANSI colours to libghostty-vt as its default palette, so a redraw sets
 * them (`src-tauri/src/terminal/palette.rs`, RAV-149); a Rust test fails if the two lists differ.
 *
 * Red is allowed here and nowhere else in Raven: tool output uses it to mean something (linPEAS's red-on-yellow is
 * what Raven's interpreter files). Green is kept apart from the accent, so tool output never reads as something Raven
 * confirmed.
 */
export const TERMINAL_THEME = {
  background: "#000000", // --bg
  foreground: "#e8e8e8", // --fg-2
  cursor: "#c6ff00", // --accent
  cursorAccent: "#000000", // --bg: the character under the block cursor
  selectionBackground: "#3a3a3a", // --line-strong
  black: "#000000", // --bg
  brightBlack: "#8a8a8a", // --faint
  red: "#f2685c",
  brightRed: "#ff8f80",
  green: "#7fd88f",
  brightGreen: "#a6f0b0",
  yellow: "#e0a030", // --warn
  brightYellow: "#f2c26b",
  blue: "#6aa8ff",
  brightBlue: "#9cc4ff",
  magenta: "#d68cf0",
  brightMagenta: "#e8b4fa",
  cyan: "#5fd4d4",
  brightCyan: "#93e6e6",
  white: "#c4c4c4", // --muted-2
  brightWhite: "#ffffff", // --fg
} as const satisfies ITheme;

/** The theme keys that are Raven tokens, and which token each one is. */
export const THEME_TOKENS: Partial<Record<keyof typeof TERMINAL_THEME, string>> = {
  background: "--bg",
  foreground: "--fg-2",
  cursor: "--accent",
  cursorAccent: "--bg",
  selectionBackground: "--line-strong",
  black: "--bg",
  brightBlack: "--faint",
  yellow: "--warn",
  white: "--muted-2",
  brightWhite: "--fg",
};

/** A terminal row's height in CSS pixels (design spec §2.4: 20px rows at 13px type). */
export const TERMINAL_ROW_PX = 20;
/**
 * Ioskeley Mono Term's glyph height at 13px, as xterm.js measures it (the canvas font box: 13 above the baseline, 3
 * below). The font is bundled (`src/assets/fonts`), so this does not vary by machine; Chromium and WebKit (the app's
 * WKWebView) both measure 16. A font or engine change
 * that moves it is caught by the audit's row-height checks, which run in both.
 */
export const TERMINAL_GLYPH_PX = 16;

/** The session renderer's options (design spec §2.4). */
export const TERMINAL_OPTIONS = {
  fontFamily: '"Ioskeley Mono Term", ui-monospace, monospace',
  fontSize: 13,
  // xterm.js multiplies the glyph's height by this, not the font size, so 20px rows over a 16px glyph is 20/16
  // (RAV-124).
  lineHeight: TERMINAL_ROW_PX / TERMINAL_GLYPH_PX,
  cursorStyle: "block",
  // Nothing loops (DESIGN.md Motion).
  cursorBlink: false,
  minimumContrastRatio: 4.5,
  macOptionIsMeta: true,
  scrollback: 10_000,
  theme: TERMINAL_THEME,
} as const satisfies ITerminalOptions;
