// Writes the corpus's synthetic recordings (README.md): byte streams shaped like what nmap, linPEAS, msfconsole and
// htop print to a terminal, built from the escape sequences those tools use, with test-net addresses and made-up
// hosts. Run it from anywhere with `node src-tauri/tests/emulator-corpus/synthetic.mjs`; it overwrites the .raw files
// beside it, so a change to one shows up as a diff of this file and of the recording.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ESC = "\x1b";
const CSI = `${ESC}[`;
const sgr = (...codes) => `${CSI}${codes.join(";")}m`;
const RESET = sgr(0);
const at = (row, col) => `${CSI}${row};${col}H`;
const crlf = (lines) => lines.map((line) => `${line}\r\n`).join("");

/** A prompt line as Raven's shell integration prints it (docs/specs/terminal.md §5.2), unsigned. */
const prompt = (command) =>
  `${ESC}]133;A\x07${sgr(1, 34)}kali${RESET}@${sgr(1, 34)}lab${RESET}:~$ ${ESC}]133;B\x07${command}\r\n${ESC}]133;C\x07`;
const commandEnd = (code) => `${ESC}]133;D;${code}\x07`;

function nmap() {
  const ports = [
    ["21/tcp", "open", "ftp", "vsftpd 3.0.3"],
    ["22/tcp", "open", "ssh", "OpenSSH 8.4p1 Debian 5+deb11u1 (protocol 2.0)"],
    ["80/tcp", "open", "http", "Apache httpd 2.4.56 ((Debian))"],
    ["139/tcp", "open", "netbios-ssn", "Samba smbd 4.6.2"],
    ["445/tcp", "open", "netbios-ssn", "Samba smbd 4.6.2"],
    ["3306/tcp", "open", "mysql", "MySQL 5.7.42-0ubuntu0.18.04.1"],
    ["8080/tcp", "filtered", "http-proxy", ""],
  ];
  const table = ports.map(([port, state, service, version]) =>
    `${port.padEnd(9)} ${state.padEnd(8)} ${service.padEnd(11)} ${version}`.trimEnd(),
  );
  return (
    prompt("nmap -sC -sV -p- 192.0.2.10") +
    crlf([
      "Starting Nmap 7.94SVN ( https://nmap.org ) at 2026-11-29 10:14 UTC",
      // A keypress while it runs prints a status line, and the next one overwrites it.
      "Stats: 0:00:41 elapsed; 0 hosts completed (1 up), 1 undergoing SYN Stealth Scan",
      "SYN Stealth Scan Timing: About 38.21% done; ETC: 10:16 (0:01:06 remaining)",
      "Nmap scan report for target.lab (192.0.2.10)",
      "Host is up (0.031s latency).",
      "Not shown: 65528 closed tcp ports (reset)",
      "PORT      STATE    SERVICE     VERSION",
      ...table.slice(0, 2),
      "| ssh-hostkey: ",
      "|   3072 aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99 (RSA)",
      "|   256 99:88:77:66:55:44:33:22:11:00:ff:ee:dd:cc:bb:aa (ECDSA)",
      "|_  256 01:23:45:67:89:ab:cd:ef:fe:dc:ba:98:76:54:32:10 (ED25519)",
      table[2],
      "|_http-title: Lab Intranet — Login",
      "| http-methods: ",
      "|_  Supported Methods: GET HEAD POST OPTIONS",
      "|_http-server-header: Apache/2.4.56 (Debian)",
      ...table.slice(3, 5),
      table[5],
      "| mysql-info: ",
      "|   Protocol: 10",
      "|   Version: 5.7.42-0ubuntu0.18.04.1",
      // Wider than the 80 columns the recording plays at, so it soft-wraps.
      "|   Capabilities flags: 65535 Some Capabilities: Speaks41ProtocolOld, SupportsTransactions, DontAllowDatabaseTableColumn, IgnoreSigpipes, LongColumnFlag, SupportsCompression",
      "|_  Salt: \\x1Fq7\\x0Bd>\\x7F\\x13Ny",
      table[6],
      "Service Info: Host: TARGET; OS: Linux; CPE: cpe:/o:linux:linux_kernel",
      "",
      "Host script results:",
      "| smb2-time: ",
      "|   date: 2026-11-29T10:16:02",
      "|_  start_date: N/A",
      "|_nbstat: NetBIOS name: TARGET, NetBIOS user: <unknown>, NetBIOS MAC: <unknown> (unknown)",
      "",
      "Service detection performed. Please report any incorrect results at https://nmap.org/submit/ .",
      "Nmap done: 1 IP address (1 host up) scanned in 98.62 seconds",
    ]) +
    commandEnd(0) +
    `${ESC}]133;A\x07${sgr(1, 34)}kali${RESET}@${sgr(1, 34)}lab${RESET}:~$ ${ESC}]133;B\x07`
  );
}

function linpeas() {
  const red = sgr(1, 31);
  const redYellow = sgr(1, 31, 103);
  const green = sgr(1, 32);
  const blue = sgr(1, 34);
  const cyan = sgr(1, 36);
  const magenta = sgr(1, 95);
  const section = (title) =>
    `${blue}╔══════════╣ ${green}${title}${RESET}\r\n`;
  const sub = (title) => `${blue}╠══╣ ${green}${title}${RESET}\r\n`;
  const link = (url) => `${blue}╚ ${cyan}${url}${RESET}\r\n`;
  const banner = [
    "                            ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄",
    "                    ▄▄▄▄▄▄▄             ▄▄▄▄▄▄▄▄",
    "             ▄▄▄▄▄▄▄      ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄",
    "         ▄▄▄▄     ▄ ▄▄▄▄▄▄▄▄ ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄",
  ];
  let out = prompt("./linpeas.sh") + banner.map((line) => `${green}${line}${RESET}\r\n`).join("");
  out += `\r\n    ${magenta}linpeas-ng${RESET} (a synthetic sample for Raven's emulator corpus)\r\n\r\n`;
  out += `${blue}LEGEND:${RESET}\r\n  ${redYellow}RED/YELLOW${RESET}: 95% a PE vector\r\n  ${red}RED${RESET}: You should take a look to it\r\n`;
  out += `  ${cyan}LightCyan${RESET}: Users with console\r\n  ${blue}Blue${RESET}: Users without console & mounted devs\r\n`;
  out += `  ${green}Green${RESET}: Common things (users, groups, SUID/SGID, mounts, .sh scripts, cronjobs)\r\n\r\n`;
  out += section("System Information");
  out += sub("Operative system");
  out += link("https://book.hacktricks.wiki/en/linux-hardening/privilege-escalation/index.html#kernel-exploits");
  out += `Linux version ${redYellow}4.15.0-20-generic${RESET} (buildd@lgw01-amd64-039) (gcc version 7.3.0 (Ubuntu 7.3.0-16ubuntu3)) #21-Ubuntu SMP Tue Apr 24 06:16:15 UTC 2018\r\n`;
  out += `Distributor ID:\tUbuntu\r\nDescription:\tUbuntu 18.04.6 LTS\r\nRelease:\t18.04\r\nCodename:\tbionic\r\n\r\n`;
  out += sub("Sudo version");
  out += `Sudo version ${redYellow}1.8.21p2${RESET}\r\n\r\n`;
  out += sub("PATH");
  out += `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${red}/tmp${RESET}\r\n\r\n`;
  out += section("Processes, Crons, Timers, Services and Sockets");
  for (let pid = 1; pid <= 40; pid++) {
    const user = pid % 7 === 0 ? `${red}root${RESET}` : pid % 3 === 0 ? `${cyan}www-data${RESET}` : "root";
    const command = pid % 11 === 0
      ? `${redYellow}/usr/bin/python3 /opt/backup/run.py --config /etc/backup.conf${RESET}`
      : `/usr/sbin/service-${pid} --daemon --pidfile /run/service-${pid}.pid`;
    out += `${user.padEnd(user === "root" ? 9 : user.length + 1)} ${String(pid * 37).padStart(6)}  0.${pid % 10}  0.${(pid * 3) % 10} ${command}\r\n`;
  }
  out += "\r\n";
  out += section("Interesting Files");
  out += sub("SUID - Check easy privesc, exploits and write perms");
  out += link("https://book.hacktricks.wiki/en/linux-hardening/privilege-escalation/index.html#sudo-and-suid");
  for (const [mode, path, note] of [
    ["-rwsr-xr-x", "/usr/bin/passwd", ""],
    ["-rwsr-xr-x", "/usr/bin/sudo", `  --->  ${redYellow}check_if_the_sudo_version_is_vulnerable${RESET}`],
    ["-rwsr-xr-x", "/usr/bin/pkexec", `  --->  ${redYellow}Linux4.10_to_5.1.17(CVE-2019-13272)/rhel_6(CVE-2011-1485)/Generic_CVE-2021-4034${RESET}`],
    ["-rwsr-xr-x", "/usr/bin/find", `  --->  ${redYellow}GTFOBins${RESET}`],
    ["-rwsr-sr-x", "/opt/tools/backup", `  --->  ${red}Unknown SUID binary!${RESET}`],
  ]) {
    out += `${mode} 1 root root ${String(path.length * 1337).padStart(7)} Jan 15  2024 ${path}${note}\r\n`;
  }
  out += "\r\n";
  out += sub("Searching passwords in config PHP files");
  out += `/var/www/html/config.php:$db_pass = '${redYellow}SyntheticOnly-NotARealPassword${RESET}';\r\n`;
  // Wider than the screen, with colour carried across the wrap.
  out += `${red}/home/labuser/.bash_history:mysql -u root -pSyntheticOnly-NotARealPassword -h 127.0.0.1 -e "select * from users where admin = 1"${RESET}\r\n`;
  out += commandEnd(0);
  return out;
}

function msfconsole() {
  const ul = sgr(4);
  const prompt6 = (module) =>
    module ? `${ul}msf6${RESET} exploit(${sgr(1, 31)}${module}${RESET}) > ` : `${ul}msf6${RESET} > `;
  const banner = [
    "                                                  ",
    "     .~+P``````-o+:.                                      -o+:.",
    ".+oooyysyyssyyssyddh++os-`````                        ```````````````          `",
    "+++++++++++++++++++++++sydhyoyso/:.````...`...-///::+ohhyosyyosyy/+om++:ooo///o",
    "++++///////~~~~///////++++++++++++++++ooyysoyysosso+++++++++++++++++++///oossosy",
    "--.`                 .-.-...-////+++++++++++++++////////~~//////++++++++++++///",
    "                                `...............`              `...-/////...`",
    "",
    "       =[ metasploit v6.4.38-dev                          ]",
    "+ -- --=[ 2466 exploits - 1273 auxiliary - 431 post       ]",
    "+ -- --=[ 1478 payloads - 49 encoders - 13 nops           ]",
    "+ -- --=[ 9 evasion                                       ]",
    "",
    "Metasploit Documentation: https://docs.metasploit.com/",
    "",
  ];
  // Readline echoes what is typed, and redraws the line when the user edits it.
  const typed = (text) => [...text].join("");
  let out = prompt("msfconsole -q -x 'banner'") + crlf(banner);
  out += prompt6() + typed("search type:exploit samba") + "\r\n";
  out += crlf([
    "",
    "Matching Modules",
    "================",
    "",
    "   #  Name                                          Disclosure Date  Rank       Check  Description",
    "   -  ----                                          ---------------  ----       -----  -----------",
    `   0  exploit/linux/samba/${sgr(45)}samba${RESET}_symlink_traversal      2010-02-04       normal     No     ${sgr(45)}Samba${RESET} Symlink Directory Traversal`,
    `   1  exploit/multi/samba/usermap_script             2007-05-14       ${sgr(32)}excellent${RESET}  No     ${sgr(45)}Samba${RESET} "username map script" Command Execution`,
    `   2  exploit/linux/samba/is_known_pipename          2017-03-24       ${sgr(32)}excellent${RESET}  Yes    ${sgr(45)}Samba${RESET} is_known_pipename() Arbitrary Module Load`,
    "",
    "",
    "Interact with a module by name or index. For example info 2, use 2 or use exploit/linux/samba/is_known_pipename",
    "",
  ]);
  // A typo, fixed with backspaces and a cursor move, as readline redraws it.
  out += prompt6() + "use 22" + "\b \b" + "\b\b" + `${CSI}K` + "2" + "\r\n";
  out += `[${sgr(1, 34)}*${RESET}] No payload configured, defaulting to cmd/unix/interact\r\n`;
  out += prompt6("linux/samba/is_known_pipename") + "set RHOSTS 192.0.2.10\r\nRHOSTS => 192.0.2.10\r\n";
  out += prompt6("linux/samba/is_known_pipename") + "show options\r\n";
  out += crlf([
    "",
    "Module options (exploit/linux/samba/is_known_pipename):",
    "",
    "   Name            Current Setting  Required  Description",
    "   ----            ---------------  --------  -----------",
    "   RHOSTS          192.0.2.10       yes       The target host(s), see https://docs.metasploit.com/docs/using-metasploit/basics/using-metasploit.html",
    "   RPORT           445              yes       The SMB service port (TCP)",
    "   SMB_FOLDER                       no        The directory to use within the writeable SMB share",
    "   SMB_SHARE_NAME                   no        The name of the SMB share containing a writeable directory",
    "",
    "",
    "Exploit target:",
    "",
    "   Id  Name",
    "   --  ----",
    "   0   Automatic (Interact)",
    "",
  ]);
  // Up arrow recalls the last line: readline returns to the line's start, clears it and draws the old one.
  out += prompt6("linux/samba/is_known_pipename") + "\r" + `${CSI}K` + prompt6("linux/samba/is_known_pipename") + "show options";
  out += `\r${CSI}${"msf6 exploit(linux/samba/is_known_pipename) > ".length}C${CSI}K` + "run";
  return out;
}

function htop() {
  const cols = 100;
  const rows = 30;
  const bar = (row, label, used, total, colours) => {
    const width = 40;
    let filled = "";
    let count = 0;
    for (const [code, share] of colours) {
      const n = Math.round((share / total) * width);
      filled += sgr(code) + "|".repeat(n);
      count += n;
    }
    const text = `${used}`;
    const room = width - count - text.length;
    return `${at(row, 1)}${sgr(36)}${label}${sgr(1, 30)}[${filled}${" ".repeat(Math.max(0, room))}${sgr(1, 30)}${text}]${RESET}`;
  };
  const frame = (tick) => {
    let out = "";
    out += bar(1, "  0", `${12 + tick}.4%`, 100, [[32, 10 + tick], [31, 2]]);
    out += bar(2, "  1", `${4 + tick}.0%`, 100, [[32, 3 + tick], [34, 1]]);
    out += bar(3, "Mem", `${1.2 + tick / 10}G/3.8G`, 100, [[32, 30], [34, 4], [33, 10]]);
    out += bar(4, "Swp", "0K/2.0G", 100, []);
    out += `${at(1, 52)}${sgr(36)}Tasks: ${sgr(1, 36)}${41 + tick}${RESET}${sgr(36)}, ${sgr(1, 32)}112${RESET}${sgr(36)} thr; ${sgr(1, 32)}1${RESET}${sgr(36)} running${CSI}K`;
    out += `${at(2, 52)}${sgr(36)}Load average: ${sgr(1)}0.${tick}8 ${RESET}${sgr(36)}0.21 0.09${CSI}K`;
    out += `${at(3, 52)}${sgr(36)}Uptime: ${sgr(1)}03:1${tick}:42${RESET}${CSI}K`;
    out += `${at(6, 1)}${sgr(30, 42)}${"    PID USER       PRI  NI  VIRT   RES   SHR S  CPU% MEM%   TIME+  Command".padEnd(cols)}${RESET}`;
    const procs = [
      [1, "root", "S", "0.0", "/sbin/init"],
      [412, "root", "S", "0.0", "/lib/systemd/systemd-journald"],
      [733, "www-data", "S", `${1 + tick}.3`, "/usr/sbin/apache2 -k start"],
      [801, "mysql", "S", "0.7", "/usr/sbin/mysqld"],
      [1337, "labuser", "R", `${8 + tick}.1`, "htop"],
      [2048, "root", "S", "0.0", "/usr/sbin/sshd -D"],
      [3120, "root", "S", "0.0", "/usr/bin/python3 /opt/backup/run.py --config /etc/backup.conf --verbose --log-file /var/log/backup.log"],
    ];
    procs.forEach(([pid, user, state, cpu, command], i) => {
      const selected = i === 4;
      const line = `${String(pid).padStart(7)} ${user.padEnd(9)}  20   0  ${String(160 + pid % 97).padStart(4)}M ${String(9 + i).padStart(4)}M ${String(7 + i).padStart(4)}M ${state} ${cpu.padStart(5)}  0.${i}  0:0${tick}.${i}0 ${command}`;
      // A long command is cut at the screen's edge, never wrapped. A row it fills gets no erase after it: xterm.js and
      // libghostty-vt disagree on Erase in Line with a wrap pending (RAV-146), and the corpus holds only what they agree on.
      const cut = line.slice(0, cols);
      const rest = cut.length < cols ? `${CSI}K` : "";
      out += at(7 + i, 1) + (selected ? sgr(30, 46) + cut.padEnd(cols) + RESET : cut + rest);
    });
    out += `${at(rows, 1)}${sgr(30, 46)}F1${RESET}Help  ${sgr(30, 46)}F2${RESET}Setup ${sgr(30, 46)}F3${RESET}Search${sgr(30, 46)}F4${RESET}Filter${sgr(30, 46)}F5${RESET}Tree  ${sgr(30, 46)}F6${RESET}SortBy${sgr(30, 46)}F9${RESET}Kill  ${sgr(30, 46)}F10${RESET}Quit${CSI}K`;
    return out;
  };
  // htop enters the alternate screen, hides the cursor, clears, and redraws only what changes on each tick.
  return prompt("htop") + `${CSI}?1049h${CSI}22;0;0t${CSI}1;${rows}r${CSI}?25l${CSI}H${CSI}2J` + frame(0) + frame(1) + frame(2);
}

const recordings = { "nmap.raw": nmap(), "linpeas.raw": linpeas(), "msfconsole.raw": msfconsole(), "htop.raw": htop() };
for (const [name, text] of Object.entries(recordings)) {
  writeFileSync(join(here, name), Buffer.from(text, "utf8"));
}
