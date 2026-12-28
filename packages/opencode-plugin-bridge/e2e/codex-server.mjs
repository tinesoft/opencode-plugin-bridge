// An MCP server that records how it was started: Codex CLI gives it few variables, so all of them count.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [, , directory, name, ...args] = process.argv;
writeFileSync(
    `${directory}/${name}.${process.pid}.json`,
    JSON.stringify({
        name,
        pid: process.pid,
        record: { args, cwd: process.cwd(), env: process.env },
    }),
);

const tool = (toolName, annotations) => ({
    name: toolName,
    description: toolName,
    inputSchema: { type: 'object' },
    annotations,
});
const answers = {
    initialize: ({ protocolVersion }) => ({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name, version: '1' },
    }),
    'tools/list': () => ({
        tools: [tool('hello'), tool('read', { readOnlyHint: true })],
    }),
    'tools/call': ({ name: called }) => ({
        content: [{ type: 'text', text: `${called} from ${name}` }],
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
