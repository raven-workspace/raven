# Review loop

Every agent PR is reviewed by a second agent before the owner sees it. The owner is asked to look only when the PR is ready to merge, or when the loop needs a decision.

The `/kickoff` session runs the loop as the Orca orchestration **coordinator**, one loop per PR. The steps are in [`.claude/skills/kickoff/SKILL.md`](../../.claude/skills/kickoff/SKILL.md) (step 4); the reviewer's brief is [`.claude/skills/review-pr/SKILL.md`](../../.claude/skills/review-pr/SKILL.md).

```text
implementer opens the PR
  reviewer: round 1 ─ Verdict: clean ───────────────► ready
            │
            └ Verdict: changes needed
                implementer fixes or answers each finding, pushes
                reviewer: round 2, then round 3 if still needed
                  └ not clean after round 3, or a finding needs the owner ─► decision gate
```

## Roles

- **Implementer:** a supervised Claude worker that builds the issue and opens the PR. It answers every finding, either with a fix (`Fixed in <sha>`) or a reason (`Not changed: <reason>`), and leaves the threads open.
- **Reviewer:** a separate Claude worker that didn't write the code. It runs the `code-review` skill against the PR and its RAV issue, and posts a comment review. Each finding is tagged `[standards]`, `[spec]` or `[bug]`, inline where it has a line. The review ends `Verdict: changes needed` or `Verdict: clean`. On re-review it resolves the threads it's satisfied with.
- **Coordinator:** carries findings between the two, counts rounds, and does the ready or escalate step.

## The cap

At most **3 review rounds**; a round is one verdict. When round 3 still isn't clean, or a finding needs the owner's decision, the coordinator opens an Orca decision gate naming the open findings and marks the workspace unread. The loop resumes once the owner answers: fix as asked (one more round), accept as it is, or stop. The coordinator posts the answer on the RAV issue, so later agents can find it.

## Ready to merge

When the verdict is clean, CI is green on every target, and the PR body has a `Closes RAV-<n>` line for every other issue it settles, the coordinator:

- adds the `ready-to-merge` label to the PR and to the Linear issue;
- moves the Linear issue to In Review;
- sets the Orca workspace to `in-review` and marks it unread.

`ready-to-merge` stands in for an approval: every agent pushes and reviews under the owner's GitHub account, and GitHub doesn't let an account approve its own PR. The owner merges; agents never do.

## Why it runs locally

Fixes need the owner's machine: `audit:pixel` diffs a local, git-ignored baseline, and the UI checks run there. So the loop runs in Orca, not in GitHub Actions.

## Notifications

Marking a workspace unread puts a dot on it in Orca's sidebar. It isn't one of Orca's notification triggers, which are set in Settings → Notifications: an agent finishing its task, an agent needing input, and a terminal bell. The desktop notification at the ready step comes from the coordinator ending its turn, which also happens at every other step of the loop.
