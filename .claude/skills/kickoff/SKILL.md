---
name: kickoff
description: Start Orca workspaces, each with a Claude implementer, for the RAV issues that are ready to work in parallel, and take each PR through agent review until it's ready to merge.
disable-model-invocation: true
---

# Kickoff

Turn the **ready** RAV issues into a **batch** of Orca workspaces, one issue per workspace, each with a Claude implementer working from a standard brief, then take each PR through the review loop until it's ready to merge. You are the loop's coordinator. Load the `orca-cli` and `orca-linear` skills and the orchestration guide (`orca skills get orchestration`) first: they say which Orca executable to run and how its commands work.

## 1. Find the ready issues

An issue in team RAV is **ready** when all of these hold:

- its state is Backlog or Todo;
- it carries `ready-for-agent`;
- every issue that blocks it is Done;
- no Orca workspace is linked to it yet (`orca reference find RAV-<n> --json`);
- memory doesn't mark it as one to skip.

Done when every open RAV issue has been checked against all five.

## 2. Propose a batch

Pick at most three ready issues, favouring those that unblock the most others. Two issues **collide** when their descriptions or Agent notes point at the same module or file; a batch holds no collisions.

Show the owner a table (issue, title, what it unblocks, collision risk), and wait for their OK. Done when the owner has approved a batch, possibly edited.

## 3. Start one implementer per approved issue

1. `git fetch origin`. Base every workspace on `origin/develop`: the shared local `develop` isn't pulled after merges, so it silently lacks merged work.
2. Create the batch's Run once: `orca orchestration run-create --environment local --objective "Kickoff: RAV-<a>, RAV-<b>"`.
3. Branch: the issue's Linear `gitBranchName`, with the prefix set by its label as CONTRIBUTING describes (`feature/`, `fix/`, or `chore/` for CI, tooling and docs).
4. Create the workspace, with no agent in it yet:

   ```sh
   orca worktree create --name rav-<n>-<short-slug> --base-branch origin/develop \
     --branch <branch> --linear-issue RAV-<n> --json
   ```

5. Check the new worktree's HEAD equals `origin/develop`. If it differs and the tree is clean, `git reset --hard origin/develop` there.
6. Start the **implementer** as a supervised worker in that workspace. Write the brief and the implementer addendum below, with the issue filled in, to a file in your scratch directory, then:

   ```sh
   orca orchestration worker-start --environment local --spec-file <file> \
     --worktree path:<workspace path> --agent claude --keep-open --json
   ```

   Keep the receipt's Dispatch ID: the loop sends the implementer its findings through it.

7. Move the issue to In Progress, but only when the receipt shows the worker ready and the issue is in Backlog or Todo:

   ```sh
   orca linear status set RAV-<n> --to "In Progress" --json
   ```

   Pass the issue id: `--current` only works from inside the new worktree. If the issue is already started, done or canceled, leave it. If the start failed, leave the status and report the failure.

The brief, with the issue filled in:

> Implement Linear issue RAV-<n> (<title>). Read it first, with its comments, where the owner's decisions live: `orca linear issue RAV-<n> --comments --json`. Before anything else, set RAV-<n> to In Progress with `orca linear status set --current --to "In Progress"`, unless it's already started, done or canceled. Then read AGENTS.md, CONTRIBUTING.md, GLOSSARY.md, and any spec or ADR the issue names (docs/specs/, docs/adr/). For UI work, open the issue's `.dc.html` artboard in docs/design/workspace-ide/ for structure and its `rendered/` page for the look before writing code, then read the spec section it cites for what the artboard can't show (the README maps each § to a spec file and mockups). The artboards win over the spec text, even where the issue quotes the spec; spec text that looks wrong goes to the owner, citing the §. Build with the repo's own `src/ui` components and tokens, never by copying the mockup's markup. For the PR's Evidence, screenshot `rendered/` beside `audit:visual` at 1440px; compare at 1440px only, and take 1100px behaviour from the spec text. If a UI issue cites no spec section or mockup, stop and ask. You are on branch <branch>; commit only there, in conventional form, with no AI attribution. See the UI through `npm run dev:audit` and the `src/audit/` fixtures, never the owner's vault. Other agents run on this machine in parallel: stop a process only by the PID you recorded when you started it (`& echo $! > pidfile`) or the one listening on your port (`lsof -ti tcp:<port> -sTCP:LISTEN`), never with `pkill -f`, `killall` or a pattern, because macOS reads flags after the pattern as more patterns and kills processes machine-wide. Never run `cargo fmt` over the crate: `src-tauri` isn't rustfmt-formatted, so it reformats dozens of unrelated files; match the surrounding style by hand. Verify before pushing: typecheck, lint, `npm test`, `cargo test` for Rust, `audit:visual` and `audit:pixel` for UI. Push, open a PR against develop in the format `.claude/skills/pr` gives, and get CI green on every target. When only the owner can prove the work (Kali, real hardware, a live lab), end with exact steps for them to check it, and say it is unproven until they do. Attach the PR to RAV-<n> and post one short completion comment. Stop and ask when something needs the owner's decision. A question the issue doesn't settle and that doesn't block the work is not yours to decide: first look for its answer where AGENTS.md ("File open questions") says; if none settles it, leave the behaviour as it is, file it as its own RAV issue labelled `needs-triage` and `open-question`, list it in the PR body, and keep going.

The implementer addendum, after the brief:

> You are the implementer in the review loop (`docs/agents/review-loop.md`). When the PR is open and CI is green, end with `worker_done`, giving the PR's number and URL. A separate reviewer then posts findings on the PR, each tagged `[standards]`, `[spec]` or `[bug]`, and your coordinator sends them to you. Answer every finding on its own thread: fix it and reply `Fixed in <short sha>`, or reply `Not changed: <reason>`. Findings in the review body get the same answers, in one PR comment. Leave every thread open: resolving them is the reviewer's call. After each push, get CI green again and end with `worker_done`, listing each finding and its answer. The owner merges: you never merge, and never add the `ready-to-merge` label.

Done when every approved issue has a workspace on `origin/develop` with its implementer started, and each issue whose implementer started is In Progress, unless it was already past Todo. Then end your turn: Orca wakes you when a worker reports.

## 4. Run the review loop for each PR

Every PR goes through review before the owner sees it ([`docs/agents/review-loop.md`](../../../docs/agents/review-loop.md)). For each issue, keep its workspace path, the implementer's and reviewer's Dispatch IDs, the PR number and the **round** (one reviewer verdict; at most 3). Orca wakes you when a worker ends with `worker_done`; act on that issue's next step, then end your turn. Never poll.

1. **Implementer reports the PR open:** start the **reviewer**, a fresh Claude worker in the same workspace. Its spec, in a file:

   > You are the reviewer for PR #<pr> (RAV-<n>, <title>), round 1 of at most 3. Follow `.claude/skills/review-pr/SKILL.md`. Report with `worker_done`.

   ```sh
   orca orchestration worker-start --environment local --spec-file <file> \
     --worktree path:<workspace path> --agent claude --json
   ```

   If the implementer reported failure, or no PR, skip the loop and report it in step 5.

2. **Reviewer reports `Verdict: clean`:** go to _Ready_.
3. **Reviewer reports `Verdict: changes needed`:**
   - a finding needs the owner, or this was round 3: go to _Escalate_;
   - otherwise send the open findings, as the reviewer listed them, to the implementer: `orca orchestration send --to dispatch:<implementer> --subject "Review round <r>: PR #<pr>" --body-file <file>`.
4. **Implementer reports its fixes pushed:** send the reviewer the next round: `orca orchestration send --to dispatch:<reviewer> --subject "Re-review PR #<pr>" --body "Round <r+1> of at most 3. Re-review PR #<pr> as .claude/skills/review-pr/SKILL.md describes."`
5. **Ready.** Before the label, confirm all four, and send any failure to the implementer as a finding, as in 3; the next round follows:
   - **CI:** every check passed: `gh pr checks <pr>` (wait with `--watch` while any are pending).
   - **Mergeable:** `gh pr view <pr> --json mergeable` reports `MERGEABLE`. `gh pr checks` passes on a PR that conflicts with `develop`, so check this separately.
   - **Settles:** the PR body has a `Closes RAV-<n>` line for every other issue the PR builds a decision for or says it settles (`.claude/skills/pr`, Settles), so each closes on merge.
   - **Mockup, for a UI PR:** open the PR's Evidence screens (Linear-hosted images through `extract_images`) and look at each one yourself beside its `rendered/` mockup at 1440px. Placement and proportion must match the mockup, in every state the PR shows (such as the terminal open and closed). A clean review doesn't replace this look. A difference the mockup doesn't settle goes to _Escalate_ instead.

   When all four hold:

   ```sh
   gh pr edit <pr> --add-label ready-to-merge
   orca linear label add RAV-<n> --label ready-to-merge --json
   orca linear status set RAV-<n> --to "In Review" --json
   orca worktree set --worktree path:<workspace path> --workspace-status in-review --unread --json
   ```

   The owner merges. You never merge.

6. **Escalate.** Open a decision gate on a task that resumes the loop, and flag the workspace:

   ```sh
   orca orchestration task-create --environment local --spec "Resume the review loop for PR #<pr> (RAV-<n>) once the owner decides"
   orca orchestration gate-create --task <task> \
     --question "PR #<pr> (RAV-<n>): <not clean after round 3 | a finding needs your decision>. Open: <one line per finding, with its thread URL>" \
     --options '["Fix as the reviewer asks","Accept it as it is","Stop the loop"]'
   orca worktree set --worktree path:<workspace path> --unread --json
   ```

   Resolving a gate sends you no mail, so the owner resolves it in Orca or tells you their answer, and you run `gate-resolve`. Post the answer on the RAV issue as `Decision (owner, <date>)` (AGENTS.md, "Owner decisions live in Linear"). On every wake, check `orca orchestration gate-list --status resolved --json` for gates you haven't acted on. Then:
   - **Fix:** send the findings and the owner's answer to the implementer, as in 3. One more round follows; if it isn't clean, escalate again.
   - **Accept:** go to _Ready_.
   - **Stop:** leave the PR as it is.

   Mark the resume task completed (`task-update --id <task> --status completed`) once you've acted.

Done when every PR is labelled `ready-to-merge`, waiting on a gate, or stopped.

## 5. Report

List each workspace's name, branch and issue, confirm its implementer started (the `worker-start` receipt, or `orca orchestration worker-list --environment local`), and give the issue's status: moved to In Progress, left as it was (already started, done or canceled), or not moved because the start failed. For each PR, give its number, the rounds it took, and how it ended: ready to merge, waiting on a gate (with the gate's question), or stopped.
