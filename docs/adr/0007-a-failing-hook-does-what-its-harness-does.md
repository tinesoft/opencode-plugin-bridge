# A failing hook does what its harness does

A hook that runs before a tool call can fail to start, crash or time out. Its answer is then missing, and the bridge has to block the call or let it through.

The bridge does what the hook's own harness does in that case, per harness and per kind of failure. Each case is observed in the real CLI and pinned in `e2e/` first. A plugin's author tested the hook against that behaviour, and the user already lives with it.

An error of the bridge itself around a hook counts as such a failure. So a hook with `onFailure: "block"` still blocks, and a Copilot CLI hook still denies.

A bridge that stops is no failure of the hook. opencode stops it when the bridge's options change, also while a call waits for its hooks, and that call goes on. No harness has such a case. So whatever a hook could have refused is refused then, for every harness, until the hooks can be asked again. Only a hook that the next bridge no longer has gets no say. The old one doesn't know the new options, so it asks the next one what is on. Mostly the user has turned the hook off. Its plugin can also be missing there for another reason: it is refused, its harness's settings are broken, or another harness's copy has taken its place. Then the waiting call goes on as well, like every call after it. `list` gives the reason. The approved hooks of a refused Codex CLI plugin aren't missing (ADR 0009). When none starts within three seconds, it refuses.

We considered always blocking. One broken hook would then stop every tool call it matches, in opencode only. We also considered never blocking. A check that its harness enforces even when it fails would then stop guarding here, without telling anyone.

## Consequences

Where a harness lets the call through, a broken check doesn't guard in opencode either.

The harnesses can differ for the same failure. In Codex CLI, an approval that has ended is one too (ADR 0009). When a new CLI version changes a case, the bridge follows it.
