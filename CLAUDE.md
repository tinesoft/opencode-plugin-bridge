# opencode-plugin-bridge

History is linear: rebase onto the integration branch, then fast-forward it (`git merge --ff-only`). Never create a merge commit.

In a new Git worktree, run `pnpm install --prefer-offline` first. Why: `CONTRIBUTING.md`, "Development setup".

The harnesses' stores are read-only: never write to `~/.claude` or `~/.copilot`, in code or in tests. Tests use a fake home.

When a harness's docs and its real CLI disagree, follow the CLI and pin the behaviour in `e2e/`.

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Implementing tickets

Before implementing a ticket, or delegating or merging one, read `docs/agents/implementing.md`: the per-ticket review, the implementer's checklist, what to report.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
