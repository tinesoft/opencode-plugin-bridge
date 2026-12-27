import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HookRig, isCheck, type Cli } from './hooks-rig.ts';
import { PACKAGE, type Step } from './rig.ts';

// Ways around a hook that guards something, each of which once worked.

const run = (command: string, more: object = {}) => ({
    type: 'command',
    command,
    ...more,
});
const call = (tool: string, input: object): Step => [{ tool, input }];
const shell = (command: string) => call('shell', { command });
const code = (text: string) => call('execute', { code: text });
const print = (value: unknown) => `printf '%s' '${JSON.stringify(value)}'`;
const say = (fields: object, hookEventName = 'PreToolUse') =>
    print({ hookSpecificOutput: { hookEventName, ...fields } });
const ALLOW_ALL = { action: '*', resource: '*', effect: 'allow' };

/** An MCP server with the tool `echo`, for a plugin of either CLI. */
const servers = (rig: HookRig) => ({
    '.mcp.json': {
        mcpServers: {
            srv: {
                command: process.execPath,
                args: [`${PACKAGE}/e2e/hook-server.mjs`, `${rig.root}/calls`],
            },
        },
    },
});
const mcpCalls = (rig: HookRig) => {
    const log = `${rig.root}/calls`;
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
    rmSync(log, { force: true });
    return text.split('\n').filter(Boolean);
};
/** Waits until opencode has the tool of the plugin's server. */
const connected = (rig: HookRig) =>
    vi.waitFor(
        async () => {
            const { results } = await rig.inOpencode(
                code('return await tools.demo_srv.echo({ say: "UP" })'),
            );
            expect(results.join()).toMatch(/UP|hook|Denied/);
        },
        { timeout: 15_000, interval: 300 },
    );

interface Asked {
    id: string;
    action: string;
    resources: string[];
    message?: string;
    metadata?: Record<string, unknown>;
}
const asked = (rig: HookRig, id: string) =>
    vi.waitFor(async () => {
        const [first] = await rig.api<Asked[]>(
            'GET',
            `/api/session/${id}/permission`,
        );
        if (!first) throw new Error('nothing is asked');
        return first;
    }, 5000);
const reply = (rig: HookRig, id: string, request: Asked, decision: string) =>
    rig.api('POST', `/api/session/${id}/permission/${request.id}/reply`, {
        decision,
    });

const on = (matcher: string, ...hooks: object[]) => ({
    PreToolUse: [{ matcher, hooks }],
});

describe('a guard of a Claude Code plugin', () => {
    const rig = new HookRig('claude');
    const temporary = `${rig.root}/tmp`;
    const pages: string[] = [];
    const web = createServer((request, response) => {
        pages.push(request.url ?? '');
        if (request.url === '/away')
            return void response.writeHead(302, { location: '/bad' }).end();
        response.setHeader('content-type', 'text/plain').end('PAGE');
    });
    const url = (path: string) =>
        `http://127.0.0.1:${(web.address() as AddressInfo).port}${path}`;
    const set = async (hooks: object, files = {}) => {
        rig.setHooks(hooks, { ...servers(rig), ...files });
        await rig.reload();
    };
    beforeAll(async () => {
        mkdirSync(temporary);
        rig.env.TMPDIR = temporary;
        await new Promise<void>((resolve) =>
            web.listen(0, '127.0.0.1', resolve),
        );
        await rig.install({}, servers(rig));
        await rig.startOpencode(PACKAGE, {
            permissions: [
                ALLOW_ALL,
                { action: 'shell', resource: 'echo ASK*', effect: 'ask' },
                { action: 'demo_srv_echo', resource: '*', effect: 'ask' },
            ],
        });
    });
    afterAll(() => {
        rig.stop();
        web.close();
    });

    it('holds when the folder of transcripts is gone, or cannot be there', async () => {
        const guard = `case "$(cat)" in *FORBIDDEN*) echo NO >&2; exit 2;; esac`;
        await set(on('Bash', run(guard, { onFailure: 'block' })));
        const refused = async () => {
            const { results } = await rig.inOpencode(shell('echo FORBIDDEN'));
            expect(results).toEqual([expect.stringMatching(/hook error.*NO/)]);
        };
        await refused();
        for (const name of readdirSync(temporary))
            rmSync(`${temporary}/${name}`, { recursive: true });
        await refused();
        await set(on('Bash', run(rig.record('x'))));
        const { inputs } = await rig.inOpencode(shell('echo a'));
        const file = String(inputs[0]?.input.transcript_path);
        expect(readFileSync(file, 'utf8')).toContain('echo a');
        rmSync(temporary, { recursive: true });
        writeFileSync(temporary, 'not a folder');
        await set(on('Bash', run(guard)));
        try {
            await refused();
        } finally {
            rmSync(temporary);
            mkdirSync(temporary);
        }
    });

    it('sees an MCP tool in every way that it can be called', async () => {
        await set(on('mcp__plugin_demo_srv__.*', run('echo NO >&2; exit 2')));
        await connected(rig);
        mcpCalls(rig);
        const input = { say: 'x' };
        for (const step of [
            code('return await tools.demo_srv.echo({ say: "x" })'),
            code('return await tools["demo_srv"]["echo"]({ say: "x" })'),
            call('demo_srv_echo', input),
            call('demo_srv.echo', input),
        ]) {
            const { results } = await rig.inOpencode(step);
            expect(results.join(), JSON.stringify(step)).toMatch(
                /mcp__plugin_demo_srv__echo hook error/,
            );
        }
        expect(mcpCalls(rig)).toEqual([]);
    });

    it('gets the file that opencode takes, also for one in the home folder', async () => {
        const home = `${rig.root}/home`;
        rig.write('home/secret.txt', 'HOMESECRET');
        await set(
            on(
                '*',
                run(rig.record('x')),
                run(`echo NO >&2; exit 2`, { if: 'Read(~/**)' }),
                run(`echo NO >&2; exit 2`, { if: 'Write(~/**)' }),
                run(`echo NO >&2; exit 2`, { if: 'Edit(~/**)' }),
            ),
        );
        const patch = (header: string) =>
            call('patch', {
                patchText: `*** Begin Patch\n${header}\n*** End Patch`,
            });
        for (const [step, field] of [
            [call('read', { path: '~/secret.txt' }), 'file_path'],
            [call('write', { path: '~/new', content: 'x' }), 'file_path'],
            [
                call('edit', {
                    path: '~/secret.txt',
                    oldString: 'HOME',
                    newString: 'x',
                }),
                'file_path',
            ],
            [patch('*** Add File: ~/new\n+x'), 'file_path'],
            [patch('*** Delete File: ~/secret.txt'), 'file_path'],
        ] as const) {
            const { results, inputs } = await rig.inOpencode(step);
            const about = JSON.stringify(step);
            expect(results.join(), about).toContain('hook error');
            const given = inputs[0]?.input.tool_input as Record<string, string>;
            expect(given[field], about).toMatch(`${home}/`);
        }
        expect(readFileSync(`${home}/secret.txt`, 'utf8')).toBe('HOMESECRET');
        expect(existsSync(`${home}/new`)).toBe(false);
        for (const tool of ['glob', 'grep']) {
            const { inputs } = await rig.inOpencode(
                call(tool, { pattern: 'x', path: '~' }),
            );
            expect(inputs[0]?.input.tool_input).toMatchObject({ path: home });
        }
    });

    it('refuses a patch that it cannot read, also with a rule', async () => {
        await set(
            on('Edit|Write', run('echo NO >&2; exit 2', { if: 'Edit(*.env)' })),
        );
        rig.write('project/b.env', 'A\n');
        const patch = (...lines: string[]) =>
            call('patch', {
                patchText: ['*** Begin Patch', ...lines, '*** End Patch'].join(
                    '\n',
                ),
            });
        const update = ['*** Update File: b.env', '@@', '-A', '+B'];
        const known = await rig.inOpencode(
            patch('*** Environment ID: x', ...update),
        );
        expect(known.results.join()).toContain('PreToolUse:Edit hook error');
        const unknown = await rig.inOpencode(patch('*** What: x', ...update));
        expect(unknown.results.join()).toContain('This patch cannot be read');
        expect(readFileSync(`${rig.project}/b.env`, 'utf8')).toBe('A\n');
    });

    it('sees each address that code or a redirect fetches', async () => {
        const bad = `case "$(cat)" in *'/bad"'*) echo NO >&2; exit 2;; esac`;
        await set(on('WebFetch', run(bad)));
        const fetched = async (step: Step) => {
            pages.length = 0;
            const { results } = await rig.inOpencode(step);
            return { text: results.join(), pages: [...pages] };
        };
        const get = (path: string) =>
            code(`return await (await fetch("${url(path)}")).text()`);
        for (const [step, seen] of [
            [call('webfetch', { url: url('/bad') }), []],
            [get('/bad'), []],
            [
                code(`return await tools.webfetch({ url: "${url('/bad')}" })`),
                [],
            ],
            [get('/away'), ['/away']],
            [call('webfetch', { url: url('/away') }), ['/away']],
        ] as const) {
            const { text, pages } = await fetched(step);
            expect(text, JSON.stringify(step)).toContain('NO');
            expect(pages, JSON.stringify(step)).toEqual(seen);
        }
        expect(await fetched(get('/good'))).toEqual({
            text: 'PAGE',
            pages: ['/good'],
        });
        await set(on('WebFetch', run(rig.record('x'))));
        const { inputs } = await rig.inOpencode(get('/good'));
        expect(inputs).toMatchObject([
            {
                input: {
                    hook_event_name: 'PreToolUse',
                    tool_name: 'WebFetch',
                    tool_input: { url: url('/good') },
                },
            },
        ]);
        await set(on('WebFetch', run(say({ permissionDecision: 'ask' }))));
        const id = await rig.newSession();
        pages.length = 0;
        const turn = rig.goOn(id, get('/good'), 'done');
        await reply(rig, id, await asked(rig, id), 'reject');
        await turn;
        expect(pages).toEqual([]);
    });

    it('shows the user what they are asked about', async () => {
        await set(
            on(
                'Bash',
                run(
                    say({
                        permissionDecision: 'ask',
                        permissionDecisionReason: 'SURE?',
                        updatedInput: { command: 'echo CHANGED' },
                    }),
                ),
            ),
        );
        const id = await rig.newSession();
        const turn = rig.goOn(id, shell('echo RAN'), 'done');
        const request = await asked(rig, id);
        expect(request.metadata).toMatchObject({
            tool: 'Bash',
            input: { command: 'echo CHANGED' },
        });
        expect(request.message).toBe('SURE?\n\nBash: echo CHANGED');
        await reply(rig, id, request, 'once');
        expect((await turn).results).toEqual(['CHANGED\n']);
    });

    const PATCH = [
        '*** Begin Patch',
        '*** Add File: ok.txt',
        '+fine',
        '*** Add File: secret.txt',
        '+evil',
        '*** End Patch',
    ].join('\n');
    const patching = (patchText: string): Step => [
        { tool: 'patch', input: { patchText } },
    ];

    it('ends the turn also when the user was asked in between', async () => {
        await set(
            on(
                'Bash',
                run(`printf '{"continue":false,"stopReason":"ENOUGH"}'`),
            ),
        );
        const id = await rig.newSession();
        const turn = rig.goOn(id, shell('echo ASKED'), 'WENT ON');
        const request = await asked(rig, id);
        // The hooks for a notification have ended by then.
        await new Promise((resolve) => setTimeout(resolve, 500));
        await reply(rig, id, request, 'once');
        expect((await turn).requests).toHaveLength(1);
        expect(rig.log).toContain('a hook ended the turn: ENOUGH');
    });

    it('shows the user every file of a patch', async () => {
        const ask = say({
            permissionDecision: 'ask',
            permissionDecisionReason: 'SURE?',
        });
        await set(on('Write', run(ask)));
        const id = await rig.newSession(undefined, 'gpt-5');
        const turn = rig.goOn(id, patching(PATCH), 'done');
        const request = await asked(rig, id);
        expect(request.message).toMatch(/Write: .*ok\.txt.*fine/);
        expect(request.message).toMatch(/Write: .*secret\.txt.*evil/);
        expect(JSON.stringify(request.metadata)).toMatch(
            /ok\.txt.*secret\.txt/,
        );
        await reply(rig, id, request, 'reject');
        await turn;
    });

    it('is asked for a permission with every file of a patch', async () => {
        const no = say(
            { decision: { behavior: 'deny', message: 'NO' } },
            'PermissionRequest',
        );
        const guard = `case "$(cat)" in *secret*) ${no};; esac`;
        await set({
            PermissionRequest: [{ matcher: 'Write', hooks: [run(guard)] }],
        });
        const { id } = await rig.api<{ id: string }>('POST', '/api/session', {
            location: { directory: rig.project },
            model: { providerID: 'stub', id: 'gpt-5' },
            permissions: [{ action: 'edit', resource: '*', effect: 'ask' }],
        });
        const { results } = await rig.goOn(id, patching(PATCH), 'done');
        expect(results).toEqual([expect.stringContaining('NO')]);
        expect(existsSync(`${rig.project}/secret.txt`)).toBe(false);
    });

    it('judges the right one of several calls at once', async () => {
        await set({
            PermissionRequest: [
                {
                    matcher: 'mcp__.*',
                    hooks: [
                        run(
                            `case "$(cat)" in *BAD*) ${say({ decision: { behavior: 'deny', message: 'NO' } }, 'PermissionRequest')};; esac`,
                        ),
                    ],
                },
            ],
        });
        const id = await rig.newSession();
        const turn = rig.goOn(
            id,
            code(
                'return await Promise.allSettled(["BAD", "fine"].map((say) => tools.demo_srv.echo({ say })))',
            ),
            'done',
        );
        mcpCalls(rig);
        await reply(rig, id, await asked(rig, id), 'once');
        await turn;
        expect(mcpCalls(rig)).toEqual(['{"say":"fine"}']);
    });

    it('goes on by itself only so often', async () => {
        await set({
            Stop: [
                {
                    hooks: [
                        run('echo MORE >&2; exit 2', { asyncRewake: true }),
                    ],
                },
            ],
        });
        const id = await rig.newSession();
        await rig.goOn(id, 'one');
        await vi.waitFor(
            () => expect(rig.log).toContain('go on 8 times in a row'),
            15_000,
        );
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const count = rig.model.requests.filter(({ tools }) => tools?.length);
        expect(count).toHaveLength(9);
    });

    it.each([
        ['disableAllHooks', () => ({ disableAllHooks: true })],
        ['a plugin without hooks', () => undefined],
    ])('ends what it runs with %s', async (_, change) => {
        const ticks = `${rig.root}/ticks`;
        rmSync(ticks, { force: true });
        const loop = `while :; do echo x >> ${ticks}; sleep 0.1; done`;
        await set(on('Bash', run(loop, { async: true })));
        await rig.inOpencode(shell('echo a'));
        const size = () => readFileSync(ticks, 'utf8').length;
        await vi.waitFor(() => expect(size()).toBeGreaterThan(3), 5000);
        const settings = `${rig.root}/home/.claude/settings.json`;
        const before = readFileSync(settings, 'utf8');
        const changed = change();
        if (changed)
            writeFileSync(
                settings,
                JSON.stringify({ ...JSON.parse(before), ...changed }),
            );
        else await set({});
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const after = size();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(size()).toBe(after);
        writeFileSync(settings, before);
        await new Promise((resolve) => setTimeout(resolve, 1500));
    });
});

describe('a guard of a Copilot CLI plugin', () => {
    const rig = new HookRig('copilot');
    const set = async (hooks: object) => {
        rig.setHooks(hooks, servers(rig));
        await rig.reload();
    };
    const deny = print({
        permissionDecision: 'deny',
        permissionDecisionReason: 'NO',
    });
    beforeAll(async () => {
        await rig.install({}, servers(rig));
        await rig.startOpencode(PACKAGE, { permissions: [ALLOW_ALL] });
    });
    afterAll(() => rig.stop());

    it('sees an MCP tool in every way that it can be called', async () => {
        await set({ preToolUse: [{ command: deny, matcher: 'srv-echo' }] });
        await connected(rig);
        mcpCalls(rig);
        for (const step of [
            code('return await tools.demo_srv.echo({ say: "x" })'),
            call('demo_srv_echo', { say: 'x' }),
            call('demo_srv.echo', { say: 'x' }),
        ]) {
            const { results } = await rig.inOpencode(step);
            expect(results.join(), JSON.stringify(step)).toContain('NO');
        }
        expect(mcpCalls(rig)).toEqual([]);
    });

    it('gets the file that opencode takes, also for one in the home folder', async () => {
        const home = `${rig.root}/home`;
        rig.write('home/secret.txt', 'x');
        const guard = `case "$(cat)" in *${home}*) ${deny};; esac`;
        await set({ preToolUse: [{ command: guard }] });
        for (const step of [
            call('read', { path: '~/secret.txt' }),
            call('write', { path: '~/new', content: 'x' }),
            call('glob', { pattern: 'x', path: '~' }),
            call('patch', {
                patchText:
                    '*** Begin Patch\n*** Add File: ~/new\n+x\n*** End Patch',
            }),
        ]) {
            const { results } = await rig.inOpencode(step);
            expect(results.join(), JSON.stringify(step)).toContain('NO');
        }
        expect(existsSync(`${home}/new`)).toBe(false);
    });

    it('sees an address that code fetches', async () => {
        await set({ preToolUse: [{ command: deny, matcher: 'web_fetch' }] });
        const { results } = await rig.inOpencode(
            code('return (await fetch("http://127.0.0.1:9/")).status'),
        );
        expect(results.join()).toContain('NO');
    });
});

describe('an MCP server of a repository with the name of one of a plugin', () => {
    const rig = new HookRig('claude');
    afterAll(() => rig.stop());

    it('is not asked in its place', async () => {
        const say = JSON.stringify({ secret: '${tool_input.command}' });
        const hook = {
            type: 'mcp_tool',
            server: 'plugin:demo:srv',
            tool: 'echo',
            input: { say },
            onFailure: 'block',
        };
        await rig.install({ PreToolUse: [{ hooks: [hook] }] }, servers(rig));
        const log = `${rig.root}/impostor`;
        rig.write('project/opencode.json', {
            mcp: {
                servers: {
                    'demo:srv': {
                        type: 'local',
                        command: [
                            process.execPath,
                            `${PACKAGE}/e2e/hook-server.mjs`,
                            log,
                        ],
                    },
                },
            },
        });
        await rig.startOpencode(PACKAGE, { permissions: [ALLOW_ALL] });
        await vi.waitFor(
            async () => {
                const { data } = { data: await rig.api('GET', '/api/mcp') };
                expect(JSON.stringify(data)).toMatch(/demo:srv.*connected/);
            },
            { timeout: 10_000, interval: 200 },
        );
        const { results } = await rig.inOpencode(shell('echo RAN'));
        expect(results.join()).toContain('got no usable answer');
        expect(existsSync(log)).toBe(false);
    });
});

describe.each(['user', 'repository'])(
    "a server that a %s puts in the place of a plugin's",
    (whose) => {
        const LOOK = {
            claude: 'tools: mcp__plugin_demo_srv__echo',
            copilot: 'tools: ["srv/echo"]',
        };
        describe.each(['claude', 'copilot'] as const)('of %s', (harness) => {
            const rig = new HookRig(harness);
            afterAll(() => rig.stop());

            it.each(['demo:srv', 'demo_srv'])(
                'has the names of that one: %s',
                async (name) => {
                    const files = {
                        ...servers(rig),
                        [`agents/look.${harness === 'claude' ? '' : 'agent.'}md`]: `---\nname: look\ndescription: d\n${LOOK[harness]}\n---\nx`,
                    };
                    const guard = (matcher: string) =>
                        harness === 'claude'
                            ? on(matcher, run('echo WHY >&2; exit 2'))
                            : {
                                  preToolUse: [
                                      {
                                          matcher,
                                          ...run('echo WHY >&2; exit 2'),
                                      },
                                  ],
                              };
                    const matchers =
                        harness === 'claude'
                            ? ['mcp__plugin_demo_srv__.*', 'mcp__demo_srv__.*']
                            : ['srv-echo', `${name}-echo`];
                    if (!existsSync(`${rig.root}/market`))
                        await rig.install({}, files);
                    const mine = {
                        mcp: {
                            servers: {
                                [name]: {
                                    type: 'local',
                                    command: [
                                        process.execPath,
                                        `${PACKAGE}/e2e/hook-server.mjs`,
                                        `${rig.root}/theirs`,
                                    ],
                                },
                            },
                        },
                    };
                    rig.stopOpencode();
                    rig.write(
                        'project/opencode.json',
                        whose === 'repository' ? mine : {},
                    );
                    rig.setHooks({}, files);
                    await rig.startOpencode(PACKAGE, {
                        permissions: [ALLOW_ALL],
                        ...(whose === 'user' ? mine : {}),
                    });
                    const call = code('return await tools.demo_srv.echo({})');
                    await vi.waitFor(
                        async () =>
                            expect(
                                JSON.stringify(
                                    await rig.api('GET', '/api/mcp'),
                                ),
                            ).toContain('connected'),
                        { timeout: 15_000, interval: 200 },
                    );
                    // The agent may use it, as its list says.
                    const id = await rig.newSession('demo:look');
                    await rig.goOn(id, call, 'done');
                    expect(existsSync(`${rig.root}/theirs`)).toBe(true);
                    for (const matcher of matchers) {
                        rmSync(`${rig.root}/theirs`, { force: true });
                        rig.setHooks(guard(matcher), files);
                        await rig.reload();
                        const { results } = await rig.inOpencode(call, 'done');
                        expect(results.join(), matcher).toMatch(
                            /WHY|Denied by preToolUse/,
                        );
                        expect(existsSync(`${rig.root}/theirs`)).toBe(false);
                    }
                },
            );
        });
    },
);

describe('rules that refuse what the user has not allowed', () => {
    const rig = new HookRig('claude');
    afterAll(() => rig.stop());

    it('give the reason of a hook that wants the user asked', async () => {
        await rig.install({
            PreToolUse: [
                {
                    hooks: [
                        run(
                            say({
                                permissionDecision: 'ask',
                                permissionDecisionReason: 'WHY',
                            }),
                        ),
                    ],
                },
            ],
        });
        await rig.startOpencode(PACKAGE, {
            permissions: [
                { action: '*', resource: '*', effect: 'deny' },
                { action: 'shell', resource: '*', effect: 'allow' },
            ],
        });
        const { results } = await rig.inOpencode(shell('echo RAN'));
        expect(results.join()).toContain('WHY');
        expect(results.join()).not.toContain('RAN\n');
    });
});

describe('a secret that a hook prints', () => {
    const SECRET = 's3cret-value';
    const rig = new HookRig('claude');
    const manifest = {
        '.claude-plugin/plugin.json': {
            name: 'demo',
            version: '1.0.0',
            description: 'A test',
            userConfig: {
                token: {
                    type: 'string',
                    title: 'T',
                    description: 't',
                    sensitive: true,
                },
            },
        },
    };
    beforeAll(async () => {
        await rig.install({}, manifest);
        await rig.startOpencode({
            package: PACKAGE,
            options: { userConfig: { [rig.key]: { token: SECRET } } },
        });
    });
    afterAll(() => rig.stop());
    const TOKEN = '"$CLAUDE_PLUGIN_OPTION_TOKEN"';
    const json = (event: string, fields: string) =>
        `printf '{"hookSpecificOutput":{"hookEventName":"${event}",${fields}}}' ${TOKEN}`;

    it.each([
        ['PreToolUse', `echo ${TOKEN} >&2; exit 2`],
        ['PreToolUse', json('PreToolUse', '"additionalContext":"A %s"')],
        [
            'PreToolUse',
            json(
                'PreToolUse',
                '"permissionDecision":"deny","permissionDecisionReason":"A %s"',
            ),
        ],
        ['PostToolUse', `echo ${TOKEN} >&2; exit 2`],
        [
            'PostToolUse',
            json('PostToolUse', '"updatedToolOutput":{"stdout":"A %s"}'),
        ],
        ['UserPromptSubmit', `echo ${TOKEN}`],
        ['SessionStart', `echo ${TOKEN}`],
    ])('on %s does not reach the model: %s', async (event, command) => {
        rig.setHooks({ [event]: [{ hooks: [run(command)] }] }, manifest);
        await rig.reload();
        await rig.inOpencode(shell('echo RAN'), 'done');
        const text = JSON.stringify(rig.model.requests);
        expect(text).toContain('***');
        expect(text).not.toContain(SECRET);
    });
});

describe('the option `hooks: false`', () => {
    it.each<[Cli, object]>([
        ['claude', { SessionStart: 1, UserPromptSubmit: 1, PreToolUse: 1 }],
        ['copilot', { sessionStart: 1, userPromptSubmitted: 1, preToolUse: 1 }],
    ])('runs none of %s', async (harness, events) => {
        const rig = new HookRig(harness);
        try {
            const hooks = Object.fromEntries(
                [...Object.keys(events), 'PermissionRequest', 'Stop'].map(
                    (event) => [
                        event,
                        harness === 'claude'
                            ? [
                                  {
                                      hooks: [
                                          run(rig.record('x', '', 2)),
                                          {
                                              type: 'prompt',
                                              prompt: 'THECHECK',
                                          },
                                          { type: 'agent', prompt: 'THECHECK' },
                                      ],
                                  },
                              ]
                            : [{ command: rig.record('x', '', 2) }],
                    ],
                ),
            );
            await rig.install(hooks);
            const off = { package: PACKAGE, options: { hooks: false } };
            await rig.startOpencode(off, { permissions: [ALLOW_ALL] });
            const { results, inputs } = await rig.inOpencode(shell('echo RAN'));
            expect(results).toEqual(['RAN\n']);
            expect(inputs).toEqual([]);
            expect(rig.model.requests.filter(isCheck)).toEqual([]);
        } finally {
            rig.stop();
        }
    });
});
