# A Codex CLI hook runs only when the user trusted it in Codex CLI

Codex CLI asks the user to approve each hook of a plugin, and saves a hash of the hook's declaration and one of the plugin's files. The bridge computes both and runs a hook only when they match. Any other hook is skipped, with the reason in `list`. Running it would bypass an approval that the user counts on.

This is an exception to "everything enabled in its harness is active by default". The other two harnesses have no such approval, so nothing changes for them.

## Considered options

- **Run the hooks of every enabled plugin**, as for the other harnesses. Simpler, but code that Codex CLI holds back would run in opencode.
- **Accept any saved approval without comparing.** An update could then bring a hook nobody approved.

## Consequences

The hashes aren't documented. `e2e/` compares them with those of the real CLI. When a new version changes them, hooks stay off until the bridge follows: it fails towards not running.

An update of a plugin ends the trust in its hooks, as in Codex CLI. The user approves them again there, since the bridge never writes to a store.

Trust counts only for a plugin loaded from Codex CLI. When Claude Code or Copilot CLI has the same plugin, that copy is the one loaded, and its hooks run although the user may not have trusted them in Codex CLI: the user enabled that copy in a harness without such an approval.
