import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HookRig, isCheck } from './hooks-rig.ts';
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

describe('prompt hooks of Claude Code', () => {
    const rig = new HookRig('claude');
    const hook = (event: string, more: object = {}) => ({
        [event]: [
            {
                hooks: [
                    { type: 'prompt', prompt: 'THECHECK $ARGUMENTS', ...more },
                ],
            },
        ],
    });
    const NO = JSON.stringify({ ok: false, reason: 'WHY' });
    const checks = () => rig.model.requests.filter(isCheck);
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode();
    });
    afterAll(() => rig.stop());
    /** What the hook's model says, then how many requests the session makes, and what its last holds. */
    const both = async (
        hooks: object,
        verdict: Step,
        steps: (tool: string) => Step[] = (tool) => [call(tool), 'done'],
    ) => {
        rig.setHooks(hooks);
        rig.check = () => verdict;
        const cli = await rig.inCli(...steps('Bash'));
        await rig.reload();
        return [cli, await rig.inOpencode(...steps('shell'))];
    };

    it.each<[string, Step, object, number, RegExp]>([
        ['agrees', '{"ok": true}', {}, 2, RUNS],
        ['gives no verdict', 'I think so', {}, 2, RUNS],
        ['gives a verdict of the wrong form', '{"ok": "no"}', {}, 2, RUNS],
        ['fails', { status: 400 }, {}, 2, RUNS],
        ['takes too long', 'HANG', { timeout: 1 }, 2, RUNS],
        ['fails, and must not', 'x', { onFailure: 'block' }, 2, RUNS],
        [
            'objects, and wants the turn to go on',
            NO,
            { continueOnBlock: true },
            2,
            /^PreToolUse:Bash hook error: \[THECHECK \$ARGUMENTS\]: WHY$/,
        ],
    ])(
        'before a tool call: %s',
        async (_, verdict, more, requests, expected) => {
            for (const session of await both(
                hook('PreToolUse', more),
                verdict,
            )) {
                expect(session.requests).toHaveLength(requests);
                expect(session.results).toEqual([
                    expect.stringMatching(expected),
                ]);
            }
        },
    );

    it.each(['PreToolUse', 'PostToolUse'])(
        'end the turn when they object on %s',
        async (event) => {
            for (const { requests } of await both(hook(event), NO))
                expect(requests).toHaveLength(1);
            expect(rig.log).toContain('a hook ended the turn: WHY');
        },
    );

    it('object after a tool call, and let the turn go on', async () => {
        for (const { texts } of await both(
            hook('PostToolUse', { continueOnBlock: true }),
            NO,
        ))
            expect(texts.join('\n')).toMatch(/PostToolUse:Bash hook.*WHY/s);
    });

    it('stop a prompt', async () => {
        rig.setHooks(hook('UserPromptSubmit'));
        rig.check = () => NO;
        expect((await rig.inCli('done')).requests).toEqual([]);
        await rig.reload();
        await expect(rig.inOpencode('done')).rejects.toThrow('500');
    });

    it('make the model go on until it is done, or never can be', async () => {
        const verdicts = (...all: object[]) => {
            rig.check = () => JSON.stringify(all.shift() ?? { ok: true });
        };
        rig.setHooks(hook('Stop'));
        await rig.reload();
        for (const run of [
            () => rig.inCli('one', 'two'),
            () => rig.inOpencode('one', 'two'),
        ]) {
            verdicts({ ok: false, reason: 'WHY' });
            const { requests, texts } = await run();
            expect(requests).toHaveLength(2);
            expect(texts.join('\n')).toContain('Stop hook feedback:\n');
            expect(texts.join('\n')).toContain('WHY');
            // The first check gets the conversation too.
            expect(JSON.stringify(checks()[0]?.messages)).toContain('one');
            verdicts({ ok: false, reason: 'WHY', impossible: true });
            expect((await run()).requests).toHaveLength(1);
        }
    });

    it("use the model they name if one of the user's providers has it, else the session's", async () => {
        const models: string[] = [];
        for (const model of ['gpt-5', 'claude-nope', undefined]) {
            rig.setHooks(hook('PreToolUse', model ? { model } : {}));
            rig.check = () => '{"ok": true}';
            await rig.reload();
            await rig.inOpencode(call('shell'));
            models.push(...checks().map((request) => request.model));
        }
        expect(models).toEqual(['gpt-5', 'm', 'm']);
        const id = await rig.newSession(undefined, 'gpt-5');
        await rig.goOn(id, call('shell'));
        expect(checks().map(({ model }) => model)).toEqual(['gpt-5']);
    });
});

describe('the model that a hook asks', () => {
    const rig = new HookRig('claude');
    afterEach(() => rig.stopOpencode());
    afterAll(() => rig.stop());
    const answer = (request: Parameters<typeof isCheck>[0]): Step =>
        request.tools?.length
            ? [{ tool: 'opencode_plugin_bridge_answer', input: { ok: true } }]
            : '{"ok": true}';
    const EVENTS = {
        prompt: ['UserPromptSubmit', 'PreToolUse', 'Stop'],
        agent: ['UserPromptSubmit', 'PreToolUse', 'Stop'],
    };
    const start = async (type: 'prompt' | 'agent', config: object) => {
        const hooks = [{ type, prompt: 'THECHECK' }];
        const all = Object.fromEntries(
            EVENTS[type].map((event) => [event, [{ hooks }]]),
        );
        if (!existsSync(`${rig.root}/market`)) await rig.install(all);
        rig.setHooks(all);
        rig.check = answer;
        await rig.startOpencode(PACKAGE, config);
    };
    /** The models that hooks asked, and those that the session used. */
    const turn = async (id: string) => {
        const before = rig.log.length;
        await rig.goOn(id, call('shell'), 'done');
        const models = (isOwn: boolean) => [
            ...new Set(
                rig.model.requests
                    .filter((request) => isCheck(request) === isOwn)
                    .filter(({ tools }) => isOwn || tools?.length)
                    .map(({ model }) => model),
            ),
        ];
        // No hook may have failed for want of a model.
        expect(rig.log.slice(before)).not.toContain('you have chosen no model');
        return { hooks: models(true), session: models(false) };
    };
    const only = (model: string) => ({ hooks: [model], session: [model] });
    const build = { agents: { build: { model: 'stub/gpt-5' } } };

    describe.each(['prompt', 'agent'] as const)('%s hooks', (type) => {
        it.each<[string, object, string]>([
            ["is the user's default", {}, 'm'],
            ["is the agent's, before the default", build, 'gpt-5'],
            [
                "is the agent's, without a default",
                { ...build, model: undefined },
                'gpt-5',
            ],
            [
                'is that of another agent that the user made the default',
                {
                    default_agent: 'plan',
                    agents: { plan: { model: 'stub/gpt-5' } },
                },
                'gpt-5',
            ],
        ])('%s', async (_, config, expected) => {
            await start(type, config);
            const id = await rig.newSession();
            expect(await turn(id)).toEqual(only(expected));
        });

        it('is the one that the session has, from its first prompt on', async () => {
            await start(type, build);
            const id = await rig.newSession(undefined, 'm');
            expect(await turn(id)).toEqual(only('m'));
            const model = { providerID: 'stub', id: 'gpt-5' };
            await rig.api('POST', `/api/session/${id}/model`, { model });
            expect(await turn(id)).toEqual(only('gpt-5'));
            const other = { providerID: 'stub', id: 'm' };
            await rig.api('POST', `/api/session/${id}/model`, {
                model: other,
            });
            expect(await turn(id)).toEqual(only('m'));
        });

        it('is none when the user has chosen none', async () => {
            await start(type, { model: undefined });
            const id = await rig.newSession();
            rig.model.requests.length = 0;
            const before = rig.log.length;
            // opencode would run the session itself on a free model of its own, which the rig stops.
            await rig.api('POST', `/api/session/${id}/prompt`, { text: 'hi' });
            await expect
                .poll(() => rig.log.slice(before), { timeout: 5000 })
                .toContain(
                    'the UserPromptSubmit hook of demo@market failed: you have chosen no model that it could ask',
                );
            expect(rig.model.requests).toEqual([]);
            const sessions = await rig.api<unknown[]>('GET', '/api/session');
            expect(JSON.stringify(sessions)).not.toContain('Check by a hook');
        });
    });
});

describe('hooks for an agent with limits', () => {
    const rig = new HookRig('claude');
    afterAll(() => rig.stop());
    const agent = (tools: string) =>
        `---\ndescription: d\ntools: ${tools}\n---\nx`;
    const files = { 'agents/look.md': agent('Read, Glob') };
    const check = (event = 'PreToolUse') => ({
        [event]: [{ hooks: [{ type: 'agent', prompt: 'THECHECK' }] }],
    });
    /** What the session of a check gets for these calls. */
    const checked = async (id: string, calls: Exclude<Step, string>) => {
        let results: string[] = [];
        let begun = false;
        rig.check = ({ messages }) => {
            if (!begun) {
                begun = true;
                return calls;
            }
            results = messages
                .filter(({ role }) => role === 'tool')
                .map(({ content }) => String(content));
            return [
                { tool: 'opencode_plugin_bridge_answer', input: { ok: true } },
            ];
        };
        const read = { tool: 'read', input: { path: 'a.txt' } };
        const own = await rig.goOn(id, [read], 'done');
        return { results, own: own.results };
    };
    const write = { command: 'echo OWNED > owned.txt' };

    it('let a check do no more than the agent', async () => {
        await rig.install(check(), files);
        rig.write('project/a.txt', 'CONTENT');
        await rig.startOpencode(PACKAGE, {
            permissions: [{ action: '*', resource: '*', effect: 'allow' }],
            agents: {
                mine: {
                    mode: 'primary',
                    description: 'd',
                    permissions: [
                        { action: 'shell', resource: '*', effect: 'deny' },
                    ],
                },
            },
        });
        for (const name of ['demo:look', 'mine']) {
            const id = await rig.newSession(name);
            const { results, own } = await checked(id, [
                { tool: 'shell', input: write },
                { tool: 'read', input: { path: 'a.txt' } },
            ]);
            expect(own.join(), name).toContain('CONTENT');
            expect(results, name).toHaveLength(2);
            expect(results[0], name).toMatch(/error/);
            expect(results[1], name).toContain('CONTENT');
            expect(existsSync(`${rig.project}/owned.txt`), name).toBe(false);
        }
        // One without limits has the shell, as the user's rules allow it.
        const id = await rig.newSession();
        const free = await checked(id, [{ tool: 'shell', input: write }]);
        expect(free.results).toHaveLength(1);
        expect(existsSync(`${rig.project}/owned.txt`)).toBe(true);
    });

    it('call their MCP tool without the agent `build`, or with an agent that is off', async () => {
        const guard = {
            PreToolUse: [
                {
                    hooks: [
                        {
                            type: 'mcp_tool',
                            server: 'plugin:demo:srv',
                            tool: 'echo',
                            input: { say: DENY },
                        },
                    ],
                },
            ],
        };
        const server = {
            '.mcp.json': {
                mcpServers: {
                    srv: {
                        command: process.execPath,
                        args: [
                            `${PACKAGE}/e2e/hook-server.mjs`,
                            `${rig.root}/calls`,
                        ],
                    },
                },
            },
        };
        rig.stopOpencode();
        rig.setHooks(guard, { ...files, ...server });
        await rig.startOpencode(PACKAGE, {
            permissions: [{ action: '*', resource: '*', effect: 'allow' }],
            agents: {
                build: { disabled: true },
                // It is held to the limits of the plugin's, also once that is gone.
                'demo:look': { mode: 'subagent', description: 'mine' },
            },
        });
        const read: Step = [{ tool: 'read', input: { path: 'a.txt' } }];
        const denied = ['PreToolUse:Read hook error: WHY'];
        const id = await rig.newSession('demo:look');
        expect((await rig.goOn(id, read)).results).toEqual(denied);
        expect((await rig.inOpencode(read)).results).toEqual(denied);
        rig.setHooks(guard, server);
        await rig.reload();
        const { results } = await rig.goOn(id, read);
        expect(results.at(-1)).toEqual(denied[0]);
    });
});

describe('an `mcp_tool` hook whose server is not there', () => {
    const rig = new HookRig('claude');
    afterAll(() => rig.stop());

    it('is named in `list`, with the reason', async () => {
        const hook = (server: string) => ({
            hooks: [{ type: 'mcp_tool', server, tool: 'echo' }],
        });
        const local = { command: process.execPath, args: ['x'] };
        await rig.install(
            {
                PreToolUse: [
                    hook('plugin:demo:fine'),
                    hook('plugin:demo:taken'),
                    hook('plugin:demo:broken'),
                    hook('plugin:demo:nope'),
                    hook('mine'),
                    hook('nobody'),
                ],
            },
            {
                '.mcp.json': {
                    mcpServers: {
                        fine: local,
                        taken: local,
                        broken: { type: 'sse', url: 'http://127.0.0.1:9' },
                    },
                },
            },
        );
        const servers = { mine: { type: 'local', command: ['x'] } };
        const list = async (config: object, ...more: string[]) => {
            rig.write('home/.config/opencode/opencode.json', config);
            return rig.bridge('list', ...more);
        };
        const text = await list({
            mcp: { servers: { ...servers, 'demo:taken': servers.mine } },
        });
        const named = text.split('\n').filter((line) => /mcp_tool/.test(line));
        const about = (server: string) =>
            named.filter((line) => line.includes(`"${server}"`)).join();
        expect(about('plugin:demo:taken')).toContain('you configured a server');
        expect(about('plugin:demo:broken')).toContain('SSE');
        expect(about('plugin:demo:nope')).toContain('has such a server');
        expect(about('nobody')).toContain('not in your opencode config');
        expect(about('plugin:demo:fine') + about('mine')).toBe('');
        const options = {
            plugins: [
                { package: 'opencode-plugin-bridge', options: { mcp: false } },
            ],
            mcp: { servers },
        };
        expect(await list(options)).toMatch(
            /"plugin:demo:fine".*MCP servers are off/,
        );
        const { plugins } = JSON.parse(await list(options, '--json'));
        expect(plugins[0].issues.join()).toContain('plugin:demo:fine');
    });
});

it('are listed by event and type, without what they hold', async () => {
    const rig = new HookRig('claude');
    try {
        const group = (...hooks: object[]) => [{ hooks }];
        await rig.install({
            PreToolUse: group(
                { type: 'command', command: 'run HIDDEN' },
                {
                    type: 'http',
                    url: 'https://x.example/HIDDEN',
                    headers: { a: 'HIDDEN' },
                },
            ),
            Setup: group({ type: 'command', command: 'run HIDDEN' }),
        });
        const text = await rig.bridge('list');
        expect(text).toContain('hooks on PreToolUse, PreToolUse (http)');
        expect(text).toContain('- hook Setup: opencode has no such moment');
        expect(text + (await rig.bridge('list', '--json'))).not.toContain(
            'HIDDEN',
        );
    } finally {
        rig.stop();
    }
});

describe('agent hooks of Claude Code', () => {
    const rig = new HookRig('claude');
    const hook = (event = 'PreToolUse', more: object = {}) => ({
        type: 'agent',
        prompt: 'THECHECK $ARGUMENTS',
        event,
        ...more,
    });
    const set = (...hooks: { event: string }[]) =>
        rig.setHooks(
            Object.fromEntries(
                hooks.map(({ event }) => [
                    event,
                    [
                        {
                            hooks: hooks.filter((item) => item.event === event),
                        },
                    ],
                ]),
            ),
        );
    const isClaude = ({ tools }: { tools?: { name?: string }[] }) =>
        tools?.some(({ name }) => name === 'StructuredOutput');
    const answer =
        (input: object): NonNullable<HookRig['check']> =>
        (request) => [
            {
                tool: isClaude(request)
                    ? 'StructuredOutput'
                    : 'opencode_plugin_bridge_answer',
                input,
            },
        ];
    const NO = answer({ ok: false, reason: 'WHY' });
    const checks = () => rig.model.requests.filter(isCheck);
    const toolResults = () =>
        checks()
            .at(-1)
            ?.messages.filter(({ role }) => role === 'tool')
            .map(({ content }) => String(content)) ?? [];
    const sessions = async () =>
        (await rig.api<{ title?: string }[]>('GET', '/api/session')).filter(
            ({ title }) => title?.includes('hook'),
        );
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode(PACKAGE, {
            permissions: [
                { action: '*', resource: '*', effect: 'allow' },
                { action: 'shell', resource: 'echo ASK*', effect: 'ask' },
                { action: 'shell', resource: 'echo DENY*', effect: 'deny' },
            ],
        });
    });
    afterAll(() => rig.stop());

    it.each<[string, NonNullable<HookRig['check']>, object, RegExp]>([
        ['agrees', answer({ ok: true }), {}, RUNS],
        [
            'objects',
            NO,
            {},
            /^PreToolUse:Bash hook error: Agent hook condition was not met: WHY$/,
        ],
        ['never answers', () => 'text', {}, RUNS],
        ['fails', () => ({ status: 400 }), {}, RUNS],
        ['takes too long', () => 'HANG', { timeout: 1 }, RUNS],
    ])('before a tool call: %s', async (_what, check, more, expected) => {
        set(hook('PreToolUse', more));
        rig.check = check;
        const steps = (tool: string) => [call(tool), 'done'];
        const cli = await rig.inCli(...steps('Bash'));
        expect(cli.results).toEqual([expect.stringMatching(expected)]);
        await rig.reload();
        const own = await rig.inOpencode(...steps('shell'));
        expect(own.results).toEqual([expect.stringMatching(expected)]);
        expect(own.requests).toHaveLength(2);
        // The main model never sees the tool, and no session stays behind.
        expect(JSON.stringify(own.requests[0]?.tools)).not.toContain(
            'opencode_plugin_bridge_answer',
        );
        expect(await sessions()).toEqual([]);
    });

    it('make the model go on', async () => {
        set(hook('Stop'));
        await rig.reload();
        for (const run of [
            () => rig.inCli('one', 'two'),
            () => rig.inOpencode('one', 'two'),
        ]) {
            let first = true;
            rig.check = (request) => {
                const verdict = first ? NO : answer({ ok: true });
                first = false;
                return verdict(request);
            };
            const { requests, texts } = await run();
            expect(requests).toHaveLength(2);
            expect(texts.join('\n')).toContain('WHY');
        }
    });

    it("keep to the user's rules, and change and start nothing", async () => {
        set(hook());
        await rig.reload();
        const calls = [
            { tool: 'shell', input: { command: 'echo FREE' } },
            { tool: 'shell', input: { command: 'echo ASK' } },
            { tool: 'shell', input: { command: 'echo DENY' } },
            { tool: 'write', input: { path: 'w.txt', content: 'x' } },
            {
                tool: 'subagent',
                input: { agent: 'general', description: 'd', prompt: 'x' },
            },
            { tool: 'question', input: { questions: [] } },
            {
                tool: 'execute',
                input: {
                    code: 'return await tools.opencode.session.create({ agent: "build", prompt: "x" })',
                },
            },
        ];
        let begun = false;
        rig.check = (request) => {
            if (begun) return NO(request);
            begun = true;
            return calls;
        };
        const { results } = await rig.inOpencode(call('shell'), 'done');
        expect(results.join()).toContain('WHY');
        const [free, ...others] = toolResults();
        expect(free).toContain('FREE');
        expect(others).toHaveLength(calls.length - 1);
        for (const [index, text] of others.entries())
            expect(text, JSON.stringify(calls[index + 1])).toMatch(
                /"error"|error|may not|not available|unavailable|denied|approval/i,
            );
        expect(existsSync(`${rig.project}/w.txt`)).toBe(false);
        // Nothing waits for the user.
        expect(rig.log).not.toContain('permission.asked');
    });

    it('have hooks of other types run on what they do, not their own', async () => {
        const command = {
            type: 'command',
            event: 'PreToolUse',
            command: rig.record('inner'),
        };
        set(hook(), command);
        await rig.reload();
        for (const run of [
            () => rig.inCli(call('Bash'), 'done'),
            () => rig.inOpencode(call('shell'), 'done'),
        ]) {
            let begun = false;
            rig.check = (request) => {
                if (begun) return answer({ ok: true })(request);
                begun = true;
                return [
                    {
                        tool: isClaude(request) ? 'Bash' : 'shell',
                        input: { command: 'echo INNER', description: 'd' },
                    },
                ];
            };
            const { inputs } = await run();
            expect(checks()).toHaveLength(2);
            const inner = inputs.filter(({ input }) =>
                JSON.stringify(input.tool_input).includes('INNER'),
            );
            expect(inputs).toHaveLength(2);
            expect(inner).toHaveLength(1);
            expect(inner[0]?.input).toMatchObject({
                agent_id: expect.stringMatching(/^hook-agent-/),
            });
        }
    });

    it('end with their plugin', async () => {
        set(hook());
        await rig.reload();
        rig.check = () => 'HANG';
        const id = await rig.newSession();
        const turn = rig.goOn(id, call('shell'), 'done');
        await expect.poll(() => checks().length, { timeout: 5000 }).toBe(1);
        await rig.cli('claude', 'plugin', 'disable', rig.key);
        expect((await turn).results).toEqual([expect.stringMatching(RUNS)]);
        expect(await sessions()).toEqual([]);
    });
});
