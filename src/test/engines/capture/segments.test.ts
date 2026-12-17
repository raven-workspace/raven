import { describe, expect, it } from 'vitest';
import { commandSegments, expandLineVariables, lineVariableChanges, targetSegment } from '../../../engines/capture/housekeeping';
import { captureSkip } from '../../../engines/capture';
import { firstSegment, matchesCommand } from '../../../engines/library/matcher';

describe('a command substitution stays in its segment (RAV-385)', () => {
  it('splits only at the outer separators', () => {
    expect(commandSegments('cd $(dirname /tmp/x) && nmap 10.0.0.5')).toEqual(['cd $(dirname /tmp/x) ', ' nmap 10.0.0.5']);
    expect(commandSegments('cd $(ls -d */ | head -1) && nmap 10.0.0.5')).toEqual(['cd $(ls -d */ | head -1) ', ' nmap 10.0.0.5']);
    expect(commandSegments('HOSTS=$(nmap -sn 10.0.0.0/24 | grep Up)')).toEqual(['HOSTS=$(nmap -sn 10.0.0.0/24 | grep Up)']);
    expect(commandSegments('X=$(cat a; cat b)')).toEqual(['X=$(cat a; cat b)']);
    expect(commandSegments('X=`cat a | head -1`')).toEqual(['X=`cat a | head -1`']);
    expect(commandSegments('X=`cat a | head -1`; nmap 10.0.0.5')).toEqual(['X=`cat a | head -1`', ' nmap 10.0.0.5']);
  });

  it('keeps nesting, arithmetic and quotes inside a substitution whole', () => {
    expect(firstSegment('echo $(a $(b | c) | d) | wc')).toBe('echo $(a $(b | c) | d) ');
    expect(firstSegment('echo $((1|2)) && id')).toBe('echo $((1|2)) ');
    expect(firstSegment('echo $(echo ")" | cat); id')).toBe('echo $(echo ")" | cat)');
    expect(firstSegment('echo "$(echo "a;b")"; id')).toBe('echo "$(echo "a;b")"');
    expect(firstSegment('echo "x `id; w` y" | cat')).toBe('echo "x `id; w` y" ');
    expect(firstSegment('echo $(id # not a comment) # a comment')).toBe('echo $(id # not a comment) ');
    // a backslash escapes nothing when splitting, so a caught Windows shell's path ending in \ still splits
    expect(commandSegments('cd C:\\Users\\Administrator\\Desktop\\; type root.txt')).toEqual([
      'cd C:\\Users\\Administrator\\Desktop\\',
      ' type root.txt',
    ]);
  });

  it("reads single-quoted $(…) as plain text, and still cuts in a subshell, brace group or <(…)", () => {
    expect(firstSegment("echo '$(x' | cat")).toBe("echo '$(x' ");
    expect(commandSegments('(cd /tmp; ls)')).toEqual(['(cd /tmp', ' ls)']);
    expect(commandSegments('{ cd /tmp; ls; }')).toEqual(['{ cd /tmp', ' ls', ' }']);
    expect(commandSegments('diff <(ls a | sort) b')).toEqual(['diff <(ls a ', ' sort) b']);
  });

  it('never throws on an unclosed $( or backtick, and keeps the rest as one segment', () => {
    expect(commandSegments('cd $(ls | head && nmap 10.0.0.5')).toEqual(['cd $(ls | head && nmap 10.0.0.5']);
    expect(commandSegments('nmap 10.0.0.5; X=`id | cat')).toEqual(['nmap 10.0.0.5', ' X=`id | cat']);
    expect(targetSegment('echo $(')).toBe('echo $(');
    expect(firstSegment('`')).toBe('`');
  });
});

describe('every reader follows the split (RAV-385)', () => {
  it('reads past a leading cd whose substitution has a pipe', () => {
    expect(targetSegment('cd $(ls -d */ | head -1) && nmap 10.0.0.5')).toBe(' nmap 10.0.0.5');
    expect(captureSkip({ command: 'cd $(ls -d */ | head -1) && nmap 10.0.0.5', exitCode: 0 })).toBeNull();
    expect(captureSkip({ command: 'cd $(ls -d */ | head -1)', exitCode: 0 })).toBe('housekeeping');
  });

  it('reads an assignment from a command substitution as the target segment (RAV-382)', () => {
    expect(targetSegment('T=$(curl http://10.0.0.6/x); nmap 10.0.0.5')).toBe('T=$(curl http://10.0.0.6/x)');
    expect(targetSegment('export H=`curl 10.0.0.6` && nmap 10.0.0.5')).toBe('export H=`curl 10.0.0.6` ');
    expect(targetSegment('N=$(( $(wc -l < hosts) + 1 )); nmap 10.0.0.5')).toBe('N=$(( $(wc -l < hosts) + 1 ))');
    expect(targetSegment("A='$(x)'; nmap 10.0.0.5")).toBe(' nmap 10.0.0.5');
    expect(targetSegment('N=$((N + 1)); nmap 10.0.0.5')).toBe(' nmap 10.0.0.5');
  });

  it('walks variables across the outer separators only', () => {
    expect(expandLineVariables('IP=10.0.0.5; cd $(ls | head -1) && nmap $IP')).toBe('IP=10.0.0.5; cd $(ls | head -1) && nmap 10.0.0.5');
    expect([...lineVariableChanges('IP=$(cat a | head -1)', new Map(), 0)]).toEqual([['IP', '$(cat a | head -1)']]);
  });

  it('matches the library on the whole first segment', () => {
    const m = { bins: ['nmap'], all: ['-oA'] };
    expect(matchesCommand('nmap -p- $(cat t | head -1) -oA scan', m)).toBe(true);
  });
});
