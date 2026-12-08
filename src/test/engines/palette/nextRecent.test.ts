import { describe, expect, it } from 'vitest';
import { examScope } from '../../../engines/exam';
import type { LibraryCommand } from '../../../engines/library/types';
import { nextCommands, ranCommands, recentEntries, type NextInput } from '../../../engines/palette/nextRecent';
import type { Engagement } from '../../../types/engagement';
import type { Host } from '../../../types/host';
import type { LogEntry } from '../../../types/log';

// Synthetic data only (RFC 5737 addresses, invented names and tools).
const E: Engagement = {
  id: 'e1', name: 'Lab A', kind: 'lab', client: null, subLabel: null, scopeCidrs: [], domain: null, startsAt: null, endsAt: null,
  timeboxStart: null, timeboxMinutes: null, status: 'active', createdAt: 1, updatedAt: 1, lastActivityAt: null, lastRanOn: null,
  msfHostId: null, timeboxPausedMs: 0, timeboxPausedAt: null, captureOn: true, clearTerminalOnLock: false,
};
const H: Host = {
  id: 'h1', engagementId: 'e1', name: 'zzforge.lab', ip: '192.0.2.10', os: 'linux', boardColumn: 'information-gathering', boardManual: false,
  dualHomed: false, boardDerived: null, accessReviewedAt: null, adSet: null, adSetEffective: false, access: 'none', createdAt: 1, updatedAt: 1,
};
const cmd = (id: string, goal: string, bin = id): LibraryCommand =>
  ({ id, title: `Run ${id}`, tool: bin, template: `${bin} {TARGET_IP}`, os: 'any', runFrom: 'attacker', goals: [goal], source: 'raven', match: { bins: [bin] } }) as LibraryCommand;
const entry = (id: string, at: number, commands: string[], over: Partial<LogEntry> = {}): LogEntry => ({
  id, engagementId: 'e1', kind: 'command', title: `Entry ${id}`, titleEdited: false, ranOn: null, hostIds: ['h1'], observations: null,
  returnedNothing: false, private: false, content: { kind: 'command', blocks: commands.map((command) => ({ command, output: '' })) },
  at, createdAt: at, updatedAt: at, ...over,
});

// Three steps every host has in Information gathering.
const TCP = cmd('zztcp', 'h-enum-full-tcp');
const VERS = cmd('zzvers', 'h-enum-versions');
const UDP = cmd('zzudp', 'h-enum-udp');
const input = (over: Partial<NextInput> = {}): NextInput => ({
  host: H, engagement: E, hosts: [H], servicesByHost: new Map(), state: {}, library: [TCP, VERS, UDP], exam: examScope(E, H.id), log: [], ...over,
});
const ids = (r: ReturnType<typeof nextCommands>) => r.map((c) => c.command.id);

describe('nextCommands (design §6.3, Nothing typed)', () => {
  it("lists the commands of the host's board column's open steps, in step order", () => {
    expect(ids(nextCommands(input()))).toEqual(['zztcp', 'zzvers', 'zzudp']);
  });

  it('leaves out steps that are done or N/A', () => {
    expect(ids(nextCommands(input({ state: { 'h-enum-full-tcp': { status: 'done' }, 'h-enum-udp': { status: 'na' } } })))).toEqual(['zzvers']);
  });

  it('leaves out a command the log shows already ran on this host, but not one run on another host', () => {
    const log = [entry('l1', 5, ['zzvers -p 22 192.0.2.10']), entry('l2', 6, ['zzudp 192.0.2.11'], { hostIds: ['h2'] })];
    expect(ids(nextCommands(input({ log })))).toEqual(['zztcp', 'zzudp']);
  });

  it('only the current stage: a later stage’s steps wait', () => {
    const later = cmd('zzlater', 'h-pe-lin-sudo');
    expect(ids(nextCommands(input({ library: [later, TCP] })))).toEqual(['zztcp']);
  });

  it('at most five', () => {
    const many = Array.from({ length: 7 }, (_, i) => cmd(`zzm${i}`, 'h-enum-full-tcp'));
    expect(ids(nextCommands(input({ library: many })))).toEqual(['zzm0', 'zzm1', 'zzm2', 'zzm3', 'zzm4']);
  });

  it('a command on two steps comes once, at its first step', () => {
    // Under the cap, so the versions step is reached and offers `both` a second time.
    const both = { ...TCP, goals: ['h-enum-full-tcp', 'h-enum-versions'] };
    expect(ids(nextCommands(input({ library: [both, VERS] })))).toEqual(['zztcp', 'zzvers']);
  });

  it('nothing when the board column has no open step', () => {
    const state = Object.fromEntries(['h-enum-full-tcp', 'h-enum-versions', 'h-enum-udp'].map((id) => [id, { status: 'done' as const }]));
    expect(nextCommands(input({ state }))).toEqual([]);
  });
});

describe('ranCommands', () => {
  it('reads every line of every block on the host', () => {
    const log = [entry('l1', 1, ['zztcp 192.0.2.10\nzzudp 192.0.2.10'])];
    expect([...ranCommands(log, 'h1', [TCP, VERS, UDP])].sort()).toEqual(['zztcp', 'zzudp']);
  });
});

describe('recentEntries', () => {
  const log = [
    entry('old', 1, ['zza']),
    entry('note', 9, [], { kind: 'note', content: { kind: 'note', text: 'zz' } }),
    entry('blank', 8, ['  ']),
    entry('other', 7, ['zzb'], { hostIds: ['h2'] }),
    entry('mid', 4, ['zzc']),
    entry('new', 6, ['zzd']),
    entry('older', 2, ['zze']),
  ];

  it("the host's last three entries with a command, newest first", () => {
    expect(recentEntries(log, 'h1').map((e) => e.id)).toEqual(['new', 'mid', 'older']);
  });

  it("without a host, the engagement's", () => {
    expect(recentEntries(log, null).map((e) => e.id)).toEqual(['other', 'new', 'mid']);
  });
});
