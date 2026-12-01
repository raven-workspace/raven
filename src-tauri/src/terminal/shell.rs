//! The shell a session runs, and Raven's shell integration (docs/specs/terminal.md §5.2, §5.3).
//!
//! Raven never edits dotfiles. zsh gets a Raven-owned `ZDOTDIR` whose startup files source the user's own, then add
//! OSC 133 marks and Raven's history; bash gets `--rcfile` doing the same. Either way the shell writes no history
//! file (SR-4): it reads the user's own history file, then this engagement's command lines through an inherited pipe
//! (fd 3, one NUL-ended entry each), so they exist only in the shell's memory. Engagement commands load last, so ↑
//! finds them first.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;

use super::signed_marks::{SECRET_ENV, SessionSecret};

/// The file descriptor a session's shell reads its preloaded history from.
pub const HISTORY_FD: i32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellKind {
    Zsh,
    Bash,
    /// Any other shell: started as a login shell with no integration or preloaded history.
    Other,
}

impl ShellKind {
    pub fn of(shell: &Path) -> ShellKind {
        match shell.file_name().and_then(OsStr::to_str) {
            Some("zsh") => ShellKind::Zsh,
            Some("bash") => ShellKind::Bash,
            _ => ShellKind::Other,
        }
    }

    /// Whether this shell reads Raven's history pipe.
    pub fn preloads_history(self) -> bool {
        self != ShellKind::Other
    }
}

/// The user's login shell, `$SHELL`, or `/bin/sh` when it is unset. It always comes from Rust, never the webview.
pub fn login_shell_path() -> PathBuf {
    std::env::var_os("SHELL").filter(|shell| !shell.is_empty()).map(PathBuf::from).unwrap_or_else(|| "/bin/sh".into())
}

/// Everything a session's environment carries beyond what Raven inherited (docs/specs/terminal.md §5.1).
#[derive(Debug, Clone)]
pub struct SessionEnv {
    /// `RAVEN_ENGAGEMENT`: the engagement's name.
    pub engagement: String,
    /// `RHOST`: the pinned host's address. Unset for a session pinned to the engagement alone.
    pub rhost: Option<String>,
    /// `LHOST`: Settings → Your IP. Unset while that is blank.
    pub lhost: Option<String>,
    /// `RAVEN_SESSION_SECRET`: what the integration signs its OSC 133 marks with (`signed_marks`). Only zsh and bash
    /// get it: no other shell runs Raven's integration.
    pub secret: SessionSecret,
}

/// Build the command for `shell` starting in `cwd`. `integration_dir` holds the files `write_integration` wrote;
/// `env_overrides` are set last (tests use them to give the shell its own `HOME`).
pub fn command(
    shell: &Path,
    integration_dir: &Path,
    cwd: &Path,
    env: &SessionEnv,
    preload: bool,
    env_overrides: &[(OsString, OsString)],
) -> Command {
    let kind = ShellKind::of(shell);
    let mut cmd = Command::new(shell);
    cmd.current_dir(cwd);

    // Raven's own variables (RAVEN_DATA_DIR and the like) stay out of the shell.
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("RAVEN_") {
            cmd.env_remove(&key);
        }
    }
    // A terminal-specific history setup must never run: macOS's Apple_Terminal one writes ~/.zsh_sessions.
    for key in ["TERM_SESSION_ID", "TERM_PROGRAM_VERSION", "SHELL_SESSION_HISTORY", "ITERM_SESSION_ID"] {
        cmd.env_remove(key);
    }
    cmd.env("TERM", "xterm-256color").env("COLORTERM", "truecolor").env("TERM_PROGRAM", "Raven");
    cmd.env("RAVEN_ENGAGEMENT", &env.engagement);
    match &env.rhost {
        Some(rhost) => cmd.env("RHOST", rhost),
        None => cmd.env_remove("RHOST"),
    };
    match &env.lhost {
        Some(lhost) => cmd.env("LHOST", lhost),
        None => cmd.env_remove("LHOST"),
    };
    for (key, value) in env_overrides {
        cmd.env(key, value);
    }
    if preload && kind.preloads_history() {
        cmd.env("RAVEN_HISTORY_FD", HISTORY_FD.to_string());
    }
    if kind != ShellKind::Other {
        cmd.env(SECRET_ENV, env.secret.as_str());
    }

    match kind {
        ShellKind::Zsh => {
            let lookup = |key: &str| {
                env_overrides
                    .iter()
                    .find(|(k, _)| k == key)
                    .map(|(_, value)| value.clone())
                    .or_else(|| std::env::var_os(key))
                    .filter(|value| !value.is_empty())
            };
            let user_zdotdir = lookup("ZDOTDIR").or_else(|| lookup("HOME")).unwrap_or_default();
            cmd.env("RAVEN_USER_ZDOTDIR", user_zdotdir);
            cmd.env("ZDOTDIR", integration_dir.join("zsh"));
            cmd.arg("-l");
        }
        ShellKind::Bash => {
            // bash ignores --rcfile in a login shell, so raven.bash runs the login files itself.
            cmd.arg("--rcfile").arg(integration_dir.join("bash").join("raven.bash")).arg("-i");
        }
        ShellKind::Other => {
            // No integration: at least don't hand the shell a history file to write.
            cmd.env("HISTFILE", "");
            cmd.arg("-l");
        }
    }
    cmd
}

/// Write Raven's shell integration files under `dir`, replacing older copies.
pub fn write_integration(dir: &Path) -> std::io::Result<()> {
    let zsh = dir.join("zsh");
    let bash = dir.join("bash");
    std::fs::create_dir_all(&zsh)?;
    std::fs::create_dir_all(&bash)?;
    for (name, body) in ZSH_FILES {
        std::fs::write(zsh.join(name), body)?;
    }
    std::fs::write(bash.join("raven.bash"), BASH_RC)?;
    Ok(())
}

/// The history a session's shell reads from the pipe: each command followed by a NUL, oldest first. The shell adds
/// each as one entry (`print -s`, `history -s`), so a multi-line command stays one entry. Not a history file: zsh and
/// bash both size a file before reading it, and on Linux a pipe has size 0.
pub fn history_bytes(commands: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    for command in commands {
        let command = command.trim_end_matches('\n');
        // A NUL can't be typed into a shell; one in the vault would split the entry, so it is dropped.
        if command.trim().is_empty() || command.contains('\0') {
            continue;
        }
        out.extend_from_slice(command.as_bytes());
        out.push(0);
    }
    out
}

/// zsh startup files. Each sources the user's file of the same name with `ZDOTDIR` pointing at the user's own
/// folder, then puts Raven's back for the next file; `.zlogin`, the last one, leaves the user's in place.
const ZSH_FILES: [(&str, &str); 5] = [
    (
        ".zshenv",
        r#"# Raven's shell integration (docs/specs/terminal.md §5.2). Raven points ZDOTDIR here and each file sources the
# user's own file of the same name. Nothing here writes a file.
#
# The session's secret, which raven-integration.zsh adds to every OSC 133 mark so Raven can tell its marks from
# ones target output prints (terminal spec §5.2, RAV-107). Out of the environment before any user file runs, so
# nothing the session starts inherits it.
typeset -g __raven_secret=$RAVEN_SESSION_SECRET
# Never exported, even if /etc/zshenv set allexport.
typeset +x __raven_secret
unset RAVEN_SESSION_SECRET

# This engagement's command lines come first, before any user file runs: a user file could reuse the pipe's
# descriptor (`exec 3<…`) or hand it to a daemon it starts. raven-integration.zsh adds them to history later.
typeset -ga __raven_preload
if [[ -n $RAVEN_HISTORY_FD ]]; then
  # One NUL-ended entry at a time: `fc -R` can't read a pipe on Linux.
  while IFS= builtin read -r -d '' __raven_line; do
    __raven_preload+=("$__raven_line")
  done <&$RAVEN_HISTORY_FD
  builtin exec {RAVEN_HISTORY_FD}<&-
  unset RAVEN_HISTORY_FD __raven_line
fi
__raven_zdotdir=$ZDOTDIR
if [[ -r ${RAVEN_USER_ZDOTDIR:-$HOME}/.zshenv ]]; then
  ZDOTDIR=${RAVEN_USER_ZDOTDIR:-$HOME}
  builtin source "$ZDOTDIR/.zshenv"
  # The user's .zshenv may move ZDOTDIR: their other files are there.
  RAVEN_USER_ZDOTDIR=$ZDOTDIR
  ZDOTDIR=$__raven_zdotdir
fi
"#,
    ),
    (
        ".zprofile",
        r#"if [[ -r $RAVEN_USER_ZDOTDIR/.zprofile ]]; then
  ZDOTDIR=$RAVEN_USER_ZDOTDIR
  builtin source "$ZDOTDIR/.zprofile"
  ZDOTDIR=$__raven_zdotdir
fi
"#,
    ),
    (
        ".zshrc",
        r#"if [[ -r $RAVEN_USER_ZDOTDIR/.zshrc ]]; then
  ZDOTDIR=$RAVEN_USER_ZDOTDIR
  builtin source "$ZDOTDIR/.zshrc"
  ZDOTDIR=$__raven_zdotdir
fi
builtin source "$__raven_zdotdir/raven-integration.zsh"
"#,
    ),
    (
        ".zlogin",
        r#"if [[ -r $RAVEN_USER_ZDOTDIR/.zlogin ]]; then
  ZDOTDIR=$RAVEN_USER_ZDOTDIR
  builtin source "$ZDOTDIR/.zlogin"
fi
# Never a history file, even if the user's .zlogin named one.
unset HISTFILE
ZDOTDIR=$RAVEN_USER_ZDOTDIR
unset RAVEN_USER_ZDOTDIR __raven_zdotdir
"#,
    ),
    (
        "raven-integration.zsh",
        r#"# History (SR-4): read the user's history file, never write it, then this engagement's commands from Raven's
# pipe. zsh loads and saves $HISTFILE itself only while it is set.
__raven_histfile=${HISTFILE:-$RAVEN_USER_ZDOTDIR/.zsh_history}
# macOS's /etc/zshrc names a file in ZDOTDIR, which was Raven's at the time: the user's is in theirs.
[[ $__raven_histfile == $__raven_zdotdir/* ]] && __raven_histfile=$RAVEN_USER_ZDOTDIR/${__raven_histfile:t}
unset HISTFILE
[[ -r $__raven_histfile ]] && builtin fc -R "$__raven_histfile"
# Room for the engagement's lines on top of the user's own, so neither pushes the other out of ↑.
HISTSIZE=$(( ${HISTSIZE:-30} + ${#__raven_preload} ))
for __raven_line in "${__raven_preload[@]}"; do
  builtin print -sr -- "$__raven_line"
done
unset __raven_histfile __raven_line __raven_preload

# OSC 133 marks: A prompt, B input, C output with the command line, D finished with its exit code. Each carries the
# session's secret, so Raven reads block boundaries and exit codes only from these (terminal spec §5.2, RAV-123).
__raven_ran=0
__raven_urlencode() {
  emulate -L zsh
  local LC_ALL=C s=$1 out= c
  local -i i
  for (( i = 1; i <= ${#s}; i++ )); do
    c=${s[i]}
    if [[ $c == [A-Za-z0-9._~/-] ]]; then
      out+=$c
    else
      out+=%${(l:2::0:)$(( [##16] #c & 255 ))}
    fi
  done
  builtin print -rn -- $out
}
__raven_precmd() {
  local ret=$?
  (( __raven_ran )) && builtin print -n "\e]133;D;$ret;raven_secret=$__raven_secret\a"
  __raven_ran=0
}
__raven_prompt() {
  # A theme may rebuild PS1 before each prompt; put the marks back around it.
  [[ $PS1 == *$'\e]133;B'* ]] ||
    PS1=$'%{\e]133;A;raven_secret='$__raven_secret$'\a%}'$PS1$'%{\e]133;B;raven_secret='$__raven_secret$'\a%}'
  # PS1 now holds the secret: never in the environment of what the session runs, even if a user file exported it.
  [[ ${(t)PS1} == *export* ]] && typeset -g +x PS1
}
__raven_preexec() {
  # A command line that starts with a space stays out of the vault, whatever hist_ignore_space says (terminal spec
  # §5.3, RAV-110): its mark carries no command line.
  local line=$1
  [[ $line == ' '* ]] && line=
  builtin print -n "\e]133;C;cmdline_url=$(__raven_urlencode "$line");raven_secret=$__raven_secret\a"
  __raven_ran=1
}
# D first, before anything else prints; the prompt marks last, after any theme.
precmd_functions=(__raven_precmd $precmd_functions __raven_prompt)
preexec_functions+=(__raven_preexec)
"#,
    ),
];

/// bash's `--rcfile`: the preload, the login startup files as `bash -l` reads them and `~/.bashrc`, then history
/// and OSC 133 marks.
const BASH_RC: &str = r#"# Raven's shell integration (docs/specs/terminal.md §5.2). Nothing here writes a file.

# The session's secret, which the integration adds to every OSC 133 mark so Raven can tell its marks from ones
# target output prints (terminal spec §5.2, RAV-107). Out of the environment before any user file runs, so nothing
# the session starts inherits it.
__raven_secret=$RAVEN_SESSION_SECRET
# Never exported, even if an inherited SHELLOPTS set allexport.
export -n __raven_secret
unset RAVEN_SESSION_SECRET

# This engagement's command lines come first, before any user file runs: a user file could reuse the pipe's
# descriptor (`exec 3<…`) or hand it to a daemon it starts. They are added to history below.
__raven_preload=()
if [[ -n $RAVEN_HISTORY_FD ]]; then
  # One NUL-ended entry at a time: `history -r` can't read a pipe on Linux.
  while IFS= read -r -d '' __raven_line; do
    __raven_preload+=("$__raven_line")
  done <&"$RAVEN_HISTORY_FD"
  eval "exec $RAVEN_HISTORY_FD<&-"
  unset RAVEN_HISTORY_FD __raven_line
fi

# The login files, as `bash -l` reads them, then ~/.bashrc as an interactive shell reads it, unless the profile
# already sources it (Debian's and Kali's ~/.profile do).
[[ -r /etc/profile ]] && . /etc/profile
__raven_profile=
for __raven_f in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [[ -r $__raven_f ]]; then . "$__raven_f"; __raven_profile=$__raven_f; break; fi
done
if [[ -r ~/.bashrc ]] && ! { [[ -n $__raven_profile ]] && grep -qs bashrc "$__raven_profile"; }; then
  . ~/.bashrc
fi
unset __raven_f __raven_profile

# History (SR-4): read the user's history file, never write it, then this engagement's commands from Raven's pipe.
__raven_histfile=${HISTFILE:-~/.bash_history}
unset HISTFILE
[[ -r $__raven_histfile ]] && builtin history -r "$__raven_histfile"
# Room for the engagement's lines on top of the user's own, so neither pushes the other out of ↑.
HISTSIZE=$(( ${HISTSIZE:-500} + ${#__raven_preload[@]} ))
if (( ${#__raven_preload[@]} )); then
  for __raven_line in "${__raven_preload[@]}"; do
    builtin history -s "$__raven_line"
  done
fi
unset __raven_histfile __raven_line __raven_preload

# A command line that starts with a space stays out of the vault, and every other one goes in, whatever HISTCONTROL
# or HISTIGNORE says (terminal spec §5.3, RAV-110). The command line comes from history, so while a line is read
# Raven takes out what would keep a typed line out of history: ignorespace, and HISTIGNORE's patterns (all but `&`,
# a repeat, which ignoredups handles the same way). Before the command runs the user's values are back, and preexec
# takes a line their values would have kept out of history back out of it, and sends no command line for it.
__raven_history_owned=
__raven_own_history_settings() {
  __raven_user_histcontrol=${HISTCONTROL-}
  __raven_user_histcontrol_set=${HISTCONTROL+1}
  __raven_user_histignore=${HISTIGNORE-}
  __raven_user_histignore_set=${HISTIGNORE+1}
  __raven_user_ignorespace=
  __raven_user_ignore_globs=()
  local rest=${HISTCONTROL-}: opt kept=
  while [[ -n $rest ]]; do
    opt=${rest%%:*}
    rest=${rest#*:}
    case $opt in
      ignorespace) __raven_user_ignorespace=1 ;;
      ignoreboth) __raven_user_ignorespace=1; kept+=${kept:+:}ignoredups ;;
      ?*) kept+=${kept:+:}$opt ;;
    esac
  done
  HISTCONTROL=$kept
  rest=${HISTIGNORE-}: kept=
  while [[ -n $rest ]]; do
    opt=${rest%%:*}
    rest=${rest#*:}
    case $opt in
      '&') kept+=${kept:+:}$opt ;;
      ?*) __raven_user_ignore_globs+=("$opt") ;;
    esac
  done
  HISTIGNORE=$kept
  __raven_history_owned=1
}
__raven_give_back_history_settings() {
  [[ -n $__raven_history_owned ]] || return 0
  __raven_history_owned=
  if [[ -n $__raven_user_histcontrol_set ]]; then HISTCONTROL=$__raven_user_histcontrol; else unset HISTCONTROL; fi
  if [[ -n $__raven_user_histignore_set ]]; then HISTIGNORE=$__raven_user_histignore; else unset HISTIGNORE; fi
}
# Whether the user's own settings would have kept the line out of history.
__raven_user_ignores() {
  [[ $1 == ' '* && -n $__raven_user_ignorespace ]] && return 0
  local pattern
  for pattern in ${__raven_user_ignore_globs[@]+"${__raven_user_ignore_globs[@]}"}; do
    # Unquoted: a HISTIGNORE pattern is a glob, matched against the whole line.
    [[ $1 == $pattern ]] && return 0
  done
  return 1
}

# OSC 133 marks: A prompt, B input, C output with the command line, D finished with its exit code. Each carries the
# session's secret, so Raven reads block boundaries and exit codes only from these (terminal spec §5.2, RAV-123).
__raven_ran=
__raven_ready=
__raven_urlencode() {
  local LC_ALL=C s=$1 out= c i
  for (( i = 0; i < ${#s}; i++ )); do
    c=${s:i:1}
    case $c in
      [a-zA-Z0-9._~/-]) out+=$c ;;
      # A byte over 127 can print sign-extended (FFFFFFC3): its last two digits are the byte.
      *) printf -v c '%02X' "'$c"; out+=%${c: -2} ;;
    esac
  done
  printf '%s' "$out"
}
__raven_precmd() {
  local ret=$?
  # A line that ran no command (empty, or Ctrl+C) never reached preexec.
  __raven_give_back_history_settings
  [[ -n $__raven_ran ]] && printf '\033]133;D;%s;raven_secret=%s\007' "$ret" "$__raven_secret"
  __raven_ran=
  __raven_last=$(HISTTIMEFORMAT= builtin history 1)
  [[ $PS1 == *'133;B'* ]] ||
    PS1='\[\033]133;A;raven_secret='$__raven_secret'\007\]'"$PS1"'\[\033]133;B;raven_secret='$__raven_secret'\007\]'
  # PS1 now holds the secret: never in the environment of what the session runs, even if a user file exported it.
  export -n PS1
}
__raven_prompt_ready() {
  __raven_own_history_settings
  __raven_ready=1
}
__raven_preexec() {
  [[ -n $__raven_ready && -z $COMP_LINE ]] || return 0
  __raven_ready=
  __raven_give_back_history_settings
  local entry cmd= line
  # `history 1` prints the entry's number, a `*` if it was edited, a space, then the line as typed.
  local entry_re='^ *([0-9]+)[* ] (.*)$'
  entry=$(HISTTIMEFORMAT= builtin history 1)
  if [[ $entry =~ $entry_re ]]; then
    line=${BASH_REMATCH[2]}
    if [[ $entry != "$__raven_last" ]]; then
      if __raven_user_ignores "$line"; then
        builtin history -d "${BASH_REMATCH[1]}"
      elif [[ $line != ' '* ]]; then
        cmd=$line
      fi
    # Unchanged: with nothing else keeping a line out while it was read, ignoredups merged a repeat of the last
    # entry, so the command is that entry again. A space-prefixed repeat is still space-prefixed. With history off
    # (`set +o history`) the last entry is some other command: nothing is sent.
    elif [[ -n $BASH_COMMAND && $line == "$BASH_COMMAND"* && $line != ' '* ]] && ! __raven_user_ignores "$line"; then
      cmd=$line
    fi
  fi
  printf '\033]133;C;cmdline_url=%s;raven_secret=%s\007' "$(__raven_urlencode "$cmd")" "$__raven_secret"
  __raven_ran=1
}
PROMPT_COMMAND="__raven_precmd${PROMPT_COMMAND:+; $PROMPT_COMMAND}; __raven_prompt_ready"
trap '__raven_preexec' DEBUG
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_zsh_and_bash_by_name() {
        assert_eq!(ShellKind::of(Path::new("/bin/zsh")), ShellKind::Zsh);
        assert_eq!(ShellKind::of(Path::new("/usr/local/bin/bash")), ShellKind::Bash);
        assert_eq!(ShellKind::of(Path::new("/usr/bin/fish")), ShellKind::Other);
    }

    #[test]
    fn history_is_one_nul_ended_entry_per_command() {
        let commands = vec!["id".to_string(), "for i in 1 2\ndo echo $i; done\n".into(), " ".into(), "a\0b".into()];
        assert_eq!(history_bytes(&commands), b"id\0for i in 1 2\ndo echo $i; done\0");
    }

    #[test]
    fn the_environment_carries_the_engagement_and_hosts_and_no_raven_internals() {
        let secret = SessionSecret::generate();
        let env = SessionEnv {
            engagement: "Forge".into(),
            rhost: Some("192.0.2.5".into()),
            lhost: None,
            secret: secret.clone(),
        };
        let cmd = command(Path::new("/bin/zsh"), Path::new("/i"), Path::new("/w"), &env, true, &[]);
        let vars: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_string_lossy().into_owned())))
            .collect();
        let get = |key: &str| vars.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone());
        assert_eq!(get("RHOST"), Some(Some("192.0.2.5".into())));
        assert_eq!(get("LHOST"), Some(None), "removed, not inherited");
        assert_eq!(get("RAVEN_ENGAGEMENT"), Some(Some("Forge".into())));
        assert_eq!(get("RAVEN_HISTORY_FD"), Some(Some("3".into())));
        assert_eq!(get(SECRET_ENV), Some(Some(secret.as_str().into())));
        assert_eq!(get("ZDOTDIR"), Some(Some("/i/zsh".into())));
        assert_eq!(get("TERM_PROGRAM"), Some(Some("Raven".into())));
        assert_eq!(cmd.get_current_dir(), Some(Path::new("/w")));
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["-l"]);

        // A shell without Raven's integration would never use the secret: it doesn't get one.
        let other = command(Path::new("/usr/bin/fish"), Path::new("/i"), Path::new("/w"), &env, true, &[]);
        assert!(other.get_envs().all(|(k, _)| k != SECRET_ENV));
    }
}
