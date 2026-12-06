import { abusable, DANGEROUS_CAPS, STOCK_SUID, type DangerousCap } from './privescBinaries'
import { joinLines } from './lines'
import type { FoundVector, HostRef, Parser, SourceLines } from './types'

const RAN_ON: HostRef = { ranOn: true }

/** A vector's title and the lines of the text it was read from. */
export interface Titled {
  title: string
  lines: SourceLines
}

/** Each title once, with the lines of all its repeats. */
export function uniqTitled(xs: Titled[]): Titled[] {
  const byTitle = new Map<string, Titled>()
  for (const x of xs) {
    const first = byTitle.get(x.title)
    byTitle.set(x.title, first ? { title: x.title, lines: joinLines(first.lines, x.lines) ?? [] } : x)
  }
  return [...byTitle.values()]
}

const titles = (xs: Titled[]): string[] => xs.map((x) => x.title)

/** `find / -perm -u=s` output: one absolute path per line. */
export function suidFound(text: string): Titled[] {
  const found: Titled[] = []
  for (const [at, raw] of text.split('\n').entries()) {
    const path = raw.trim()
    if (!/^\/\S+$/.test(path) || STOCK_SUID.has(path.slice(path.lastIndexOf('/') + 1))) continue
    if (abusable(path, 'suid')) found.push({ title: `SUID ${path} (abusable)`, lines: [at] })
  }
  return uniqTitled(found)
}

export const suidVectors = (text: string): string[] => titles(suidFound(text))

// "(root) NOPASSWD: /usr/bin/vim, PASSWD: /bin/ls": the runas group, then comma-separated commands with optional tags.
const SUDO_RULE = /^\s*\(([^)]*)\)\s+(?:\([^)]*\)\s+)?(.+)$/
const SUDO_TAGS = /^(?:[A-Z_]+:\s*)+/

/** `sudo -l` output. */
export function sudoFound(text: string): Titled[] {
  const found: Titled[] = []
  const lines = text.split('\n')
  const preload = lines.flatMap((l, at) => (/env_keep.*LD_PRELOAD/.test(l) ? [at] : []))
  if (preload.length) found.push({ title: 'sudo LD_PRELOAD kept', lines: preload })
  for (const [at, line] of lines.entries()) {
    const rule = SUDO_RULE.exec(line)
    if (!rule || /^(?:Matching Defaults|User\s)/.test(line.trim())) continue
    const runas = rule[1].split(':')[0].trim()
    for (const part of rule[2].split(',')) {
      const nopasswd = /\bNOPASSWD:/.test(part)
      if (/\bNOEXEC:/.test(part)) continue // NOEXEC stops the binary from starting other programs
      const cmd = part.trim().replace(SUDO_TAGS, '').trim()
      if (cmd === 'ALL') {
        if (runas === 'ALL') found.push({ title: `sudo: full root (ALL : ALL)${nopasswd ? ' NOPASSWD' : ''}`, lines: [at] })
        else if (runas === 'root') found.push({ title: `sudo: full root (root)${nopasswd ? ' NOPASSWD' : ''}`, lines: [at] })
        continue
      }
      // Fixed arguments pin the command (e.g. `crontab -l`); a `*` wildcard leaves room to inject.
      const [path, ...args] = cmd.split(/\s+/)
      if (!/^\/\S+$/.test(path) || !abusable(path, 'sudo')) continue
      if (args.length > 0 && !args.includes('*')) continue
      found.push({ title: `sudo ${path} as ${runas} (abusable)`, lines: [at] })
    }
  }
  return uniqTitled(found)
}

export const sudoVectors = (text: string): string[] => titles(sudoFound(text))

// getcap -r: "/usr/bin/perl cap_setuid=ep" (libcap 2.4x+) or "/usr/bin/perl = cap_setuid+ep" (older)
const CAP_LINE = /^(\/\S+)\s+(?:=\s*)?(cap_\S+)$/

/** `getcap -r /` output. */
export function capFound(text: string): Titled[] {
  const found: Titled[] = []
  for (const [at, line] of text.split('\n').entries()) {
    const m = CAP_LINE.exec(line.trim())
    if (!m) continue
    const held: string[] = m[2].toLowerCase().match(/cap_[a-z_]+/g) ?? []
    for (const cap of Object.keys(DANGEROUS_CAPS) as DangerousCap[]) {
      if (held.includes(cap) && abusable(m[1], cap)) found.push({ title: `Capability ${cap} on ${m[1]} (abusable)`, lines: [at] })
    }
  }
  return uniqTitled(found)
}

export const capVectors = (text: string): string[] => titles(capFound(text))

const asVectors = (found: Titled[]): FoundVector[] => found.map(({ title, lines }) => ({ host: RAN_ON, title, lines }))
const empty = { credentials: [], attempts: [], cracks: [], usernames: [] }

export const suid: Parser = {
  id: 'suid',
  detect: (i) => /\bfind\b.*-perm\s+[-/]?(?:u=s|0?[46]000)\b/.test(i.command),
  parse: (i) => ({
    ...empty,
    vectors: asVectors(suidFound(i.output)),
    ticks: [{ host: RAN_ON, goalId: 'h-pe-lin-suid', parser: 'suid' }],
  }),
}

export const sudo: Parser = {
  id: 'sudo',
  detect: (i) => /may run the following commands on/.test(i.output),
  parse: (i) => ({
    ...empty,
    vectors: asVectors(sudoFound(i.output)),
    ticks: [{ host: RAN_ON, goalId: 'h-pe-lin-sudo', parser: 'sudo' }],
  }),
}

export const caps: Parser = {
  id: 'caps',
  detect: (i) => /\bgetcap\b/.test(i.command),
  parse: (i) => ({
    ...empty,
    vectors: asVectors(capFound(i.output)),
    ticks: [{ host: RAN_ON, goalId: 'h-pe-lin-caps', parser: 'caps' }],
  }),
}

// pspy: "2026/01/01 00:00:01 CMD: UID=0     PID=1234   | /bin/bash /opt/backup.sh"
// unverified: no real sample yet (owner collects in next lab)
const PSPY_ROOT = /\bCMD: UID=0\s+PID=\d+\s+\|\s*(.+)$/
// syslog: "... CRON[1330]: (root) CMD (/bin/bash /home/zoe/.scripts/backup.sh)"
const SYSLOG_ROOT = /CRON\[\d+\]: \(root\) CMD \((.+)\)\s*$/
// ls -l line: regular file only (a symlink proves nothing), then rwx for user, group, other; other-write is the 9th permission character.
const LS_LINE = /^-[rwxsStT-]{6}[r-]w[xtT-]\.?\s+\d+\s+.*\s(\/\S+)$/

/** The paths root's cron jobs run, each with the lines that show it running. */
function rootCronPaths(text: string): Map<string, SourceLines> {
  const paths = new Map<string, SourceLines>()
  for (const [at, line] of text.split('\n').entries()) {
    const cmd = (PSPY_ROOT.exec(line) ?? SYSLOG_ROOT.exec(line))?.[1]
    for (const path of cmd?.match(/\/[^\s"';&|()]+/g) ?? []) paths.set(path, [...(paths.get(path) ?? []), at])
  }
  return paths
}

/** The files anyone may write to, each with its `ls -l` line. */
function writableByOthers(text: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const [at, line] of text.split('\n').entries()) {
    const m = LS_LINE.exec(line.trim())
    if (m && !out.has(m[1])) out.set(m[1], at)
  }
  return out
}

export const cron: Parser = {
  id: 'cron',
  detect: (i) => i.output.split('\n').some((l) => PSPY_ROOT.test(l) || SYSLOG_ROOT.test(l)),
  parse: (i) => {
    const writable = writableByOthers(i.output)
    const found: Titled[] = []
    for (const [path, ran] of rootCronPaths(i.output)) {
      const ls = writable.get(path)
      if (ls !== undefined) found.push({ title: `Writable root cron script ${path}`, lines: joinLines(ran, [ls]) ?? [] })
    }
    return {
      ...empty,
      vectors: asVectors(found),
      ticks: [{ host: RAN_ON, goalId: 'h-pe-lin-cron', parser: 'cron' }],
    }
  },
}
