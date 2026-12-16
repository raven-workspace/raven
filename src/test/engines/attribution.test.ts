import { describe, it, expect } from 'vitest';
import { expandLineVariables, lineVariableChanges } from '../../engines/capture/housekeeping';
import { caughtShellHost, HOST_IP, hostsAimedAt, isAddressOrCidr, ipsIn, isKaliLabel, namedHostsInLine, shellHost, type HostRef } from '../../engines/attribution';

const host = (id: string, name: string, ip: string | null): HostRef => ({ id, name, ip });
const dc = host('dc', 'DC01', '10.0.0.1');
const ms01 = host('ms01', 'MS01', '10.0.0.5');
const ms02 = host('ms02', 'MS02', '10.0.0.6');
const web = host('web', 'WEB01', '10.0.0.50');
const hosts = [dc, ms01, ms02, web];

const named = (line: string, domain = '') => namedHostsInLine(line, hosts, domain).map((h) => h.id).sort();

describe('HOST_IP / ipsIn', () => {
  it('finds whole IPv4 tokens only', () => {
    expect([...ipsIn('nmap 10.0.0.5 10.0.0.50')]).toEqual(['10.0.0.5', '10.0.0.50']);
    expect(ipsIn('nmap 10.0.0.0/24').size).toBe(0);
    expect(ipsIn('nmap 10.0.0.1-10').size).toBe(0);
    expect(new RegExp(HOST_IP.source, 'g').test('x 10.0.0.5')).toBe(true);
  });
});

describe('namedHostsInLine', () => {
  it('names the host and nothing from a CIDR', () => {
    expect(named('nmap -p- -T4 10.0.0.5')).toEqual(['ms01']);
    expect(named('nmap -p- 10.0.0.5 10.0.0.6')).toEqual(['ms01', 'ms02']);
    expect(named("nxc smb 10.0.0.0/24 -u '' -p ''")).toEqual([]);
    expect(named('nmap -p- 10.0.0.1-10')).toEqual([]);
  });

  it('an IP inside an output filename or path is not a target', () => {
    for (const line of [
      'nmap -p- -T4 10.0.0.5 -oN scans/10.0.0.6/full.nmap',
      'nmap -p- -T4 10.0.0.5 -oN 10.0.0.6_full.txt',
      'nmap -p- -T4 10.0.0.5 -oN scans/full/10.0.0.6.txt',
    ]) {
      expect(named(line), line).toEqual(['ms01']);
    }
  });

  it('URL, port, user@ and option forms still attribute', () => {
    expect(named('gobuster dir -u http://10.0.0.50/path -w /usr/share/wordlists/dirb/common.txt')).toContain('web');
    expect(named('nmap -p- 10.0.0.5:445')).toContain('ms01');
    expect(named('nmap -p- 10.0.0.5,10.0.0.6')).toEqual(['ms01', 'ms02']);
    expect(named('nmap -p- "10.0.0.5"')).toContain('ms01');
    expect(named('nmap -p- --target=10.0.0.5')).toContain('ms01');
  });

  it('UNC-style //IP attributes the host', () => {
    expect(named('smbclient -N -L //10.0.0.6')).toEqual(['ms02']);
  });

  it('fqdn token attributes only with the engagement domain', () => {
    expect(named('nmap -p- ms01.corp.local', 'corp.local')).toEqual(['ms01']);
    expect(named('nmap -p- MS01', 'corp.local')).toEqual(['ms01']);
    expect(named('nmap -p- ms01.corp.local')).toEqual([]);
  });

  it('machine account names do not attribute', () => {
    expect(named("impacket-secretsdump 'corp.local/MS01$@10.0.0.6' -hashes :abc")).toEqual(['ms02']);
    expect(named("nxc smb 10.0.0.6 -u 'MS01$' -H aad3b435b51404eeaad3b435b51404ee --shares")).toEqual(['ms02']);
  });

  it('filenames containing a host name do not attribute', () => {
    expect(named('nmap -p- 10.0.0.6 -oN ms01.txt')).toEqual(['ms02']);
    expect(named('nmap -p- 10.0.0.6 -oA scans/ms01-full')).toEqual(['ms02']);
  });

  it('ip ranges attribute nothing', () => {
    expect(named('nmap -p- 10.0.0.1-10.0.0.6')).toEqual([]);
    expect(named('masscan -p1-65535 10.0.0.1-10.0.0.6')).toEqual([]);
  });

  it('a line with --exclude attributes nothing', () => {
    expect(named('nmap -p- 10.0.0.5 --exclude 10.0.0.6')).toEqual([]);
    expect(named('nmap -p- 10.0.0.5 --excludefile skip.txt')).toEqual([]);
    expect(named('masscan -p1-65535 10.0.0.5 -exclude 10.0.0.6')).toEqual([]);
  });

  it('10.0.0.5 does not match 10.0.0.50', () => {
    expect(named('nmap -p- 10.0.0.50')).toEqual(['web']);
  });

  it('only attributes hosts in the first segment, not after a pipe', () => {
    expect(named('nmap -p- 10.0.0.5 | tee scan-10.0.0.6.txt')).toEqual(['ms01']);
  });

  it('reads past leading housekeeping to the first real segment (RAV-137)', () => {
    expect(named('cd loot && nmap -p- 10.0.0.5')).toEqual(['ms01']);
    expect(named('cd /tmp/10.0.0.6; export X=1 && nmap 10.0.0.5 | tee 10.0.0.50.txt')).toEqual(['ms01']);
    expect(named('nmap -p- 10.0.0.5 && cd 10.0.0.6')).toEqual(['ms01']);
    expect(named('cd loot && nmap --exclude 10.0.0.5 10.0.0.0/24')).toEqual([]);
  });

  it('expands a variable an earlier segment of the line assigns (RAV-375)', () => {
    expect(named('export IP=10.0.0.5 && nmap -p- $IP')).toEqual(['ms01']);
    expect(named('export IP=10.0.0.5; nmap -p- $IP')).toEqual(['ms01']);
    expect(named('IP=10.0.0.5; nmap ${IP}')).toEqual(['ms01']);
    expect(named('export IP=10.0.0.5 && export IP=10.0.0.6 && nmap $IP')).toEqual(['ms02']);
    expect(named('cd loot && export T="10.0.0.50" && gobuster dir -u http://${T}/')).toEqual(['web']);
    expect(named('export IP=10.0.0.5 && nmap --exclude $IP 10.0.0.0/24')).toEqual([]);
  });

  it('reads past a segment made only of assignments, as past `export` (RAV-379)', () => {
    expect(named('IP=10.0.0.6; nmap 10.0.0.5')).toEqual(['ms01']);
    expect(named('export IP=10.0.0.6; nmap 10.0.0.5')).toEqual(['ms01']);
    expect(named('A=1 B=2; nmap 10.0.0.5')).toEqual(['ms01']);
    expect(named('IP=10.0.0.5; nmap $IP')).toEqual(['ms01']);
    expect(named('IP="10.0.0.6" && nmap 10.0.0.5')).toEqual(['ms01']);
  });

  it('keeps the prefix form as the command segment (RAV-379)', () => {
    expect(named('IP=10.0.0.6 nmap 10.0.0.5')).toEqual(['ms01', 'ms02']);
  });

  it('leaves unset variables and the RAV-137 reading as they were', () => {
    expect(named('cd 10.0.0.6 && nmap $UNSET')).toEqual([]);
    expect(named('export IP=10.0.0.5 && nmap $IPX')).toEqual([]);
    expect(named('export IP=10.0.0.5 | nmap $IP')).toEqual([]);
  });

  it('a host with no IP is matched by name only', () => {
    const noIp = [host('x', 'BOX', null)];
    expect(namedHostsInLine('nmap box', noIp, '').map((h) => h.id)).toEqual(['x']);
    expect(namedHostsInLine('nmap 10.0.0.5', noIp, '')).toEqual([]);
  });
});

describe('expandLineVariables', () => {
  it('expands $NAME and ${NAME} in later segments, left to right', () => {
    expect(expandLineVariables('export IP=10.0.0.5 && nmap -p- $IP')).toBe('export IP=10.0.0.5 && nmap -p- 10.0.0.5');
    expect(expandLineVariables('IP=10.0.0.5; nmap ${IP}')).toBe('IP=10.0.0.5; nmap 10.0.0.5');
    expect(expandLineVariables('export IP=10.0.0.5 && export IP=10.0.0.6 && nmap $IP')).toBe(
      'export IP=10.0.0.5 && export IP=10.0.0.6 && nmap 10.0.0.6',
    );
    expect(expandLineVariables('A=10.0.0.5 P=80; T=$A:$P || curl http://$T')).toBe('A=10.0.0.5 P=80; T=10.0.0.5:80 || curl http://10.0.0.5:80');
    expect(expandLineVariables("export U='bob' IP=\"10.0.0.5\" HOME; ssh $U@$IP")).toBe("export U='bob' IP=\"10.0.0.5\" HOME; ssh bob@10.0.0.5");
  });

  it("doesn't expand the prefix form, a pipeline's assignment or an unset variable", () => {
    expect(expandLineVariables('IP=10.0.0.5 nmap $IP')).toBe('IP=10.0.0.5 nmap $IP');
    expect(expandLineVariables('IP=10.0.0.5 | nmap $IP')).toBe('IP=10.0.0.5 | nmap $IP');
    expect(expandLineVariables('echo x | IP=10.0.0.5; nmap $IP')).toBe('echo x | IP=10.0.0.5; nmap $IP');
    expect(expandLineVariables('$IP; IP=10.0.0.5')).toBe('$IP; IP=10.0.0.5');
    expect(expandLineVariables('cd 10.0.0.6 && nmap $UNSET')).toBe('cd 10.0.0.6 && nmap $UNSET');
    expect(expandLineVariables('IP=10.0.0.5; nmap $IP # then $IP')).toBe('IP=10.0.0.5; nmap 10.0.0.5 # then $IP');
  });

  it('leaves single-quoted text alone and expands inside double quotes, as bash and zsh do', () => {
    expect(expandLineVariables("IP=10.0.0.5; ssh bob@10.0.0.6 'ping -c1 $IP'")).toBe("IP=10.0.0.5; ssh bob@10.0.0.6 'ping -c1 $IP'");
    expect(expandLineVariables("IP=10.0.0.5; awk '{print $IP}' \"$IP\" ${IP}")).toBe("IP=10.0.0.5; awk '{print $IP}' \"10.0.0.5\" 10.0.0.5");
    expect(expandLineVariables(`IP=10.0.0.5; echo "it's $IP"`)).toBe(`IP=10.0.0.5; echo "it's 10.0.0.5"`);
    expect(named("export IP=10.0.0.5 && ssh bob@10.0.0.6 'ping -c1 $IP'")).toEqual(['ms02']);
  });

  it("reads the shell's variables from earlier lines as set from the line's start, until the line changes them (RAV-377)", () => {
    const session = new Map([['IP', '10.0.0.5']]);
    expect(expandLineVariables('nmap -p- $IP', session)).toBe('nmap -p- 10.0.0.5');
    expect(expandLineVariables('export IP=10.0.0.6 && nmap $IP', session)).toBe('export IP=10.0.0.6 && nmap 10.0.0.6');
    expect(expandLineVariables('unset IP; nmap $IP', session)).toBe('unset IP; nmap $IP');
    expect(expandLineVariables("echo '$IP' | nc ${IP} 80", session)).toBe("echo '$IP' | nc 10.0.0.5 80");
    expect(named('nmap $IP', '')).toEqual([]);
  });

  it('keeps every separator and the comment, so the line joins back up', () => {
    const line = 'cd x;  A=1 &&B=$A ||  c $B | d   # $A ';
    expect(expandLineVariables(line)).toBe('cd x;  A=1 &&B=1 ||  c 1 | d   # $A ');
  });
});

describe('lineVariableChanges', () => {
  const none = new Map<string, string>();
  const changes = (line: string, exitCode: number | null = 0, session = none) => [...lineVariableChanges(line, session, exitCode)];

  it('gives what a line leaves set, or unset as null, and nothing for the prefix form or a pipeline', () => {
    expect(changes('export IP=10.0.0.5')).toEqual([['IP', '10.0.0.5']]);
    expect(changes('IP=10.0.0.5; T=$IP; unset -v IP')).toEqual([['IP', null], ['T', '10.0.0.5']]);
    expect(changes('T=$IP', 0, new Map([['IP', '10.0.0.5']]))).toEqual([['T', '10.0.0.5']]);
    expect(changes('IP=$(cat target.txt)')).toEqual([['IP', '$(cat target.txt)']]);
    expect(changes('IP=10.0.0.5 nmap $IP')).toEqual([]);
    expect(changes('IP=10.0.0.5 | cat')).toEqual([]);
    expect(changes('unset -f IP')).toEqual([]);
    expect(changes('export IP')).toEqual([]);
    expect(changes('nmap 10.0.0.5')).toEqual([]);
  });

  it('keeps a change behind && only when the exit code shows it ran, and reads any other as unset', () => {
    // First in its list, it always runs.
    expect(changes('export IP=10.0.0.5 && nmap $IP', 1)).toEqual([['IP', '10.0.0.5']]);
    // The last list, joined by && only: exit 0 means it ran, anything else that it didn't.
    expect(changes('ping -c1 10.0.0.5 && export IP=10.0.0.5', 0)).toEqual([['IP', '10.0.0.5']]);
    expect(changes('ping -c1 10.0.0.5 && export IP=10.0.0.5', 1)).toEqual([]);
    // A failing exit with an && segment after the change: that later segment may be the one that failed.
    expect(changes('cd loot && export IP=10.0.0.9 && nmap -p- $IP', 1)).toEqual([['IP', null]]);
    expect(changes('cd loot && export IP=10.0.0.9 && nmap -p- $IP', 0)).toEqual([['IP', '10.0.0.9']]);
    // No exit code (a caught shell), an || in the list, or an earlier list: it may or may not have run.
    expect(changes('ping -c1 10.0.0.5 && export IP=10.0.0.5', null)).toEqual([['IP', null]]);
    expect(changes('false || IP=10.0.0.5', 0)).toEqual([['IP', null]]);
    expect(changes('a && IP=10.0.0.5; nmap $IP', 0)).toEqual([['IP', null]]);
  });
});

describe('isAddressOrCidr', () => {
  it('takes IPv4 and IPv6 addresses and CIDRs, and no hash or MAC with colons', () => {
    for (const v of ['10.0.0.5', '10.0.0.0/24', 'fe80::1', '::1', 'dead:beef::1/64', '2001:db8:0:0:0:0:0:1', 'fe80::1%eth0']) {
      expect(isAddressOrCidr(v), v).toBe(true);
    }
    for (const v of [
      '500:aad3b435b51404eeaad3b435b51404ee:31d6cfe0d16ae931b73c59d7e0c089c0',
      '00:11:22:33:44:55',
      '1:2:3:4:5:6:7:8:9',
      'fe80::1::2',
      '10.0.0.0/33',
      '10.0.0.5:80',
      'web02',
    ]) {
      expect(isAddressOrCidr(v), v).toBe(false);
    }
  });
});

describe('hostsAimedAt', () => {
  const aimed = (line: string, entry = [ms01]) => hostsAimedAt(line, hosts, '', entry).map((h) => h.id).sort();

  it('adds the entry\'s hosts to what a line names while it leaves a variable for its shell (RAV-377)', () => {
    expect(aimed('nxc smb 10.0.0.6 $IP')).toEqual(['ms01', 'ms02']);
    expect(aimed('nmap ${IP}')).toEqual(['ms01']);
    expect(aimed('nxc smb 10.0.0.6')).toEqual(['ms02']);
    expect(aimed("ssh bob@10.0.0.6 'echo $HOME'")).toEqual(['ms02']);
    expect(aimed('IP=10.0.0.6; nmap $IP')).toEqual(['ms02']);
    expect(aimed('nmap --exclude $IP 10.0.0.0/24')).toEqual([]);
  });
});

describe('shellHost', () => {
  const shell = (label: string | undefined, ranOn?: string) => shellHost(label, ranOn, hosts, '')?.id ?? null;

  it('a kali prompt label never falls back to ranOn', () => {
    expect(shell('(kali㉿kali)-[~]', 'MS01')).toBeNull();
    expect(shell('kali@kali', 'MS01')).toBeNull();
    expect(shell('root@KALI:~#', 'MS01')).toBeNull();
  });

  it('a prompt naming no host falls back to ranOn', () => {
    expect(shell('PS C:\\Users\\svc> ', 'MS01')).toBe('ms01');
  });

  it('shell label "evil-winrm MS01" names MS01', () => {
    expect(shell('evil-winrm MS01', undefined)).toBe('ms01');
  });

  it('ranOn Kali or missing names nothing', () => {
    expect(shell(undefined, 'Kali')).toBeNull();
    expect(shell(undefined, 'kali')).toBeNull();
    expect(shell(undefined, undefined)).toBeNull();
  });

  it('falls back to ranOn by name or IP', () => {
    expect(shell(undefined, 'MS02')).toBe('ms02');
    expect(shell(undefined, '10.0.0.6')).toBe('ms02');
  });

  it('ambiguous ranOn names nothing', () => {
    expect(shell(undefined, 'MS01 then MS02')).toBeNull();
    expect(shell(undefined, 'some-box')).toBeNull();
  });
});

describe('caughtShellHost', () => {
  it("expands the variables Raven's own shell held in the outer command line (RAV-377)", () => {
    const shell = { promptHost: null, outerCommand: 'ssh bob@$IP', peer: null };
    expect(caughtShellHost(shell, hosts, '', null, new Map([['IP', '10.0.0.6']]))?.id).toBe('ms02');
    expect(caughtShellHost(shell, hosts, '', null)).toBeNull();
  });

  const where = (promptHost: string | null, outerCommand: string, peer: string | null = null, sessionHost: HostRef | null = null) =>
    caughtShellHost({ promptHost, outerCommand, peer }, hosts, 'corp.local', sessionHost)?.id ?? null;

  it('is the host the latest host-naming prompt names, ahead of the outer command', () => {
    expect(where('www-data@ms01', 'ssh bob@10.0.0.6')).toBe('ms01');
    expect(where('svc@web01.corp.local', 'nc -lvnp 4444', '10.0.0.5')).toBe('web');
  });

  it('is none when that prompt names the Kali box, an unknown host or several', () => {
    expect(where('kali@kali', 'ssh bob@10.0.0.6')).toBeNull();
    expect(where('bob@sau', 'ssh bob@10.0.0.6')).toBeNull();
  });

  it('with no such prompt, is the one host the outer command names', () => {
    expect(where(null, 'evil-winrm -i 10.0.0.5 -u carol -p pass')).toBe('ms01');
    expect(where(null, 'ssh bob@ms02.corp.local')).toBe('ms02');
    expect(where(null, 'nc 10.0.0.50 4444')).toBe('web');
    expect(where(null, 'ssh bob@$RHOST', null, dc)).toBe('dc');
  });

  it('is none when the outer command names several hosts, even with a peer', () => {
    expect(where(null, 'ssh -J jump@10.0.0.1 bob@10.0.0.5', '10.0.0.6')).toBeNull();
  });

  it("falls back to a listener's peer, by IP or name, when the outer command names no host", () => {
    expect(where(null, 'nc -lvnp 4444', '10.0.0.6')).toBe('ms02');
    expect(where(null, 'rlwrap nc -lvnp 4444', 'web01.corp.local')).toBe('web');
    expect(where(null, 'nc -lvnp 4444', '10.0.0.99')).toBeNull();
    expect(where(null, 'nc -lvnp 4444')).toBeNull();
  });
});

describe('isKaliLabel', () => {
  it('matches the whole word kali, case-insensitive', () => {
    for (const l of ['Kali (VM)', 'kali', 'root@KALI:~#', 'my-kali-box']) expect(isKaliLabel(l), l).toBe(true);
    for (const l of ['Docker build', 'Mac', 'kalimba', 'MS01', '']) expect(isKaliLabel(l), l).toBe(false);
  });
});
