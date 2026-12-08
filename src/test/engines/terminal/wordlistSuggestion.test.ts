import { describe, expect, it } from "vitest";
import { BUILTIN_LIBRARY } from "../../../engines/library/data";
import type { LibraryCommand } from "../../../engines/library/types";
import { suggestWordlist, wordlistsFrom } from "../../../engines/terminal/wordlistSuggestion";

// Synthetic Arsenal commands, written for these tests.
const command = (id: string, template: string): LibraryCommand => ({
  id,
  title: id,
  tool: template.split(" ")[0]!,
  template,
  os: "linux",
  runFrom: "attacker",
  goals: [],
  source: "raven",
});

const DIRS = "/usr/share/seclists/Discovery/Web-Content/raft-medium-directories.txt";
const MEDIUM = "/usr/share/wordlists/dirbuster/directory-list-2.3-medium.txt";
const SUBDOMAINS = "/usr/share/seclists/Discovery/DNS/subdomains-top1million-5000.txt";
const ROCKYOU = "/usr/share/wordlists/rockyou.txt";

const ARSENAL = [
  command("gobuster-dir", `gobuster dir -u http://{TARGET_IP}/ -w ${MEDIUM} -x php,txt -t 40`),
  command("ffuf-dirs", `ffuf -u http://{TARGET_IP}/FUZZ -w ${DIRS} -mc all`),
  command("gobuster-dns", `gobuster dns -d {DOMAIN} -r {TARGET_IP}:53 -w ${SUBDOMAINS}`),
  command("hydra-ssh", "hydra -l {USER} -P {WORDLIST} -t 4 ssh://{TARGET_IP}"),
  command("john", `unshadow passwd shadow > unshadowed.txt\njohn --wordlist=${ROCKYOU} unshadowed.txt`),
  command("tee-out", "sudo nmap -sV -oN /tmp/nmap.txt {TARGET_IP}"),
];
const uses = wordlistsFrom(ARSENAL);

describe("wordlistsFrom", () => {
  it("reads the wordlist paths the Arsenal's commands pass after a flag, in the Arsenal's order", () => {
    expect(uses.map((u) => [u.tool, u.flag, u.joiner, u.path])).toEqual([
      ["gobuster", "-w", " ", MEDIUM],
      ["ffuf", "-w", " ", DIRS],
      ["gobuster", "-w", " ", SUBDOMAINS],
      ["john", "--wordlist", "=", ROCKYOU],
    ]);
  });

  it("takes no placeholder and no path outside a wordlists or SecLists folder", () => {
    expect(uses.some((u) => u.path.includes("{") || u.path === "/tmp/nmap.txt")).toBe(false);
  });

  it("takes no path a shell would need quoted", () => {
    expect(wordlistsFrom([command("odd", "ffuf -w /usr/share/wordlists/a$(id).txt -u x")])).toEqual([]);
    expect(wordlistsFrom([command("odd", "ffuf -w '/usr/share/wordlists/my list.txt' -u x")])).toEqual([]);
  });

  it("reads each command of a chained line on its own", () => {
    const [use] = wordlistsFrom([command("chain", `cd /tmp && sudo ffuf -u http://x/FUZZ -w ${DIRS}`)]);
    expect(use).toMatchObject({ tool: "ffuf", flag: "-w", path: DIRS });
  });
});

describe("suggestWordlist", () => {
  it("suggests what the Arsenal passes the typed tool after the typed flag (the First-version artboard)", () => {
    expect(suggestWordlist("ffuf -u http://forge.htb/FUZZ -w ", uses)).toBe(DIRS);
  });

  it("finds the artboard's wordlist in the built-in Arsenal", () => {
    expect(suggestWordlist("ffuf -u http://forge.htb/FUZZ -w ", wordlistsFrom(BUILTIN_LIBRARY))).toBe(DIRS);
  });

  it("picks the command that shares the most words with the line, then the Arsenal's order", () => {
    expect(suggestWordlist("gobuster dns -d forge.htb -w ", uses)).toBe(SUBDOMAINS);
    expect(suggestWordlist("gobuster dir -u http://forge.htb/ -w ", uses)).toBe(MEDIUM);
    expect(suggestWordlist("gobuster -w ", uses)).toBe(MEDIUM);
  });

  it("reads a flag joined by =", () => {
    expect(suggestWordlist("john --wordlist=", uses)).toBe(ROCKYOU);
    expect(suggestWordlist("john --wordlist ", uses)).toBeNull();
  });

  it("reads the last command of a chained line, past sudo", () => {
    expect(suggestWordlist("cd ~/forge && sudo ffuf -u http://forge.htb/FUZZ -w ", uses)).toBe(DIRS);
  });

  it("suggests nothing until the flag and its space are typed, and nothing once more is typed", () => {
    for (const typed of [
      "ffuf -u http://forge.htb/FUZZ -w",
      "ffuf -u http://forge.htb/FUZZ -w  ",
      "ffuf -u http://forge.htb/FUZZ -w /",
      "ffuf -u http://forge.htb/FUZZ -w /usr/share/x.txt ",
    ]) {
      expect(suggestWordlist(typed, uses), typed).toBeNull();
    }
  });

  it("suggests nothing for a tool, or a flag, the Arsenal passes no wordlist", () => {
    expect(suggestWordlist("feroxbuster -u http://forge.htb -w ", uses)).toBeNull();
    expect(suggestWordlist("ffuf -u http://forge.htb/FUZZ -H ", uses)).toBeNull();
    expect(suggestWordlist("hydra -l admin -P ", uses)).toBeNull();
    expect(suggestWordlist("-w ", uses)).toBeNull();
    expect(suggestWordlist("", uses)).toBeNull();
  });
});
