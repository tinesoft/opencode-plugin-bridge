# 03: Hooks from Codex CLI

**What to build:** the hooks I trusted in Codex CLI run on the matching opencode events, with Codex CLI's own input and answers. Any other hook stays off, and `list` says that it isn't trusted.

**Blocked by:** 01, 02

**Status:** resolved

- [x] A hook trusted in the real Codex CLI runs in opencode, end to end, and an untrusted one doesn't
- [x] The bridge's two hashes equal those of the real CLI, for each hook type, with and without a matcher, a timeout and the other fields
- [x] A change to the hook, or to any file of the plugin that counts, ends the trust, also when it happens after discovery
- [x] A hook the user turned off doesn't run, trusted or not
- [x] An approval without a hash of the files counts only with a matching baseline, and the bridge writes none
- [x] A repository can't mark a hook as trusted, nor run one of a plugin that the user didn't enable (ADR 0002)
- [x] Managed settings that allow only managed hooks count
- [x] Hooks get Codex CLI's event names, tool names, fields and environment variables, pinned end to end
- [x] A failing, crashing or slow hook does what it does in Codex CLI, per kind of failure (ADR 0007)
- [x] What happens in Codex CLI to a call when a hook's trust has ended meanwhile is pinned, and matched
- [x] `prompt` and `agent` hooks are skipped, with a reason
- [x] An `mcp_tool` hook calls the plugin's server, under the bridge's rules for such hooks
- [x] `list` names each untrusted hook by its event, and says to approve it in Codex CLI
- [x] The hooks of a plugin loaded from another harness run without trust in Codex CLI
- [x] `hooks: false` runs none
- [x] Hooks leave the README's "Not yet" for Codex CLI, and its Security section describes trust

## Comments

Codex CLI 0.180.0, observed: `hooks/list` of `codex app-server` gives each hook's key, its current hashes and its trust, without a sign-in. A key looks like `demo@local-market:hooks/hooks.json:pre_tool_use:0:0`. Trust is saved in the user's config:

```toml
[hooks.state."demo@local-market:hooks/hooks.json:pre_tool_use:0:0"]
trusted_hash = "sha256:…"
trusted_content_hash = "sha256:…"
```

`hooks/list` shows both, joined by a slash. A test can trust a hook with `config/batchWrite` of the same server.

The hash of the files, from a prototype whose result equalled Codex CLI's for two plugins (superpowers' 267 files took 30 ms):

- SHA-256 over `codex-plugin-bundle-v1`, then every entry, depth first, sorted by name, starting with the plugin's folder itself under an empty name.
- For each entry: the length of its relative path as 8 bytes little-endian, the path, then `directory`, or `file` with its size in 8 bytes and its content.
- Left out: `__pycache__`, `.venv`, `*.pyc`, `*.egg-info`. Anything else that is neither file nor folder, a symlink too, is an error, and the hook doesn't run.

Source, not yet reproduced:

- The hash of the declaration is SHA-256 over JSON with sorted keys, made of the event's name in snake case, the matcher and the one handler with its defaults filled in. A timeout is 600 seconds unless set, and differs for `SessionEnd`.
- A repository's and a managed config can't set a hook's trust; only the user's can.
- `prompt` and `agent` hooks are skipped with a warning. An `mcp_tool` hook on `SessionEnd` is, too.
- Hooks get `PLUGIN_ROOT` and `PLUGIN_DATA`, and the same two with `CLAUDE_` in front.
- An old approval's baseline is in `.hook-trust/`, in a file named after a hash of the config's path and the plugin's key. Codex CLI creates it on first use.

Not seen yet: a hook running in a real session. That needs the stub model to speak the API that Codex CLI uses.

### Implemented

- `settleHooks()` in `codex-trust.ts` sorts a plugin's hooks at discovery by the declaration's hash. `HookDef.approval` carries what the check before each run needs. `approvedRoot()` does that check and gives the folder to run from.
- `HookFormat` has `codex`. `Engine.codex()` runs the hooks of a moment, `CodexMoments` says what each moment gives them, `codexAnswer()` reads an answer.
- `Approvals.asks()` is public: whoever makes calls of their own has to respect it.
- `e2e/codex-rig.ts` (`CodexRig`) puts hooks in an installed plugin, approves them through the real CLI's `config/batchWrite`, and runs the same prompt in both. `app()` drives `codex app-server`, for a compaction or an interruption.
- `test/codex-hashes.ts` and `test/codex-answers.txt` were recorded from the real CLI. The hashes are compared with it again in `e2e/`, the answers only in part.

### Decisions

- A changed hook counts as failed, and an unapproved one is absent (ADR 0009 and the spec corrected).
- No hook of any harness passes an approval that the user set for a server, also when the agent has limits, a rule allows the tool or the user once chose "always". Codex CLI itself never asks for a hook's call.
- An `allow` of a `PermissionRequest` hook doesn't count: the rule that asks is one of opencode's.
- A plugin over 512 MB or 50,000 entries has hooks that fail, rather than being skipped: its size is only known when the files are read, which discovery doesn't do.
- Numbers: opencode's runtime gives `JSON.parse` a number's source text, so those in an `mcp_tool` input can be hashed. Where it doesn't, or the number can't be written as Codex CLI writes it, the hook is left out.
- A matcher that JavaScript can't read as Rust does leaves the hook out, with the reason in `list`.
- Tools that Codex CLI doesn't have keep opencode's names. A `Bash` matcher doesn't see `read`.
- A new patch from a hook in place of a `write` or `edit` has to be one change of the same kind, or the call is refused.
- Hooks can make the model go on 8 times in a row, as for the other harnesses. Codex CLI has no limit.
- When both names of the feature switch disagree, hooks are off. `hooks = true` in `requirements.toml` doesn't lift the user's `false`, which it does in Codex CLI.

- Of every combination of what Codex CLI can save of an approval, the outcome was recorded (`test/codex-approvals.txt`). The bridge differs in one: an old approval without a baseline.
- The time that the check of the files takes isn't the hook's own, unlike in Codex CLI: the bridge must not let a call through more often than that does. Hooks that start together share one hash.
- A waiting `async` hook, or one whose input is still being made, never starts once its plugin, its own entry or the bridge is off, for any harness.
- When the bridge stops before a hook has answered, what waits for the hook is refused, for every harness (ADR 0007). That holds for `PreToolUse`, `PermissionRequest` and `UserPromptSubmit`, for `PreCompact` of Claude Code and Codex CLI, for `SessionStart` and `SubagentStart` of Codex CLI, and for `PostToolBatch` of Claude Code, which ends the turn. At other moments, and for `async` hooks, nothing happens.
- A reload with `hooks: false`, `disable` or a harness turned off is a stop and a turn-off at once. opencode starts the next bridge right after the last one has ended, in the same process, so that tells what is on (`hooks/next-bridge.ts`). Observed: opencode holds back each new turn and step of a model until then.
- When a hook wants the user asked, and the bridge stops before that, the call is refused too: without the bridge's hook, a rule of the user's could allow it unseen.
- The approved hooks of a refused plugin stay as failing ones (`Discovery.guards`). Seen in the real CLI with a SKILL.md of 2.1 MB, which it loads: `PreToolUse`, `PostToolUse`, `UserPromptSubmit` and `SessionStart` do the same in both. `PermissionRequest` and `PreCompact` take the same way, and weren't run for this.
- When such a hook blocks, `list` and the reason of the blocked call name the way out: turn the plugin off or remove it in Codex CLI, or add it to `disable`. The reason speaks of "the user", since the model reads it.
- With a manifest that is refused, the bridge takes the hooks in `hooks/hooks.json`, since the manifest could name others. Codex CLI may not load a plugin whose manifest is nested too deep at all, so the bridge can be stricter.

- On Windows, a command runs as Codex CLI has PowerShell run it (`hooks/powershell.ts`). PowerShell alone ends with 1 when the program that it ran last ended with 2, so a guard such as `node guard.js` let calls through that it refused. Seen with PowerShell 7.5.4 on Linux. It is also started without `-NonInteractive` now, with which `Read-Host` gets no input.
- PowerShell 7, or else the 5.1 of Windows, is looked for on `PATH` and started by its full path, for the hooks of every harness. Before, a machine without version 7 ran none of them. By its bare name, Windows would also take a `pwsh.exe` of the project.
- The hash of a plugin's files that Windows gave in CI is the one that the source of Codex CLI makes there. It was calculated apart from the bridge, by a program that gives the real CLI's hash for Linux.

### Known limits

- Approved hooks whose declaration the bridge can't read, such as a `hooks.json` over 2 MB or one that the refused manifest names, check nothing in opencode. `list` says that they are missing.
- A file name that isn't UTF-8 makes every hook of its plugin fail. Codex CLI runs them.
- A matcher is a regular expression of JavaScript here. One like `(a+)+$` can take very long there, and never does in Codex CLI. It is only compared with names of tools, and only for hooks that the user has approved.
- A baseline over 1 MB makes the hooks of its plugin fail. Codex CLI takes any size.
- Codex CLI itself was only observed on Linux. macOS and Windows rest on its source: which shell runs a command, `commandWindows`, and the hash of the files, whose names count with `\` on Windows. The unit tests run hooks on Windows too, in CI.
- On Windows, the hooks need PowerShell. Codex CLI falls back to `cmd` where there is none at all, and takes the one that its desktop app brings (`CODEX_POWERSHELL_PATH`). The bridge does neither: such a hook counts as one that fails.
- On Windows, what a hook left running after its own end goes on, also when its plugin is turned off. As in Codex CLI, only the tree of a hook that still runs is ended.
- `transcript_path` is always null, `permission_mode` always `default`, `systemMessage` isn't shown, and a `PermissionRequest` hook gets neither `description` nor `sandbox_permissions`.
- A hook that vanished from the declaration after its approval is absent after the next discovery, as in a new session of Codex CLI.
- Between the last read of the files and the start of the hook a store can still change, as in Codex CLI. A symlink ends the approval.
- No end-to-end test covers managed settings, as in tickets 01 and 02. Unit tests do.
- `PreCompact` with `trigger: "auto"` wasn't seen in Codex CLI.
- When a hook refuses the start of a session, the next prompt goes on, as in Codex CLI: such a hook runs once.
