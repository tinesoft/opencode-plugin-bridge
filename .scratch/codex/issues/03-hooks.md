# 03: Hooks from Codex CLI

**What to build:** the hooks I trusted in Codex CLI run on the matching opencode events, with Codex CLI's own input and answers. Any other hook stays off, and `list` says that it isn't trusted.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] A hook trusted in the real Codex CLI runs in opencode, end to end, and an untrusted one doesn't
- [ ] The bridge's two hashes equal those of the real CLI, for each hook type, with and without a matcher, a timeout and the other fields
- [ ] A change to the hook, or to any file of the plugin that counts, ends the trust, also when it happens after discovery
- [ ] A hook the user turned off doesn't run, trusted or not
- [ ] An approval without a hash of the files counts only with a matching baseline, and the bridge writes none
- [ ] A repository can't mark a hook as trusted, nor run one of a plugin that the user didn't enable (ADR 0002)
- [ ] Managed settings that allow only managed hooks count
- [ ] Hooks get Codex CLI's event names, tool names, fields and environment variables, pinned end to end
- [ ] A failing, crashing or slow hook does what it does in Codex CLI, per kind of failure (ADR 0007)
- [ ] What happens in Codex CLI to a call when a hook's trust has ended meanwhile is pinned, and matched
- [ ] `prompt` and `agent` hooks are skipped, with a reason
- [ ] An `mcp_tool` hook calls the plugin's server, under the bridge's rules for such hooks
- [ ] `list` names each untrusted hook by its event, and says to approve it in Codex CLI
- [ ] The hooks of a plugin loaded from another harness run without trust in Codex CLI
- [ ] `hooks: false` runs none
- [ ] Hooks leave the README's "Not yet" for Codex CLI, and its Security section describes trust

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
