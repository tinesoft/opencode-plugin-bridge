# 1.0.0 (2026-12-28)

### 🚀 Features

- **agents:** make the agents of enabled plugins subagents in opencode ([708fede](https://github.com/tinesoft/opencode-plugin-bridge/commit/708fede))
- **cli:** name the mcp_tool hooks whose server is not there ([a6da5dd](https://github.com/tinesoft/opencode-plugin-bridge/commit/a6da5dd))
- **cli:** add an install command ([8220fa0](https://github.com/tinesoft/opencode-plugin-bridge/commit/8220fa0))
- **codex:** bridge Codex CLI plugins into opencode ([#2](https://github.com/tinesoft/opencode-plugin-bridge/pull/2))
- **hooks:** run the command hooks of enabled plugins in opencode ([27553f3](https://github.com/tinesoft/opencode-plugin-bridge/commit/27553f3))
- **hooks:** run http and mcp_tool hooks ([ccf6fa3](https://github.com/tinesoft/opencode-plugin-bridge/commit/ccf6fa3))
- **hooks:** run prompt and agent hooks ([60363c1](https://github.com/tinesoft/opencode-plugin-bridge/commit/60363c1))
- **mcp:** start plugins' MCP servers in opencode ([4437696](https://github.com/tinesoft/opencode-plugin-bridge/commit/4437696))

### 🩹 Fixes

- **agents:** close the ways around an agent's tool limits ([3881ca6](https://github.com/tinesoft/opencode-plugin-bridge/commit/3881ca6))
- **agents:** hold agents to their limits while an MCP server is slow ([3526189](https://github.com/tinesoft/opencode-plugin-bridge/commit/3526189))
- **agents:** keep the limits of removed agents, and list every agent of yours ([36cfb9f](https://github.com/tinesoft/opencode-plugin-bridge/commit/36cfb9f))
- **copilot:** follow the CLI's data directories and repository settings ([990071e](https://github.com/tinesoft/opencode-plugin-bridge/commit/990071e))
- **discovery:** follow Claude Code's install scopes ([116dc55](https://github.com/tinesoft/opencode-plugin-bridge/commit/116dc55))
- **discovery:** close the holes the second review found ([4127d7a](https://github.com/tinesoft/opencode-plugin-bridge/commit/4127d7a))
- **discovery:** recognise a marketplace-root plugin on Windows ([f8bd1cc](https://github.com/tinesoft/opencode-plugin-bridge/commit/f8bd1cc))
- **hooks:** run a hook with an `if` rule whenever Claude Code does ([9246240](https://github.com/tinesoft/opencode-plugin-bridge/commit/9246240))
- **hooks:** let no call past its guard ([7ed1c09](https://github.com/tinesoft/opencode-plugin-bridge/commit/7ed1c09))
- **hooks:** ask only a model the user chose, within the agent's limits ([411d861](https://github.com/tinesoft/opencode-plugin-bridge/commit/411d861))
- **hooks:** keep a check out of reach of the model and the repository ([d1bc3ac](https://github.com/tinesoft/opencode-plugin-bridge/commit/d1bc3ac))
- **hooks:** keep every check out of reach, and ask the user only once ([a9c148c](https://github.com/tinesoft/opencode-plugin-bridge/commit/a9c148c))
- **hooks:** guard a server that takes the place of a plugin's ([d45a0ed](https://github.com/tinesoft/opencode-plugin-bridge/commit/d45a0ed))
- **hooks:** check and show every file of a patch ([f6af4b3](https://github.com/tinesoft/opencode-plugin-bridge/commit/f6af4b3))
- **hooks:** tell hooks what a changed file was before ([71fa5a2](https://github.com/tinesoft/opencode-plugin-bridge/commit/71fa5a2))
- **hooks:** spell every field as Copilot CLI does ([f1eaea7](https://github.com/tinesoft/opencode-plugin-bridge/commit/f1eaea7))
- **hooks:** end the turn also when the user was asked meanwhile ([a4dd91a](https://github.com/tinesoft/opencode-plugin-bridge/commit/a4dd91a))
- **hooks:** match absolute file rules on Windows ([af0691b](https://github.com/tinesoft/opencode-plugin-bridge/commit/af0691b))
- **mcp:** close the holes the review of ticket 01 found ([5449d8a](https://github.com/tinesoft/opencode-plugin-bridge/commit/5449d8a))
- **mcp:** match deny lists on every port and spelling ([e06fdee](https://github.com/tinesoft/opencode-plugin-bridge/commit/e06fdee))
- **render:** run PowerShell as pwsh where it is installed ([e7236e0](https://github.com/tinesoft/opencode-plugin-bridge/commit/e7236e0))

### ❤️ Thank You

- Tine Kondo @tinesoft