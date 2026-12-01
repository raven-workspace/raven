# Raven: agent instructions

Raven is a local-only macOS desktop app for penetration-test engagements: Tauri 2 (Rust, encrypted SQLite vault) around React 19, TypeScript, Vite and SCSS.

Read these before working; they apply to agents exactly as to people:

- [`README.md`](README.md): setup, commands, repo map.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): Linear workflow, branches, conventional commits, PRs, hooks, data safety, code and SCSS rules.
- [`PRODUCT.md`](PRODUCT.md) and [`DESIGN.md`](DESIGN.md): before changing anything they describe.
- [`docs/specs/`](docs/specs/README.md): the reasoning behind a feature, before changing it.

## For agents in particular

- **No AI attribution, anywhere.** No `Co-Authored-By` trailers, "Generated with" footers or tool mentions in commits, PR titles or bodies, Linear issues or comments, code comments or docs, even when a skill or harness default asks for one. The hooks and CI reject it in commits.
- **Commit, push or open PRs only when asked.**
- **Move your issue to In Progress when you start.** Before anything else, set it with `orca linear status set --current --to "In Progress"` (outside a linked Orca worktree, pass `RAV-<n>` instead of `--current`). Do this only from Backlog or Todo; if the issue is already started, done or canceled, leave it.
- **Real data stays private.** Never read the owner's vault, and never copy real engagement data into the repo. Use `npm run dev:audit` and the synthetic fixtures in `src/audit/` to see the UI.
- **UI work starts from the design hand-off** in [`docs/design/workspace-ide/`](docs/design/workspace-ide/README.md). Read the spec section the issue cites first (the folder's README maps each design spec § to its spec file and heading); the specs win any conflict, and the README's Owner overrides win over the specs. Then read the matching `.dc.html` mockup for structure. Build with the repo's own `src/ui` components and tokens, never by copying the mockup's markup. For the PR's Evidence, screenshot the `rendered/` mockup beside `audit:visual` at 1440px. Compare screenshots at 1440px only: the rendered mockups only squeeze at 1100px, so 1100px behaviour comes from the spec text (Spec 1, "At 1100px, the minimum"). The folder is the plan, not the app as it is. If a UI issue cites no spec section, stop and ask.
- **Behaviour follows precedent, terminal behaviour above all.** When you build a behaviour, propose a fix or list an open question's options, start from what established tools already do, and name them: VS Code's terminal, tmux, iTerm2, Ghostty, kitty, WezTerm, and bash and zsh conventions. Raven's shells run against live targets, so a surprise about which shell takes the next keystroke can send a command to the wrong host. Behaviour no established terminal has is a red flag, even when an earlier issue built it: selecting a tab once swapped the split panes, where every terminal focuses the pane in place. When your issue asks for such behaviour, ask the owner; when you find it already in the app, file it as an open question with the precedent.
- **File open questions; don't decide them.** When you find a question your issue doesn't settle and it doesn't block the work, leave the behaviour as it is and file it as its own RAV issue: one question per issue, labelled `needs-triage` and `open-question`, related to the issue you're working on. The body gives the question, how the app behaves now, what the spec and the mockup say or leave out, and the options if there are any; [RAV-98](https://linear.app/raven-workspace-app/issue/RAV-98) and [RAV-99](https://linear.app/raven-workspace-app/issue/RAV-99) are the model. List the filed issues in the PR body and keep going. A question that does block the work still stops you: ask the owner.
- **Every agent PR goes through the review loop** before the owner sees it: a second agent reviews it, the implementer answers each finding, and `ready-to-merge` marks it done. See [`docs/agents/review-loop.md`](docs/agents/review-loop.md).
- **Verify before calling work done:** typecheck, lint, `npm test`, and for UI changes `audit:pixel` and `audit:visual` (see CONTRIBUTING).
- **Skills configuration** (issue tracker, triage labels, domain docs) is in `docs/agents/`.
