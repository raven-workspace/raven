//! The session renderer's palette (design spec §2.4), given to libghostty-vt as every screen's default (RAV-149).
//!
//! A redraw (`Screen::vt_snapshot`) sets all 256 colours with OSC 4, from libghostty-vt's palette. Its own default is
//! Ghostty's, which xterm.js would paint over Raven's theme; with this one as the default, the redraw sets the theme's
//! colours, and any colour a program set with OSC 4 in their place.

use libghostty_vt::color::{Palette, Rgb};

/// The 16 ANSI colours, in palette order, by their key in `TERMINAL_THEME`
/// (`src/features/terminal/terminalOptions.ts`). `tests/terminal.rs` fails if the two lists differ.
pub const ANSI: [(&str, &str); 16] = [
    ("black", "#000000"),
    ("red", "#f2685c"),
    ("green", "#7fd88f"),
    ("yellow", "#e0a030"),
    ("blue", "#6aa8ff"),
    ("magenta", "#d68cf0"),
    ("cyan", "#5fd4d4"),
    ("white", "#c4c4c4"),
    ("brightBlack", "#8a8a8a"),
    ("brightRed", "#ff8f80"),
    ("brightGreen", "#a6f0b0"),
    ("brightYellow", "#f2c26b"),
    ("brightBlue", "#9cc4ff"),
    ("brightMagenta", "#e8b4fa"),
    ("brightCyan", "#93e6e6"),
    ("brightWhite", "#ffffff"),
];

/// The levels of xterm.js's 6×6×6 colour cube, entries 16–231.
const CUBE: [u8; 6] = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];

/// Raven's 256-colour palette: `ANSI`, then entries 16–255 as xterm.js builds them (`DEFAULT_ANSI_COLORS`), so a
/// redraw sets every colour to what the pane would draw without it.
pub fn raven_palette() -> Palette {
    let mut colours = [Rgb::default(); 256];
    for (colour, (_, hex)) in colours.iter_mut().zip(ANSI) {
        *colour = rgb(hex);
    }
    for i in 0..216 {
        colours[16 + i] = Rgb { r: CUBE[i / 36], g: CUBE[i / 6 % 6], b: CUBE[i % 6] };
    }
    for i in 0..24 {
        let level = 8 + 10 * i as u8;
        colours[232 + i] = Rgb { r: level, g: level, b: level };
    }
    Palette(colours)
}

/// `#rrggbb` as a colour. Only `ANSI`'s literals reach it, and a test reads each one.
fn rgb(hex: &str) -> Rgb {
    let channel = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).unwrap_or(0);
    Rgb { r: channel(1), g: channel(3), b: channel(5) }
}
