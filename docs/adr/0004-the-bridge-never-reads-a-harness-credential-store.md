# The bridge never reads a harness's credential store

Claude Code saves a plugin's sensitive `userConfig` values apart from the others: on Linux in `~/.claude/.credentials.json`, the file that also holds its sign-in. The bridge doesn't open it, nor the Keychain on macOS. An npm package that runs in every session has no business in a file with a sign-in, and each platform would need its own code.

The user gives such a value to the bridge instead, in its `userConfig` option, by plugin key. An MCP server that needs a value nobody gave is skipped, and `list` names the missing one. This is the one exception to "active by default": the plugin needs a step in opencode that it didn't need in its harness.
