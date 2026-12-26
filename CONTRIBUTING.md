# Contributing to opencode-plugin-bridge

Thank you for your interest in contributing!

---

## Development setup

The project uses a **devcontainer** for a consistent environment, with Node 24, pnpm and the opencode,
Claude Code and Copilot CLIs.

1. Clone the repository:
    ```sh
    git clone https://github.com/tinesoft/opencode-plugin-bridge.git
    cd opencode-plugin-bridge
    ```
2. Open it in VS Code and click **Reopen in Container** when prompted.
3. The post-create script (`.devcontainer/post-create.sh`) installs the pnpm dependencies.

Without the devcontainer: install Node 24 and pnpm 10, then run `pnpm install` once so the git hooks
work. It also sets `merge.ff` and `pull.ff` to `only`.

In a new Git worktree, run `pnpm install --prefer-offline` in the worktree first. Its `prepare` step
creates `.husky/_`, which git ignores: without it, git runs no hooks in the worktree and says nothing.
Worktrees that Claude Code creates get this from the `WorktreeCreate` hook in `.claude/settings.json`
(`tools/scripts/worktree-create.mjs`).

### Layout

| Path                                                          | What                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------ |
| `packages/opencode-plugin-bridge/src/claude.ts`, `copilot.ts` | Find installed, enabled plugins in each harness's store      |
| `packages/opencode-plugin-bridge/src/components.ts`           | Read a plugin's skills and commands, by each harness's rules |
| `packages/opencode-plugin-bridge/src/render.ts`               | Arguments and embedded shell                                 |
| `packages/opencode-plugin-bridge/src/index.ts`                | The opencode plugin                                          |
| `packages/opencode-plugin-bridge/src/cli.ts`                  | The `list` command                                           |
| `docs/adr`, `GLOSSARY.md`                                     | Decisions and the domain vocabulary                          |
| `tools/scripts`                                               | Release, packaging and history checks                        |

### Try it in opencode

```sh
pnpm build
```

Then list the package's directory in `~/.config/opencode/opencode.json`:

```json
{
    "plugins": [
        "/path/to/opencode-plugin-bridge/packages/opencode-plugin-bridge"
    ]
}
```

---

## Git workflow

This project follows a **develop-based git flow**:

| Branch        | Purpose                                         |
| ------------- | ----------------------------------------------- |
| `main`        | Release-ready code only. Never commit directly. |
| `develop`     | Integration branch. Feature branches land here. |
| `feat/<name>` | New features, branched from `develop`.          |
| `fix/<name>`  | Bug fixes, branched from `develop`.             |

```sh
git checkout develop
git pull
git checkout -b feat/my-feature

# ... make changes ...

git push -u origin feat/my-feature
# Open a PR targeting develop
```

History is linear: no merge commits, on any branch. Rebase your branch onto `develop`
(`git rebase develop`), then fast-forward `develop` to it (`git merge --ff-only`), or rebase-merge
the PR on GitHub. Fast-forward `main` to `develop` with `git push origin develop:main`, never a
merge commit, so `main` keeps the same commits `nx release` reads. Merge commits are refused
locally and checked in CI (`tools/scripts/check-linear.mjs`).

---

## Commit conventions

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), enforced by
[commitlint](https://commitlint.js.org/) in a husky `commit-msg` hook. The `pre-commit` hook
lints and formats staged files (eslint, prettier), runs the tests of the projects the staged files affect
(and of those that depend on them; CI runs them all) and refuses to
conclude a conflicted merge. The `pre-merge-commit` hook refuses merge commits. The `post-merge`,
`post-checkout` and `post-rewrite` hooks run `pnpm install --prefer-offline` when a merge, branch
checkout or rebase changes `pnpm-lock.yaml`.

```
<type>(<scope>): <short description>
```

| Type       | When to use                                               |
| ---------- | --------------------------------------------------------- |
| `feat`     | A new feature                                             |
| `fix`      | A bug fix                                                 |
| `chore`    | Build process, dependencies, tooling                      |
| `docs`     | Documentation only changes                                |
| `refactor` | Code restructuring without behavior change                |
| `test`     | Adding or fixing tests                                    |
| `ci`       | CI/CD configuration changes                               |
| `perf`     | A performance improvement                                 |
| `style`    | Formatting/whitespace changes with no code meaning change |
| `build`    | Changes to the build system or external dependencies      |
| `revert`   | Reverts a previous commit                                 |

```
feat(copilot): read plugins of a local marketplace
fix(render): quote arguments for PowerShell
docs(readme): document the shell option
```

Versions and the changelog come from these messages, so pick the type with care: `feat` bumps
the minor version, `fix` and `perf` the patch. While the version is 0.x, everything but a breaking change
bumps the patch.

---

## Testing

```sh
pnpm test          # unit tests, on a fake home
pnpm e2e           # the real opencode, Claude Code and Copilot CLIs
pnpm lint
pnpm typecheck
pnpm smoke:npm     # packs the npm package, installs it and runs it (after pnpm build)
```

The end-to-end tests need no account: they install plugins from local marketplaces into a throwaway home
and use a stub model. They compare the bridge's names with what each CLI lists. The CLI versions are
pinned in `packages/opencode-plugin-bridge/package.json`; bump them often, since that is how a change
in a store's format shows up.

---

## Reviewing

Review each ticket's change before it is merged (`docs/agents/implementing.md`). A change that departs
from the spec (`.scratch/<feature>/spec.md`) updates the spec in the same commit. A trade-off a later
contributor might undo also gets an ADR in `docs/adr/`. Names, comments and docs use the terms in
`GLOSSARY.md`.

---

## Release process

Releases are cut by CI with [Nx Release](https://nx.dev/features/manage-releases) from the conventional
commits. `pnpm release:dry` previews one.

Fast-forwarding `main` to `develop` with `pnpm release:promote` runs `.github/workflows/release.yml`. The
script pushes only when CI passed on that exact `develop` commit (`--dry-run` checks without pushing).
The workflow tests the tree, bumps the version, writes `CHANGELOG.md`, tags `v<version>`, publishes to npm
and brings the release commit back to `develop`.

The very first release (0.1.0) only runs by hand: **Actions → Release → Run workflow** with
`first_release` ticked. It needs an `NPM_TOKEN` secret. Set up npm trusted publishing afterwards, and
delete the secret.
