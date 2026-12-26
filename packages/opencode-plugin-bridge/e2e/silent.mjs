// An MCP server that starts and never answers.
process.stdin.resume().on('close', () => process.exit());
