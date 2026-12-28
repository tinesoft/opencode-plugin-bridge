# Contributing to opencode-plugin-bridge

Thank you for your interest in contributing!

---

## Development setup

The project uses a **devcontainer** for a consistent environment, with Node 24, pnpm and the opencode,
Claude Code, Copilot and Codex CLIs.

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

In `packages/opencode-plugin-bridge/src`:

| Path                                 | What                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `discover.ts`                        | The one entry to discovery: every plugin to bridge, and why others not              |
| `claude.ts`,`copilot.ts`, `codex.ts` | Find installed, enabled plugins in each harness's store                             |
| `codex-config.ts`                    | The few settings the bridge uses of Codex CLI's config, which can hold secrets      |
| `codex-features.ts`                  | The features that Codex CLI takes only as a switch, or never as one                 |
| `codex-plugin.ts`                    | Read a plugin's components by Codex CLI's rules                                     |
| `codex-content.ts`                   | The hash of a plugin's files that Codex CLI keeps with an approval                  |
| `codex-frontmatter.ts`               | Read a SKILL.md as Codex CLI does: what it repairs, and what it refuses             |
| `codex-hooks.ts`                     | The hooks a Codex CLI plugin declares, each with Codex CLI's hash of it             |
| `codex-matcher.ts`                   | What a matcher of a Codex CLI hook covers                                           |
| `codex-policy.ts`                    | Which marketplaces Codex CLI's managed requirements allow                           |
| `codex-servers.ts`                   | Make the MCP servers of a Codex CLI plugin ready to start, by Codex CLI's rules     |
| `codex-private.ts`                   | The variables that Codex CLI hands on to no program                                 |
| `codex-text.ts`                      | Space around a text and the order of names, as Codex CLI sees them                  |
| `codex-trust.ts`                     | Whether the user's approval of a hook in Codex CLI holds, also right before it runs |
| `codex-version.ts`                   | The version of a plugin that Codex CLI uses                                         |
| `launch.ts`                          | Starts a server with some variables only, decided when it starts                    |
| `approvals.ts`                       | Has opencode ask before a tool for which Codex CLI would                            |
| `components.ts`                      | Read a plugin's components, by Claude Code's and Copilot CLI's rules                |
| `mcp.ts`, `policy.ts`                | Make MCP servers ready to start; Claude Code's allow and deny lists                 |
| `agents.ts`                          | An agent's fields, and its tool limits as rules of opencode                         |
| `hooks/answers.ts`                   | What a hook's output means, by each harness's rules, also when it fails             |
| `hooks/codex-answers.ts`             | The same for Codex CLI, which reads an answer strictly                              |
| `hooks/codex-moments.ts`             | What Codex CLI's hooks are told at each moment, and what they want                  |
| `hooks/codex-tools.ts`               | Tool names and inputs, from opencode to Codex CLI and back                          |
| `hooks/command.ts`                   | Runs a `command` hook, with the variables of its harness                            |
| `hooks/declare.ts`                   | The hooks a plugin declares, and what each CLI makes of a malformed one             |
| `hooks/engine.ts`                    | Which hooks run at a moment, in what order, and what they answer                    |
| `hooks/hidden.ts`                    | The bridge's own agents that work for hooks, and who may use them                   |
| `hooks/http.ts`                      | Sends an `http` hook, to addresses that it may reach only                           |
| `hooks/judge.ts`                     | Has a model decide for `prompt` and `agent` hooks                                   |
| `hooks/match.ts`                     | Which calls a matcher or an `if` rule of a hook covers                              |
| `hooks/mcp-tool.ts`                  | Calls the tool of an `mcp_tool` hook, under the user's rules                        |
| `hooks/models.ts`                    | The model for a `prompt` or `agent` hook: one that the user chose                   |
| `hooks/moments.ts`                   | The moments of opencode at which hooks run, and what an answer does                 |
| `hooks/next-bridge.ts`               | What is on once the options of the bridge have changed, for calls that still wait   |
| `hooks/patch.ts`                     | opencode's patches as the edits of Claude Code, and back                            |
| `hooks/payload.ts`                   | The input of a hook, in the spelling of its event                                   |
| `hooks/powershell.ts`                | Which PowerShell runs a hook on Windows, and that its exit code arrives             |
| `hooks/processes.ts`                 | Starts the commands of hooks, and ends all that they started                        |
| `hooks/settings.ts`                  | What a harness's settings turn off or limit for hooks                               |
| `hooks/shell-lines.ts`               | What a line of shell runs, as Claude Code tells for its `if` rules                  |
| `hooks/state.ts`                     | What the bridge remembers of a session for its hooks                                |
| `hooks/tools.ts`                     | Tool names and inputs, from opencode to each harness and back                       |
| `hooks/transcripts.ts`               | A session as the transcript file that hooks of Claude Code read                     |
| `limits.ts`                          | Adds the agents to opencode, and holds them to their tool limits                    |
| `called.ts`                          | Which tool a call means, whatever name the model gave it                            |
| `render.ts`                          | Arguments and embedded shell                                                        |
| `events.ts`                          | Following opencode's events                                                         |
| `time.ts`                            | Waiting no longer than Node can, and `Countdown`: a time limit that can be paused   |
| `frontmatter.ts`                     | Reads Markdown with frontmatter, and any YAML, also when it is broken or hostile    |
| `files.ts`                           | Safe reads: a store or a repository's file can be missing or hostile                |
| `budget.ts`                          | How much of a plugin's files is read, so that none can stop opencode                |
| `printable.ts`                       | Show text from outside without control characters                                   |
| `config.ts`                          | Where opencode's config files are, and which list the bridge                        |
| `install.ts`                         | The `install` command: has opencode add the bridge to a config                      |
| `index.ts`, `cli.ts`                 | The opencode plugin, and the commands. Both discover by `discover()`                |

Elsewhere: decisions in `docs/adr`, the domain vocabulary in `GLOSSARY.md`, and release, packaging and
history checks in `tools/scripts`.

### Try it in opencode

```sh
pnpm opencode                  # in this repository
pnpm opencode /path/to/project # in another one
```

This builds the bridge, then opens the pinned opencode with it, on a private server. Your opencode
configuration still applies and is not changed.

To use your build in every opencode session instead, run `pnpm build` and list the package's directory in
`~/.config/opencode/opencode.json`:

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
pnpm e2e           # the real opencode, Claude Code, Copilot and Codex CLIs
pnpm compare       # server lists and `if` rules of hooks against the real Claude Code, about 220 sessions
pnpm lint
pnpm typecheck
pnpm smoke:npm     # packs the npm package, installs it and runs it (after pnpm build)
```

The end-to-end tests need no account: they install plugins from local marketplaces into a throwaway home
and use a stub model. They compare the bridge's names with what each CLI lists. The CLI versions are
pinned in `packages/opencode-plugin-bridge/package.json`; bump them often, since that is how a change
in a store's format shows up.

Test at the highest of these seams that can show the behaviour:

- **`discover()` on a fake home** (`test/fake-home.ts`): what is found, enabled, skipped and why. Most tests.
- **The CLIs** (`e2e/rig.ts`): what a harness itself does, and what reaches opencode.
- **The plugin on a mock host** (`test/host.test.ts`, `test/hook-moments.test.ts`): what must be safe although the real opencode doesn't do it,
  or not at will, such as a reload that fails.
- **A module's own function**: only for rules with many cases, such as arguments.

A fake home shares its author's beliefs about the store. Before you add a new state of a store or its
settings to one, see what the real CLI does with that state, and pin it in `e2e/`.

`pnpm compare` checks that the bridge is never weaker than Claude Code. For the allow and deny lists it
also names every case where it is stricter. When a shell line turns up that it reads differently, add it to
`e2e/shell-lines.txt`.

---

## Reviewing

Review each ticket's change before it is merged (`docs/agents/implementing.md`). A change that departs
from the spec (`.scratch/<feature>/spec.md`) updates the spec in the same commit. A trade-off a later
contributor might undo also gets an ADR in `docs/adr/`. Names, comments and docs use the terms in
`GLOSSARY.md`.

A fix for a hole covers the rule, not the reported case. List every way in (settings file, folder, install
scope, order of events, spelling) and test each against the real CLI. The reviewer looks for the one that
is missing from the list.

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
