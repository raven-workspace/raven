# The emulator corpus

Recorded tool output for the emulator check (RAV-72, [ADR 0003](../../../docs/adr/0003-rust-owns-terminal-state.md)). Two emulators parse every session's bytes: libghostty-vt in Rust, which everything Raven files is read from, and xterm.js in the webview, which only draws. [`../emulator_corpus.rs`](../emulator_corpus.rs) plays each recording through both and fails on any row that differs, scrollback included. It runs in `npm run test:rust` (`cargo test --features terminal`, through the script that builds Ghostty with Raven's patch), so on every CI target, and needs `npm install` first: xterm.js runs headless in Node ([`scripts/xterm-screen.ts`](../../../scripts/xterm-screen.ts)).

Each `.raw` file is the bytes a terminal was sent, exactly. [`corpus.json`](corpus.json) lists them with the size each plays at.

| Recording | What it exercises | Source |
| --- | --- | --- |
| `nmap.raw` | Plain output, OSC 133 marks, a line that soft-wraps | synthetic |
| `linpeas.raw` | Dense SGR colour, box drawing, tabs, colour carried across a wrap, scrolling into scrollback | synthetic |
| `msfconsole.raw` | Banner, tables wider than the screen, readline redraws (backspace, `CSI K`, cursor moves) | synthetic |
| `vim.raw` | Alternate screen, scroll region, 256-colour syntax, terminal queries, edits and a substitution | recorded |
| `htop.raw` | Alternate screen, absolute cursor moves, partial redraws over three ticks, a row cut at the edge | synthetic |

## Real data stays out

Recordings are synthetic or from lab boxes only, never from an engagement. Addresses are from 192.0.2.0/24 (TEST-NET-1) and hosts are made up.

- **Synthetic** recordings are written by [`synthetic.mjs`](synthetic.mjs): `node src-tauri/tests/emulator-corpus/synthetic.mjs` rewrites them, so change the script and commit both.
- **`vim.raw`** was recorded from vim 9.1 in an 80x24 PTY (Python's `pty`, `TERM=xterm-256color`, an empty `HOME`), started as `vim -u DEFAULTS -i NONE -N -c "syntax on" -c "set number" scan.py` on a made-up script, and stopped while vim was still open, so the final screen is vim's.

## Adding a recording

Record with `script`, Python's `pty`, or `asciinema rec --raw`, at a fixed size, on a lab box. Read the bytes before committing them: a prompt, a path or a hostname can carry a real name. Add the file to `corpus.json` with its size, and say what it exercises in the table above. Stop the recording while the tool is still on screen: the check compares the screen at the end.

## When the check fails

Evidence follows libghostty-vt, so a difference is a bug in what the pane shows, not in what Raven files. File it in Linear with the recording and the rows the test printed. Don't change a recording to hide a difference real tools produce. DEL (0x7F) and U+FEFF are an accepted difference (RAV-372, terminal spec §6): libghostty-vt keeps them, so captured text has them, and xterm.js drops them, so the check compares rows without those two characters and ignores nothing else. One known difference is Erase in Line with a wrap pending (RAV-146): `htop.raw` avoids it, and `rav_146_erase_in_line_with_a_wrap_pending_still_differs` fails once the two agree, so RAV-146 can close.
