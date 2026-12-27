# Implementing tickets

For whoever builds a ticket, and for whoever delegates tickets to subagents. A delegating prompt points here and adds only what is particular to the ticket.

## The implementer

1. Start from the integration branch's tip: in a worktree, check that `HEAD` is that tip, and reset your branch onto it if not.
2. Read `CONTRIBUTING.md` ("Testing", "Reviewing"), `GLOSSARY.md`, the ticket, its spec and the ADRs they name, and the `## Comments` of the tickets it is blocked by.
3. Build it test-first, in the seams `CONTRIBUTING.md` lists. A departure from the spec changes the spec in the same commit.
4. Rebase onto the integration branch's tip, then run on that tree: `pnpm nx run-many -t lint typecheck test`, `pnpm e2e` and `pnpm format:check`. Add `pnpm compare` when `src/policy.ts`, `src/hooks/match.ts`, `src/hooks/shell-lines.ts` or the version of Claude Code changes.
5. In the ticket, tick the boxes you verified, set `Status: resolved`, and write under `## Comments`: names later tickets need, decisions, known limits. Commit it with the code.
6. Report the branch, the commits, the result of each check, and what you didn't verify.

## The per-ticket review

Each ticket gets a review of its own diff before it is merged, by an agent that didn't write it, against the spec and `CONTRIBUTING.md`, "Reviewing". Tickets it blocks start after that merge. This holds for a ticket that fixes review findings too, and comes on top of a final review of the whole branch: a wrong promise in a core ticket is otherwise built on by every ticket after it.

When a change can load, run or enable something new, the reviewer also tries to make a repository do it without the user's say, with throwaway tests in a scratch copy, on a fake home: project settings that enable a plugin, paths and symlinks that lead outside it, arguments that try to become shell, a store that changes meanwhile. The fixes get a review of their own, by the same reviewer. The ticket merges once every hole found is fixed or accepted by the maintainer.

## Parallel tickets

Before starting tickets side by side, give each name or helper they share to one of them, or land it first in a commit of its own.
