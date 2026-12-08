# Raven Reports: design

> **Kept current** (written 2026-11-11; last brought up to date 2026-11-13). Everything here is built. The PDF and .7z export shipped with RAV-28 as Typst compiled in the app (docs/adr/0002); screenshots directly on findings, requested after this was written, shipped with RAV-26. This spec records why the feature was built this way, and it describes what the app does now. When a merge changes behaviour it describes, the spec is updated through an owner-approved issue.

Date: 2026-11-11. Branch: `feat/reports`.

**Amended 2026-11-12 (rework round, §10).** After the owner tried Plan A, §10 replaces the parts it names: the outline becomes a tab row (§4.1), target pages become numbered steps (§5.1, §5.2), the AD set opens with an attack-path table (§5.5), appendices return as first-class pages (§5.6, §5.7), and the summary, scope and service tables are generated (§5.5). Where §10 and an earlier section disagree, §10 wins.

## 1. Intent

Raven's fourth job (PRODUCT.md) is to "produce a polished report afterwards from what was recorded". The Report section is still a placeholder (`src/features/engagements/sections.tsx`, "Report arrives in phase 3"). This round builds it.

The first target is the **OSCP+ exam report**: a PDF uploaded within 24 hours of the exam ending. The owner has never written a pentest report. During the exam they only capture (log entries, screenshots, flags, notes) and move fast. Afterwards they sit down once and write. Raven's job in that window is to do every clerical part — gathering, ordering, formatting, numbering, checking against OffSec's rules — so the owner spends the time writing explanations, not hunting and pasting.

The original desktop spec (`2026-11-03-raven-desktop-design.md`, phase 3) planned this and asked that it be **done before the exam so the owner has practised with it**. Practice runs happen on lab and exam-sim engagements.

## 2. What OffSec grades (binding)

From the current OSCP+ Exam Guide (help.offsec.com article 360040165632):

- **Format:** PDF only, named `OSCP-OS-XXXXX-Exam-Report.pdf` (OS-XXXXX is the OSID; case-sensitive), inside an unpassworded `OSCP-OS-XXXXX-Exam-Report.7z`, at most 200 MB. Uploaded at upload.offsec.com, where the owner checks the MD5 shown against the local file.
- **Reproducible:** every step, command and console output, so a technically competent reader can replicate the attack. Insufficient documentation loses points. Nothing can be sent later.
- **Exploit code:** an unmodified exploit gets only its URL. A modified one needs the modified code, the original URL, any shellcode generation command, the changes highlighted, and an explanation of each change. Scripts and PoCs go in the PDF as text.
- **Proof:** each `local.txt` and `proof.txt` in a screenshot showing the file's contents (`type`/`cat` from an interactive shell, in its original location) **and** the target's IP (`ipconfig`, `ifconfig` or `ip addr`). A web shell earns zero. Missing proof in a screenshot means zero for that target.
- **Order:** targets are graded in the order they appear in the report.
- **Exam layout:** three standalone machines (20 points each: 10 foothold, 10 privesc) and one AD set of three machines (40 points).
- **Metasploit:** usable on one target only; the report should say which.
- **No AI help:** LLMs are banned as third-party help.

## 3. Goals, non-goals, anti-goals

**Goals**
- Open Report and a draft already exists for every target. The owner writes and trims; they never start from a blank page.
- Everything Raven knows is filled in: candidate details, the file name, services, commands with output, screenshots with numbered captions, proofs, the proof table, the Metasploit target, the AD chain, house cleaning.
- Every OffSec rule Raven can check is checked, per target, in plain words, before export.
- Export writes the correctly named PDF (and .7z) in one action.
- Fast and keyboard-first, as everywhere in Raven.

**Non-goals (this round)**
- Client report specifics (findings-first layout with an executive risk summary, branding, cover, logo). They come after the exam and reuse this machinery; this round already reports vulnerabilities, fixes and what was tested per target (5.4).
- A personal findings library.
- Report templates or themes beyond the one house style.
- Collaboration, comments, version history beyond undo.

**Anti-goals (a failure even if it works)**
- Any AI or "suggested wording" for the owner's prose. OffSec bans it; the words are the owner's.
- Any extra action required **during** the exam to make the report work. Capture stays exactly as it is.
- Private content (private log entries, private notes, finding lessons, private ruled-out items and attempts, operator-kind attempt reasons) reaching the page, the rail or the PDF.
- A report that looks finished but would score zero (a missing proof or IP) without Raven saying so loudly.
- Copying evidence into the document so it goes stale or doubles the database size (see 6.2).

## 4. The Report view

The owner chose the "Page with an evidence rail" layout. Sketch: [report-page-and-rail.html](https://github.com/raven-workspace/raven/blob/b78787e7b42921c700972ef82817a3474aab4a9f/docs/specs/mocks/report-page-and-rail.html) (1440×900, first viewport only). It is the composition the build matches; the build owes the responsive page, content below the fold and every state.

It lives at the engagement's **Report** section (sidebar, its existing number key). It is a full section view inside the engagement, with Raven's title bar and sidebar.

### 4.1 Regions

**Status cells (top).** Labelled cells, as the existing status strip: **Report**, the file name (`OSCP-OS-48213-Exam-Report.pdf`); **Due in**, time left until the 24-hour deadline (from the exam end; see 6.6); **Targets ready** (`2/6`); and **To do**, the count of open checks, which moves focus to them. **Export PDF** is the view's one primary action, at the right of the tab row (10.1).

**Tab row (top of the page pane).** The left outline of the first build is gone; §10.1 describes the row as built.
- One tab each for *Front matter*, every target in grading order (each standalone host, then the AD set as one tab), *Closing*, free pages and appendix pages. Each tab shows its state in small text (`ready`, `N to do` in amber, `not started`).
- *The open tab's checks* (6.5) are its report checklist, labelled **To do**, in plain words, at the top of the evidence column. Clicking a check scrolls the page to the place it concerns and focuses it.
- *Appendices:* only pages the owner adds with **+ Page** (5.6), lettered A, B… in tab order. Nothing is moved into an appendix automatically.
- Targets and pages are reordered with ⌥←/⌥→ on the focused tab. The order of the targets is the grading order.

**Page (centre).** A light page on Ink's black, styled as the PDF will look (house style, 4.3). The owner types directly on it. It shows one target (or one front-matter part, or one page) at a time: the tab that is open. Evidence blocks (commands with output, screenshots with captions, flags) sit on the page as non-editable blocks the owner can move, remove or insert between; prose is freely editable around them.

**Evidence rail (right, ~320px).** Tabs for the current target:
- *Unused* (with count): this target's non-private log entries that are not on the page, newest first or time order (builder's call, with a sort toggle per DESIGN.md). Each row has **Insert** (at the cursor; also ⌘↵ on the focused row).
- *Notes:* the host's field notes (and the engagement note), read-only, with lines copyable. Open threads (`? ` lines) are marked.
- *Creds:* credentials and access grants relevant to this host (source host or works-on), read-only.

### 4.2 Keys

Keyboard-first, listed in the Shortcuts sheet (`usePageShortcuts`), not a hint row:
- ←/→ on the tab row moves between tabs (`J`/`K` do the same from anywhere in the view); ↵ opens.
- ⌥1/⌥2/⌥3 move focus to the tabs, the page and the evidence column.
- On a focused evidence block on the page: **Backspace/Delete removes it to Unused** (with undo), ⌥↑/⌥↓ moves it.
- In the rail: ↵/⌘↵ inserts the focused entry at the page cursor.
- Export has no shortcut: **Export PDF** is a button.
- Standard editor keys inside the page (⌘B, ⌘Z/⇧⌘Z, lists, code).

### 4.3 House style (the PDF and the page)

The owner's own clean house style, not a copy of OffSec's Word template:
- Light paper, near-black ink, Jost for text and Ioskeley Mono Term for commands, output and code, on the page and in the PDF. One accent colour used sparingly (it must work on paper and in greyscale print; Ink's lime is a screen colour, so the paper accent is a darker relative or a neutral — decided in the style round).
- Section structure: see 5.7 (the outline is binding). Since 2026-11-11 the authority is **OffSec's own sample report** (v2.0, the owner's copy, kept outside the repo): the report follows its section order, its numbering (1, 1.1, 4.1.3) and its heading wording ("Target #1 – <IP>", "Initial Access – <vulnerability>", "Vulnerability Explanation:", "Port Scan Results"), so a grader reads the layout they expect. PEN-200 Module 5 and the owner's Field Manual `05-Reporting` notes add what the sample leaves out (appendices for long content, testing considerations, what was tested). The third-party template the owner used before is no longer used. Raven keeps its own visual house style; only the structure and wording follow the sample.
- Headings are numbered at render time from the outline order, never stored: moving a target renumbers everything after it.
- Cover: the report title over a rule, then Candidate, OSID, Email and Date. No page header. Every page after the cover has a footer: "OSCP-<OSID> Exam Report" at the left and "N of M" at the right. A table of contents after the cover.
- A command and its output are two code blocks, the command first, with no prompt; long lines wrap, never clip. Screenshots fit the page width with "Figure N." captions, numbered across the document.
- **A short style round comes before the export work:** two or three page-style mockups (title page, a target section with code and a screenshot, the proof table) in the decision page, owner picks one. The page in the editor and the PDF share that one stylesheet.

### 4.4 Narrow windows

The owner's real window is about 1400px wide in WKWebView, often with the sidebar expanded.
- From 1200px of pane width the evidence column always sits beside the page.
- From 1000px to 1200px the column is the owner's to open and close (E and the **Evidence** button at the right of the tab row); open, it docks beside the page and the sheet narrows.
- Under 1000px the open column is a drawer over the page. The tab row stays and scrolls; there is no target picker.
- The page is a US Letter sheet at the PDF's measure (design spec §5.7, RAV-255): the export's page and margins at 1pt = 1.4px, so 857px wide with 87px margins and a 683px text measure, centred in its pane. A narrower pane shrinks the sheet and keeps the margins; it never scales its type with width.
Use container queries on the pane (DESIGN.md layout rule 6).

### 4.5 States

- **No report yet:** opening Report creates it (6.1) and builds the draft; there is no empty "create report" step. If the engagement has no hosts, an EmptyState says so.
- **Report details missing** (name, OSID, email): Details is the first part of the Front matter tab, and its checks put the tab in `N to do`; the file name in the strip shows `OSCP-OS-?????-Exam-Report.pdf` in amber.
- **Target not started** (no log entries): its page says so in one line; it still appears in the outline and the PDF (with whatever exists), and its checks fail.
- **Evidence changed after it was placed** (entry edited in the Log): blocks are the page's own copies (6.2), so the page keeps what it holds until the owner uses **Refresh from log**. **Entry deleted or made private:** the block stays as it is and raises a failing check ("A block on the page comes from an entry that is now private" / "was deleted"); such a block offers no Refresh, and the owner deletes it from the block menu.
- **Export running / done / failed:** see 6.7.
- **Loading / error:** standard `LoadingState` / `ErrorState`.

## 5. The smart draft

When a target's page is first opened (or the report is first created), Raven builds that target's draft once. After that, the owner's page is the source of truth; Raven never rebuilds it silently.

**Add new evidence** (per target) is the only re-run, for when the owner logged more after starting. It never removes or rewrites anything on the page: it takes entries that now qualify under 5.1 and aren't on the page or deliberately removed, and adds each as a numbered step at the end of its phase, adding the phase heading and "Steps to reproduce:" when missing. There are no prose slots: a step opens with a sentence from the entry (11.3).

**Draft layout.** A section's stored meta records the layout version its draft was built with. When the layout changes (2026-11-11: the move to OffSec's sample structure is layout 2), a section saved with an older or missing layout is rebuilt from scratch the first time it opens. The owner confirmed nothing written before layout 2 needed keeping, so there is no carry-over and no rendering of the old layout. Entries the owner removed to Unused are remembered and not re-added. It shows what it added and supports undo. There is no "throw the page away and regenerate" action.

### 5.1 What lands on the page

Per target, the draft places only entries that moved the attack on (§10.2): access grants, hops, flags (with their companions) and the steps of findings linked to the host. Checklist-goal evidence and service-confirming entries stay in the evidence column, and port scans are not steps (the port table covers them). A screenshot whose time falls just after a placed entry comes along with it.
- **Left out (in the evidence column):** entries with a failed attempt linked (`failed_attempts.log_entry_id`), "returned nothing" entries, notes, and anything not matched above. Failed attempts are still reported, in Also tested (5.4).
- **Never anywhere:** private entries.

**The split:** each placed entry falls in a phase: Initial access, Privilege escalation, Lateral movement, Domain compromise or Post-exploitation. The first entry that granted user-level access (or the first `local.txt` flag) closes Initial access, with the local flag at its end; everything after it up to and including the root/SYSTEM/admin access is Privilege escalation; the proof flag and every step after the admin access are Post-exploitation. Where the target was entered via a hop rather than its own foothold (AD set), the hop is the foothold.

### 5.2 What else is filled

The draft is a plain document (§11.1), written by `buildPlainTarget` (`src/engines/report/plain.ts`):
- **Machine heading:** "<name> (<IP>)", numbered from the tab order (4.N; 5.N in the AD set). Sub-headings are unnumbered.
- **Result line** under the heading: "**Result:** <access>. <flags>." from the host's access grants and flags, as a plain paragraph.
- **Service enumeration:** a table with Port (`445/tcp`), Service, Version and Notes, one row per open service in port order; Notes is empty for the owner. The scan's open-port lines follow it.
- **Each step** is a numbered list item: a sentence (the entry's observations when written, else its title as a sentence: "Read local.txt:" for a flag), then the command as one code block and its output as another, with no prompt. Output over 12 lines keeps its first and last four lines and every proving line, with "[… N lines omitted …]" in each gap; trimming never changes the log entry, and the owner edits the copy freely.
- **Each screenshot:** a figure, the image and its editable caption.
- **Flags:** the flag's step, its value and its proof, closing its phase.
- **Exploits:** `finding_files` carry **modified** (yes/no) and **original URL**, editable in the finding's Files section. Under a finding's labelled lines, "Exploit code:" prints a modified file as its code with "Modified from <URL>:", and an unmodified one as "Public exploit from <URL>, used without changes." The finding's exploit notes follow. The check in 6.5 asks for each change to be explained.
### 5.3 Which targets

- **Exam-sim engagements:** every standalone host is a target; hosts with `ad_set` form the one AD set target, as the existing progress counts do.
- **Lab engagements:** the owner picks which hosts are in the report (the "Hosts in this report" checkboxes in Report details; default: hosts with at least one flag). Each is a standalone target. If any hosts have `ad_set`, they group as an AD set target the same way.
- **Client engagements:** the Report section shows a one-line EmptyState ("Client reports come after the exam") this round.

### 5.4 Written as a real engagement report

The owner's rule (2026-11-11): treat the exam report as a real pentest report. What didn't work is reported too, because it gives the client coverage assurance and shows a complete testing methodology. The only things left out are private ones; a failed attempt whose reason is **operator** (the owner's own inexperience) is private by design and never appears.

So each target section also carries, generated from live data and editable around:
- **Vulnerabilities:** for each finding linked to the host, the sample's labelled lines: **Vulnerability Explanation:** (the description), **Vulnerability Fix:** (the remediation, as a list of distinct steps), **Severity:** (with the CVSS vector where set), then **Steps to reproduce the attack:** with an empty prose slot for a short summary. It sits at the top of the sub-section it enabled (Initial Access or Privilege Escalation, by the finding's steps, or the owner moves it), before the walkthrough, and its title names that sub-section: "Initial Access – <finding title>". With no finding the heading is the phase name alone. Lessons stay private; references are listed in the References section.
- **Also tested** (the slim form of "Tested, not exploited"): one line per item, "<what> on <port>: <reason words>" (the port only when the item names one), with no commands and no steps: a client wants to know it was tested, not how to repeat a non-issue. The items are the target's non-private failed attempts (reason kind as plain words: "blocked by a control", "precondition not met", "no access", then the reason text) and non-private ruled-out items. It closes the target, after Post-Exploitation and Additional findings (task 17), and is left out when there is nothing to list. A failed attempt's log entry can still be inserted as full evidence from Unused where showing the command helps.
- There is no per-service coverage table on the page: the Port Scan Results table says what was open, the steps say what was exploited, Also tested says what was tried. Coverage is still derived (findings, attempts, ruled-out items, service verdicts) for the "untested service" check.

Engagement-level failed attempts and ruled-out items with no host go in a report-level **Also tested** section in the Closing tab, as a table: Tested | Why it went nowhere.

New checks (6.5), soft: a service with no result ("not tested") and a finding with an empty description or remediation.

### 5.5 Report-level sections

- **Report details:** candidate name, email, OSID; report title; report date. (The exam date was dropped on 2026-12-02, RAV-257: nothing printed it.) Name and email default from Settings (a new "Report details" group; OSID too), and are editable per report.
- **1 OffSec Certified Professional Exam Report:** 1.1 Introduction, 1.2 Objective and 1.3 Requirements, filled from one Settings default (empty until the owner pastes their wording once; a line reading Introduction, Objective or Requirements starts that part, and text before any such line is the introduction). A part with no text is an empty slot. Raven writes none of it.
- **2 High-Level Summary:** the four prose slots in the course's order, as labelled empty placeholders only: what the engagement was; hardening observed (things done well); vulnerabilities and trends; wrap-up. The rail surfaces "blocked by a control" attempts for the "done well" slot. Then **2.1 Recommendations**, an empty prose slot. There is no generated table here: the scope is in 3.1 and each exploited system is told in its own target section.
- **Testing considerations:** one prose slot for anything that affected testing (course §5.2.4), placeholder naming positive, neutral and negative outcomes (e.g. VPN drops, machine reverts, time). It is kept because the course asks for it, but it is exported only when the owner wrote something.
- **3 Methodologies:** the Settings methodology text (written once) as the opening paragraphs, then 3.1 Information Gathering, 3.2 Service Enumeration, 3.3 Penetration, 3.4 Maintaining Access and 3.5 House Cleaning, each an empty prose slot, plus three generated facts: under 3.1 the scope line ("Exam network: <IPs>"), under 3.3 one line naming the Metasploit target (or "Metasploit was not used"), under 3.5 the cleanup list (item, host, removed or open).
- **5 Active Directory Set:** opens with the **attack-path table** (Step, From, Technique, To, Access gained), generated from `hops` and `access_grants`. Then each machine in turn, "5.N <name> (<IP>)", with its own Result line and port table, and its phases named by how it was entered: **Initial access: <title>** (the first machine), **Lateral movement** (entered by a hop) or **Domain compromise** (the DC), then Privilege escalation if any, then **Post-exploitation** (its flags and what was found after admin: dumped credentials, the next pivot).
- There are no generated appendices. Flags sit inline with their proof, Metasploit and house cleaning are told in Methodologies, and the tools used show in the commands themselves.

### 5.6 Appendices for content too long to sit inline (binding)

PEN-200 Module 5 (§5.2.6–5.2.7, pp.110–113): the appendices hold material the report needs but that would interrupt the reading if placed inline: long lists of compromised users or affected areas, large proof-of-concept code, expanded methodology or technical write-ups, and an extended attack narrative. Evidence that is simple goes inline; otherwise it goes in an appendix, and the body summarises and references it. The exam guide adds that scripts and PoCs must be in the PDF as text, so moving something out never means leaving it out.

Appendices are pages the owner makes (§10.4, §11.5): **+ Page → Appendix page**, lettered A, B, C… in tab order. Nothing is generated into an appendix and nothing moves there automatically.

- **Move to appendix** in a block's ⋯ menu moves that block, whole, to the end of an appendix page the owner picks (or a new one). No reference is left in its place and nothing splits; the owner writes the summary and the reference in the body.
- **Suggested moves (soft check):** a code block over 60 lines gets a check suggesting the owner move it to an appendix page. Raven never moves anything by itself.
- Moved content keeps its checks: a modified exploit on an appendix page still needs its explanation.

### 5.7 Report outline (binding)

The outline follows OffSec's sample report. Numbers are computed from the outline order.

1. Cover, then table of contents.
2. **1 OffSec Certified Professional Exam Report:** 1.1 Introduction, 1.2 Objective, 1.3 Requirements.
3. **2 High-Level Summary:** the summary prose slots; 2.1 Recommendations.
4. Testing considerations (exported only when written).
5. **3 Methodologies:** 3.1 Information Gathering (scope line), 3.2 Service Enumeration, 3.3 Penetration (Metasploit line), 3.4 Maintaining Access, 3.5 House Cleaning (cleanup list).
6. **4 Independent Challenges**, the standalone targets in grading order. Each is **4.N <name> (<IP>)** with the Result line, then unnumbered sub-headings:
   - Service enumeration: the port table, then the scan;
   - Initial access: <title>: the finding's labelled lines, "Steps to reproduce:", the numbered steps, then the local flag closing the phase;
   - Privilege escalation: <title>: the same. One finding per heading: a second finding that enabled the same phase gets its own heading with its own steps;
   - Post-exploitation: the proof flag with its proof (the flag's companions: a command printing it, a screenshot taken with it), then any steps after admin access;
   - Additional findings (not on the path to root): findings that enabled no phase (info/low observations, unlinked ones), info last;
   - Also tested, closing the target.
   A sub-section with nothing in it is left out.
7. **5 Active Directory Set:** the attack-path table, then 5.N <name> (<IP>) per machine (Initial access or Lateral movement or Domain compromise, Privilege escalation, Post-exploitation).
8. Free pages the owner adds (+ Page), numbered as body sections after the targets.
9. Also tested at engagement level, if any.
10. Appendix pages, added by hand (5.6), lettered A, B, C… after the targets in tab order.
11. Further information (optional; omitted when empty).
12. References (cited, authoritative sources; built from findings' `refs` and links the owner adds; omitted when empty).

## 6. How it works

### 6.1 Data

New tables via a migration (backup first, per the data-safety rule). Names are the builder's; the shape:
- **reports** (one per engagement for now; the schema allows more later): engagement, candidate name, email, OSID, title, meta (JSON), created/updated, exported-at. There is no kind column.
- **report_sections**: report, kind (`details`, `introduction`, `summary`, `considerations`, `methodology`, `target`, `ad`, `engagement-tested`, `further`, `references`, `page`), target key (host id, `ad-set`, or a page's own id), position (grading order for targets), the editor document (ProseMirror JSON), meta, draft-built-at. The `appendix-*` kinds are still accepted (`KINDS` in `src-tauri/src/reports.rs`) so old rows load, but Raven no longer creates them, and the view hides them.
- Settings gains the owner's default name, email, OSID and methodology text.

### 6.2 Every block is the page's own copy

The first build referenced evidence live; §10.8 and §11 replaced that. When a block is placed, its content is copied onto the page and is freely editable there; the log entry and the finding never change. Each block keeps its `source` (`src/engines/report/page/source.ts`) and offers **Refresh from log** (or "from finding", "from Raven") in its menu, which regenerates the block from the source's current data, asks first when the block was edited, and can be undone. Later log edits don't reach the report unless refreshed. Generated tables (ports, scope, findings, attack path, Also tested, cleanup, references) are ordinary tables. Screenshots are figures whose image is fetched by attachment id (`AttachmentImage`).

### 6.3 Editor

**ProseKit** (MIT, headless, ProseMirror-based, React support) is approved by the owner as the one new dependency for this round. It is styled entirely with Raven's tokens (the page uses the house style; editor chrome uses Ink). Custom node views render the evidence and generated nodes with React. Content saves automatically (debounced) like field notes.

Required editing: paragraphs, headings (within the section's fixed structure), bold/italic/inline code, bulleted and numbered lists, code blocks (for text the owner writes, distinct from evidence blocks), links, and moving/removing evidence blocks. Tables beyond the generated ones are not needed this round.

Owner addition (2026-11-11): every block has a **drag handle** (ProseKit block handle + drop indicator) so blocks, especially screenshots placed by timestamp, can be dragged to the right spot; and a **formatting toolbar** (bold, italic, inline code, link, lists, code block, undo/redo) pinned to the top of the page pane.

No slash-menu AI, autocomplete or "improve writing" of any kind.

### 6.4 Rail data

- *Unused* = host-linked, non-private log entries not referenced by any node on this target's page.
- *Notes* = the host's field note (and the engagement note), non-private only. Read-only here; editing stays in `N`.
- *Creds* = non-private credentials and access grants tied to the host.

### 6.5 Checks

Per target, computed live, each a plain sentence that names what's wrong and how to fix it. "Ready" means no failing check. At least:
- **Proof present:** every flag the target is expected to have exists as a flag entry and is on the page. **Expected flags** are a per-machine setting, shown and edited in the open tab's report checklist: standalone machines default to `local.txt` and `proof.txt`; each machine in the AD set defaults to `proof.txt` only. The owner adjusts it when a machine differs (OffSec doesn't publish a fixed rule per AD machine). There is no proof table.
- **Proof shows the IP:** the flag's proof text includes `ipconfig`/`ifconfig`/`ip a(ddr)` output containing the host's IP, **and** the flag has a screenshot. (Raven can't read the image; the text check plus "has a screenshot" is the proxy, and the check's wording says so.)
- **Proof from an interactive shell:** warn if the flag entry looks like it came from a web request (an HTTP entry) rather than a shell.
- **Every command has its output:** each command block on the page has output, or the entry is marked "returned nothing".
- **Every step is explained:** no evidence block without owner prose after it (soft). Screenshots without supporting text are listed first (course: never let a screenshot speak for itself).
- **Proof is complete:** besides the IP, the proof text shows identity (`whoami`/`id`) and hostname, and the `cat`/`type` path is the usual location (`/root`, `/home/*`, `C:\Users\*\Desktop`) (soft). The fix text offers the one-liners from the owner's Evidence note: `id; hostname; cat /root/proof.txt; ip addr` and `whoami && hostname && type C:\Users\Administrator\Desktop\proof.txt && ipconfig`.
- **Access has a screenshot:** a foothold or privesc access grant with no screenshot near it (soft).
- **Captions:** over ten words (soft; course p.103). A screenshot narrower than would print legibly at page width (soft).
- **Findings:** a linked finding with no severity, a title that is just a tool name, or no affected location (soft).
- **Wording:** absolute claims in owner prose ("impossible", "not vulnerable", "fully secure") (soft; a fixed word list, no AI).
- **Modified exploit highlighted:** a modified file with no original and no marked lines.
- **Modified exploit explained:** each finding file marked *modified* has its original URL and an explanation.
- **Metasploit:** if Metasploit was used on more than one host according to the log (msf modules or Meterpreter in commands), a loud warning.

Report-level: details complete; OSID matches the file name pattern; at least one target.

Checks never block export. There is no confirm step: export runs, and its result says how many checks are still open in the report checklist ("The report was exported anyway").

### 6.6 Deadline

"Due in" counts down 24 hours from the exam end: the engagement's timebox end for exam-sim engagements (`timebox_start` + `timebox_minutes`), or the "Exam ended at" value the owner sets in Report details, which wins when set. Any engagement that isn't a client's shows the Due in cell once it has an exam end; client engagements never do.

### 6.7 Export

- One action produces `OSCP-<OSID>-Exam-Report.pdf` and the matching `.7z` (no password) in a folder the owner picks once (remembered), using a save dialog the first time.
- The PDF has selectable text, embedded fonts, real page breaks (no split code lines across pages where avoidable, figures kept with captions), page numbers, and a table of contents.
- After export, a result panel shows the file paths, sizes (warning over 200 MB), and the **MD5 of the .7z** to compare at upload.offsec.com, with Copy and Reveal in Finder.
- Export never includes private content, placeholder text or amber placeholder blocks.
- **How the PDF is produced** was the builder's call (no network; no new JS UI library; must run in the Tauri app; must match the on-page house style closely). Decided: the page is written as Typst (`src/engines/report/typst.ts`) and compiled in Rust with the bundled fonts, on macOS and Linux (docs/adr/0002). The .7z is written in Rust too.

## 7. Constraints

- DESIGN.md is binding for all Ink UI: grid with explicit tracks, the six type roles (the page uses its own house-style type, like the Manual's reading roles), no text under 12px, one accent meaning one thing, no red, icon buttons with tooltips, HintLine rules, focus rules, motion rules.
- Real lab data lives in the encrypted DB: migrations only, backup first, no fixtures from real data. Extend `src/audit/fixtures.ts` with a synthetic exam engagement (3 standalone + AD set, flags, screenshots, a modified exploit, private entries) and add the Report view to `npm run audit:visual`.
- The vault stays local-only; export writes only where the owner chose.
- Verify in WebKit at ~1400px (the owner's real window), not only Chromium.

## 8. Calls made in the conversation (owner may correct)

- PDF style round before export work (4.3), rather than shipping a guessed style.
- Evidence referenced live, not copied (6.2).
- Draft built once per target, then the owner's page wins. "Add new evidence" only appends; nothing ever regenerates the page (5).
- Expected flags per machine: standalone local.txt + proof.txt, AD machines proof.txt, editable per machine (6.5).
- Labs: owner picks report hosts (default: hosts with a flag); clients get a placeholder this round (5.3).
- Finding files gain "modified" and "original URL"; unmodified exploits are cited by URL (5.2).
- Aligned with PEN-200 Module 5, the template and the owner's `05-Reporting` notes (2026-11-11 review): see 5.2, 5.4, 5.5, 5.7 and 6.5. Failed attempts are terse one-liners by default (course p.105), named "Tested, not exploited" to avoid absolute claims (p.108).
- (Owner's rule, not a call) Report like a real engagement: failed attempts, ruled-out items and findings' severity/impact/remediation all appear; only private content, including operator-reason attempts, stays out (5.4).
- Checks warn and never block: export runs and reports the open checks afterwards.
- The .7z and MD5 are produced by Raven, since OffSec requires both and the owner wants every clerical step removed.
- Lab engagements get the same view (practice before the exam), with the file name and deadline cells adapting.

## 9. Left to the builder

- Table and column names; how evidence nodes reference block indices.
- The screenshot-attachment window and long-output folding thresholds.
- Unused sort order default; pane-focus keys and Export key, avoiding collisions.
- PDF production technique within 6.7's constraints.
- Task order, as long as the style round precedes export styling and the data migration precedes UI that saves.

## 10. Rework round (2026-11-12): binding, overrides earlier sections

**Why.** The owner tried Plan A on real data. They found two problems: (1) target pages were a log dump, every proving entry at full height under its own "What you did and why" placeholder (one host's page was about 8,700 px); (2) the Task 15 ruling that removed appendices overrode their explicit call. They chose **option A · Steps** from [report-target-rethink.html](https://github.com/raven-workspace/raven/blob/b78787e7b42921c700972ef82817a3474aab4a9f/docs/specs/mocks/report-target-rethink.html). They also wrote a model report from their own lab notes (kept outside the repo), which they rate above OffSec's sample. Its shape is now the reference for target pages and the summary, alongside OffSec's section order and numbering, which still hold.

### 10.1 View layout (replaces the left outline of §4.1)

- **Tab row** under the status strip, as in mock A: `Front matter`, each target in grading order (`1 lnx02`, `2 ms01`, …, `4 AD set`), then Closing, free pages and each appendix page (`Appendix A`, `Appendix B`, its title as the tab's detail). Each tab shows its state in small text (`ready`, `N to do` in amber, `not started`), and its accessible name says it too ("1 lnx02, 3 to do"). The page's ⋯ menu, **+ Page** and **Export PDF** sit at the row's right, outside the scrolling tabs, so they stay in view (RAV-17). The tabs scroll horizontally when they overflow; the selected tab stays in view.
- Targets reorder with ⌥←/⌥→ on the focused tab (grading order). Tabs are a roving-tabindex tablist (←/→ move, ↵ opens). Pane-focus keys stay as built.
- **Front matter** is one tab. A segmented row at the top of its page switches between its parts: Details, 1 Introduction (Introduction, Objective, Requirements, Scope), 2 Summary, Testing considerations, 3 Methodology. Each part keeps its own stored section and editor; one editor is mounted at a time, so the formatting toolbar stays one. The tab's state is the worst of its parts. Closing sections (Further information, References) and the engagement-level Also tested get one **Closing** tab after the targets, using the same segmented row.
- **Checks** (§6.5) move out of the outline. Each tab's checks are its report checklist, labelled **To do**, always in view at the top of the evidence column (§11.2). A tab's `N to do` and the strip's **To do** move focus to its first check, opening the column first where it can be closed (under ~1200px); clicking a check scrolls to its place and focuses it, as before. Under ~1000px of pane width the tab row stays (it scrolls); the picker and Checks disclosure of §4.4 go away.
- The **rail** (right) is the target's log that is not in the report: `<host> log · not in the report`, grouped by phase (Service enumeration, Initial access, Privilege escalation, Post-exploitation), time order inside each group. Each row: time, the command or title, one line of what it showed, and **+ add**. A failed attempt's row says it is already in Also tested. A scan whose ports are in the port table says so ("in the port table already"). Notes and Creds stay as rail tabs.
- **+ add** puts the entry into the **current step**, the step that holds the cursor. With no cursor in a step, it becomes a new step at the end of its phase (`endOfPhase`). ⌘↵ on a focused row does the same.

### 10.2 Target page: numbered steps (replaces the step layout of §5.1 and §5.2)

- **Short draft.** Only these entries are placed: access grants, hops, flags (with their companions) and finding steps. Checklist-goal evidence and service-confirming entries no longer place an entry on the page; they stay in the rail. Port scans are not steps: the port table covers them. Screenshots still come along with a placed entry (§5.1 window).
- **Steps.** Each finding's walkthrough is a numbered **Steps to reproduce:** list. Since §11 a step is a plain numbered list item: the entry's sentence followed by its evidence as ordinary blocks (code blocks, figures). One step per placed entry, screenshots joining the entry before them. A flag is a step ("Read local.txt:"), the last step of its phase, with its companions.
- **No chips.** Evidence prints on the page exactly as it prints in the PDF, and the owner edits it like any other text. The `steps`/`step` nodes, evidence chips and their **Trim**, **Highlight**, **Edit text** bar of the first rework are gone (`PAGE_NODE_TYPES` in `src/engines/report/flatten.ts`).
- **Port table** (replaces the two-column Port Scan Results of §5.2): under Service enumeration on every machine, standalone and AD alike. Columns: Port (`445/tcp`), Service, Version, Notes. Rows are the host's open services in port order. Version is the confirmed product and version, else nmap's. **Notes** is an ordinary table cell the owner types into, empty by default. The old set-wide table of the AD set is dropped.
- **Result line** right under each machine's heading: "**Result:** <access>. <flags>." Access comes from the host's access grants in time order ("shell as `ronan`, then root"; hop-entered: "WinRM as `sam.rivera`"). Flags print as "local.txt `<value>`, proof.txt `<value>`", and a missing expected flag prints nothing. It is a plain paragraph the owner edits; Refresh rebuilds it from the data.
- Vulnerability lines (§5.4) stay as built (Explanation, Fix, Severity), above the steps.

### 10.3 Report-level tables (replaces the scope line of §5.5 and "no generated table here")

- **1.4 Scope:** a generated table: Host, IP address, OS, Set (`Independent` / `AD`). One row per report target machine in grading order. The 3.1 scope line is removed.
- **High-Level Summary findings table:** after the summary's prose slots, before 2.1 Recommendations. Columns: #, Host, Finding, Severity, Result. Rows: every finding on a report target, most severe first (the existing severity order), then by host grading order. **Result** is what the finding gave, from the phase the draft engine assigns it: entry phase → `Initial access` (`Foothold` when the machine was entered by a hop); privilege escalation → the grant level reached (`Root`, `SYSTEM`, `Administrator`), or `Privilege escalation` when no admin, root or SYSTEM grant is logged on the machine (an escalation below admin, RAV-16); domain compromise → `Domain Admin`; Additional findings → `None`. Live, never stored.
- **AD attack-path table** opens the AD set, before its first machine (it replaces the closing attack-chain list). Columns: Step, From, Technique, To, Access gained. One row per hop and per access grant on the set's machines, in time order. From is `Kali` when the hop has no source host. Technique is the hop's or grant's `via`. Access gained is the grant's identity and level.

### 10.4 Appendices and free pages (replaces §5.6's "one letter per target" and §5.5's "no generated appendices")

- **Move to appendix** (on plain pages, RAV-34, 2026-11-23) is in every block's ⋯ menu (the block handle) on any page except an appendix page. It turns the menu into the report's appendix pages, by letter and title, and **New appendix page**. Picking one moves the block, attrs and all (its source, a figure's entry), to the end of that page. A new page takes the default title and the next letter. Both pages are written in one backend transaction (`report_sections_save`): if either write fails, neither page changes and a notice says why. The block's entries stay in the report: the move is not the owner's removal, and the evidence column, the slash menu and Add new evidence read the appendix pages too, so the page the block left doesn't offer its entries again. A notice ("Moved to Appendix C") offers **Undo** while that page stays open. Undo puts the block back where it stood and takes it off the appendix page, again in one transaction, and deletes a page the move created. The move stays out of the page's ⌘Z, since that can't reach the other page. No reference is left in the block's place, and nothing is split.
- **Appendix tabs:** only the owner's appendix pages, each a tab labelled "Appendix <letter>", lettered in tab order.
- **+ Page** offers **Appendix page** or **Free page**. Both are owner-written pages with an editable title. An appendix page is lettered with the other appendix pages (in tab order, reorderable with ⌥←/⌥→). A free page sits after the targets and before the appendices, numbered as a body section. Stored as `report_sections` kind `page`, with `target_key` = a fresh id (keeps the unique index), and meta `{ title, placement: "appendix" | "body" }`. No migration, since `kind` is free text in the table; the Rust side adds `page` to its kind list (a key is required) and gains a section delete command. Delete is in the tab's ⋯ menu, with confirm and undo for the session.
- Auto appendices (proof table, tools list) do **not** return (owner, 2026-11-12).

### 10.5 Guide notes

Each section and sub-section with a short **guide note** gets a marker beside it in the editor (never in the PDF; design spec §5.7): a `Question` button in the gutter right of the sheet, level with the part's heading or line, or in the sheet's right margin when the pane has no room for the gutter. A click opens the note under it; Esc closes it. Written in the spirit of the mock report's "From your notes" callouts, a note says what the part is for, what goes in it, where Raven filled it from, and a tip (neutral third-person voice; keep only the ports that mattered; list every exploit change). Guide notes are fixed text written into Raven. They never suggest wording for the owner's prose and are never generated (§3 anti-goal). Each has a dismiss button (hides that note and its marker, in every report) and a "Hide all guide notes" action; Settings' "Show guide notes again" brings them back. Stored in Settings (`reportGuidesHidden`: list of note ids, `"*"` = all).

### 10.6 New checks (adds to §6.5)

- **Step not replayable** (soft): a step with owner text but no evidence block. "Step N of <heading> has no command or output under it, so a reader can't replay it. Add it from the log column." A step holding only a screenshot passes.
- **Credential that moved you** (soft): a non-private credential found on one machine (`sourceHostId`) that gave access to another (an access grant for its username on a different host, or a hop logged with it), where no finding on either machine names the credential's username or has the grant's or hop's entry as a step. "<user>'s credential from <source> got you onto <host>, but no finding covers it. A credential that lets you move is a finding too."

### 10.7 Draft layout

`DRAFT_LAYOUT` becomes 4. Stored pages rebuild on next open, with the existing "Restore your previous page" path kept.

### 10.8 Owner feedback after the rework (2026-11-12, evening): binding, overrides §6.2

The owner tried the rework on real data. Their findings:
1. The "Nothing new to add" notice opened under the sidebar.
2. A finding's pasted git diff rendered as markdown garbage (diff `-`/`+` lines became bullets, `*` became italics), and the block couldn't be edited to fix it.
3. Blocks sat back to back with no space. Additional findings read as one wall, and only a selection outline showed where a block ended.

**Every placed block is the page's own copy (replaces §6.2 "evidence is referenced, not copied").** When a block is placed, its content is copied onto the page and is freely editable there. The log entry and the finding never change. Each block keeps its source (entry, finding, file or generated kind) and has **Refresh from log** (or "from finding" / "from Raven") in its menu. Refresh replaces the block with the source's current content, can be undone, and asks for confirmation when the block was edited. Later log edits don't reach the report unless refreshed. Blocks covered:
- **Finding lines:** Explanation, Fix and Severity, as plain labelled paragraphs. Pasted terminal text (diff, commit, code lines) becomes a code block instead of markdown lists or italics.
- **Generated tables** (ports, scope, findings, attack path, Also tested, cleanup, references): ordinary tables.
- **The Result line:** a plain paragraph.
- **Command output, HTTP, exploit code and flag proof:** plain code blocks.
- **Screenshots:** figures; the image stays a reference and the caption is editable.

§11 finished the job: no finding or table containers remain, only paragraphs, tables, code blocks and figures.

Checks read what the page prints (the copy). Gone or private sources still mark the block (§4.5).

**Existing pages upgrade in place** (layout 5): layout-4 pages are converted block by block into copies, keeping everything the owner wrote. They are not rebuilt.

**Rhythm:** consecutive blocks have visible space between them. Every finding under Additional findings is a numbered sub-heading (4.N.5.1 …) with space before it. Steps have space between them. A chip shows "N lines" when nothing is cut, and "K of N lines" only when lines are cut. Empty labelled fields show their hint only in the editor, never as "Not written yet." on the page.

**Notices** (TimedNotice) render above everything, in the bottom-left of the content area, clear of the sidebar in both its expanded and collapsed states.

## 11. Plain pages (2026-11-13): binding. Supersedes §10's page machinery and §10.8's container copies

**Why.** The owner rejected the page as an "assembly tool": chips, slots, guide cards, evidence atoms, finding and table containers. They approved the plain draft of garnet on `/__compare/garnet` ("SOOOO MUCH BETTER"). Hard requirement: **every block on the page is editable as ordinary content** (text, code blocks, tables, figure captions; screenshots deletable and movable), and the log, findings and files never change. Plan: `docs/superpowers/plans/2026-11-13-raven-reports-plain-rollout.md`.

### 11.1 Every page is a plain document

- **Targets and the AD set** are written by `buildPlainTarget`, shaped like a real OSCP report. A machine heading reads "<name> (<IP>)". Then come the Result line, Service enumeration (ports table, the trimmed scan), one heading per finding that enabled a phase with its labelled lines (Vulnerability explanation, fix, severity, affected, exploit code), numbered steps (a sentence, the command, its trimmed output, the screenshots), the flags closing their phase, Additional findings as bullets, and Also tested. The AD set opens with its attack-path table (§10.3).
- **Front matter and closing pages** are plain. An empty prose part is an empty paragraph whose `hint` shows as placeholder text and vanishes when typed in. Generated tables (scope, findings, clean-up, Also tested, references) are ordinary tables. When a table has no rows yet, it is an empty hint paragraph instead (nothing prints). The Metasploit line is a plain paragraph.
- **Owner pages** (+ Page) are unchanged and use the same schema.
- The only node types are `PAGE_NODE_TYPES`: doc, heading, paragraph, text, hardBreak, list, codeBlock, table, tableRow, tableHeaderCell, tableCell, blockquote, horizontalRule, figure (a screenshot plus its editable caption).
- Each generated block carries hidden attrs that never print: `source` (where it came from: `entry:<id>:<part>`, `finding:<id>:<part>`, `file:<id>`, `ports:<hostId>`, `result:<hostId>`, `tested:<hostId>`, `attack-path`, `table:<kind>`, `msf`, `facts:<hostId>`, `phase:<hostId>:<phase>`) and `gen` (a hash of its text when generated).
- Numbering is computed, never stored: a machine heading is numbered from the section order (4.N; 5.N in the AD set), so reordering targets renumbers. Sub-headings are unnumbered, as in the approved draft. The page prints no figure numbers.

### 11.2 Beside the page, not on it

The open tab's To do (its checks, always in view at the top of the evidence column; design spec §5.7), the log column, Export, and the **guide notes**, as markers in the gutter right of the sheet (§10.5; design spec §5.7), no longer in the evidence column; `Settings.reportGuidesHidden` still honoured.

### 11.3 Adding and refreshing

- **+ add** in the log column inserts the same plain blocks the draft would (sentence, command, trimmed output, figures). It inserts at the cursor, inside the step the cursor is in. With no cursor, it adds a new numbered step at the end of the entry's phase section, adding the phase heading and "Steps to reproduce:" if missing. **Add new evidence** does the same for every entry the draft would place that is not on the page and was not removed.
- **Refresh from log** (or "from finding", "from Raven") is in the block menu of every block with a live source. It regenerates that block's run of same-source siblings from the current data and nothing else. If the block was edited (its text no longer matches `gen`, or it has no `gen`), Raven asks first, and ⌘Z undoes. A block whose source is private or deleted offers no Refresh, and its check says why.

### 11.4 Layout 6 and old pages

`DRAFT_LAYOUT` is 6. A page stored under an older layout is rebuilt as the plain draft. Before the rebuild, the save queue is flushed so no older write lands after it. The old page is kept byte for byte in `meta.previousDoc`. **Restore your previous page** converts it with `flattenToPlain`: containers are unwrapped, slot text becomes paragraphs, evidence becomes code blocks and figures, generated blocks become their tables or text, and unknown atoms are dropped. Its owner text is kept. A page already at layout 6 is never rebuilt. A page (an owner page included) that still holds old nodes is flattened when it opens, and the original is kept in `previousDoc`.

The "rebuilt" or "converted" notice above such a page has a **Dismiss** button (RAV-17). Dismissing sets the owner meta `noticeDismissed`, carried forward like the rest of the owner's meta, and keeps `previousDoc`. After that, **Restore your previous page** (or **Use the rebuilt page**) is in the page's ⋯ menu, which shows on target and report pages too while they have a previous version. A page that was only converted has nothing to restore, so it gets no ⋯ entry. No migration: section meta is free JSON.

### 11.5 Appendices are manual

Appendix pages (+ Page → Appendix page) stay. Moving blocks into automatic per-target appendices is gone: no "+ to appendix", no lettered target appendices. A block moves to an appendix page the owner picks with the block menu's Move to appendix (§10.4). A code block over 60 lines gets a soft check suggesting the owner move it to an appendix page.

### 11.6 Checks read the plain page

Each check keeps its intent and reads `source` attrs and headings. The reading rules are listed in the plan's Task 4. A step is a numbered list item, and its replay check still names "Step N of <heading>". The caption-step check is dropped (a figure prints only its own caption), and so is appendix-ref (there are no moved blocks).

### 11.7 Rhythm and notices

Consecutive blocks are 12px apart on the page and inside a numbered step. Notices portal above everything, 16px right of the sidebar whether it is expanded or collapsed (§10.8).

## 12. Carried into the PDF export (built)

These requirements were recorded during the Plan A and rework rounds (2026-11-11 to 2026-11-13), for whoever built the export. The export is built (RAV-28): `src/engines/report/typst.ts` writes the pages as Typst and Rust compiles it (docs/adr/0002). Most of the classes and components the notes named (`.report-pick-hint`, `.report-cell-empty`, `StandaloneGuide`, `stepNumbers`, chips, split blocks) belonged to the §10 machinery and no longer exist. What still holds:

- **What never prints:** hints of empty paragraphs and cells, guide notes and every other editor decoration; they never reach the page JSON the export reads. Testing considerations print only if written; unwritten pages and sub-sections are left out.
- **Titles:** page titles render from the section's kind.
- **Numbering:** headings and list numbers are worked out at export as the page shows them. Free pages are numbered as body sections after the targets and before Closing; appendix pages are lettered after the targets, in tab order.
- **Evidence:** every block prints as it stands on the page. A moved block prints on its appendix page; nothing splits.
- **Captions:** a figure prints its own caption. A figure prints only when its entry may reach the report, so a private entry's image or title never prints.
- **Judge the result:** "the most important thing is the RESULT" (owner, 2026-11-11). Screenshot every page of the exported PDF and judge it as a grader would, on the exam fixture in `src/audit/examFixtures.ts`.
