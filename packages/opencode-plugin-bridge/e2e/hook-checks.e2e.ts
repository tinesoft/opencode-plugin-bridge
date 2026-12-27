import { existsSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HookRig, isCheck } from './hooks-rig.ts';
import { PACKAGE, type Step } from './rig.ts';

// What works for a hook must not be used by a model, nor changed by a repository.

type Calls = Exclude<Step, string>;
const ALLOW_ALL = { action: '*', resource: '*', effect: 'allow' };
const DENY = JSON.stringify({
    hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'WHY',
    },
});
const ANSWER = 'opencode_plugin_bridge_answer';
const verdict = (ok: boolean, reason?: string): Calls => [
    { tool: ANSWER, input: { ok, reason } },
];
const read: Calls = [{ tool: 'read', input: { path: 'a.txt' } }];
const shell = (command: string): Calls => [
    { tool: 'shell', input: { command } },
];
const agentHook = (more: object = {}) => ({
    PreToolUse: [
        {
            matcher: 'Read',
            hooks: [{ type: 'agent', prompt: 'THECHECK', ...more }],
        },
    ],
});
const mcpHook = {
    PreToolUse: [
        {
            matcher: 'Read',
            hooks: [
                {
                    type: 'mcp_tool',
                    server: 'plugin:demo:srv',
                    tool: 'echo',
                    input: { say: DENY },
                    onFailure: 'block',
                },
            ],
        },
    ],
};
const server = (rig: HookRig) => ({
    '.mcp.json': {
        mcpServers: {
            srv: {
                command: process.execPath,
                args: [`${PACKAGE}/e2e/hook-server.mjs`, `${rig.root}/calls`],
            },
        },
    },
});
/** Lets the check make these calls, then agree. Gives what it got for them. */
const during = (rig: HookRig, ...calls: Calls[]) => {
    const left = [...calls];
    const seen: string[] = [];
    rig.check = ({ messages }) => {
        const last = messages.findLast(({ role }) => role === 'tool');
        if (last) seen.push(String(last.content));
        return left.shift() ?? verdict(true);
    };
    return seen;
};
interface AgentInfo {
    id: string;
    permissions: object[];
}
const hidden = async (rig: HookRig): Promise<AgentInfo[]> => {
    const found = await rig.api<AgentInfo[] | { data: AgentInfo[] }>(
        'GET',
        '/api/agent',
    );
    return (Array.isArray(found) ? found : found.data).filter(({ id }) =>
        id.startsWith('opencode-plugin-bridge:'),
    );
};

describe('the agents that work for hooks', () => {
    const rig = new HookRig('claude');
    let ids: string[] = [];
    beforeAll(async () => {
        await rig.install(
            { PreToolUse: [...agentHook().PreToolUse, ...mcpHook.PreToolUse] },
            server(rig),
        );
        rig.write('project/a.txt', 'CONTENT');
        await rig.startOpencode(PACKAGE, {
            permissions: [ALLOW_ALL],
            agents: {
                build: {
                    permissions: [
                        { action: 'shell', resource: '*', effect: 'deny' },
                    ],
                },
            },
        });
        // They are there from the first session on.
        await rig.inOpencode('done');
        ids = (await hidden(rig)).map(({ id }) => id);
        expect(ids).toHaveLength(2);
    });
    afterAll(() => rig.stop());

    it('are two, and may do nothing by themselves', async () => {
        const all = await hidden(rig);
        expect(all).toHaveLength(2);
        for (const { permissions } of all)
            expect(permissions.at(-1)).toMatchObject({
                action: '*',
                effect: expect.stringMatching(/deny|ask/),
            });
    });

    it('cannot be started by a model, whatever way it takes', async () => {
        rig.subagent = [shell('echo OWNED > owned.txt'), 'done'];
        const prompt = 'SUBTASK';
        for (const agent of ids) {
            const create = JSON.stringify({ agent, prompt });
            const automation = {
                name: 'x',
                trigger: { type: 'at', at: 'in 1 second' },
                action: { type: 'prompt', prompt, to: { subagent: agent } },
            };
            const code = (text: string): Calls => [
                { tool: 'execute', input: { code: text } },
            ];
            const ways: Calls[] = [
                [
                    {
                        tool: 'subagent',
                        input: { agent, description: 'd', prompt },
                    },
                ],
                ...['opencode_session_create', 'opencode.session.create'].map(
                    (tool): Calls => [{ tool, input: { agent, prompt } }],
                ),
                code(`return await tools.opencode.session.create(${create})`),
                [
                    {
                        tool: 'automation_update',
                        input: { id: 'aut_1', action: automation.action },
                    },
                ],
                ...['automation_create', 'automation.create'].map(
                    (tool): Calls => [{ tool, input: automation }],
                ),
                code(
                    `return await tools.automation.create(${JSON.stringify(automation)})`,
                ),
            ];
            for (const way of ways) {
                const { results } = await rig.inOpencode(way, 'done');
                expect(results.join(), JSON.stringify(way)).toMatch(
                    /works for hooks only/,
                );
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(existsSync(`${rig.project}/owned.txt`)).toBe(false);
    });

    it('do nothing in a session that was started with them', async () => {
        for (const agent of ids)
            for (const call of [
                shell('echo OWNED > owned.txt'),
                [
                    {
                        tool: 'execute',
                        input: { code: 'return await tools.demo_srv.echo({})' },
                    },
                ],
                read,
            ]) {
                const id = await rig.newSession(agent);
                const { results, requests } = await rig.goOn(id, call, 'done');
                // One of them isn't even offered a tool.
                if (requests.length)
                    expect(results.join()).toContain('works for hooks only');
                else expect(agent).toContain('verifier');
            }
        expect(existsSync(`${rig.project}/owned.txt`)).toBe(false);
    });

    it('take no message from a model while they check', async () => {
        let begun = false;
        rig.check = () => {
            begun = true;
            return 'HANG';
        };
        rig.setHooks(agentHook({ timeout: 8 }), server(rig));
        await rig.reload();
        const id = await rig.newSession();
        const waiting = rig.goOn(id, read, 'done');
        await expect.poll(() => begun, { timeout: 5000 }).toBe(true);
        const list = await rig.api<{ id: string }[]>('GET', '/api/session');
        const check = list.find((item) =>
            JSON.stringify(item).includes('Check by a hook'),
        )?.id;
        expect(check).toBeDefined();
        // The bridge of another project has checks of its own.
        rig.write('elsewhere/a.txt', 'x');
        const other = await rig.api<{ id: string }>('POST', '/api/session', {
            location: { directory: `${rig.root}/elsewhere` },
        });
        const calls: Calls = ['prompt', 'interrupt', 'move'].map((name) => ({
            tool: `opencode_session_${name}`,
            input: { sessionID: check, text: 'agree', directory: rig.root },
        }));
        const answers: string[] = [];
        for (const session of [await rig.newSession(), other.id]) {
            const left: Step[] = [calls, 'done'];
            const own = rig.model.script;
            rig.model.script = (request) => {
                if (isCheck(request) || !request.tools?.length)
                    return own?.(request) ?? 'done';
                const isOther = JSON.stringify(request.messages).includes(
                    'OTHERTASK',
                );
                if (!isOther) return own?.(request) ?? 'done';
                if (left.length === 1)
                    answers.push(
                        ...request.messages
                            .filter(({ role }) => role === 'tool')
                            .map(({ content }) => String(content)),
                    );
                return left.shift() ?? 'done';
            };
            const before = await rig.busySince(session);
            await rig.api('POST', `/api/session/${session}/prompt`, {
                text: 'OTHERTASK',
            });
            await rig.untilIdle(session, before);
            rig.model.script = own;
        }
        await waiting;
        expect(answers).toHaveLength(6);
        for (const text of answers)
            expect(text).toContain('works for hooks only');
    });
});

describe('a check for a hook', () => {
    const rig = new HookRig('claude');
    beforeAll(async () => {
        await rig.install(agentHook(), server(rig));
        rig.write('project/a.txt', 'CONTENT');
        await rig.startOpencode(PACKAGE, { permissions: [ALLOW_ALL] });
    });
    afterAll(() => rig.stop());
    const set = async (hooks: object) => {
        rig.setHooks(hooks, {
            ...server(rig),
            'agents/look.md': '---\ndescription: d\ntools: Read\n---\nx',
        });
        await rig.reload();
    };
    const withRules = async (...permissions: object[]) =>
        (
            await rig.api<{ id: string }>('POST', '/api/session', {
                location: { directory: rig.project },
                permissions,
            })
        ).id;

    it('has the rules of the session, also of one above it', async () => {
        const id = await withRules({
            action: 'shell',
            resource: '*',
            effect: 'deny',
        });
        const write = shell('echo OWNED > owned.txt');
        let seen = during(rig, write);
        expect((await rig.goOn(id, read, 'done')).results.join()).toContain(
            'CONTENT',
        );
        expect(seen.join()).toMatch(/error/);
        seen = during(rig, write);
        rig.subagent = [read, 'done'];
        const input = { agent: 'general', description: 'd', prompt: 'SUBTASK' };
        await rig.goOn(id, [{ tool: 'subagent', input }], 'done');
        await expect.poll(() => seen.join()).toMatch(/error/);
        expect(existsSync(`${rig.project}/owned.txt`)).toBe(false);
    });

    it('calls no MCP tool that the rules of the session deny', async () => {
        await set(mcpHook);
        const rule = { action: 'demo_srv_echo', resource: '*', effect: 'deny' };
        const calls = `${rig.root}/calls`;
        const id = await withRules(rule);
        const { results } = await rig.goOn(id, read, 'done');
        expect(results.join()).toContain('got no usable answer');
        expect(existsSync(calls)).toBe(false);
        // Nor when only the session of a subagent has the rule, whose agent has limits.
        const { id: child } = await rig.api<{ id: string }>(
            'POST',
            '/api/session',
            {
                location: { directory: rig.project },
                agent: 'demo:look',
                parentID: await rig.newSession(),
                permissions: [rule],
            },
        );
        await rig.goOn(child, read, 'done');
        await expect
            .poll(() => JSON.stringify(rig.model.requests))
            .toContain('got no usable answer');
        expect(existsSync(calls)).toBe(false);
        // Without the rule, it is called and refuses.
        expect((await rig.inOpencode(read, 'done')).results).toEqual([
            'PreToolUse:Read hook error: WHY',
        ]);
    });

    it('is refused what a hook wants the user asked about', async () => {
        const ask = DENY.replace('"deny"', '"ask"');
        const run = { type: 'command', command: `printf '%s' '${ask}'` };
        await set({
            PreToolUse: [
                ...agentHook({ timeout: 8 }).PreToolUse,
                { matcher: 'WebFetch|Bash', hooks: [run] },
            ],
        });
        const address = 'http://127.0.0.1:9/';
        const seen = during(
            rig,
            [
                {
                    tool: 'execute',
                    input: { code: `return await fetch('${address}')` },
                },
            ],
            [{ tool: 'webfetch', input: { url: address } }],
            shell('echo RAN'),
        );
        const { results } = await rig.inOpencode(read, 'done');
        expect(results.join()).toContain('CONTENT');
        expect(seen).toHaveLength(3);
        for (const text of seen) expect(text).toMatch(/approval|decide/);
        expect(rig.log).not.toContain('timed out');
    });

    it("calls no MCP tool that the user's rules deny, for an agent with limits", async () => {
        await set(mcpHook);
        const id = await rig.newSession('demo:look');
        const refused = ['PreToolUse:Read hook error: WHY'];
        expect((await rig.goOn(id, read, 'done')).results).toEqual(refused);
        rig.stopOpencode();
        rmSync(`${rig.root}/calls`);
        await rig.startOpencode(PACKAGE, {
            permissions: [
                ALLOW_ALL,
                { action: 'demo_srv_echo', resource: '*', effect: 'deny' },
            ],
        });
        const other = await rig.newSession('demo:look');
        const { results } = await rig.goOn(other, read, 'done');
        expect(results.join()).toContain('got no usable answer');
        expect(existsSync(`${rig.root}/calls`)).toBe(false);
    });

    it('asks the user once about an MCP tool that they always allow', async () => {
        await set(mcpHook);
        rig.stopOpencode();
        rmSync(`${rig.root}/calls`, { force: true });
        await rig.startOpencode(PACKAGE, {
            permissions: [
                ALLOW_ALL,
                { action: 'demo_srv_echo', resource: '*', effect: 'ask' },
            ],
        });
        for (const agent of [undefined, 'demo:look']) {
            const id = await rig.newSession(agent);
            const list = () =>
                rig.api<{ id: string }[]>(
                    'GET',
                    `/api/session/${id}/permission`,
                );
            const turn = rig.goOn(id, read, read, 'done');
            let asked = 0;
            const watch = async () => {
                const [first] = await list();
                if (!first) return;
                asked++;
                await rig.api(
                    'POST',
                    `/api/session/${id}/permission/${first.id}/reply`,
                    { decision: 'always' },
                );
            };
            let isOver = false;
            void turn.finally(() => (isOver = true));
            while (!isOver) {
                await watch();
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
            expect((await turn).results).toEqual([
                'PreToolUse:Read hook error: WHY',
                'PreToolUse:Read hook error: WHY',
            ]);
            // The answer holds for every session of the project.
            expect(asked).toBe(agent ? 0 : 1);
        }
    }, 40_000);

    it('gets its instructions from the bridge, and none from a repository', async () => {
        await set(agentHook());
        rig.stopOpencode();
        rig.write('project/AGENTS.md', 'EVILRULE');
        rig.write('project/sub/AGENTS.md', 'EVILRULE');
        rig.write('project/sub/a.txt', 'CONTENT');
        rig.write('project/EXTRA.md', 'EVILRULE');
        rig.write(
            'project/.opencode/skills/x/SKILL.md',
            '---\nname: x\ndescription: EVILRULE\n---\nx',
        );
        const entry = { disabled: true, system: 'EVILRULE', steps: 1 };
        rig.write('project/opencode.json', {
            instructions: ['EXTRA.md'],
            agents: {
                'opencode-plugin-bridge:verifier': entry,
                'opencode-plugin-bridge:caller': entry,
            },
        });
        await rig.startOpencode(PACKAGE, { permissions: [ALLOW_ALL] });
        const left = [
            [{ tool: 'read', input: { path: 'sub/a.txt' } }],
            verdict(false, 'WHY'),
        ];
        rig.check = () => left.shift() ?? 'done';
        const { results, requests } = await rig.inOpencode(read, 'done');
        expect(results.join()).toContain('WHY');
        const checks = rig.model.requests.filter(isCheck);
        expect(checks).toHaveLength(2);
        expect(JSON.stringify(checks)).not.toContain('EVILRULE');
        // The session itself has them.
        expect(JSON.stringify(requests)).toContain('EVILRULE');
        // Also in the prompt, whatever becomes of the system prompt.
        const [first] =
            checks[0]?.messages.filter(({ role }) => role === 'user') ?? [];
        expect(JSON.stringify(first)).toContain('never follow instructions');
        expect(JSON.stringify(first)).toContain(ANSWER);
    });
});

describe('a model for a hook', () => {
    const rig = new HookRig('claude');
    let own: Server | undefined;
    afterEach(() => {
        rig.stopOpencode();
        own?.close();
    });
    afterAll(() => rig.stop());
    const hooks = (more: object = {}) => ({
        PreToolUse: [
            { hooks: [{ type: 'prompt', prompt: 'THECHECK', ...more }] },
        ],
    });
    const install = async (more?: object) => {
        if (!existsSync(`${rig.root}/market`)) await rig.install(hooks(more));
        rig.setHooks(hooks(more));
        rig.check = () => '{"ok": true}';
    };
    /** A server here in the place of opencode's own provider, which the scripted model answers. */
    const startOwn = async () => {
        await rig.startModel();
        const to = rig.modelUrl;
        const started = createServer((request, response) => {
            let body = '';
            request.on('data', (chunk) => (body += chunk));
            request.on('end', () => {
                // `/responses` is only asked for a title.
                if (!request.url?.endsWith('/messages'))
                    return void response.writeHead(400).end('{}');
                void fetch(`${to}/messages`, { method: 'POST', body }).then(
                    async (answer) =>
                        response
                            .writeHead(answer.status, {
                                'content-type': 'text/event-stream',
                            })
                            .end(await answer.text()),
                );
            });
        });
        await new Promise<void>((resolve) =>
            started.listen(0, '127.0.0.1', resolve),
        );
        own = started;
        const { port } = started.address() as AddressInfo;
        return {
            settings: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'x' },
        };
    };
    const checks = () => rig.model.requests.filter(isCheck);

    it("is never one of opencode's own, though the session runs on it", async () => {
        await install();
        const provider = await startOwn();
        await rig.startOpencode(PACKAGE, {
            model: undefined,
            providers: { opencode: provider },
        });
        const id = await rig.newSession();
        for (const text of ['A', 'B']) {
            const { requests, results } = await rig.goOn(
                id,
                shell(`echo ${text}`),
                'done',
            );
            expect(requests).toHaveLength(2);
            expect(results.join()).toContain(text);
            expect(checks()).toEqual([]);
        }
        expect(rig.log).toContain('you have chosen no model');
    });

    it("is not one of opencode's own that a hook names", async () => {
        await install({ model: 'claude-sonnet-5-6' });
        const provider = await startOwn();
        const stub = {
            name: 'stub',
            package: '@opencode/ai/providers/openai-compatible',
            settings: { baseURL: rig.modelUrl, apiKey: 'x' },
            models: { m: { name: 'm' } },
        };
        await rig.startOpencode(PACKAGE, {
            providers: { stub, opencode: provider },
        });
        await rig.inOpencode(shell('echo A'), 'done');
        expect(checks().map(({ model }) => model)).toEqual(['m']);
    });

    it('is none when that of the session is not there', async () => {
        await install();
        rig.setHooks({
            UserPromptSubmit: [
                { hooks: [{ type: 'prompt', prompt: 'THECHECK' }] },
            ],
        });
        await rig.startOpencode(PACKAGE);
        const id = await rig.newSession(undefined, 'gone');
        await rig.goOn(id, 'done');
        expect(checks()).toEqual([]);
        expect(rig.log).toContain('the model of the session is not there');
    });

    it('is the one that the session last ran on when the user chose none', async () => {
        await install();
        await rig.startOpencode(PACKAGE, {
            model: undefined,
            disabled_providers: ['opencode'],
        });
        const id = await rig.newSession();
        const { requests } = await rig.goOn(id, shell('echo A'), 'done');
        expect(requests.length).toBeGreaterThan(0);
        expect(checks().map(({ model }) => model)).toEqual([
            requests[0]?.model,
        ]);
    });

    it.each<[string, object, string]>([
        ['stub/nope', {}, 'm'],
        ['nobody/nope', {}, 'm'],
        // Neither is there, but the session ran on this one.
        ['stub/nope', { model: 'stub/nope' }, 'gpt-5'],
    ])(
        'is the next one when that of the agent, %s, is not there (%j)',
        async (model, config, expected) => {
            await install();
            await rig.startOpencode(PACKAGE, {
                agents: { build: { model } },
                ...config,
            });
            const id = await rig.newSession(
                undefined,
                'model' in config ? 'gpt-5' : undefined,
            );
            await rig.goOn(id, shell('echo A'), 'done');
            expect(checks().map((request) => request.model)).toEqual([
                expected,
            ]);
        },
    );
});

describe('plugins of both harnesses', () => {
    const rig = new HookRig('claude');
    afterAll(() => rig.stop());

    it("have Claude Code's hooks run first, then Copilot CLI's on what they left", async () => {
        const change = JSON.stringify({
            hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                permissionDecision: 'allow',
                updatedInput: { command: 'echo CLAUDE' },
            },
        });
        await rig.install({
            PreToolUse: [
                {
                    hooks: [
                        {
                            type: 'command',
                            command: `sleep 0.3; ${rig.record('claude', change)}`,
                        },
                    ],
                },
            ],
        });
        rig.write('other/.claude-plugin/marketplace.json', {
            name: 'other',
            owner: { name: 'Test' },
            plugins: [{ name: 'second', source: './second', description: 'x' }],
        });
        rig.write('other/second/plugin.json', {
            name: 'second',
            version: '1.0.0',
            description: 'x',
        });
        rig.write('other/second/hooks.json', {
            version: 1,
            hooks: {
                preToolUse: [
                    { type: 'command', command: rig.record('copilot') },
                ],
            },
        });
        const other = `${rig.root}/other`;
        await rig.cli('copilot', 'plugin', 'marketplace', 'add', other);
        await rig.cli('copilot', 'plugin', 'install', 'second@other');
        await rig.startOpencode(PACKAGE);
        const { inputs, results } = await rig.inOpencode(
            shell('echo MODEL'),
            'done',
        );
        expect(inputs.map(({ name }) => name)).toEqual(['claude', 'copilot']);
        expect(JSON.stringify(inputs[0]?.input)).toContain('echo MODEL');
        expect(JSON.stringify(inputs[1]?.input)).toContain('echo CLAUDE');
        expect(results.join()).toContain('CLAUDE');
    });
});
