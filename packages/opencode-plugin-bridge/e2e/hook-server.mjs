// An MCP server whose tool `echo` answers with `say`, or in the way that `mode` names.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';

const [, , log, delay = '0'] = process.argv;
const send = (message) =>
    console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const text = (value) => ({ type: 'text', text: value });

createInterface({ input: process.stdin })
    .on('line', async (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        if (method === 'initialize') {
            await wait(Number(delay));
            return send({
                id,
                result: {
                    protocolVersion: params.protocolVersion,
                    capabilities: { tools: {} },
                    serverInfo: { name: 'hooks', version: '1' },
                },
            });
        }
        if (method === 'tools/list') {
            const inputSchema = { type: 'object' };
            const tool = { name: 'echo', description: 'Echo', inputSchema };
            return send({ id, result: { tools: [tool] } });
        }
        if (method !== 'tools/call')
            return send({ id, error: { code: -32601, message: 'unknown' } });
        const input = params.arguments ?? {};
        appendFileSync(log, `${JSON.stringify(input)}\n`);
        const { mode, say = '' } = input;
        if (mode === 'hang') return;
        if (mode === 'die') process.exit(1);
        if (mode === 'error' || params.name !== 'echo')
            return send({ id, error: { code: -1, message: 'no' } });
        const content = [text(say), ...(mode === 'two' ? [text('x')] : [])];
        send({
            id,
            result: {
                content: mode === 'structured' ? [] : content,
                ...(mode === 'structured'
                    ? { structuredContent: JSON.parse(say) }
                    : {}),
                ...(mode === 'failed' ? { isError: true } : {}),
            },
        });
    })
    .on('close', () => process.exit());
