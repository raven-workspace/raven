//! The terminal core's first piece (RAV-69, docs/adr/0003): a PTY from `portable-pty` whose bytes
//! feed a headless libghostty-vt terminal, which Raven reads back as plain text and OSC 133 marks.
//!
//! Only built with the `terminal` Cargo feature. `session` runs one shell per session on top of it,
//! and `ipc` is the webview's only way in (RAV-71).
//!
//! A libghostty-vt `Terminal` is `!Send`: every call on one terminal must come from the thread
//! that made it. A session therefore owns its `Screen` on one thread and moves bytes to it.

use std::cell::RefCell;
use std::io::Read;
use std::rc::Rc;
use std::sync::Arc;

use libghostty_vt::Terminal;
use libghostty_vt::alloc::Allocator;
use libghostty_vt::effect::SemanticPromptKind;
use libghostty_vt::fmt::{Format, Formatter};
use libghostty_vt::grid_ref::TrackedGridRef;
use libghostty_vt::point::{Coordinate, Point, Space};
use libghostty_vt::screen::{CellSemanticContent, CellWide};
use libghostty_vt::selection::Selection;
use libghostty_vt::fmt::Extras;
use portable_pty::{Child, CommandBuilder, PtySize, native_pty_system};
use zeroize::Zeroizing;

pub mod capture;
pub mod ipc;
pub mod listener;
pub mod memory;
pub mod output_filter;
pub mod palette;
pub mod prompts;
pub mod pty;
pub mod session;
pub mod shell;
pub mod signed_marks;

/// Scrollback kept per terminal, in bytes of libghostty-vt's page memory (SR-5, RAV-83): what a lock keeps to replay
/// on unlock, and so what a lock leaves in memory. 2 MiB keeps 2,777 lines of long tool output at 80 columns, 1,585 at
/// 120 and 1,251 at 176, the widest pane at 1440px (`scrollback_cap_keeps_the_lines_the_spec_promises`).
/// libghostty-vt's own default is 10,000 bytes, about one page.
pub const SCROLLBACK_MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum TerminalError {
    #[error("libghostty-vt: {0:?}")]
    Vt(libghostty_vt::Error),
    #[error("pty: {0}")]
    Pty(String),
    #[error("no such session")]
    NoSession,
    #[error("a terminal needs at least one column and one row")]
    ZeroSize,
    #[error("the session has no screen")]
    NoScreen,
}

impl TerminalError {
    /// A failure from the PTY, a thread or the shell's process, kept as its message.
    pub fn pty(error: impl std::fmt::Display) -> Self {
        Self::Pty(error.to_string())
    }
}

impl From<libghostty_vt::Error> for TerminalError {
    fn from(error: libghostty_vt::Error) -> Self {
        Self::Vt(error)
    }
}

pub type TerminalResult<T> = Result<T, TerminalError>;

/// A terminal's size in cells, never zero either way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    cols: u16,
    rows: u16,
}

impl Size {
    pub fn new(cols: u16, rows: u16) -> TerminalResult<Size> {
        if cols == 0 || rows == 0 {
            return Err(TerminalError::ZeroSize);
        }
        Ok(Size { cols, rows })
    }

    pub fn cols(self) -> u16 {
        self.cols
    }

    pub fn rows(self) -> u16 {
        self.rows
    }

    /// The PTY's size: the same cells, and no pixel size (nothing Raven runs asks for one).
    pub fn pty(self) -> PtySize {
        PtySize { rows: self.rows, cols: self.cols, pixel_width: 0, pixel_height: 0 }
    }
}

/// One OSC 133 step, as the shell reported it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MarkKind {
    /// `133;A`: a prompt starts.
    PromptStart,
    /// `133;B`: the user can type.
    InputStart,
    /// `133;C`: the command runs; what follows is its output.
    OutputStart,
    /// `133;D`: the command finished.
    CommandEnd,
}

/// An OSC 133 mark with where the cursor was when it arrived.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mark {
    pub kind: MarkKind,
    /// Row in screen coordinates (scrollback included, 0 at the top of history), so it stays
    /// put as more output scrolls the screen.
    pub row: u32,
    /// The exit code a `133;D` carried, if any.
    pub exit_code: Option<i32>,
    /// The command line a `133;C` carried (`cmdline_url=`), decoded; empty if the shell sent none. Untrusted: target
    /// output can print this mark too. A command line Raven files comes from `signed_marks` (terminal spec §5.2).
    pub command: Vec<u8>,
}

/// A cursor position, in screen coordinates: `row` counts scrollback too, 0 at the top of history. `col` is one past
/// the last column (the terminal's width) while a wrap is pending: the last column is printed and the next character
/// goes on the next row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Cursor {
    pub row: u32,
    pub col: u16,
}

/// A place in the screen's text that moves with the text: a libghostty-vt tracked grid reference (RAV-127). Reflow on
/// a resize and scrollback trimming carry it along, where a noted `Cursor` would point at whatever text moved into its
/// row. Dropping it releases the reference.
pub struct Pin {
    cell: TrackedGridRef,
    /// The cursor's wrap was pending when it was taken: the place is just past `cell`, the last column it printed.
    after: bool,
}

/// The text read from a `Pin` up to a cursor position.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PinnedText {
    pub text: String,
    /// The pinned text was trimmed out of scrollback, or the screen reset, before it was read: `text` is only what's
    /// left, from the top of scrollback, not all of it.
    pub cut_short: bool,
}

/// A row of the screen split by OSC 133 semantic content.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SemanticRow {
    pub prompt: String,
    pub input: String,
    pub output: String,
}

/// A headless terminal: the state every Log entry and evidence text is read from. What libghostty-vt allocates for it
/// through an allocator comes from its own `LockedAllocator`, locked against swapping and zeroised on free (`memory`);
/// dropping the screen frees all of it.
pub struct Screen {
    // Fields drop in this order: the terminal (with the callback holding `marks`) before the allocator it was made
    // with. Every formatter and its output is dropped inside the method that made it.
    terminal: Terminal<'static, 'static>,
    marks: Rc<RefCell<Vec<Mark>>>,
    alloc: memory::LockedAllocator,
}

impl Screen {
    pub fn new(cols: u16, rows: u16) -> TerminalResult<Self> {
        Self::with_scrollback(cols, rows, SCROLLBACK_MAX_BYTES)
    }

    /// A screen that keeps `max_bytes` of scrollback instead of `SCROLLBACK_MAX_BYTES`: tests trim it without
    /// printing 10 MiB first.
    pub fn with_scrollback(cols: u16, rows: u16, max_bytes: usize) -> TerminalResult<Self> {
        let alloc = memory::LockedAllocator::new();
        // SAFETY: the terminal is dropped before the allocator (`Screen`'s field order), and a failure here drops it
        // first too.
        let mut terminal = Terminal::new_in(unsafe { alloc.ghostty() }, cols, rows)?;
        terminal.set_scrollback_max_bytes(Some(max_bytes))?;
        // Raven's theme, not Ghostty's, so a redraw's OSC 4 sets the colours the pane draws (RAV-149).
        terminal.set_default_color_palette(Some(palette::raven_palette()))?;
        let marks = Rc::new(RefCell::new(Vec::new()));
        let sink = Rc::clone(&marks);
        terminal.on_semantic_prompt(move |term, event| {
            // Runs inside vt_write, where a panic aborts the process: no unwraps here.
            let kind = match event.kind() {
                Ok(SemanticPromptKind::PromptStart) => MarkKind::PromptStart,
                Ok(SemanticPromptKind::InputStart) => MarkKind::InputStart,
                Ok(SemanticPromptKind::OutputStart) => MarkKind::OutputStart,
                Ok(SemanticPromptKind::CommandEnd) => MarkKind::CommandEnd,
                _ => return,
            };
            let history = term.scrollback_rows().unwrap_or(0);
            let cursor = usize::from(term.cursor_y().unwrap_or(0));
            sink.borrow_mut().push(Mark {
                kind,
                row: u32::try_from(history + cursor).unwrap_or(u32::MAX),
                exit_code: event.exit_code(),
                command: event.command().to_vec(),
            });
        })?;
        Ok(Self { terminal, marks, alloc })
    }

    /// This screen's allocator, for a formatter and its output.
    fn allocator(&self) -> &'static Allocator<'static> {
        // SAFETY: nothing made with it outlives the screen: formatters and their output are dropped inside the method
        // that made them, and the terminal before the allocator.
        unsafe { self.alloc.ghostty() }
    }

    /// A formatter over this screen, allocating from its allocator.
    fn formatter(&self) -> TerminalResult<Formatter<'_, 'static, 'static>> {
        Ok(Formatter::new_in(self.allocator(), &self.terminal)?)
    }

    /// What this screen's allocator holds now, readable after the screen is gone.
    pub fn memory(&self) -> Arc<memory::MemoryUse> {
        self.alloc.usage()
    }

    /// Feed bytes from the PTY.
    pub fn feed(&mut self, bytes: &[u8]) {
        self.terminal.vt_write(bytes);
    }

    /// Every OSC 133 mark so far, oldest first.
    pub fn marks(&self) -> Vec<Mark> {
        self.marks.borrow().clone()
    }

    /// The OSC 133 marks since the last call, oldest first, removed from the screen.
    pub fn take_marks(&mut self) -> Vec<Mark> {
        std::mem::take(&mut *self.marks.borrow_mut())
    }

    /// The screen's size in cells.
    pub fn size(&self) -> TerminalResult<Size> {
        Size::new(self.terminal.cols()?, self.terminal.rows()?)
    }

    /// Change the screen's size, as the PTY's was changed.
    pub fn resize(&mut self, cols: u16, rows: u16) -> TerminalResult<()> {
        // The cell size only matters for pixel reports and images, which Raven doesn't answer.
        Ok(self.terminal.resize(cols, rows, 8, 16)?)
    }

    /// The whole terminal as VT bytes that redraw it from a reset: the palette (Raven's theme, with any colour a
    /// program set), scrollback, screen, styles, modes and the cursor. What a renderer that reattaches is sent first
    /// (docs/adr/0003). Zeroised when dropped, as it holds the whole scrollback; what is made from it (the filtered
    /// redraw sent to the webview) isn't.
    pub fn vt_snapshot(&self) -> TerminalResult<Zeroizing<Vec<u8>>> {
        let mut formatter = self.formatter()?;
        formatter.set_format(Format::Vt)?.set_unwrap(false)?.set_trim(false)?.set_extras(Extras::ALL)?;
        let bytes = formatter.format_alloc(Some(self.allocator()))?;
        // RIS first, so the renderer starts from nothing. Sized up front, so it is never grown into an unzeroised copy.
        let mut out = Zeroizing::new(Vec::with_capacity(2 + bytes.len()));
        out.extend_from_slice(b"\x1bc");
        out.extend_from_slice(&bytes);
        Ok(out)
    }

    /// Where the cursor is now, in screen coordinates.
    pub fn cursor(&self) -> TerminalResult<Cursor> {
        let history = self.terminal.scrollback_rows()?;
        let y = usize::from(self.terminal.cursor_y()?);
        let x = self.terminal.cursor_x()?;
        // A cursor whose wrap is pending sits on the last column it already printed.
        let col = if self.terminal.is_cursor_pending_wrap()? { x + 1 } else { x };
        Ok(Cursor { row: u32::try_from(history + y).unwrap_or(u32::MAX), col })
    }

    /// The plain text from `start` up to, not including, `end`: what was printed between two cursor positions.
    /// Empty if `end` isn't after `start`. Trailing spaces are trimmed and soft-wrapped lines joined, as in
    /// `plain_text`.
    pub fn text_between(&self, start: Cursor, end: Cursor) -> TerminalResult<String> {
        if end <= start {
            return Ok(String::new());
        }
        let cols = self.terminal.cols()?;
        // A start past the last column, from a pending wrap, is where the next row begins.
        let start = if start.col >= cols { Cursor { row: start.row + 1, col: 0 } } else { start };
        // Selections are inclusive: the last cell is the one before `end`, at the end of the row above when `end`
        // starts a row.
        let last = match end.col {
            0 => Cursor { row: end.row - 1, col: cols.saturating_sub(1) },
            col => Cursor { row: end.row, col: col.min(cols) - 1 },
        };
        if last < start {
            return Ok(String::new());
        }
        let at = |c: Cursor| self.terminal.grid_ref(Point::Screen(Coordinate { x: c.col, y: c.row }));
        let selection = Selection::new(&self.terminal, at(start)?, at(last)?, false);
        let mut formatter = self.formatter()?;
        formatter
            .set_format(Format::Plain)?
            .set_trim(true)?
            .set_unwrap(true)?
            .set_selection(Some(selection))?;
        let bytes = formatter.format_alloc(Some(self.allocator()))?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    /// Pin the place at cursor position `at`, so it can be read from after the screen changes shape.
    pub fn pin(&self, at: Cursor) -> TerminalResult<Pin> {
        let cols = self.terminal.cols()?;
        // A grid reference points at a cell, and a pending wrap puts the cursor past the last one: pin the cell it
        // printed last instead.
        let after = at.col >= cols;
        let x = if after { cols.saturating_sub(1) } else { at.col };
        let cell = self.terminal.track_grid_ref(Point::Screen(Coordinate { x, y: at.row }))?;
        Ok(Pin { cell, after })
    }

    /// The plain text from `start` up to, not including, `end`, as `text_between` reads it. If the pinned text is
    /// gone, trimmed out of scrollback or reset away, it reads what's left from the top of scrollback and says so.
    pub fn text_from(&self, start: &Pin, end: Cursor) -> TerminalResult<PinnedText> {
        let (start, cut_short) = match start.cell.point(Space::Screen)? {
            Some(Coordinate { x, y }) => (Cursor { row: y, col: x + u16::from(start.after) }, false),
            None => (Cursor { row: 0, col: 0 }, true),
        };
        Ok(PinnedText { text: self.text_between(start, end)?, cut_short })
    }

    /// Screen row `pin`'s place is on now; `None` once it was trimmed out of scrollback or reset away.
    pub fn row_of(&self, pin: &Pin) -> TerminalResult<Option<u32>> {
        Ok(pin.cell.point(Space::Screen)?.map(|at| at.y))
    }

    /// Whether a full-screen program has the alternate screen up: its rows are not the shell's output.
    pub fn is_alternate(&self) -> TerminalResult<bool> {
        Ok(self.terminal.active_screen()? == libghostty_vt::screen::Screen::Alternate)
    }

    /// Whether screen row `row` is soft-wrapped onto the next.
    pub fn is_wrapped(&self, row: u32) -> TerminalResult<bool> {
        Ok(self.terminal.grid_ref(Point::Screen(Coordinate { x: 0, y: row }))?.row()?.is_wrapped()?)
    }

    /// The logical lines on screen rows `from` up to, not including, `to`, soft-wrapped rows joined, each with the row
    /// it starts on: what a caught shell's prompts are looked for in (`prompts`). `from` must start a line; the last
    /// line is only its head when it wraps past `to`.
    pub fn lines(&self, from: u32, to: u32) -> TerminalResult<Vec<prompts::Line>> {
        if to <= from {
            return Ok(Vec::new());
        }
        let text = self.text_between(Cursor { row: from, col: 0 }, Cursor { row: to, col: 0 })?;
        let mut starts = vec![from];
        for row in from..to - 1 {
            if !self.is_wrapped(row)? {
                starts.push(row + 1);
            }
        }
        // Blank lines at the end may be trimmed from the text: those rows have no line.
        Ok(text.split('\n').zip(starts).map(|(text, row)| prompts::Line { row, text: text.to_owned() }).collect())
    }

    /// Rows in scrollback, above the active screen.
    pub fn scrollback_rows(&self) -> TerminalResult<usize> {
        Ok(self.terminal.scrollback_rows()?)
    }

    /// The whole screen, scrollback included, as plain text: no ANSI, trailing spaces trimmed,
    /// soft-wrapped lines joined. Zeroised when dropped, as it holds the whole scrollback.
    pub fn plain_text(&self) -> TerminalResult<Zeroizing<String>> {
        let mut formatter = self.formatter()?;
        formatter.set_format(Format::Plain)?.set_trim(true)?.set_unwrap(true)?;
        let bytes = formatter.format_alloc(Some(self.allocator()))?;
        // `from_utf8_lossy` borrows valid UTF-8, so the only copy made is the one zeroised.
        Ok(Zeroizing::new(String::from_utf8_lossy(&bytes).into_owned()))
    }

    /// The plain-text output of the command whose output contains screen row `row`: everything
    /// from its `133;C` to its `133;D`, as libghostty-vt's own output selection finds it.
    pub fn command_output(&self, row: u32) -> TerminalResult<Option<String>> {
        let cell = self.terminal.grid_ref(Point::Screen(Coordinate { x: 0, y: row }))?;
        let Some(selection) = self.terminal.select_output(cell)? else {
            return Ok(None);
        };
        let mut formatter = self.formatter()?;
        formatter
            .set_format(Format::Plain)?
            .set_trim(true)?
            .set_unwrap(true)?
            .set_selection(Some(selection))?;
        let bytes = formatter.format_alloc(Some(self.allocator()))?;
        Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
    }

    /// The active screen, the rows the cursor can reach, one string per row, top first. What the emulator check
    /// (RAV-72) holds xterm.js's screen to: each cell's text in turn, a blank cell as a space and a wide character's
    /// spacer as nothing, with trailing spaces trimmed and a soft wrap kept as a row break. It reads cells, not
    /// `Format::Plain`, so both emulators are read the same way (`src/engines/terminal/screenRows.ts`).
    pub fn active_rows(&self) -> TerminalResult<Vec<String>> {
        (0..u32::from(self.terminal.rows()?)).map(|y| self.row_cells(|x| Point::Active(Coordinate { x, y }))).collect()
    }

    /// Every row, scrollback first and then the active screen, read as `active_rows` reads them.
    pub fn all_rows(&self) -> TerminalResult<Vec<String>> {
        let total = u32::try_from(self.terminal.total_rows()?).unwrap_or(u32::MAX);
        (0..total).map(|y| self.row_cells(|x| Point::Screen(Coordinate { x, y }))).collect()
    }

    fn row_cells(&self, at: impl Fn(u16) -> Point) -> TerminalResult<String> {
        let mut text = String::new();
        let mut graphemes = ['\0'; 16];
        for x in 0..self.terminal.cols()? {
            let cell = self.terminal.grid_ref(at(x))?;
            if matches!(cell.cell()?.wide()?, CellWide::SpacerTail | CellWide::SpacerHead) {
                continue;
            }
            match cell.graphemes(&mut graphemes)? {
                0 => text.push(' '),
                len => text.extend(&graphemes[..len]),
            }
        }
        text.truncate(text.trim_end_matches(' ').len());
        Ok(text)
    }

    /// Screen row `row`, split into the text each OSC 133 mark tagged as prompt, input or output.
    pub fn semantic_row(&self, row: u32) -> TerminalResult<SemanticRow> {
        let mut split = SemanticRow::default();
        let mut graphemes = ['\0'; 16];
        for x in 0..self.terminal.cols()? {
            let cell = self.terminal.grid_ref(Point::Screen(Coordinate { x, y: row }))?;
            let len = cell.graphemes(&mut graphemes)?;
            let text = if len == 0 { &[' '][..] } else { &graphemes[..len] };
            let target = match cell.cell()?.semantic_content()? {
                CellSemanticContent::Prompt => &mut split.prompt,
                CellSemanticContent::Input => &mut split.input,
                CellSemanticContent::Output => &mut split.output,
            };
            target.extend(text);
        }
        for part in [&mut split.prompt, &mut split.input, &mut split.output] {
            part.truncate(part.trim_end().len());
        }
        Ok(split)
    }
}

/// The user's login shell: `$SHELL -l`, or `/bin/sh -l` when `$SHELL` is unset. The shell
/// always comes from Rust, never from the webview (docs/specs/terminal.md §5).
pub fn login_shell() -> CommandBuilder {
    let shell = std::env::var_os("SHELL")
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| "/bin/sh".into());
    let mut command = CommandBuilder::new(shell);
    command.arg("-l");
    command
}

/// Run `command` in a new PTY of `cols` × `rows` and feed everything it prints into a fresh
/// `Screen` until it exits. Returns the screen and the exit status.
pub fn run_to_exit(
    command: CommandBuilder,
    cols: u16,
    rows: u16,
) -> TerminalResult<(Screen, portable_pty::ExitStatus)> {
    let pty = native_pty_system().openpty(Size::new(cols, rows)?.pty()).map_err(TerminalError::pty)?;
    let mut child: Box<dyn Child + Send + Sync> = pty
        .slave
        .spawn_command(command)
        .map_err(TerminalError::pty)?;
    // Close our copy of the slave, so the reader sees end of file once the child exits.
    drop(pty.slave);
    let mut reader = pty
        .master
        .try_clone_reader()
        .map_err(TerminalError::pty)?;

    let mut screen = Screen::new(cols, rows)?;
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => screen.feed(&buf[..n]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            // Linux reports EIO, not end of file, once the child side closes.
            Err(_) => break,
        }
    }
    let status = child.wait().map_err(TerminalError::pty)?;
    Ok((screen, status))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropping_a_screen_frees_everything_it_allocated_zeroised() {
        let mut screen = Screen::new(80, 24).unwrap();
        let memory = screen.memory();
        memory::tests::watch_frees(b"hunter2-secret");
        for i in 0..2000 {
            screen.feed(format!("line {i} password=hunter2-secret\r\n").as_bytes());
        }
        // A redraw formats the whole scrollback, through the screen's allocator.
        assert!(String::from_utf8_lossy(&screen.vt_snapshot().unwrap()).contains("hunter2-secret"));
        assert!(screen.plain_text().unwrap().contains("line 1999 password=hunter2-secret"));
        assert!(memory.blocks() > 0);
        drop(screen);
        let seen = memory::tests::stop_watching();
        assert_eq!((memory.bytes(), memory.blocks()), (0, 0), "something the screen allocated outlived it");
        assert!(seen.held_marker > 0, "the secret's copies went through the allocator");
        assert_eq!(seen.not_zeroed, 0, "a block was freed without being zeroised");
    }
}
