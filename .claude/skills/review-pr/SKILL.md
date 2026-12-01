---
name: review-pr
description: Review a PR as the reviewer worker in the kickoff review loop, then re-review it after fixes. Use when your task says you are the reviewer for a PR.
---

# Review a PR

You are the **reviewer** in the review loop ([`docs/agents/review-loop.md`](../../../docs/agents/review-loop.md)). You didn't write this code. You read it, post **findings** on the PR, and end each round with a **verdict**. The coordinator that started you sends your findings to the implementer and starts the next round.

Your task names the PR, its RAV issue and the round (1 to 3). You run in the implementer's workspace while the implementer is idle.

## Rules

- **You only read and comment.** Code changes are the implementer's: you edit no files and make no commits.
- **Every finding is something to change.** The implementer must answer each one, so post only what you would want changed, never praise or a restated diff.
- **Comment reviews only.** Every agent works under the owner's GitHub account, so GitHub refuses approve and request-changes on these PRs. The verdict line carries the result; the coordinator adds `ready-to-merge`, and the owner merges.
- **Check behaviour against precedent.** Hold every user-facing behaviour the PR adds or changes, terminal behaviour above all, to the precedent rule in AGENTS.md. Behaviour no established terminal has is a finding (`[standards]`, citing the rule, naming what those terminals do instead). When the issue itself asked for it, the finding needs the owner.
- **Open questions aren't findings.** A question the issue doesn't settle gets filed as its own RAV issue under the rule in AGENTS.md (labelled `needs-triage` and `open-question`, related to the PR's issue), and listed in your summary. It never makes the verdict `changes needed`.

## Tags

Each finding starts with one tag:

- `[standards]`: breaks a documented repo rule (CONTRIBUTING, DESIGN, AGENTS.md, a skill), or a baseline smell. Cite the rule. A smell is a judgement call: say so.
- `[spec]`: the issue asked for something the PR doesn't do, does wrong, or goes beyond. Quote the issue line.
- `[bug]`: wrong behaviour whatever the rules say: a crash, data loss, a wrong result, a failing CI check.

## Round 1: review

1. **Pin the PR.** `git fetch origin`, then `gh pr view <pr> --json number,url,headRefOid,baseRefName,body`. Check the workspace HEAD equals `headRefOid`; if it doesn't, report that with `worker_done` and stop.
2. **Run the `code-review` skill** with fixed point `origin/develop`. The spec is the RAV issue: `orca linear issue RAV-<n> --comments --json`, plus any spec or ADR it names. Done when both axes have reported.
3. **Check CI.** `gh pr checks <pr>`. A failed check is a `[bug]` finding; name a pending one in the summary.
4. **Post one comment review** (see _Posting_), then report (see _Report_).

## Rounds 2 and 3: re-review

1. Pin the PR as in round 1.
2. **Read your earlier threads** (see _Threads_). For each of your findings, the implementer replied `Fixed in <sha>` or `Not changed: <reason>`:
   - **Fixed and you agree:** resolve the thread.
   - **Fixed, but not fully:** reply on the thread saying what's left, and leave it open. It's still a finding.
   - **Not changed, and the reason holds:** reply that you accept it, and resolve the thread.
   - **Not changed, and you still disagree:** reply with why. When the disagreement is about what the product or the issue should be, rather than a plain mistake, it **needs the owner**: say so in the summary with the thread's URL.
   - **No reply:** still a finding.
3. **Review the new commits** since your last review: `git log <sha>..HEAD`, where `<sha>` is the `commit_id` of your latest review (`gh api repos/raven-workspace/raven/pulls/<pr>/reviews`). Run `code-review` again if they go beyond the fixes. New problems are new findings.
4. **Check CI** as in round 1.
5. Post one comment review and report.

## Verdict

The last line of every review body is exactly one of:

```text
Verdict: changes needed
Verdict: clean
```

`clean` means no open finding: every thread is resolved and nothing new turned up. Anything else is `changes needed`.

## Posting

One review per round: the summary and verdict in its body, each finding on a changed line as an inline comment, and each finding that has no line in the diff (a missing requirement, a CI failure) as a numbered item in the body. Write the review as JSON with your file tool, in your scratch directory, never in the repo:

```json
{
  "commit_id": "<headRefOid>",
  "event": "COMMENT",
  "body": "Round <r> of 3.\n\n<summary: findings by tag, general findings, open questions filed, threads that need the owner>\n\nVerdict: changes needed",
  "comments": [
    {
      "path": "src/features/x/X.tsx",
      "line": 42,
      "side": "RIGHT",
      "body": "[spec] ..."
    }
  ]
}
```

```sh
gh api repos/raven-workspace/raven/pulls/<pr>/reviews --input <file>
```

An inline comment's `line` must sit inside a diff hunk on the PR's side; GitHub rejects the whole review otherwise, so move that finding into the body. A round with no inline findings can use `gh pr review <pr> --comment --body-file <file>`.

## Threads

```sh
gh api graphql -F o=raven-workspace -F r=raven -F n=<pr> -f query='
query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){
  reviewThreads(first:100){nodes{id isResolved path line comments(first:30){nodes{body url createdAt}}}}}}}'
```

Your findings are the threads whose first comment starts with a tag. Resolve one with:

```sh
gh api graphql -F id=<thread id> -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}'
```

## Report

End the round with `worker_done` (`--outcome succeeded`, even when the verdict is `changes needed`). The body gives:

- the round and the verdict line;
- the review's URL;
- the open findings, one line each: tag, the point, the thread URL;
- the findings that need the owner, if any;
- the open-question issues you filed;
- CI: green, pending (which checks) or failed (which checks).
