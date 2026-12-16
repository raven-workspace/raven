import { describe, expect, it } from 'vitest';
import { withRhost } from '../../../engines/attribution';
import { buildDraft, captureSkip, HOUSEKEEPING_COMMANDS, printedLines, promptShell, terminalBlock, terminalDraft } from '../../../engines/capture';
import { TEST_LIBRARY } from '../../support/library';
import notFound from '../../fixtures/command-not-found.json';

const forge = { id: 'h1', name: 'forge', ip: '192.0.2.20', column: 'information-gathering' as const };
const web = { id: 'h2', name: 'web02', ip: '192.0.2.21', column: 'information-gathering' as const };
const base = { image: null, kind: 'command' as const, hosts: [forge, web], scope: ['192.0.2.0/24'], domain: '', machines: ['Kali (VM)'], lastRanOn: null, library: TEST_LIBRARY };
const KALI_PROMPT = '┌──(kali㉿kali)-[~/engagements/forge]\n└─$ ';

/** The draft a finished command makes, as Capture builds it. */
function draftOf(command: string, sessionHost: typeof forge | null, output = '') {
  const block = terminalBlock({ prompt: KALI_PROMPT, command, output });
  return buildDraft({ ...base, text: `${command}\n${output}`, blocks: [block], sessionHost });
}

describe('a chained line with housekeeping (RAV-137)', () => {
  it('files cd loot && nmap on the host it scans', () => {
    expect(captureSkip({ command: 'cd loot && nmap 192.0.2.20', exitCode: 0 })).toBeNull();
    expect(draftOf('cd loot && nmap 192.0.2.20', null).hostIds).toEqual(['h1']);
    expect(draftOf('cd loot; export X=1 && nmap -p- $RHOST', web).hostIds).toEqual(['h2']);
  });

  it('reads past a cd whose substitution has a pipe in it (RAV-385)', () => {
    expect(draftOf('cd $(ls -d */ | head -1) && nmap 192.0.2.20', null).hostIds).toEqual(['h1']);
    expect(draftOf('cd `ls -d */ | head -1`; nmap 192.0.2.21', null).hostIds).toEqual(['h2']);
    expect(captureSkip({ command: 'cd C:\\Users\\Administrator\\Desktop\\; type root.txt', exitCode: null })).toBeNull();
  });

  it('still skips a line that is all housekeeping', () => {
    expect(captureSkip({ command: 'cd loot && pwd', exitCode: 0 })).toBe('housekeeping');
  });
});

describe('the skip list (terminal spec §7)', () => {
  it('names the eight housekeeping builtins, in one place', () => {
    expect(HOUSEKEEPING_COMMANDS).toEqual(['cd', 'pwd', 'clear', 'exit', 'history', 'export', 'alias', 'source']);
  });

  it.each(HOUSEKEEPING_COMMANDS)('skips %s', (word) => {
    expect(captureSkip({ command: `${word} something`, exitCode: 0 })).toBe('housekeeping');
  });

  it('skips empty lines and command not found', () => {
    expect(captureSkip({ command: '   ', exitCode: 0 })).toBe('empty');
    expect(captureSkip({ command: 'nmpa -p- 192.0.2.20', exitCode: 127 })).toBe('not-found');
  });

  it('skips a line made only of housekeeping, but keeps one that runs something else', () => {
    expect(captureSkip({ command: 'cd loot && pwd; clear', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'cd loot && nmap -p- 192.0.2.20', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'export RHOST=192.0.2.20 # for later', exitCode: 0 })).toBe('housekeeping');
  });

  it('skips a line made only of assignments and other housekeeping, as an `export`-only one (RAV-379)', () => {
    expect(captureSkip({ command: 'IP=192.0.2.21', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'IP=192.0.2.21; cd /tmp', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'A=1 B="two words"', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'IP=192.0.2.21; nmap 192.0.2.20', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'IP=192.0.2.21 nmap 192.0.2.20', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'IP=192.0.2.21 | tee ip.txt', exitCode: 0 })).toBeNull();
  });

  it('files an assignment from a command substitution, bare or exported, which runs the command inside it (RAV-382)', () => {
    expect(captureSkip({ command: 'HOSTS=$(nmap -sn 192.0.2.0/24)', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'X=`curl http://192.0.2.20/a`', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'export HOSTS=$(nmap -sn 192.0.2.0/24)', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'IP=$(cat target.txt)', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'export A=1 IP="$(cat target.txt)"', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'A=1 B=$(id)', exitCode: 0 })).toBeNull();
    // A CIDR names no host, so the sweep files at engagement level; the curl files on the host it names.
    expect(draftOf('HOSTS=$(nmap -sn 192.0.2.0/24)', null).hostIds).toEqual([]);
    expect(draftOf('X=`curl http://192.0.2.20/a`', null).hostIds).toEqual(['h1']);
    expect(draftOf('T=$(curl http://192.0.2.21/x); nmap 192.0.2.20', null).hostIds).toEqual(['h2']);
  });

  it('still skips an assignment whose value runs nothing (RAV-382)', () => {
    expect(captureSkip({ command: 'IP=192.0.2.21', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'A=1 B=2', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'export IP=192.0.2.20', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: "A='$(x)'", exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: "export A='`id`'", exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'A=\\$(x)', exitCode: 0 })).toBe('housekeeping');
    expect(captureSkip({ command: 'N=$((N + 1))', exitCode: 0 })).toBe('housekeeping');
    expect(draftOf('IP=192.0.2.21; nmap 192.0.2.20', null).hostIds).toEqual(['h1']);
  });

  it('keeps ls, cat and a failing command that ran', () => {
    expect(captureSkip({ command: 'ls -la', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'cat /etc/passwd', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'nxc smb 192.0.2.20 -u a -p b', exitCode: 1 })).toBeNull();
    expect(captureSkip({ command: 'cdrecord image.iso', exitCode: 0 })).toBeNull();
  });
});

describe('a finished command as a block', () => {
  it('reads the host a prompt names', () => {
    expect(promptShell(KALI_PROMPT)).toBe('kali@kali');
    expect(promptShell('www-data@forge:/var/www$ ')).toBe('www-data@forge');
    expect(promptShell('[apache@web html]$ ')).toBe('apache@web');
    expect(promptShell('bash-5.1$ ')).toBeUndefined();
    expect(promptShell('❯ ')).toBeUndefined();
    expect(promptShell('')).toBeUndefined();
  });

  it("printedLines numbers a Log entry's output lines as printed, after the blank lines terminalBlock drops (RAV-140)", () => {
    const printed = '\r\n  \r\n\t\nPORT STATE\r\n22/tcp open\r\n';
    const block = terminalBlock({ prompt: '', command: 'nmap', output: printed });
    expect(block.output.split('\n')[1]).toBe('22/tcp open');
    expect(printedLines(printed, [1])).toEqual([4]);
    expect(printed.replace(/\r\n/g, '\n').split('\n')[4]).toBe('22/tcp open');
    expect(printedLines('22/tcp open', [0])).toEqual([0]);
  });

  it('drops the blank line before the output and the space after it', () => {
    expect(terminalBlock({ prompt: '❯ ', command: ' id ', output: '\r\nuid=1000(kali)\r\n\r\n' })).toEqual({ command: 'id', output: 'uid=1000(kali)' });
    expect(terminalBlock({ prompt: KALI_PROMPT, command: 'id', output: '' })).toEqual({ command: 'id', output: '', shell: 'kali@kali' });
  });
});

describe('$RHOST names the session host', () => {
  it('replaces $RHOST and ${RHOST}, never $RHOSTS', () => {
    expect(withRhost('nmap -p- $RHOST', forge)).toBe('nmap -p- 192.0.2.20');
    expect(withRhost('gobuster dir -u http://${RHOST}/', forge)).toBe('gobuster dir -u http://192.0.2.20/');
    expect(withRhost('set RHOSTS $RHOSTS', forge)).toBe('set RHOSTS $RHOSTS');
    expect(withRhost('nmap $RHOST', { ...forge, ip: null })).toBe('nmap forge');
    expect(withRhost('nmap $RHOST', null)).toBe('nmap $RHOST');
  });

  it('files `nmap -p- $RHOST` on the session host, scan included', () => {
    const out = ['Nmap scan report for 192.0.2.20', 'PORT   STATE SERVICE', '22/tcp open  ssh', '80/tcp open  http'].join('\n');
    const d = draftOf('nmap -p- $RHOST', forge, out);
    expect(d.hostIds).toEqual(['h1']);
    expect(d.scan?.ports.map((p) => p.port)).toEqual([22, 80]);
    expect(d.content).toEqual({ kind: 'command', blocks: [{ command: 'nmap -p- $RHOST', output: out, shell: 'kali@kali' }] });
  });

  it('never falls back to the session host', () => {
    expect(draftOf('nxc smb 192.0.2.0/24', forge).hostIds).toEqual([]);
    expect(draftOf('id', forge).hostIds).toEqual([]);
    expect(draftOf('nmap -p- $RHOST', null).hostIds).toEqual([]);
  });

  it('a host the line names still counts beside $RHOST', () => {
    expect(draftOf('nmap 192.0.2.21', forge).hostIds).toEqual(['h2']);
  });
});

describe('a caught shell\'s command (RAV-85)', () => {
  it('has no exit code, so its line and its output skip it', () => {
    expect(captureSkip({ command: 'nmpa', exitCode: null, output: 'nmpa: unknown option' })).toBeNull();
    expect(captureSkip({ command: 'exit', exitCode: null, output: '' })).toBe('housekeeping');
    expect(captureSkip({ command: '', exitCode: null, output: '' })).toBe('empty');
  });

  it.each(notFound.skip)('is skipped when its whole output is "command not found" in $shell (RAV-159)', ({ command, output }) => {
    expect(captureSkip({ command, exitCode: null, output })).toBe('not-found');
  });

  it.each(notFound.file)('is filed for $why', ({ command, output }) => {
    expect(captureSkip({ command, exitCode: null, output })).toBeNull();
  });

  it('is judged by its output only in a caught shell: Raven\'s own shell still goes by exit code 127', () => {
    for (const { command, output } of notFound.skip) expect(captureSkip({ command, exitCode: 1, output })).toBeNull();
    expect(captureSkip({ command: 'nmpa', exitCode: 127, output: 'zsh: command not found: nmpa' })).toBe('not-found');
  });

  it('is a flag entry on the host its prompt names when it reads proof.txt and prints the flag', () => {
    const block = terminalBlock({ prompt: 'www-data@forge:/var/www$', command: 'cat /root/proof.txt', output: '0123456789abcdef0123456789abcdef' });
    const draft = terminalDraft({ ...base, text: `${block.command}\n${block.output}`, blocks: [block], sessionHost: null });
    expect(draft).toMatchObject({ kind: 'flag', title: expect.stringMatching(/proof/i), hostIds: ['h1'], ranOn: 'forge', unknownScopeIps: [] });
    expect(draft.content).toMatchObject({ kind: 'flag', flagKind: 'proof', value: '0123456789abcdef0123456789abcdef' });
  });

  it('is a command entry when it reads a flag file that printed no flag', () => {
    const block = terminalBlock({ prompt: 'www-data@forge:/var/www$', command: 'cat /root/proof.txt', output: 'cat: /root/proof.txt: Permission denied' });
    expect(terminalDraft({ ...base, text: `${block.command}\n${block.output}`, blocks: [block], sessionHost: null })).toMatchObject({ kind: 'command', hostIds: ['h1'] });
  });
});
