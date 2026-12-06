/**
 * Raven's list of Linux binaries that can be abused for privilege escalation.
 *
 * Written for Raven from each tool's man page and upstream documentation (RAV-330). Every entry
 * records what the binary can do and the documented feature that does it; the mechanisms follow
 * from those abilities rather than being listed per binary:
 *
 * - **code**: runs code inside its own process, so it can call setuid(2), mount(2) or open(2)
 *   itself (interpreters, a debugger, a tool that loads a shared library).
 * - **shell**: starts a program the caller names without a shell in between, or is a shell with a
 *   privileged mode (`-p`), so a shell it starts keeps a SUID effective UID.
 * - **command**: runs a command line through `/bin/sh -c` or `$SHELL`. Root under sudo. From a SUID
 *   bit it is root where that shell keeps the effective UID: dash before 0.5.11 (Debian 10, Ubuntu
 *   20.04 and older) and busybox ash do, bash and newer dash reset it to the real UID. Raven can't
 *   tell which shell the target has, so `command` counts for SUID.
 * - **read**: prints or copies the contents of a file the caller names.
 * - **write**: writes, copies over or changes the mode of a file the caller names.
 *
 * Under sudo the binary runs with real and effective UID 0, so any ability is root. A SUID binary
 * runs with only the effective UID 0; every ability counts (see `command`). A file capability is
 * only as strong as what the binary can do with it: `cap_setuid` and `cap_sys_admin` need `code`,
 * and `cap_dac_read_search` needs `code` or `read`.
 *
 * Binaries that are SUID on a stock install (mount, su, sudo, passwd and the like) stay on the list
 * for sudo; the SUID check skips them by name (`STOCK_SUID`), since their stock SUID bit is not a
 * finding and linPEAS lists them under snap paths too.
 */

/** Names that are SUID on a stock install: a SUID bit on them is not a finding, wherever they live. */
export const STOCK_SUID: ReadonlySet<string> = new Set([
  'passwd', 'su', 'sudo', 'sudoedit', 'mount', 'umount', 'chsh', 'chfn', 'newgrp', 'gpasswd', 'pkexec',
  'fusermount', 'fusermount3', 'ssh-keysign', 'dbus-daemon-launch-helper', 'polkit-agent-helper-1',
  'snap-confine', 'Xorg.wrap', 'at', 'screen',
])

export type Ability = 'code' | 'shell' | 'command' | 'read' | 'write'
type Entry = Partial<Record<Ability, string>>

/** The file capabilities the interpreter files, with the abilities that make each one root. */
export const DANGEROUS_CAPS = {
  cap_setuid: ['code'],
  cap_dac_read_search: ['code', 'read'],
  cap_sys_admin: ['code'],
} as const satisfies Record<string, readonly Ability[]>
export type DangerousCap = keyof typeof DANGEROUS_CAPS

export type Mechanism = 'suid' | 'sudo' | DangerousCap

const BY_MECHANISM: Record<Mechanism, readonly Ability[]> = {
  sudo: ['code', 'shell', 'command', 'read', 'write'],
  suid: ['code', 'shell', 'command', 'read', 'write'],
  ...DANGEROUS_CAPS,
}

// Shared entries for binaries that are one program under several names.
const VIM: Entry = {
  code: 'vim(1), :help python3: :py3 runs Python inside vim (builds with +python3)',
  command: 'vim(1): :!{cmd} runs a command through the shell',
  read: 'vim(1): opens or :r reads any file',
  write: 'vim(1): :w {file} writes the buffer to any file',
}
const AWK: Entry = {
  command: 'awk(1): system() runs a command through /bin/sh',
  read: 'awk(1): getline < file reads any file',
  write: 'awk(1): print > file writes any file',
}
const TCL: Entry = {
  shell: 'Tcl exec(n): runs a pipeline of programs directly',
  read: 'Tcl open(n) and read(n)',
  write: 'Tcl open(n) and puts(n)',
}
const MYSQL: Entry = { command: 'mysql(1): \\! or system runs a shell command' }
const RUNS_PROGRAM = (page: string): Entry => ({ shell: `${page}: runs the program and arguments given directly` })
const READS = (page: string): Entry => ({ read: `${page}: prints the files named` })

const BINARIES: Record<string, Entry> = {
  // Interpreters and tools that run code in their own process.
  python: { code: 'python(1): -c runs a program; os.setuid() and os.execl()' },
  perl: { code: 'perlrun(1): -e runs a program; POSIX::setuid() and exec' },
  ruby: { code: 'ruby(1): -e runs a program; Process::Sys.setuid() and exec' },
  irb: { code: 'irb(1): an interactive Ruby session' },
  php: { code: 'php(1): -r runs code; posix_setuid() and pcntl_exec()' },
  node: { code: 'node(1): -e runs code; process.setuid() and child_process' },
  nodejs: { code: 'node(1): -e runs code; process.setuid() and child_process' },
  gdb: {
    code: 'gdb(1): the python command runs Python inside gdb',
    command: 'gdb(1): the shell command runs a shell command',
  },
  'ssh-keygen': { code: 'ssh-keygen(1): -D loads the PKCS#11 shared library named' },

  // Stock SUID binaries: listed for sudo; the SUID check skips them by name.
  su: { shell: 'su(1): starts a shell as the target user, root by default' },
  sudo: { shell: 'sudo(8): runs the command given as the target user' },
  pkexec: { shell: 'pkexec(1): runs the program given as root by default' },
  mount: { write: 'mount(8): --bind mounts any file over any other' },
  passwd: { write: 'passwd(1): sets the password of the user named' },
  gpasswd: { write: 'gpasswd(1): -a adds a user to the group named' },

  // Shells with a privileged mode.
  bash: { shell: 'bash(1): -p privileged mode keeps the effective UID' },
  sh: { shell: 'sh(1): -p privileged mode keeps the effective UID (dash and bash)' },
  dash: { shell: 'dash(1): -p privileged mode keeps the effective UID' },
  zsh: { shell: 'zshoptions(1): PRIVILEGED (-p) keeps the effective UID' },
  ksh: { shell: 'ksh(1): -p privileged mode keeps the effective UID' },
  mksh: { shell: 'mksh(1): -p privileged mode keeps the effective UID' },

  // Programs that start another program directly.
  env: RUNS_PROGRAM('env(1)'),
  nice: RUNS_PROGRAM('nice(1)'),
  ionice: RUNS_PROGRAM('ionice(1)'),
  chrt: RUNS_PROGRAM('chrt(1)'),
  taskset: RUNS_PROGRAM('taskset(1)'),
  timeout: RUNS_PROGRAM('timeout(1)'),
  stdbuf: RUNS_PROGRAM('stdbuf(1)'),
  nohup: RUNS_PROGRAM('nohup(1)'),
  setarch: RUNS_PROGRAM('setarch(8)'),
  setsid: RUNS_PROGRAM('setsid(1)'),
  chroot: RUNS_PROGRAM('chroot(8)'),
  unshare: RUNS_PROGRAM('unshare(1)'),
  nsenter: RUNS_PROGRAM('nsenter(1)'),
  time: RUNS_PROGRAM('time(1)'),
  strace: RUNS_PROGRAM('strace(1)'),
  ltrace: RUNS_PROGRAM('ltrace(1)'),
  valgrind: RUNS_PROGRAM('valgrind(1)'),
  logsave: RUNS_PROGRAM('logsave(8)'),
  sshpass: RUNS_PROGRAM('sshpass(1)'),
  rlwrap: RUNS_PROGRAM('rlwrap(1)'),
  flock: { shell: 'flock(1): without -c, runs the command and arguments given directly' },
  watch: { shell: 'watch(1): -x passes the command to exec(2) instead of sh -c' },
  'run-parts': { shell: 'run-parts(8): runs every executable in the directory given' },
  capsh: {
    code: 'capsh(1): --uid= and --gid= call setuid(2) and setgid(2) themselves',
    shell: 'capsh(1): -- runs /bin/bash with the arguments that follow',
  },
  find: { shell: 'find(1): -exec runs the program given directly' },
  xargs: {
    shell: 'xargs(1): runs the command given directly',
    read: 'xargs(1): -a reads arguments from any file',
  },
  ncat: { shell: 'ncat(1): -e/--exec runs the program given directly' },
  socat: {
    shell: 'socat(1): the EXEC address runs a program directly',
    read: 'socat(1): the OPEN and FILE addresses read any file',
    write: 'socat(1): the OPEN and FILE addresses write any file',
  },
  ip: { shell: 'ip-netns(8): ip netns exec runs the program given' },
  docker: { shell: 'docker-run(1): -v mounts the host root into a container run as root' },
  podman: { shell: 'podman-run(1): -v mounts the host root into a container run as root' },
  expect: TCL,
  tclsh: TCL,
  wish: TCL,

  // Tools that run a command line through a shell.
  awk: AWK,
  gawk: AWK,
  mawk: AWK,
  nawk: AWK,
  sed: {
    command: 'sed(1): the e command runs a shell command (GNU)',
    read: 'sed(1): prints the files named',
    write: 'sed(1): the w command writes to any file',
  },
  vi: VIM,
  vim: VIM,
  nvim: VIM,
  view: VIM,
  vimdiff: VIM,
  ex: VIM,
  ed: {
    command: 'ed(1): !command runs a shell command',
    read: 'ed(1): e reads any file',
    write: 'ed(1): w writes any file',
  },
  nano: {
    command: 'nano(1): Execute Command runs a shell command',
    read: 'nano(1): Read File inserts any file',
    write: 'nano(1): Write Out writes any file',
  },
  pico: {
    read: 'pico(1): Read File inserts any file',
    write: 'pico(1): Write Out writes any file',
  },
  emacs: {
    command: 'emacs(1): M-! shell-command',
    read: 'emacs(1): C-x C-f opens any file',
    write: 'emacs(1): C-x C-w writes any file',
  },
  less: {
    command: 'less(1): !command runs a shell command',
    read: 'less(1): shows the files named',
  },
  more: {
    command: 'more(1): !command runs a shell command',
    read: 'more(1): shows the files named',
  },
  man: { command: 'man(1): the pager (-P, or ! in less) runs a shell command' },
  git: { command: 'git-config(1): core.pager and the help pager run through the shell' },
  systemctl: { command: 'systemctl(1): status opens a pager that runs !command' },
  journalctl: { command: 'journalctl(1): output opens a pager that runs !command' },
  'systemd-run': { command: 'systemd-run(1): runs the command as a transient unit as root' },
  'apt-get': { command: 'apt.conf(5): -o APT::Update::Pre-Invoke runs a command through /bin/sh' },
  apt: { command: 'apt.conf(5): -o APT::Update::Pre-Invoke runs a command through /bin/sh' },
  dpkg: { command: 'dpkg(1): -i runs the package maintainer scripts' },
  rpm: { command: 'rpm(8): -i runs the package scriptlets' },
  yum: { command: 'yum(8): localinstall runs the package scriptlets' },
  dnf: { command: 'dnf(8): install of a local package runs its scriptlets' },
  snap: { command: 'snap(8): install --dangerous runs the snap install hook' },
  pip: { command: 'pip install: building a local project runs its setup.py' },
  npm: { command: 'npm-run-script(1): runs the scripts in package.json' },
  make: { command: 'make(1): --eval and -f run recipes through /bin/sh' },
  gcc: { command: 'gcc(1): -wrapper runs every subcommand under the program given' },
  tcpdump: { command: 'tcpdump(8): -z runs a command after each rotated file (-C or -G)' },
  crontab: { command: 'crontab(1): -e edits the crontab of the user it runs as' },
  at: { command: 'at(1): runs the commands read from standard input through /bin/sh' },
  ssh: { command: 'ssh_config(5): ProxyCommand and LocalCommand run through the shell' },
  scp: { command: 'scp(1): -S runs the program given for the connection' },
  ftp: { command: 'ftp(1): !command runs a shell command' },
  screen: { command: 'screen(1): starts a shell' },
  tmux: { command: 'tmux(1): starts a shell' },
  script: { command: 'script(1): -c runs a command through the shell' },
  busybox: { command: 'busybox(1): sh starts a shell' },
  mysql: MYSQL,
  mariadb: MYSQL,
  psql: { command: 'psql(1): \\! runs a shell command' },
  sqlite3: {
    command: 'sqlite3(1): .shell and .system run a command',
    read: 'sqlite3(1): readfile() and .read',
    write: 'sqlite3(1): writefile() and .output',
  },
  nmap: {
    command: 'nmap(1): --script runs Lua whose os.execute() calls the shell',
    read: 'nmap(1): --script runs Lua whose io.open() reads any file',
    write: 'nmap(1): --script runs Lua whose io.open() writes any file',
  },
  lua: {
    command: 'lua(1): -e runs code; os.execute() calls the shell',
    read: 'lua(1): io.open() reads any file',
    write: 'lua(1): io.open() writes any file',
  },
  zip: {
    command: 'zip(1): -T with -TT runs the test command given',
    read: 'zip(1): archives any file',
  },
  tar: {
    command: 'tar(1): --checkpoint-action=exec and --to-command run a command (GNU)',
    read: 'tar(1): archives any file',
    write: 'tar(1): extracts over any file',
  },
  rsync: {
    command: 'rsync(1): -e/--rsh runs the remote shell program given',
    read: 'rsync(1): copies any file',
    write: 'rsync(1): copies over any file',
  },

  // File readers and writers.
  cat: READS('cat(1)'),
  tac: READS('tac(1)'),
  head: READS('head(1)'),
  tail: READS('tail(1)'),
  nl: READS('nl(1)'),
  od: READS('od(1)'),
  hexdump: READS('hexdump(1)'),
  xxd: READS('xxd(1)'),
  strings: READS('strings(1)'),
  base64: READS('base64(1)'),
  base32: READS('base32(1)'),
  basenc: READS('basenc(1)'),
  cut: READS('cut(1)'),
  fold: READS('fold(1)'),
  fmt: READS('fmt(1)'),
  expand: READS('expand(1)'),
  unexpand: READS('unexpand(1)'),
  pr: READS('pr(1)'),
  paste: READS('paste(1)'),
  join: READS('join(1)'),
  comm: READS('comm(1)'),
  column: READS('column(1)'),
  rev: READS('rev(1)'),
  grep: READS('grep(1)'),
  diff: READS('diff(1)'),
  look: READS('look(1)'),
  jq: READS('jq(1)'),
  gzip: { read: 'gzip(1): -c compresses any file to standard output' },
  bzip2: { read: 'bzip2(1): -c compresses any file to standard output' },
  xz: { read: 'xz(1): -c compresses any file to standard output' },
  zstd: { read: 'zstd(1): -c compresses any file to standard output' },
  date: { read: 'date(1): -f reads any file and prints its invalid lines' },
  sort: { read: 'sort(1): prints the files named', write: 'sort(1): -o writes any file' },
  uniq: { read: 'uniq(1): prints the input file', write: 'uniq(1): writes the output file named' },
  shuf: { read: 'shuf(1): prints the file named', write: 'shuf(1): -o writes any file' },
  iconv: { read: 'iconv(1): prints the files named', write: 'iconv(1): -o writes any file' },
  dd: { read: 'dd(1): if= reads any file', write: 'dd(1): of= writes any file' },
  cp: { read: 'cp(1): copies any file', write: 'cp(1): copies over any file' },
  cpio: { read: 'cpio(1): -o archives any file', write: 'cpio(1): -i and -p write any file' },
  tee: { write: 'tee(1): copies standard input to any file' },
  mv: { write: 'mv(1): moves a file over any file' },
  install: { write: 'install(1): copies over any file and sets its mode' },
  unzip: { write: 'unzip(1): extracts over any file' },
  chmod: { write: 'chmod(1): changes the mode of any file' },
  chown: { write: 'chown(1): changes the owner of any file' },
  curl: { read: 'curl(1): file:// URLs read any file', write: 'curl(1): -o writes any file' },
  wget: { read: 'wget(1): --post-file sends any file', write: 'wget(1): -O writes any file' },
  openssl: {
    code: 'openssl(1): -engine loads the shared library named (builds with engine support)',
    read: 'openssl-enc(1): -in reads any file',
    write: 'openssl-enc(1): -out writes any file',
  },
}

const basename = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

/** The binary's abilities; versioned names (python3, perl5.28.1) fall back to the base name. */
export function abilities(path: string): Ability[] {
  const name = basename(path)
  const base = /^([A-Za-z][A-Za-z_-]*?)[\d.]+$/.exec(name)?.[1] ?? ''
  const key = Object.hasOwn(BINARIES, name) ? name : Object.hasOwn(BINARIES, base) ? base : null
  return key === null ? [] : (Object.keys(BINARIES[key]) as Ability[])
}

/** True when Raven's list says the binary gives root through the mechanism. */
export function abusable(path: string, via: Mechanism): boolean {
  const held = abilities(path)
  return BY_MECHANISM[via].some((a) => held.includes(a))
}
