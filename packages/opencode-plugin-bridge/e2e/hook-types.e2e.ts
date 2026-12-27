import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HookRig } from './hooks-rig.ts';
import { PACKAGE, type Step } from './rig.ts';

// Hooks that aren't commands: what each harness does with them, and with their failures (docs/adr/0007),
// and that opencode does the same.

const call = (tool: string): Step => [
    { tool, input: { command: 'echo RAN', description: 'd' } },
];
const claudeSays = (fields: object, hookEventName = 'PreToolUse') =>
    JSON.stringify({ hookSpecificOutput: { hookEventName, ...fields } });
const DENY = claudeSays({
    permissionDecision: 'deny',
    permissionDecisionReason: 'WHY',
});
const COPILOT_DENY = JSON.stringify({
    permissionDecision: 'deny',
    permissionDecisionReason: 'WHY',
});
const RUNS = /^RAN/;

/** What a path answers. Without one, nothing ever comes. */
const PAGES: Record<string, [number, string, string?]> = {
    '/deny': [200, DENY],
    '/deny500': [500, DENY],
    '/copilot': [200, COPILOT_DENY],
    '/copilot500': [500, COPILOT_DENY],
    '/redirect': [302, '', '/deny'],
    '/copilotredirect': [302, '', '/copilot'],
    '/empty': [200, ''],
    '/none': [204, ''],
    '/text': [200, 'hello'],
    '/bad': [200, '{bad'],
    '/unknown': [200, claudeSays({ permissionDecision: 'nope' })],
    '/copilotunknown': [200, '{"permissionDecision":"nope"}'],
    '/input': [200, claudeSays({ updatedInput: { command: 'echo CHANGED' } })],
    '/args': [
        200,
        JSON.stringify({
            modifiedArgs: { command: 'echo CHANGED', description: 'd' },
        }),
    ],
};
const seen: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
const server = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => (body += part));
    request.on('end', () => {
        const { url = '', headers } = request;
        seen.push({ url, headers, body });
        const page = PAGES[url.split('?')[0] ?? ''];
        if (!page) return;
        const [status, text, location] = page;
        response.writeHead(status, location ? { location } : {});
        response.end(text);
    });
});
let url = '';
beforeAll(async () => {
    await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    server.close();
    server.closeAllConnections();
});

describe('http hooks of Claude Code', () => {
    const rig = new HookRig('claude', { TOKEN: 'tok', OTHER: 'oth' });
    const hook = (address: string, more: object = {}) => ({
        PreToolUse: [
            {
                hooks: [
                    {
                        type: 'http',
                        url: address.startsWith('/') ? url + address : address,
                        ...more,
                    },
                ],
            },
        ],
    });
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode();
    });
    afterAll(() => rig.stop());

    const block = { onFailure: 'block' };
    const FAILED = /failed; blocking because onFailure is "block"/;
    it.each<[string, string, object, RegExp]>([
        ['refuses', '/deny', {}, /^PreToolUse:Bash hook error: WHY$/],
        ['changes the input', '/input', {}, /^CHANGED/],
        ['refuses with an error status', '/deny500', {}, RUNS],
        ['redirects', '/redirect', {}, RUNS],
        ['says nothing', '/empty', {}, RUNS],
        ['has no content', '/none', {}, RUNS],
        ['sends text', '/text', {}, RUNS],
        ['sends broken JSON', '/bad', {}, RUNS],
        ['sends an unknown decision', '/unknown', {}, RUNS],
        ['takes too long', '/hang', { timeout: 1 }, RUNS],
        ['is not there', 'http://127.0.0.1:1/x', {}, RUNS],
        ['is a link-local address', 'http://169.254.169.254/x', {}, RUNS],
        ['fails, and wants that to block', '/deny500', block, FAILED],
        ['redirects, and wants that to block', '/redirect', block, FAILED],
        ['sends text, and wants that to block', '/text', block, FAILED],
        ['says nothing, and wants that to block', '/empty', block, RUNS],
        ['is not there, and must be', 'http://127.0.0.1:1/x', block, FAILED],
        [
            'is a link-local address, and must be reached',
            'http://169.254.169.254/x',
            block,
            FAILED,
        ],
        [
            'takes too long, and wants that to block',
            '/hang',
            { ...block, timeout: 1 },
            /timed out; blocking because onFailure is "block"/,
        ],
    ])('%s', async (_what, address, more, expected) => {
        rig.setHooks(hook(address, more));
        const wanted = [expect.stringMatching(expected)];
        expect((await rig.inCli(call('Bash'))).results).toEqual(wanted);
        await rig.reload();
        expect((await rig.inOpencode(call('shell'))).results).toEqual(wanted);
    });

    const HEADERS = {
        a: '$TOKEN',
        b: 'Bearer ${TOKEN}',
        c: 'x$OTHER.',
        d: '${user_config.k}',
    };
    it('send the input, with only the variables they may have', async () => {
        rig.setHooks(
            hook('/empty?t=$TOKEN&u=${TOKEN}', {
                headers: HEADERS,
                allowedEnvVars: ['TOKEN'],
            }),
        );
        await rig.reload();
        for (const run of [
            () => rig.inCli(call('Bash')),
            () => rig.inOpencode(call('shell')),
        ]) {
            seen.length = 0;
            await run();
            expect(seen).toHaveLength(1);
            const [request] = seen;
            expect(request?.url).toContain('$TOKEN');
            expect(request?.url).not.toContain('tok');
            expect(request?.headers).toMatchObject({
                a: 'tok',
                b: 'Bearer tok',
                c: 'x.',
                d: '${user_config.k}',
                'content-type': 'application/json',
            });
            expect(JSON.parse(request?.body ?? '')).toMatchObject({
                hook_event_name: 'PreToolUse',
                tool_name: 'Bash',
            });
        }
    });

    it('follow the lists of the settings, which a repository can only narrow', async () => {
        const file = 'home/.claude/settings.json';
        const settings = JSON.parse(
            readFileSync(`${rig.root}/${file}`, 'utf8'),
        );
        const own = 'project/.claude/settings.json';
        rig.setHooks(
            hook('/deny', { headers: HEADERS, allowedEnvVars: ['TOKEN'] }),
        );
        const reached = async (user: object, repository: object) => {
            rig.write(file, { ...settings, ...user });
            rig.write(own, repository);
            seen.length = 0;
            await rig.inCli(call('Bash'));
            const cli = seen.map(({ headers }) => headers.a);
            await rig.reload();
            seen.length = 0;
            // The bridge looks at each file on its own.
            await new Promise((resolve) => setTimeout(resolve, 1500));
            await rig.inOpencode(call('shell'));
            return [cli, seen.map(({ headers }) => headers.a)];
        };
        const no = { allowedHttpHookUrls: ['https://x.example/*'] };
        const yes = { allowedHttpHookUrls: [`${url}/*`] };
        expect(await reached(yes, {})).toEqual([['tok'], ['tok']]);
        expect(await reached(no, {})).toEqual([[], []]);
        expect(await reached({}, no)).toEqual([[], []]);
        // Claude Code joins the lists, so a repository can add to them there.
        expect(await reached(no, yes)).toEqual([['tok'], []]);
        const without = { httpHookAllowedEnvVars: ['OTHER'] };
        expect(await reached(without, {})).toEqual([[''], ['']]);
        rig.write(file, settings);
        rmSync(`${rig.root}/${own}`);
    });
});

describe('http hooks of Copilot CLI', () => {
    const rig = new HookRig('copilot', { TOKEN: 'tok', OTHER: 'oth' });
    const hook = (address: string, more: object = {}) => ({
        preToolUse: [
            {
                type: 'http',
                url: address.startsWith('/') ? url + address : address,
                ...more,
            },
        ],
    });
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode();
    });
    afterAll(() => rig.stop());

    const DENIED = /Denied by preToolUse hook/;
    it.each<[string, string, object, RegExp]>([
        ['refuses', '/copilot', {}, /Denied by preToolUse hook: WHY/],
        ['changes the input', '/args', {}, /^CHANGED/],
        ['has an error status', '/copilot500', {}, DENIED],
        ['redirects', '/copilotredirect', {}, DENIED],
        ['is not there', 'http://127.0.0.1:1/x', {}, DENIED],
        ['is a private address', 'https://169.254.169.254/x', {}, DENIED],
        ['takes too long', '/hang', { timeoutSec: 1 }, RUNS],
        ['says nothing', '/empty', {}, RUNS],
        ['has no content', '/none', {}, RUNS],
        ['sends text', '/text', {}, RUNS],
        ['sends broken JSON', '/bad', {}, RUNS],
        ['sends an unknown decision', '/copilotunknown', {}, RUNS],
    ])('%s', async (_what, address, more, expected) => {
        rig.setHooks(hook(address, more));
        const cli = (await rig.inCli(call('bash'))).results;
        expect(cli).toEqual([expect.stringMatching(expected)]);
        await rig.reload();
        const own = (await rig.inOpencode(call('shell'))).results;
        expect(own).toEqual([expect.stringMatching(expected)]);
        // The same words, too.
        if (expected !== RUNS && !/CHANGED/.test(expected.source))
            expect(own).toEqual(cli);
    });

    it('send the input, with the variables of the plugin in the address', async () => {
        rig.setHooks(
            hook('/empty?t=$TOKEN&u=${TOKEN}&r=${PLUGIN_ROOT}', {
                headers: {
                    a: '$TOKEN',
                    c: 'x$OTHER.',
                    d: '${CLAUDE_PLUGIN_ROOT}',
                },
                allowedEnvVars: ['TOKEN'],
            }),
        );
        await rig.reload();
        const requests = [];
        for (const run of [
            () => rig.inCli(call('bash')),
            () => rig.inOpencode(call('shell')),
        ]) {
            seen.length = 0;
            await run();
            const request = seen[0];
            const { a, c, d } = request?.headers ?? {};
            const { toolName, cwd } = JSON.parse(request?.body ?? '{}');
            requests.push({ path: request?.url, a, c, d, toolName, cwd });
        }
        expect(requests[0]).toMatchObject({ a: 'tok', c: 'x.' });
        expect(requests[1]).toEqual(requests[0]);
    });
});

describe('mcp_tool hooks of Claude Code', () => {
    const rig = new HookRig('claude');
    const log = `${rig.root}/calls`;
    const calls = () => {
        const text = existsSync(log) ? readFileSync(log, 'utf8').trim() : '';
        rmSync(log, { force: true });
        return text ? text.split('\n').map((line) => JSON.parse(line)) : [];
    };
    const servers = (delay = 0) => ({
        '.mcp.json': {
            mcpServers: {
                srv: {
                    command: process.execPath,
                    args: [
                        `${PACKAGE}/e2e/hook-server.mjs`,
                        log,
                        String(delay),
                    ],
                },
            },
        },
    });
    const hook = (input: object, more: object = {}, event = 'PreToolUse') => ({
        [event]: [
            {
                hooks: [
                    {
                        type: 'mcp_tool',
                        server: 'plugin:demo:srv',
                        tool: 'echo',
                        input,
                        ...more,
                    },
                ],
            },
        ],
    });
    beforeAll(async () => {
        await rig.install({}, servers());
        await rig.startOpencode(PACKAGE, {
            permissions: [
                { action: '*', resource: '*', effect: 'allow' },
                { action: 'demo_srv_echo', resource: '*', effect: 'allow' },
            ],
        });
    });
    afterAll(() => rig.stop());

    const block = { onFailure: 'block' };
    const FAILED =
        /failed; blocking because onFailure is "block" and the hook got no usable answer from its MCP server/;
    it.each<[string, object, object, RegExp]>([
        ['refuses', { say: DENY }, {}, /^PreToolUse:Bash hook error: WHY$/],
        ['names its server alone', { say: DENY }, { server: 'srv' }, RUNS],
        ['has no such server', { say: DENY }, { server: 'nope' }, RUNS],
        ['has no such tool', { say: DENY }, { tool: 'nope' }, RUNS],
        ['says nothing', { say: '' }, {}, RUNS],
        ['answers with text', { say: 'hello' }, {}, RUNS],
        ['answers with broken JSON', { say: '{bad' }, {}, RUNS],
        ['fails, though it refuses', { say: DENY, mode: 'failed' }, {}, RUNS],
        ['ends in an error', { mode: 'error' }, {}, RUNS],
        ['takes too long', { mode: 'hang' }, { timeout: 1 }, RUNS],
        ['adds a text after it refused', { say: DENY, mode: 'two' }, {}, RUNS],
        ['has only data', { say: DENY, mode: 'structured' }, {}, RUNS],
        ['has no such server, and must', {}, { ...block, server: 'x' }, FAILED],
        ['fails, and must not', { mode: 'failed' }, block, FAILED],
        ['answers with text, and must not', { say: 'x' }, block, FAILED],
        ['says nothing, which is no failure', { say: '' }, block, RUNS],
        [
            'takes too long, and must not',
            { mode: 'hang' },
            { ...block, timeout: 1 },
            /timed out; blocking because onFailure is "block"/,
        ],
        // The last one: its server starts again at the next call only.
        ['ends its server', { mode: 'die' }, {}, RUNS],
    ])('%s', async (_what, input, more, expected) => {
        rig.setHooks(hook(input, more), servers());
        const cli = (await rig.inCli(call('Bash'))).results;
        expect(cli).toEqual([expect.stringMatching(expected)]);
        await rig.reload();
        const own = (await rig.inOpencode(call('shell'))).results;
        expect(own).toEqual([expect.stringMatching(expected)]);
    });

    it('get what their input names, and add text to a prompt', async () => {
        rig.setHooks(
            {
                ...hook({
                    a: '${tool_input.command}|${tool_name}|${nope}|$HOME',
                    b: { c: ['${cwd}', 1] },
                }),
                ...hook({ say: 'NOTE' }, {}, 'UserPromptSubmit'),
            },
            servers(),
        );
        const wanted = [
            { say: 'NOTE' },
            { a: 'echo RAN|Bash||$HOME', b: { c: [rig.project, 1] } },
        ];
        calls();
        const cli = await rig.inCli(call('Bash'));
        expect(calls()).toEqual(wanted);
        expect(cli.texts.join()).toContain('NOTE');
        await rig.reload();
        const own = await rig.inOpencode(call('shell'));
        expect(calls()).toEqual(wanted);
        expect(own.texts.join()).toContain('NOTE');
    });

    it('wait for a server that is still starting', async () => {
        rig.setHooks(hook({ say: DENY }), servers(1000));
        const denied = ['PreToolUse:Bash hook error: WHY'];
        expect((await rig.inCli(call('Bash'))).results).toEqual(denied);
        await rig.reload();
        expect((await rig.inOpencode(call('shell'))).results).toEqual(denied);
    });

    it('reach no tool of opencode itself', async () => {
        const own = { server: 'opencode', tool: 'session.list' };
        rig.setHooks(hook({}, { ...block, ...own }), servers());
        await rig.reload();
        const { results } = await rig.inOpencode(call('shell'));
        expect(results).toEqual([expect.stringMatching(FAILED)]);
        expect(rig.log).toContain('"opencode" is not connected');
    });

    it('call a tool for an agent whose limits leave it out', async () => {
        rig.setHooks(hook({ say: DENY }), {
            ...servers(),
            'agents/git.md': '---\ndescription: d\ntools: Bash(echo *)\n---\nx',
        });
        await rig.reload();
        const id = await rig.newSession('demo:git');
        const { results } = await rig.goOn(id, call('shell'));
        expect(results).toEqual(['PreToolUse:Bash hook error: WHY']);
    });
});
