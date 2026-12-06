import { vectorsFromIdentity } from '../facts'
import { joinLines } from './lines'
import { capFound, sudoFound, suidFound, uniqTitled, type Titled } from './privescLinux'
import { hasRedOnYellow, normalize } from './text'
import type { FoundVector, HostRef, Parser } from './types'

const RAN_ON: HostRef = { ranOn: true }
const empty = { credentials: [], attempts: [], cracks: [], usernames: [] }

type Kind = 'lin' | 'win'

// linPEAS section header: "╔══════════╣ Title (T1548.001)"
const LIN_HEADER = /^\s*╔═+╣\s*(.+)$/
// winPEAS section header: a run of 3+ box glyphs (or what a console mis-decoded them to) then the title.
const WIN_HEADER = /^[^\sA-Za-z0-9]{3,}\s+\S/
const LIN_BOX = /^\s*╔/

/** Which PEAS wrote the output, or null. Only the output counts as evidence; the command just breaks ties. */
function kindOf(command: string, output: string): Kind | null {
  const winMarks = /WinPEAS-ng|ÉÍÍÍ|[^\sA-Za-z0-9]{4,}͹/.test(output)
  const linBanner = /LinPEAS/.test(output)
  const boxed = /╔═{5,}╣/.test(output)
  if (!winMarks && !linBanner && !boxed) return null
  if (linBanner || /linpeas/i.test(command)) return 'lin'
  if (winMarks || /winpeas/i.test(command)) return 'win'
  // Newer winPEAS draws the same ╔═╣ headers as linPEAS: tell them apart by Windows evidence.
  return /[A-Z]:\\|\bHKLM\b|\bHKCU\b/.test(output) ? 'win' : 'lin'
}

/** A line of the output and its number there. */
type Numbered = [at: number, line: string]

/** Lines of the section whose header satisfies `isStart`, up to the next header (or box). */
function section(lines: string[], isStart: (l: string) => boolean, isHeader: (l: string) => boolean): Numbered[] {
  const out: Numbered[] = []
  let inside = false
  for (const [at, l] of lines.entries()) {
    if (isHeader(l)) {
      inside = isStart(l)
      continue
    }
    if (inside) out.push([at, l])
  }
  return out
}

/** What `read` finds in some lines of the output, its line numbers those of the output. */
function readLines(lines: Numbered[], read: (text: string) => Titled[]): Titled[] {
  return read(lines.map(([, l]) => l).join('\n')).map((t) => ({ ...t, lines: t.lines.map((n) => lines[n]![0]) }))
}

// `ls -l` line from linPEAS's SUID section: perms, links, owner, group, size, date..., path, optional " ---> note".
// The owner-execute slot (4th character) is s/S for SUID.
const SUID_LINE = /^-[r-][w-][sS]\S*\s.*?\s(\/\S+)(?:\s+--->.*|\s+\(.*\))?$/

function linuxVectors(text: string): Titled[] {
  const lines = text.split('\n')
  const isHeader = (l: string) => LIN_HEADER.test(l) || LIN_BOX.test(l)
  const titleIs = (re: RegExp) => (l: string) => re.test(LIN_HEADER.exec(l)?.[1] ?? '')
  const sect = (re: RegExp) => section(lines, titleIs(re), isHeader)

  const suidPaths = sect(/^SUID\b/).flatMap(([at, l]): Numbered[] => {
    const path = SUID_LINE.exec(l.trim())?.[1]
    // snap mounts carry copies that are not the host's binaries
    return path && !path.startsWith('/snap/') ? [[at, path]] : []
  })
  return uniqTitled([
    ...readLines(suidPaths, suidFound),
    ...readLines(sect(/^Checking 'sudo -l'/), sudoFound),
    ...readLines(sect(/^(?:Capabilities|Users with capabilities)\b/), capFound),
  ])
}

const WIN_PRIVS = ['SeImpersonatePrivilege', 'SeAssignPrimaryTokenPrivilege', 'SeBackupPrivilege', 'SeDebugPrivilege']

function windowsVectors(text: string): Titled[] {
  const lines = text.split('\n')
  const isHeader = (l: string) => WIN_HEADER.test(l)
  const tokenLines = section(lines, (l) => /Current Token privileges/.test(l), isHeader)
  const privileges = tokenLines.flatMap(([at, l]) => {
    const p = /^\s*(Se\w+Privilege):/.exec(l)?.[1]
    return p ? [{ p, at }] : []
  })
  const found: Titled[] = []
  for (const { p, at } of privileges) {
    for (const title of vectorsFromIdentity({ privileges: [p], groups: [] })) {
      if (WIN_PRIVS.some((w) => title === `${w} abuse`)) found.push({ title, lines: [at] })
    }
  }

  const elevated = (hive: string) => lines.flatMap((l, at) => (l.includes(`AlwaysInstallElevated set to 1 in ${hive}`) ? [at] : []))
  const [hklm, hkcu] = [elevated('HKLM'), elevated('HKCU')]
  if (hklm.length && hkcu.length) found.push({ title: 'AlwaysInstallElevated set', lines: joinLines(hklm, hkcu) ?? [] })
  // "Name(Company - Display)[C:\Program Files\x\svc.exe] - Auto - Running - No quotes and Space detected"
  for (const [at, l] of lines.entries()) {
    if (!/ - No quotes and Space detected\s*$/.test(l)) continue
    const name = /^\s*([^(\s][^(]*)\(/.exec(l)?.[1]
    if (name) found.push({ title: `Unquoted service path ${name.trim()}`, lines: [at] })
  }
  return uniqTitled(found)
}

/** Every line printed red-on-yellow (PEAS's "95% a PE vector"), colour stripped and cut to 80 characters. */
function redOnYellowVectors(raw: string): Titled[] {
  const found: Titled[] = []
  for (const [at, line] of raw.split('\n').entries()) {
    if (!hasRedOnYellow(line)) continue
    const text = normalize(line).trim()
    if (text) found.push({ title: `PEAS: ${text.slice(0, 80)}`, lines: [at] })
  }
  return uniqTitled(found)
}

export const peas: Parser = {
  id: 'peas',
  detect: (i) => kindOf(i.command, i.output) !== null,
  parse: (i) => {
    const kind = kindOf(i.command, i.output) as Kind
    const raw = i.raw ?? i.output
    const plain = kind === 'lin' ? linuxVectors(i.output) : windowsVectors(i.output)
    const vectors: FoundVector[] = uniqTitled([...plain, ...redOnYellowVectors(raw)]).map(({ title, lines }) => ({ host: RAN_ON, title, lines }))
    return { ...empty, vectors, ticks: [{ host: RAN_ON, goalId: kind === 'lin' ? 'h-pe-lin-auto' : 'h-pe-win-auto', parser: 'peas' }] }
  },
}
