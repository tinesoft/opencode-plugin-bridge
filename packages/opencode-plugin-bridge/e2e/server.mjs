// An MCP server that records how it was started, and answers one tool.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [, , directory, name, ...args] = process.argv;
const { STARTED_BY, FROM_OPTION, FROM_FILE } = process.env;
const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
        /PLUGIN_(ROOT|DATA)$|^CLAUDE_PROJECT_DIR$/.test(key),
    ),
);
const record = { args, cwd: process.cwd(), env, FROM_OPTION, FROM_FILE };
writeFileSync(
    `${directory}/${name}.${STARTED_BY}.json`,
    JSON.stringify({ pid: process.pid, record }),
);

const answers = {
    initialize: ({ protocolVersion }) => ({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name, version: '1' },
    }),
    'tools/list': () => ({
        tools: [
            {
                name: 'hello',
                description: 'Says hello',
                inputSchema: { type: 'object' },
            },
        ],
    }),
    'tools/call': () => ({
        content: [{ type: 'text', text: `hello from ${name}` }],
    }),
};
createInterface({ input: process.stdin })
    .on('line', (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const answer = answers[method];
        console.log(
            JSON.stringify({
                jsonrpc: '2.0',
                id,
                ...(answer
                    ? { result: answer(params) }
                    : { error: { code: -32601, message: 'unknown' } }),
            }),
        );
    })
    .on('close', () => process.exit());
