//! The shell prompt rules, for splitting a caught shell's output into commands (terminal spec §7, RAV-85). A port of
//! `detectPrompt`, `kaliPromptHeader` and the prompt counting in `splitPaste` (`src/engines/parse/logPaste.ts`), which
//! the log entry tab splits pasted terminal text with. Both sides run the same fixture
//! (`src/test/fixtures/prompt-rules.json`), so a change to the rules on one side and not the other fails a build.
//!
//! The regular expressions there are matched by hand here: the crate has no regex engine, and these are simple.

/// A line that is a shell prompt, and what was typed at it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedPrompt {
    /// `user@host`, or the kind of shell when the prompt names no host: `powershell`, `evil-winrm`, `cmd`, `sh`.
    pub shell: String,
    /// What follows the prompt, trimmed; empty for a prompt waiting for input.
    pub command: String,
    /// A `#` prompt that names no user (bare `#`, Kali's `└─#`, bash's `bash-5.1#`): a root shell.
    pub root: bool,
}

/// A logical line of terminal text, soft-wrapped rows joined, and the screen row it starts on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub row: u32,
    pub text: String,
}

/// One command a caught shell ran, read from its prompt line to the next prompt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NestedCommand {
    /// The prompt it was typed at, without the command: what Capture reads the host from (`www-data@forge`).
    pub prompt: String,
    pub command: String,
    pub output: String,
}

/// JavaScript's `\w`, without the `u` flag.
fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `[\w.-]`: a character of a user or host name in a prompt.
fn is_name_char(c: char) -> bool {
    is_word(c) || c == '.' || c == '-'
}

/// What follows `[ \t]+` at the start of `rest`, or `""` for nothing at all: the tail of `[$#](?:[ \t]+(.*))?$`.
fn spaced_tail(rest: &str) -> Option<&str> {
    if rest.is_empty() {
        Some("")
    } else if rest.starts_with([' ', '\t']) {
        Some(rest)
    } else {
        None
    }
}

/// `[^>]*>(.*)$`: everything after the first `>`.
fn after_first_gt(rest: &str) -> Option<&str> {
    rest.find('>').map(|at| &rest[at + 1..])
}

/// `^([\w.-]+@[\w.-]+):[^$#]*[$#](?:[ \t]+(.*))?$`: the `user@host` and what follows the prompt.
fn user_host_prompt(line: &str) -> Option<(&str, &str)> {
    let name = |s: &str| s.find(|c: char| !is_name_char(c)).unwrap_or(s.len());
    let user = name(line);
    if user == 0 || !line[user..].starts_with('@') {
        return None;
    }
    let host_start = user + 1;
    let host = host_start + name(&line[host_start..]);
    if host == host_start || !line[host..].starts_with(':') {
        return None;
    }
    let after_colon = &line[host + 1..];
    let sigil = after_colon.find(['$', '#'])?;
    Some((&line[..host], spaced_tail(&after_colon[sigil + 1..])?))
}

/// `^\[([\w.-]+@[\w.-]+) [^\]]+\][$#](?:[ \t]+(.*))?$`: Red Hat's default prompt (`[apache@web html]$`), its
/// `user@host` and what follows the prompt.
fn red_hat_prompt(line: &str) -> Option<(&str, &str)> {
    let rest = line.strip_prefix('[')?;
    let close = rest.find(']')?;
    let (shell, path) = rest[..close].split_once(' ')?;
    let (user, host) = shell.split_once('@')?;
    let name = |s: &str| !s.is_empty() && s.chars().all(is_name_char);
    if !name(user) || !name(host) || path.is_empty() {
        return None;
    }
    let (command, _) = bare_prompt(&rest[close + 1..])?;
    Some((shell, command))
}

/// `^-?(?:ba)?sh-\d+\.\d+[$#](?:[ \t]+(.*))?$`: bash's built-in prompt when no rc file sets PS1 (`bash-5.1$`), with
/// the `-` a login shell puts first (`-bash-4.2$`) and under the name `sh` when bash runs as `sh -i` (`sh-4.2$`), root
/// when it is `#`.
fn bash_prompt(line: &str) -> Option<(&str, bool)> {
    let name = line.strip_prefix('-').unwrap_or(line);
    let rest = name.strip_prefix("bash-").or_else(|| name.strip_prefix("sh-"))?;
    let digits = |s: &str| s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let major = digits(rest);
    if major == 0 || !rest[major..].starts_with('.') {
        return None;
    }
    let minor_start = major + 1;
    let minor = minor_start + digits(&rest[minor_start..]);
    if minor == minor_start {
        return None;
    }
    bare_prompt(&rest[minor..])
}

/// `^[$#](?:[ \t]+(.*))?$`: a bare prompt, root when it is `#`.
fn bare_prompt(line: &str) -> Option<(&str, bool)> {
    let root = line.starts_with('#');
    if !root && !line.starts_with('$') {
        return None;
    }
    Some((spaced_tail(&line[1..])?, root))
}

/// The second line of Kali's default zsh prompt: `└─$ cmd`, or `└─#` as root.
fn kali_prompt(line: &str) -> Option<(&str, bool)> {
    bare_prompt(line.strip_prefix("└─")?)
}

/// The prompt `line` is, as `detectPrompt` reads it; `None` for any other line. The first rule that matches wins.
pub fn detect_prompt(line: &str) -> Option<DetectedPrompt> {
    let found = |shell: &str, command: &str, root: bool| DetectedPrompt {
        shell: shell.to_owned(),
        command: command.trim().to_owned(),
        root,
    };
    if let Some(command) = line.strip_prefix("*Evil-WinRM* PS ").and_then(after_first_gt) {
        return Some(found("evil-winrm", command, false));
    }
    if let Some(command) = line.strip_prefix("PS ").and_then(after_first_gt) {
        return Some(found("powershell", command, false));
    }
    let mut chars = line.chars();
    if chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.next() == Some(':')
        && chars.next() == Some('\\')
        && let Some(command) = after_first_gt(&line[3..])
    {
        return Some(found("cmd", command, false));
    }
    if let Some((shell, command)) = user_host_prompt(line) {
        return Some(found(shell, command, false));
    }
    if let Some((shell, command)) = red_hat_prompt(line) {
        return Some(found(shell, command, false));
    }
    if let Some((command, root)) = bash_prompt(line) {
        return Some(found("bash", command, root));
    }
    if let Some((command, root)) = kali_prompt(line).or_else(|| bare_prompt(line)) {
        return Some(found("sh", command, root));
    }
    None
}

/// `user@host` from the first line of Kali's default zsh prompt (`┌──(kali㉿kali)-[~]`), as `kaliPromptHeader` reads
/// it: any number of `(…)─` groups first (a virtualenv), then `(user㉿host)-[path]`.
pub fn kali_prompt_header(line: &str) -> Option<String> {
    let mut rest = line.trim().strip_prefix("┌──")?;
    let group = loop {
        rest = rest.strip_prefix('(')?;
        let close = rest.find(')')?;
        let group = &rest[..close];
        rest = &rest[close + 1..];
        match rest.strip_prefix('─') {
            Some(after) => rest = after,
            None => break group,
        }
    };
    let path = rest.strip_prefix("-[")?;
    let close = path.find(']')?;
    if !path[close + 1..].trim().is_empty() {
        return None;
    }
    let at = group.find(['㉿', '@'])?;
    let user = &group[..at];
    let host = &group[at + group[at..].chars().next()?.len_utf8()..];
    let plain = |s: &str| !s.is_empty() && !s.contains(char::is_whitespace);
    (plain(user) && plain(host)).then(|| format!("{user}@{host}"))
}

/// Each prompt among `lines`: the row it starts on, whether it is distinctive (it names a host or a shell, where a
/// bare `$` or `#` names nothing), and the row of the line typed at. A Kali header with a prompt under it is one
/// prompt, starting on the header's row.
fn prompts_in(lines: &[Line]) -> Vec<(u32, bool, u32)> {
    let mut prompts = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let line = &lines[i];
        if kali_prompt_header(&line.text).is_some()
            && let Some(next) = lines.get(i + 1)
            && let Some(detected) = detect_prompt(&next.text)
        {
            // A Kali `└─$` names its host through the header above it.
            let distinctive = kali_prompt(&next.text).is_some() || detected.shell != "sh";
            prompts.push((line.row, distinctive, next.row));
            i += 2;
            continue;
        }
        if let Some(detected) = detect_prompt(&line.text) {
            prompts.push((line.row, detected.shell != "sh", line.row));
        }
        i += 1;
    }
    prompts
}

/// The rows among `lines` where a prompt starts, counted as `splitPaste` counts them: a bare `$` or `#` only once a
/// distinctive prompt has been seen, here or in an earlier call, which `strong` carries.
pub fn prompt_rows(lines: &[Line], strong: &mut bool) -> Vec<u32> {
    let prompts = prompts_in(lines);
    *strong |= prompts.iter().any(|p| p.1);
    prompts.into_iter().filter(|p| p.1 || *strong).map(|(row, ..)| row).collect()
}

/// The distinctive prompts among `lines`: the row each starts on, and the row of the line it was typed at (the next,
/// for Kali's two-line prompt).
fn distinctive_prompts(lines: &[Line]) -> Vec<(u32, u32)> {
    prompts_in(lines).into_iter().filter(|p| p.1).map(|(row, _, line_row)| (row, line_row)).collect()
}

/// A bare prompt: `$` or `#`, or Kali's `└─$` or `└─#` with no header above it. What follows it, if it is one.
fn bare_prompt_command(line: &str) -> Option<String> {
    detect_prompt(line).filter(|p| p.shell == "sh").map(|p| p.command)
}

/// How long output had been quiet when the cursor's line, the last of the lines read, was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Quiet {
    /// It wasn't: the cursor's line isn't among the lines read.
    No,
    /// For a batch interval: long enough for a distinctive prompt waiting there.
    ForABatch,
    /// For `BARE_PROMPT_QUIET`: long enough for a bare one with nothing after it.
    ForABarePrompt,
}

/// The prompts among `lines` that split a caught shell: the row each starts on, and the row of the line it was typed
/// at (the next, for Kali's two-line prompt). `quiet`: how long output had been quiet when the last line, the cursor's,
/// was read with them. `typed`: the line the cursor was on when last seen, and how many keys have been typed since
/// its first text was printed.
///
/// A distinctive prompt splits wherever it is. A bare `$` or `#` splits only where it waits for input (RAV-161), as
/// output is full of lines like it (`# comment` in any config file `cat` prints). So after `sudo sh`, each command
/// typed at its `# ` is a command of its own, and a `# ` line output has moved past splits nothing. It waits for input
/// as the cursor's line with nothing after it once output has been quiet there for `BARE_PROMPT_QUIET`, longer than a
/// distinctive prompt waits, so output that stalls right after a line-start `# ` (a slow pipe, a loaded machine) isn't
/// split there (RAV-189). It waits for input too, on the cursor's line or one the cursor has left, when no more text
/// follows it than keys were typed after it was printed: the text is the owner's, typed at it before it was read. Text
/// printed after it, `$ 5.00` in a price list, never counts. `splitPaste` counts bare prompts its own way, as pasted
/// text has no cursor (`prompt_rows`).
pub fn caught_shell_prompts(lines: &[Line], quiet: Quiet, typed: Option<(u32, u64)>) -> Vec<(u32, u32)> {
    let mut found = distinctive_prompts(lines);
    let counted = |found: &[(u32, u32)], row: u32| found.iter().any(|&(_, line_row)| line_row == row);
    if let Some((row, keys)) = typed
        && let Some(line) = lines.iter().find(|line| line.row == row)
        && !counted(&found, row)
        && bare_prompt_command(&line.text).is_some_and(|command| !command.is_empty() && command.chars().count() as u64 <= keys)
    {
        let at = found.partition_point(|&(start, _)| start < row);
        found.insert(at, (row, row));
    }
    if quiet == Quiet::ForABarePrompt
        && let Some(last) = lines.last()
        && !counted(&found, last.row)
        && bare_prompt_command(&last.text).is_some_and(|command| command.is_empty())
    {
        found.push((last.row, last.row));
    }
    found
}

/// The prompt part of a prompt line: the line without the command typed at it.
fn prompt_part<'a>(line: &'a str, command: &str) -> &'a str {
    line.strip_suffix(command).unwrap_or(line).trim_end()
}

/// The `user@host` a nested command's prompt names, as `promptShell` reads it: a Kali header, or a prompt that names a
/// user and host (`www-data@forge:~$`, `[apache@web html]$`). `None` for one that names no host (`bash-5.1$`,
/// `PS C:\>`, `*Evil-WinRM* PS …>`, `C:\>`), or no prompt at all.
pub fn prompt_host(prompt: &str) -> Option<String> {
    let lines: Vec<&str> = prompt.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    if let Some(header) = lines.iter().find_map(|line| kali_prompt_header(line)) {
        return Some(header);
    }
    let detected = detect_prompt(lines.last()?.trim())?;
    detected.shell.contains('@').then_some(detected.shell)
}

/// One nested command from its text: its prompt line (two for Kali's prompt), then its output. Text that doesn't start
/// with a prompt, because its start was trimmed out of scrollback, is all output, with no command.
pub fn split_command(text: &str) -> NestedCommand {
    let lines: Vec<&str> = text.split('\n').collect();
    let first = lines.first().copied().unwrap_or_default();
    let header = kali_prompt_header(first).is_some().then_some(first);
    let at = usize::from(header.is_some());
    let Some(detected) = lines.get(at).and_then(|line| detect_prompt(line)) else {
        return NestedCommand { prompt: String::new(), command: String::new(), output: text.to_owned() };
    };
    let line = prompt_part(lines[at], &detected.command);
    NestedCommand {
        prompt: header.map_or_else(|| line.to_owned(), |header| format!("{header}\n{line}")),
        command: detected.command,
        output: lines[at + 1..].join("\n"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    const RULES: &str = include_str!("../../../src/test/fixtures/prompt-rules.json");

    fn rules() -> Value {
        serde_json::from_str(RULES).expect("the prompt rules fixture is JSON")
    }

    fn lines(text: &str) -> Vec<Line> {
        text.split('\n').zip(0..).map(|(text, row)| Line { row, text: text.to_owned() }).collect()
    }

    #[test]
    fn prompts_are_read_as_the_log_entry_tab_reads_them() {
        for case in rules()["prompts"].as_array().unwrap() {
            let line = case["line"].as_str().unwrap();
            let want = case["prompt"].as_object().map(|p| DetectedPrompt {
                shell: p["shell"].as_str().unwrap().into(),
                command: p["command"].as_str().unwrap().into(),
                root: p.get("root").is_some_and(|r| r == true),
            });
            assert_eq!(detect_prompt(line), want, "{line:?}");
        }
    }

    #[test]
    fn kali_headers_are_read_as_the_log_entry_tab_reads_them() {
        for case in rules()["headers"].as_array().unwrap() {
            let line = case["line"].as_str().unwrap();
            assert_eq!(kali_prompt_header(line).as_deref(), case["shell"].as_str(), "{line:?}");
        }
    }

    /// What `terminalBlock` and `splitPaste` keep of an output: no blank lines first, nothing trailing.
    fn finished_output(output: &str) -> String {
        let lines: Vec<&str> = output.split('\n').collect();
        let first = lines.iter().position(|l| !l.trim().is_empty()).unwrap_or(lines.len());
        lines[first..].join("\n").trim_end().to_owned()
    }

    #[test]
    fn transcripts_split_into_the_commands_split_paste_finds() {
        for case in rules()["transcripts"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let lines = lines(case["text"].as_str().unwrap());
            let rows = prompt_rows(&lines, &mut false);
            let ends = rows.iter().skip(1).copied().chain([lines.len() as u32]);
            let got: Vec<Value> = rows
                .iter()
                .zip(ends)
                .map(|(&from, to)| {
                    let text: Vec<&str> = lines[from as usize..to as usize].iter().map(|l| l.text.as_str()).collect();
                    let command = split_command(&text.join("\n"));
                    // The shell, as `promptShell` reads it from the prompt: a Kali header first.
                    let prompt: Vec<&str> = command.prompt.split('\n').collect();
                    let header = kali_prompt_header(prompt[0]);
                    let detected = detect_prompt(prompt[prompt.len() - 1]).unwrap();
                    let mut block = serde_json::json!({
                        "command": command.command,
                        "output": finished_output(&command.output),
                        "shell": header.clone().unwrap_or(detected.shell),
                    });
                    if header.is_none() && detected.root {
                        block["root"] = Value::Bool(true);
                    }
                    block
                })
                .collect();
            assert_eq!(&Value::Array(got), &case["blocks"], "{name}");
        }
    }

    #[test]
    fn bare_prompts_count_once_a_distinctive_one_is_seen_in_this_call_or_an_earlier_one() {
        let mut strong = false;
        assert_eq!(prompt_rows(&lines("$ id\nuid=0\n# whoami"), &mut strong), Vec::<u32>::new());
        assert!(!strong);
        assert_eq!(prompt_rows(&lines("$ id\nbob@web:~$ id"), &mut strong), [0, 1], "a later distinctive one counts");
        assert!(strong);
        assert_eq!(prompt_rows(&lines("output\n$ pwd"), &mut strong), [1], "and stays counted");
    }

    #[test]
    fn only_distinctive_prompts_split_a_caught_shell_on_complete_lines() {
        let crontab = lines("www-data@forge:/var/www$ cat /etc/crontab\n# /etc/crontab: system-wide crontab\n$ not a prompt\nPS C:\\> whoami\n┌──(kali㉿kali)-[~]\n└─$ id\n#");
        assert_eq!(caught_shell_prompts(&crontab, Quiet::No, None), [(0, 0), (3, 3), (4, 5)]);
    }

    #[test]
    fn a_bare_prompt_with_nothing_after_it_waits_longer_than_a_batch_interval() {
        let stalled = lines("www-data@forge:~$ sudo sh\n# id\nuid=0(root)\n#");
        assert_eq!(caught_shell_prompts(&stalled, Quiet::ForABatch, None), [(0, 0)], "a stall after `# ` splits nothing");
        assert_eq!(caught_shell_prompts(&stalled, Quiet::ForABarePrompt, None), [(0, 0), (3, 3)]);
        let distinctive = lines("# id\nuid=0(root)\nwww-data@forge:~$");
        assert_eq!(caught_shell_prompts(&distinctive, Quiet::ForABatch, None), [(2, 2)], "a distinctive one waits a batch interval");
    }

    #[test]
    fn a_bare_prompt_counts_at_once_when_what_follows_it_was_typed() {
        let typed = lines("www-data@forge:~$ sudo sh\n# id\nuid=0(root)\n# whoami");
        // `# id` was the cursor's line when last seen, printed before `id⏎` was typed: it counts, wherever it is now.
        assert_eq!(caught_shell_prompts(&typed, Quiet::No, Some((1, 3))), [(0, 0), (1, 1)]);
        assert_eq!(caught_shell_prompts(&typed, Quiet::No, Some((1, 2))), [(0, 0), (1, 1)], "keys covering the text are enough");
        assert_eq!(caught_shell_prompts(&typed, Quiet::No, Some((1, 1))), [(0, 0)], "more text than keys was printed");
        assert_eq!(caught_shell_prompts(&typed, Quiet::ForABatch, Some((3, 6))), [(0, 0), (3, 3)], "the cursor's line, quiet for a batch");
        let price = lines("output\n$ 5.00");
        assert_eq!(caught_shell_prompts(&price, Quiet::ForABarePrompt, Some((1, 0))), [], "printed after it, not typed");
        assert_eq!(caught_shell_prompts(&price, Quiet::ForABarePrompt, None), []);
        let distinctive = lines("www-data@forge:~$ id");
        assert_eq!(caught_shell_prompts(&distinctive, Quiet::No, Some((0, 3))), [(0, 0)], "counted once");
    }

    #[test]
    fn a_caught_shell_splits_where_the_caught_shell_cases_say() {
        for case in rules()["caughtShell"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let lines = lines(case["text"].as_str().unwrap());
            let quiet = match case["quiet"].as_str() {
                Some("batch") => Quiet::ForABatch,
                Some("bare") => Quiet::ForABarePrompt,
                _ => Quiet::No,
            };
            let typed = case["typed"].as_array().map(|t| (t[0].as_u64().unwrap() as u32, t[1].as_u64().unwrap()));
            let got: Vec<Value> = caught_shell_prompts(&lines, quiet, typed)
                .into_iter()
                .map(|(row, line_row)| serde_json::json!([row, line_row]))
                .collect();
            assert_eq!(&Value::Array(got), &case["prompts"], "{name}");
        }
    }

    /// A transcript split as pasted text splits at the same prompts in a caught shell's complete lines, unless it is
    /// marked `pasteOnly`: one that counts bare prompts, which a caught shell counts only on the cursor's line.
    #[test]
    fn transcripts_split_in_a_caught_shell_unless_marked_paste_only() {
        for case in rules()["transcripts"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let lines = lines(case["text"].as_str().unwrap());
            let pasted = prompt_rows(&lines, &mut false);
            let caught: Vec<u32> = caught_shell_prompts(&lines, Quiet::No, None).into_iter().map(|(row, _)| row).collect();
            assert_eq!(pasted != caught, case["pasteOnly"] == true, "{name}: pasted {pasted:?}, caught {caught:?}");
        }
    }

    #[test]
    fn red_hat_and_bash_fallback_prompts_split_a_caught_shell_where_they_start_a_line() {
        let red_hat = lines("[apache@web html]$ id\nuid=48(apache)\n[INFO] user@host path]$ id\n[apache@web html]$ sudo -l");
        assert_eq!(distinctive_prompts(&red_hat), [(0, 0), (3, 3)]);
        let fallback = lines("bash-5.1$ id\nuid=995(svc)\nthe shell showed bash-5.1$ id\nbash-5.1$ whoami");
        assert_eq!(distinctive_prompts(&fallback), [(0, 0), (3, 3)]);
        for prompt in ["-bash-4.2$", "sh-4.2$", "-sh-4.2#"] {
            let caught = lines(&format!("{prompt} id\nuid=48(apache)\nthe shell showed {prompt} id\n{prompt} whoami"));
            assert_eq!(distinctive_prompts(&caught), [(0, 0), (3, 3)], "{prompt}");
        }
    }

    #[test]
    fn a_kali_header_waiting_for_its_prompt_line_is_no_prompt_yet() {
        assert_eq!(prompt_rows(&lines("┌──(kali㉿kali)-[~]"), &mut false), Vec::<u32>::new());
        assert_eq!(prompt_rows(&lines("┌──(kali㉿kali)-[~]\n└─$"), &mut false), [0]);
    }

    #[test]
    fn a_prompt_names_a_host_only_with_a_user_and_host() {
        assert_eq!(prompt_host("www-data@forge:/var/www$").as_deref(), Some("www-data@forge"));
        assert_eq!(prompt_host("[apache@web html]$").as_deref(), Some("apache@web"));
        assert_eq!(prompt_host("┌──(kali㉿kali)-[~]\n└─$").as_deref(), Some("kali@kali"));
        for nameless in ["bash-5.1$", "bash-5.1#", "-bash-4.2$", "sh-4.2$", "PS C:\\Users\\carol>", "*Evil-WinRM* PS C:\\Users\\carol\\Documents>", "C:\\>", "$", ""] {
            assert_eq!(prompt_host(nameless), None, "{nameless:?}");
        }
    }

    #[test]
    fn a_command_whose_prompt_was_trimmed_away_is_all_output() {
        assert_eq!(split_command("uid=0(root)\nwww-data@forge:~$"), NestedCommand {
            prompt: String::new(),
            command: String::new(),
            output: "uid=0(root)\nwww-data@forge:~$".into(),
        });
        assert_eq!(split_command("PS C:\\> whoami\nms01\\carol"), NestedCommand {
            prompt: "PS C:\\>".into(),
            command: "whoami".into(),
            output: "ms01\\carol".into(),
        });
    }
}
