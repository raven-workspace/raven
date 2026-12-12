// Session variables (terminal spec §7, RAV-377): what a shell's typed lines leave set, kept only while the value names a
// target, and expanded in the shell's later lines by the draft.
import { describe, expect, it } from 'vitest';
import { buildDraft, type DraftInput } from '../../../engines/capture/draft';
import { namesATarget, OWN_SCOPE, variableScope, variablesAfter } from '../../../engines/capture/sessionVariables';

const forge = { id: 'forge', name: 'forge', ip: '10.10.11.20' };
const web = { id: 'web', name: 'web02', ip: '10.10.11.21' };
const hosts = [forge, web];

describe('namesATarget', () => {
  it('keeps IPv4 and IPv6 addresses and CIDRs, and the name of a known host', () => {
    for (const v of ['10.10.11.5', '10.10.11.0/24', 'fe80::1', 'dead:beef::1/64', 'web02', 'WEB02', 'web02.corp.lan', ' forge ']) {
      expect(namesATarget(v, hosts, 'corp.lan'), v).toBe(true);
    }
  });

  it('keeps nothing else: a password, a hash, a MAC, a path, a URL, an unknown name, an IP with a port', () => {
    const pwdump = '500:aad3b435b51404eeaad3b435b51404ee:31d6cfe0d16ae931b73c59d7e0c089c0';
    for (const v of ['Winter2024!', pwdump, '00:11:22:33:44:55', '/usr/share/wordlists/rockyou.txt', 'http://10.10.11.5', 'dc01', '10.10.11.5:80', '', 'web02.other.lan']) {
      expect(namesATarget(v, hosts, 'corp.lan'), v).toBe(false);
    }
  });
});

describe('variablesAfter', () => {
  const after = (line: string, vars = new Map<string, string>(), exitCode: number | null = 0) =>
    variablesAfter(vars, line, hosts, '', exitCode);

  it('keeps an assignment whose value names a target, and none other', () => {
    expect(after('export IP=10.10.11.20')).toEqual(new Map([['IP', '10.10.11.20']]));
    expect(after('export PASS=Winter2024!')).toEqual(new Map());
    expect(after('cd loot && T=web02 && U=bob')).toEqual(new Map([['T', 'web02']]));
  });

  it('replaces on reassignment, drops on unset or a value naming no target, and is null when nothing changes', () => {
    const vars = new Map([['IP', '10.10.11.20']]);
    expect(after('export IP=10.10.11.21', vars)).toEqual(new Map([['IP', '10.10.11.21']]));
    expect(after('unset IP', vars)).toEqual(new Map());
    expect(after('IP=$(cat target.txt)', vars)).toEqual(new Map());
    expect(after('nmap $IP', vars)).toBeNull();
    expect(after('IP=10.10.11.21 nmap $IP', vars)).toBeNull();
  });

  it("keeps nothing from an assignment behind && that didn't run, and drops one it can't tell about", () => {
    const vars = new Map([['IP', '10.10.11.20']]);
    expect(after('ping -c1 10.10.11.21 && export IP=10.10.11.21', vars, 1)).toBeNull();
    expect(after('ping -c1 10.10.11.21 && export IP=10.10.11.21', vars, 0)).toEqual(new Map([['IP', '10.10.11.21']]));
    expect(after('ping -c1 10.10.11.21 && export IP=10.10.11.21', vars, null)).toEqual(new Map());
    // RAV-377 review: nmap failing after the export ran doesn't leave the old value behind.
    expect(after('cd loot && export IP=10.10.11.9 && nmap -p- $IP', new Map([['IP', '10.10.11.5']]), 1)).toEqual(new Map());
  });
});

describe('variableScope', () => {
  it("is Raven's own shell, or a caught shell by its outer command and its latest prompt's host", () => {
    expect(variableScope({ caughtShell: null })).toBe(OWN_SCOPE);
    const ssh = { promptHost: null, outerCommand: 'ssh bob@10.10.11.20', peer: null };
    expect(variableScope({ caughtShell: ssh })).not.toBe(OWN_SCOPE);
    expect(variableScope({ caughtShell: { ...ssh, promptHost: 'root@web02' } })).not.toBe(variableScope({ caughtShell: ssh }));
  });
});

describe('buildDraft with session variables', () => {
  const input = (command: string, variables?: Map<string, string>): DraftInput => ({
    text: command,
    image: null,
    kind: 'command',
    hosts: hosts.map((h) => ({ ...h, column: 'information-gathering' as const })),
    scope: ['10.10.11.0/24'],
    domain: '',
    machines: ['kali'],
    lastRanOn: null,
    library: [],
    blocks: [{ command, output: '' }],
    sessionHost: forge,
    variables,
  });

  it('attributes `$IP` to what the shell set it to, before the line\'s own assignments and `$RHOST`', () => {
    const vars = new Map([['IP', '10.10.11.21']]);
    expect(buildDraft(input('nmap -p- $IP', vars)).hostIds).toEqual(['web']);
    expect(buildDraft(input('nmap -p- $IP')).hostIds).toEqual([]);
    expect(buildDraft(input('export IP=10.10.11.20; nmap $IP', vars)).hostIds).toEqual(['forge']);
    expect(buildDraft(input('nmap $RHOST', vars)).hostIds).toEqual(['forge']);
    // The entry keeps the line as typed.
    expect(buildDraft(input('nmap -p- $IP', vars)).content).toEqual({ kind: 'command', blocks: [{ command: 'nmap -p- $IP', output: '' }] });
  });

  it('offers an in-scope IP Raven has no host for, as the line spelled out would', () => {
    expect(buildDraft(input('nmap $IP', new Map([['IP', '10.10.11.99']]))).unknownScopeIps).toEqual(['10.10.11.99']);
  });
});
