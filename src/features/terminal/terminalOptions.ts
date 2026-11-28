import type { ITerminalOptions, ITheme } from "@xterm/xterm";

/**
 * The session renderer's palette (design spec §2.4). Where a colour is one of Raven's tokens the token is named;
 * xterm.js needs concrete colours, so they are written out here and `terminalOptions.test.ts` holds them to
 * `src/styles/tokens.css`.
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

/** The session renderer's options (design spec §2.4). */
export const TERMINAL_OPTIONS = {
  fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
  fontSize: 13,
  // The spec's value. xterm.js multiplies the glyph's height by it, not the font size, so rows come out 26px tall
  // rather than 20 (RAV-124 asks which was meant).
  lineHeight: 20 / 13,
  cursorStyle: "block",
  // Nothing loops (DESIGN.md Motion).
  cursorBlink: false,
  minimumContrastRatio: 4.5,
  macOptionIsMeta: true,
  scrollback: 10_000,
  theme: TERMINAL_THEME,
} as const satisfies ITerminalOptions;
