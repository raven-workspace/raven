# Raven: built-in terminal and the IDE relayout (v1)

> **In progress** (written 2026-11-26). This spec records the decisions and reasoning for v1 of the terminal and the layout built around it. It is frozen once v1 ships. For how Raven works now, read `PRODUCT.md`, `DESIGN.md` and the code; where this spec and the app differ, the app wins.

Date: 2026-11-26.
Linear: the Terminal Emulator project (RAV-69 to RAV-90), with its foundations in Raven Workspace CE (RAV-65 to RAV-68).
Source documents: the Notion page "Raven Terminal: Feature Spec" (requirements FR-1 to FR-18, SR-1 to SR-7) and the design spec "Raven Workspace IDE layout", whose hand-off is in [`docs/design/workspace-ide/`](../design/workspace-ide/README.md) (Specs 1–3, the mockups and `rendered/`). This file carries the decisions and reasoning, so an agent can work without Notion; the feature spec and the hand-off hold the full tables of sizes, colours and states. Requirement ids (FR-n, SR-n) and section numbers (design §n) below refer to them; the hand-off README maps each design § to its spec file and heading.
Design: for UI work, read the design spec section first, then the matching `.dc.html` mockup for structure (`First-version.dc.html` is the Host View, `Capture-tab.dc.html` the Log entry tab). Build with the repo's own `src/ui` components and tokens, never by copying the mockup's markup. For a PR's Evidence, screenshot the `rendered/` mockup beside `audit:visual` at 1440px. Both mockups are 1440×900 and only squeeze at 1100px, so compare screenshots at 1440px only and take the narrow-window rules (section 8 below, design §1.7) from the spec text.

## 1. Intent

Today a tester runs commands in a separate terminal, copies the output into Raven, then rewrites it into a report. Each hop loses context (which host, when, which command) and costs time. Competitors start at the report; Raven starts at the shell.

v1 puts the shell inside Raven, scoped to the engagement, and turns every finished command into a Log entry on the host it touched. Raven's layout becomes IDE-shaped to make room for it: a chrome bar, a rail, an Explorer, editor tabs, a terminal panel under the editor and a status bar.

**The bar for v1: nobody should miss their external terminal.** If Raven's terminal does less than the one it replaces (history, completions, their own `.zshrc`), people won't bother with it, and Capture never gets the chance to help.

## 2. Goals, non-goals

**Goals**
- Shells run inside Raven, belonging to the engagement in view (FR-1, FR-2).
- Every finished command and its output becomes a Log entry automatically, on the right host, with no copy and paste (FR-11).
- Raven's "local and encrypted" promise holds for everything Raven itself writes (SR-6, §6).
- Raven runs on Kali Linux and on macOS (§3).

**Non-goals**
- Writing a terminal emulator or VT parser.
- A built-in multiplexer: tmux runs inside the terminal.
- v2 and later: Send to evidence, screen-state capture, pane screenshots, proof capture, IP and host links, listener counts (FR-5, FR-6, FR-10, FR-12, FR-13, FR-17); Arsenal suggestions, file-watch parsing, pop-out windows (FR-7, FR-8, FR-16); Windows and ConPTY (FR-9).

## 3. Platforms

**v1 targets Linux first.** The owner can't test the terminal live until Raven runs on Kali, where the tools are. Raven ships as a `.deb` for amd64 (PCs, lab boxes) and arm64 (Kali in a VM on Apple Silicon). macOS stays at parity.

- **Window chrome.** macOS keeps `titleBarStyle: Overlay`, with its native controls in the chrome bar. Linux keeps the desktop's own title bar above the chrome bar, and the chrome bar drops its 312px controls track. Custom-drawn window controls break under tiling window managers and Xfce themes, and are effort that doesn't help a tester.
- **Keys.** Every shortcut is defined once with a key per OS, and tooltips and the Shortcuts popover read from that definition. On Linux, Ctrl belongs to the shell and Ctrl+Shift+C/V is copy and paste in every terminal, so ⌘ can't simply become Ctrl:

| Where | macOS | Linux |
|---|---|---|
| Outside a terminal pane | ⌘ chords | Ctrl replaces ⌘ |
| Inside a terminal pane | ⌘ chords reach Raven; everything else goes to the shell | Plain Ctrl goes to the shell; Raven's chords are Ctrl+Shift; Ctrl+Shift+C/V copy and paste |
| Chords that already have Shift (⌘⇧C, ⌘⇧S, ⌘⇧W, ⌘⇧L) | as drawn | Ctrl+Alt+key, everywhere |
| ^\`, ^⇧\`, ^⇧M | as drawn | the same |

This matches VS Code and GNOME Terminal on Linux, so it feels normal on Kali.

## 4. How the work reaches the app

Branches go feature → `develop` → `main`, always; nothing is committed on `main`, hotfixes included. The owner and a second developer both run Raven from source with `npm run tauri dev`, and use it for real lab work while the overhaul is in progress. A half-built layout must never be what that command shows.

- **A startup switch, not a long-lived branch.** Overhaul PRs land on `develop` in small pieces. The new workspace shell renders only when started with `npm run tauri:overhaul`, which also turns on the `terminal` Cargo feature. Plain `npm run tauri dev` shows today's app. A long-lived integration branch was rejected: the relayout touches every page, so every fix to the old layout would conflict, and the final merge would be enormous. A release freeze was rejected because hotfixes have to pass through `develop`.
- **The `terminal` Cargo feature** keeps Zig and libghostty-vt out of a plain `tauri dev`, so a developer fixing a bug needs no extra toolchain.
- **Separate vaults.** Every debug run used to share one data folder (`raven-dev`), and older code refuses a vault that newer code has migrated. `tauri:overhaul` uses its own data folder (`raven-overhaul`), so a draft migration never touches the owner's lab vault.
- **The migration rule** (in CONTRIBUTING). A migration counts as released once it merges to `develop` and is never edited afterwards; a mistake gets a new migration. Until the old shell is removed, overhaul migrations only add tables or nullable columns. With this rule, plain `tauri dev` on `develop` is safe for real data for the whole overhaul.
- **Two shells for a while.** Shared pages (the host page, for one) must look right in both until the cutover issue (RAV-90) removes the old shell and the switch.

## 5. Terminal architecture

Recorded in ADR 0003. **Rust owns each terminal; xterm.js only draws it.**

- **PTY:** `portable-pty` 0.9.
- **State:** libghostty-vt, the MIT C library from Ghostty with a stable C ABI since 1.0. It is used through `libghostty-vt-sys` (the libghostty-rs repo), pinned to a git commit that supports vt-1.0.2, because the crates.io release (0.2.2) predates 1.0. Building it needs Zig 0.17, pinned and cached per target in CI. libghostty-vt holds the screen, scrollback and OSC 133 marks, and everything Raven files is read from it as plain text.
- **Renderer:** xterm.js with the `webgl`, `fit`, `search`, `serialize` and `web-links` addons, fed the filtered byte stream over a binary Tauri Channel batched every 5–16 ms. Options and the ANSI palette are in design §2.4. Red is allowed inside the terminal only, and green is kept distinct from Raven's accent, so tool output never reads as something Raven confirmed.
- **IPC:** `spawn(engagement_id)`, `write(session_id, bytes)`, `resize(session_id, cols, rows)` and `close(session_id)`, and nothing else. A debug build also has `terminal_screen_rows(session_id)`, which reads libghostty-vt's screen for the emulator check's developer setting (RAV-72); a release build doesn't register it. The shell comes from Rust (the user's login `$SHELL`), never from the frontend.
- **Two emulators can disagree.** Evidence follows libghostty-vt. CI plays recorded tool output (nmap, linPEAS, msfconsole menus, vim, htop) through both and fails on any difference (RAV-72, `src-tauri/tests/emulator-corpus/`). A hidden developer setting compares the two at runtime too (`src/engines/terminal/emulatorCompare.ts`).

### 5.1 Sessions

A **session** is one shell and its terminal state, owned by Rust and belonging to one engagement. Switching pages, tabs or engagements, hiding the panel or locking the vault never ends one; only closing it does. A webview reload reattaches to state Rust already holds.

- **Pinned host.** A session is pinned to the host that was Target when it opened, or to the engagement alone. The pin sets `$RHOST` and the tab label, and nothing else (Capture doesn't use it; see §7). Changing Target later doesn't retarget open sessions, so the shell's own `$RHOST` never goes stale.
- **Environment.** Shells start in the **engagement folder** with `RHOST`, `LHOST` and `RAVEN_ENGAGEMENT` set (FR-3).
- **Panes.** The split pane always shows a different session from the main pane, never a second view of the same one.

### 5.2 Shell integration

Raven injects OSC 133 itself, without editing dotfiles. zsh gets a Raven-owned `ZDOTDIR` that sources the user's real `.zshrc` and then adds the hooks; bash gets `--rcfile` doing the same. The user's prompt, plugins, autosuggestions and syntax highlighting all still load. This is how VS Code and Ghostty do it. PowerShell waits for the Windows phase.

Target output travels on the same stream, so it can print OSC 133 marks too. Each session gets a random secret when it spawns, handed to the integration through the environment and unset before any user file runs; the integration adds it to every mark it prints (`133;A`, `133;B`, `133;C` and `133;D`), and Rust reads command lines, where a prompt or a command's output starts and ends, and exit codes only from **signed marks**, the ones that carry it (RAV-107, RAV-123). A forged `133;D;0` can't end a command early or log a failure as a success, and a forged `133;A` can't start a fake prompt. Forged marks still reach libghostty-vt, but never the history or Capture. The prompt marks put the secret in `PS1`, so the integration unexports `PS1` if a user file exported it.

### 5.3 History

Sessions never write a history file, so typed credentials never reach `~/.zsh_history` (SR-4). Turning history off alone would break ↑ across sessions and leave Kali's zsh autosuggestions empty, which fails the §1 bar. Instead:

- Every command line typed in a Raven session (never its output) is stored encrypted, per engagement, in the vault, whether Capture is on or off.
- A new session's history is preloaded through an inherited pipe (zsh `fc -R /dev/fd/N`, bash `history -r`), so it exists only in the shell's memory. First come this engagement's commands, then the user's own `~/.zsh_history` / `~/.bash_history`, read-only.
- Two sessions open at once don't share history live. A command typed in one appears in sessions opened after it.

This loosens FR-11's "the Log is the only record of terminal work": command lines now have a second, encrypted record. Output still has only the Log.

## 6. Security

- **SR-1:** XSS becomes RCE once the webview can write to a shell. Strict CSP, only the IPC calls in §5, locked down in Tauri capabilities.
  - The strict CSP covers dev builds as well as release builds (RAV-112): until the cutover the terminal runs only under `tauri dev` and `tauri:overhaul`, so `devCsp` guards a live shell. Neither policy lets scripts run inline or through eval, which `csp_is_locked_down` checks. On desktop, Tauri never applies `devCsp` to a page loaded from `devUrl`, so Vite's dev server sends it, with a per-start nonce for the scripts Vite injects (`src/engines/devServerCsp.ts`).
- **SR-2:** target output is hostile. Rust filters it before the webview: OSC 52 clipboard writes are off or behind a prompt, and OSC 8 links and title changes are untrusted.
  - The filter keeps an allow-list (RAV-81): only OSC 133 marks, byte for byte, and the colour OSCs that set or reset a colour (4, 10–12, 104, 110–112) reach the webview. A colour query (a `?` in its text) is dropped, so xterm.js never answers into the shell. Every other OSC is dropped too, OSC 52 (so clipboard writes are off: there is no prompt), OSC 8 (the link's text stays, and the pane copies an http(s) URL it shows on a click, RAV-125) and titles (OSC 0, 1 and 2) among them. The pane gets the raw stream minus each dropped OSC: the ESC that started one still goes out, ending whatever it ended on the raw stream, and a CAN stands for the rest (a bare CAN for the 8-bit form), so the bytes around it can't join into a sequence the target never sent. It reads OSCs as xterm.js does, the 8-bit U+009D form included, after decoding UTF-8 as xterm.js's decoder does, and sends only whole characters, so a byte that decoder throws away can't hide a sequence from the filter; and holds back at most an OSC's start and number, or a colour OSC up to 16 KiB. libghostty-vt still reads the raw bytes and registers no clipboard or query handler. A reattaching pane's redraw is filtered too, because libghostty-vt redraws the links it read (`src-tauri/src/terminal/output_filter.rs`).
- **SR-3:** captured text is plain text from libghostty-vt, never ANSI.
- **SR-5 and SR-7, lock:** shells keep running behind the lock, because a lock must never kill a caught shell. The webview drops all terminal state. Rust keeps each session's scrollback in memory only, and an unlock replays it through the pane's reattach redraw (`Screen::vt_snapshot`), with no second copy of the output (RAV-83).
  - **Cap.** Scrollback is capped by bytes, not lines: `SCROLLBACK_MAX_BYTES`, 2 MiB per session. That keeps 2,777 lines of long tool output (`nmap -A`, linPEAS) at 80 columns, 1,585 at 120 and 1,251 at 176, the widest pane a 1440px window has. It replaces "the last 1,000 lines".
  - **Allocator.** Each session's libghostty-vt terminal is made with Raven's own allocator (`src-tauri/src/terminal/memory.rs`), a `std::alloc::Allocator` handed over through libghostty-vt's `allocator_api` feature (Rust 1.100). Every block it hands out is locked against swapping (`mlock`) while it lives and zeroised before it is freed. If locking is refused (Linux's low default `RLIMIT_MEMLOCK`), the block is handed out unlocked, Raven warns once per run on stderr, and the session carries on. The allocator gets what libghostty-vt routes through it: page-list nodes, tracked pins, compressed scrollback copies, and the formatter output every redraw and plain-text read is made from, which holds a whole copy of the scrollback. Raven's own copies of a whole scrollback (a redraw's bytes, a plain-text read) are zeroised when dropped, though not locked.
  - **What it can't reach.** The pages that hold the cells themselves come from the OS through Ghostty (`PageList.pageAllocator`: `mmap` on Linux, a tagged `vm_allocate` on macOS). They aren't locked against swapping, and Ghostty unmaps them without zeroing them first. Nothing in Raven can read them once they are unmapped, and the OS clears them before any reuse, so the residue can only linger in swap, hibernation or a crash dump. Raven turns core dumps off for itself (the soft `RLIMIT_CORE`, at launch), macOS encrypts swap, and the full-disk encryption warning (RAV-118, SR-6) covers swap and hibernation on Linux. Locking these pages too needs a change to Ghostty, filed as its own issue (RAV-174).
    - Nor does it reach what leaves the terminal as ordinary memory, unlocked and freed without zeroing: the filtered redraw and output batches on their way to the webview over IPC, the webview's own copy while unlocked, and the text Capture reads out (a finished command's prompt, command line and output, and the lines it scans for a caught shell's prompts), queued for the webview to file.
  - **Wipes.** A session's terminal, its scrollback with it, is dropped on the session's own thread (a libghostty-vt terminal stays on one thread) when the session closes, when Raven quits (every session, on the app's exit path, before the process goes), and on a wipe. A wipe gives the session a fresh, empty screen and leaves the shell running: the pane, reattached on unlock, shows only what the shell prints from then on.
  - **Lock and clear** locks the vault exactly as Lock does and wipes every session, in every engagement. It is on the rail's Lock button's context menu, in the ⌘K palette, and on ⌥⌘L (Ctrl+Alt+Shift+L on Linux, set by hand: the rule's Ctrl+Alt+L is copy LHOST, and Xfce's lock-screen key on Kali).
  - **Clear history on every lock** is a per-engagement setting, in the terminal panel's header beside Capture to engagement. On, every lock (⌘L, idle, the timebox) wipes that engagement's sessions as Lock and clear does. It is on by default for client engagements and off for exam sims and labs, set when the engagement is made; existing engagements got their kind's default (migration 0024).
  - Capture carries on through a wipe: a caught shell's command held back is filed first, and a command still running is filed when it ends, with what it printed after the wipe, marked cut short.
- **SR-6, narrowed:** Raven itself never writes terminal output or scrollback to disk outside the vault. The **engagement folder** is an ordinary, unencrypted directory where tools write their own files (`nmap -oA`, loot, linPEAS output). It sits outside Raven's encryption promise, and the UI says so. Three cheap protections cover the likeliest losses (RAV-118, RAV-154):
  - **Full-disk encryption check.** At launch and when an engagement folder is first made, Raven checks FileVault (`fdesetup status`) on macOS, or on Linux whether the filesystem holding the home folder sits on a dm-crypt (LUKS) device, read from `/proc/self/mountinfo` and sysfs (LVM on LUKS counts). The result is on, off or unknown, and unknown is never guessed as on. Settings › Security and backups shows it as the Disk encryption row, and when it is off or unknown says so in the warning colour. Nothing is blocked.
  - **Out of Time Machine.** On macOS each engagement folder gets a sticky `tmutil addexclusion` when it is made, and at launch every folder already in `~/Raven.noindex` or `~/Raven` gets one too. Linux has no Time Machine, and Kali's default desktop (Xfce) runs no file indexer, so Linux needs nothing.
  - **Out of Spotlight.** On macOS new engagement folders go in `~/Raven.noindex/<engagement>/`, not `~/Raven/<engagement>/` (Linux keeps `~/Raven`), because on current macOS a `.metadata_never_index` file no longer stops indexing and only a `*.noindex` folder name above the files does (RAV-154). An engagement keeps the folder stored on it, so one made in `~/Raven` before stays there, still indexed: Raven never moves, renames or links an existing folder, and moving an indexed folder under a `.noindex` parent wouldn't drop it from the index anyway.

  The original wording ("no terminal output reaches disk outside the vault") couldn't be kept while also starting shells in a real directory.

## 7. Capture

**Capture** means Raven filing each finished command and its output as a Log entry. It is per engagement and on by default, toggled with ⌘⇧C (Ctrl+Alt+C on Linux). The hand-entry tab is the **log entry tab**, and "capture" never names it.

- **Which host.** Capture uses Raven's existing attribution rules (`src/engines/attribution.ts`, `buildDraft` in `src/engines/capture/draft.ts`). The shell prompt's host comes first (`www-data@forge`; a `kali` prompt means the owner's own machine). Otherwise it is the hosts named in the command line, where a CIDR range, an IP range, an `--exclude` or a filename names no host. One addition: `$RHOST` / `${RHOST}` counts as naming the session's host, because `gobuster -u http://$RHOST` contains no IP. The session's host is never a fallback, so `nxc smb 10.10.11.0/24` from a forge session stays engagement-level instead of being misfiled on forge. Pasted and terminal commands follow one set of rules.
- **Noise.** The Log feeds the report's placement plan, so noise makes the report worse. Skipped: empty command lines, housekeeping builtins (`cd`, `pwd`, `clear`, `exit`, `history`, `export`, `alias`, `source`) and exit code 127 (command not found). `ls` and `cat` are kept, because they're often what proves something.
- **Output.** A command's output is the plain text from its signed `133;C` to its signed `133;D`. Its start is a libghostty-vt tracked grid reference, not a row number, so a resize that reflows the screen or a scrollback trim while the command runs moves it with the text (RAV-127). If the trim removes the start before `133;D`, Capture files what's left and the Log entry says the output was cut short.
- **Interpreters** run on captured entries just as on pasted ones, and file what each proves.
- **Where it runs.** Rust queues each finished command in memory and tells the webview, which reads the queue (`terminal_finished_pending`) and files each command through the log entry tab's own save (RAV-84). Rust keeps a command until the webview acknowledges it (`terminal_finished_ack`), once filed or deliberately skipped. Reading works only while the vault is open, so a command that finishes behind the lock, or whose save a lock or a reload interrupts, waits in Rust and is filed on unlock. Each command is filed once (RAV-139). It carries a key unique across app runs (a run id, new each time the app starts, and Rust's number for the command), and the entry it is filed as stores that key in the same transaction as the entry. Before filing, the webview looks the key up: a command whose entry was saved before a reload cut off the acknowledgement is acknowledged without a second entry. The entry also records when its interpreters finished, whether they filed what the output proves (in the same transaction as the extraction) or found nothing (RAV-142). If they finished, they don't run again. If the reload fell between saving the entry and filing what its output proves, the webview runs them on the saved entry before the acknowledgement, so the proof is filed once. A lock or an I/O error at that step does the same: the command isn't acknowledged and records no outcome, it and the commands after it wait, and the next drain finishes it this way (RAV-155). A failure no retry can mend (the store refused the filing) is acknowledged with the error, as is one in a step after the proof was filed; because the store files an entry's extraction at most once, a second run never files it twice. Undo of an entry finished this way leaves the hosts its save made for new IPs, since which ones the save made isn't recorded (RAV-153). Undo deletes the entry along with what its output filed, and its key with it; a later run of the same command line has a new key and is filed as usual.
- **Caught shells.** OSC 133 marks only come from Raven's local shell. In a caught shell (`nc -lvnp`, `ssh`, `evil-winrm`), everything is the output of one command that never ends, yet that is where proof happens. v1 splits the nested shell's output by prompt, using the same rules `splitPaste` already uses for pasted terminal text, and files each command when the next prompt appears (RAV-85). Injecting OSC 133 into caught shells through the Payloads shell-upgrade steps comes later.
  - Rust does the splitting, on the session thread, from libghostty-vt's plain text: `src-tauri/src/terminal/prompts.rs` ports the prompt rules, and it and `logPaste.ts` both run `src/test/fixtures/prompt-rules.json`, so the two can't drift apart. Only a distinctive prompt (`www-data@forge:…$`, Red Hat's `[apache@web html]$`, `PS C:\>`, `*Evil-WinRM* PS …>`, `C:\>`, Kali's two lines, and bash's own `bash-5.1$`, shown when no rc file sets PS1) splits a caught shell. A bare `$` or `#` never does, because output is full of lines like it (`# comment` in any config file `cat` prints). A prompt must start its line, so a log line quoting one doesn't split. `PS C:\>`, `*Evil-WinRM* PS …>`, `C:\>` and `bash-5.1$` name no host (RAV-164).
  - A prompt ends the nested command before it only if Enter was typed after that command's prompt was printed and before this one was. Otherwise it is the same prompt printed again (after Ctrl-C, or Tab-Tab's list) and takes the old one's place. So an Enter pressed to wake the shell files nothing, the extra Enters a command takes (a `sudo` password, `vim`) are spent with it, and a command that merely prints prompts (`cat` of a saved transcript) files none of its own. That command's output stops at the first of them.
  - Commands typed ahead of their prompts (`id`, `whoami`, `hostname`, all typed while a slow shell is still answering) are kept in the first one's output, not split (RAV-162). A prompt that ends a command after more than the one Enter that ran it holds the command back with the extra Enters unspent. Each prompt that then comes with no new Enter, and nothing typed at the prompt before it, spends one, and the held command's output runs on to it. So `id`'s entry holds `id`'s output, then the `whoami` prompt and output, then `hostname`'s. A reprinted prompt follows keys typed at the old one (Ctrl-C, Tab-Tab), so it never spends one. The held command is filed, running to the latest prompt, once the extra Enters are spent, as soon as anything is typed at that prompt, once output has been quiet there for a second, or when the session ends for any reason. The second is there because quitting Raven loses what the webview hasn't filed yet. Type-ahead slower than that isn't dropped: each prompt that then comes with nothing typed at the one before files the command typed ahead at that one on its own, while Enters typed ahead are left. When the caught shell ends with a command typed ahead at its last prompt (`id⏎exit⏎`), that command is filed too. A `sudo` password's Enter also counts as unspent, so that command is filed a moment later than its prompt, with the same output as before.
  - Complete lines are read as they arrive. The cursor's line, where a prompt waits for input, is read only once output has been quiet for a batch interval, so a line still printing is never taken for a prompt. A line longer than 64 rows is skipped, not read again on every read. Nothing is read while a full-screen program has the alternate screen up.
  - Each nested command is queued like any other, with its prompt line as its prompt, so the prompt's host attributes it, and with no exit code: the skip list judges it by its line alone. When the outer command ends, its last nested command runs to that end if Enter was typed at its prompt (a shell left with Ctrl-C files no `^C`), and the outer command keeps only the output before the first nested prompt, so nothing is filed twice.
  - A command that reads `local.txt` or `proof.txt` and prints the flag is filed as a flag entry, as the same text pasted would be, on the host its command entry would have had.
- **Feedback.** A 2px accent mark sits beside each filed output line, and an inline notice reads "3 services captured to forge", with Undo (design §2.3). Which lines is Rust's word alone: each finished command tells the webview where its signed `133;C` and `133;D` end in the bytes Rust sent the attached pane after its redraw, and the pane marks only the rows between those two places. Attaching also gives the pane the session's secret, which it already receives inside every signed mark, so it keeps only marks carrying it: a mark target output prints is never kept or named, and no number of them can place, move, end or crowd out the marks (RAV-130).

## 8. Layout

Measurements, states and motion are in design §1 to §3. These are the decisions behind them.

- **Rail:** Explorer, Terminals, then the six sections in Raven's own order (so 1–6 count down the rail; Report keeps 7, as the chrome bar's Build report button), then Field notes, Arsenal, Payloads and Manual. Payloads wasn't drawn on the artboard; it was added so it keeps a home once its drawer goes. Terminals shows and hides the terminal panel like ^\`. A sessions page was rejected, because the panel's own tabs already list the sessions.
- **Editor tabs:** the active tab is the URL route, and the open tabs are a list of routes, so deep links, Esc-back and the ⌘K palette keep working. A page is open in at most one tab. Each engagement remembers its open tabs; only route ids go in localStorage, never names, so no engagement data sits on disk unencrypted.
- **Drawers retired.** Arsenal, Manual, Payloads and Field notes open as editor tabs inside an engagement, and as full pages from the Dashboard. The Arsenal, Payloads and Notes drawers go away.
- **Outside an engagement:** the Dashboard shows the chrome bar and the engagement list only, with no rail, Explorer or terminal, because a session always belongs to an engagement. Settings stays a full page.
- **Target** is the host in view, set both by the Target picker and by selecting a host. On a page with no host it keeps the last host picked.
- **Letter keys stay:** A Arsenal, M Manual, P Payloads, N Field notes, L the log entry tab, and 1–7 the sections. None of them fire while a terminal pane has focus.
- **Narrow windows:** 1100px minimum. The split pane gives way before the main pane drops below 480px. Status bar cells drop in the strip's existing order, and Timebox and LHOST never drop.

## 9. Keys inside the terminal

Rule (FR-18): while a terminal pane has focus, every key without ⌘ goes to the shell, except ^\`, ^⇧\` and ^⇧M (Maximize terminal, added by RAV-134: most shells read it as Ctrl+M, Enter, so the shell loses nothing).

- Esc never blurs the terminal. `useEscapeTo` and `useEscapeBack` return early inside `[data-terminal]`. Esc only ever escapes; it never selects or acts.
- ⌘ chords reach Raven. ⌘C copies the selection, ⌘V pastes as bracketed paste, and ^C goes to the shell. The shell's keys stop at the pane, so none of Raven's own listeners (a page's ⌥ keys, a drawer's Esc) acts on them.
- The terminal root carries `data-hint-surface`, so `?` types a question mark.
- Send to terminal (⌘↵) types a command block's filled command into the focused session **without Enter**, so the owner reads it before it runs. It types the same text Copy copies, as a paste: bracketed when the shell turned bracketed paste on, so a multi-line command waits at the prompt whole. Control characters are dropped first (ESC above all), so a value filled in from target output can't close the paste and type keys. A hidden panel shows first; with no session, one opens pinned to the Target, and the paste waits for its shell's prompt (RAV-89). Send goes through Copy's guard: a command with an unfilled placeholder such as `{DC_IP}` is held back once, focus goes to that field, and the note says "{DC_IP} not filled. Press ⌘↵ again to send anyway"; the second Send, ⌘↵ in that field included, types it. Filling the placeholder clears the hold-back, as it does Copy's, and a held Copy never lets a Send through or the other way round (RAV-156). A multi-line command for a shell with bracketed paste off (a raw `nc` reverse shell, `sh`, a target's `cmd.exe`), as the session's pane last parsed its mode, is held back once: nothing is typed, and the block's note says how many lines it has and that this shell would run each as it arrives. A mode no pane has read yet counts as off: a session not drawn since a webview reload, one just opened, or none open yet (the Send that would open one). Its note says the shell may run each line. A second Send of the same command sends it anyway. Raven never joins the lines, rewrites them or forces the paste markers on such a shell (RAV-157, RAV-166).
- The Linux variants follow §3.

## 10. Order of work

1. **Foundations, shipped to `main` first** (RAV-65 to RAV-68): separate dev vault and the CONTRIBUTING rules, the CI build and test matrix, the Linux `.deb`, and the per-OS key map. The owner then runs the current app on Kali for labs before any terminal work lands.
2. **Terminal core** (RAV-69 spike, then RAV-71 to RAV-73, RAV-81 to RAV-85). The spike comes first because libghostty-vt plus Zig is v1's biggest unknown.
3. **Relayout** (RAV-70, RAV-74 to RAV-80), in parallel with step 2.
4. **Terminal in the layout** (RAV-86 to RAV-89), after steps 2 and 3.
5. **Cutover** (RAV-90): the new shell becomes the default, the old shell and the switch are removed, and DESIGN.md, PRODUCT.md, CONTRIBUTING and README are updated.

## 11. Success measure

Add the terminal to the planned timed task: five OSCP or CPTS students, their current setup against Raven, measuring the time from root to a finished write-up.
