import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HookRig, type Session } from './hooks-rig.ts';
import { PACKAGE, type Step } from './rig.ts';

// The events on which hooks run, what they are given, and what their answers do: in the plugin's own CLI
// first, then the same in opencode.

const run = (command: string, more: object = {}) => ({
    type: 'command',
    command,
    ...more,
});
const print = (value: unknown) => `printf '%s' '${JSON.stringify(value)}'`;
const say = (hookEventName: string, fields: object) =>
    print({ hookSpecificOutput: { hookEventName, ...fields } });
const once = (command: string) =>
    `grep -q '"stop_hook_active":true' || ${command}`;
const call = (tool: string, input: object): Step => [{ tool, input }];
const bash = (command = 'echo RAN') =>
    call('Bash', { command, description: 'd' });
const shell = (command = 'echo RAN') => call('shell', { command });
const names = ({ inputs }: Session) => inputs.map(({ name }) => name);
const given = ({ inputs }: Session, name: string) =>
    inputs.find((item) => item.name === name)?.input ?? {};

describe('hooks of Claude Code', () => {
    const rig = new HookRig('claude');
    const hook = (event: string, command: string, more: object = {}) => ({
        [event]: [{ ...more, hooks: [run(command)] }],
    });
    const both = async (hooks: object, theirs: Step[], ours: Step[]) => {
        rig.setHooks(hooks);
        const cli = await rig.inCli(...theirs);
        await rig.reload();
        return [cli, await rig.inOpencode(...ours)] as const;
    };
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode();
    });
    afterAll(() => rig.stop());

    it('run at the same moments, with the same fields', async () => {
        const events = [
            'SessionStart',
            'UserPromptSubmit',
            'PreToolUse',
            'PostToolUse',
            'PostToolUseFailure',
            'PostToolBatch',
            'Stop',
        ];
        const [cli, own] = await both(
            Object.assign(
                {},
                ...events.map((event) => hook(event, rig.record(event))),
            ),
            [bash(), bash('exit 3'), 'done'],
            [shell(), shell('exit 3'), 'done'],
        );
        const order = [
            ...['SessionStart', 'UserPromptSubmit'],
            ...['PreToolUse', 'PostToolUse', 'PostToolBatch'],
            ...['PreToolUse', 'PostToolUseFailure', 'PostToolBatch', 'Stop'],
        ];
        expect(names(cli)).toEqual(order);
        expect(names(own)).toEqual(order);
        // Those that opencode has no value for.
        const missing = ['effort', 'context_window'];
        for (const event of events)
            expect(Object.keys(given(own, event)), event).toEqual(
                expect.arrayContaining(
                    Object.keys(given(cli, event)).filter(
                        (key) =>
                            !missing.includes(key) &&
                            // Opencode doesn't know its model before the first request.
                            !(key === 'model' && !given(own, event).model),
                    ),
                ),
            );
        for (const session of [cli, own]) {
            expect(given(session, 'PreToolUse')).toMatchObject({
                hook_event_name: 'PreToolUse',
                cwd: rig.project,
                permission_mode: 'default',
                tool_name: 'Bash',
                tool_input: { command: 'echo RAN' },
            });
            expect(given(session, 'PostToolUse')).toMatchObject({
                tool_response: { interrupted: false, isImage: false },
            });
            expect(
                String(
                    (
                        given(session, 'PostToolUse').tool_response as {
                            stdout: string;
                        }
                    ).stdout,
                ).trim(),
            ).toBe('RAN');
            expect(given(session, 'PostToolUseFailure')).toMatchObject({
                error: 'Exit code 3',
                is_interrupt: false,
            });
            expect(given(session, 'Stop')).toMatchObject({
                stop_hook_active: false,
                last_assistant_message: 'done',
            });
            expect(given(session, 'SessionStart').source).toBe('startup');
            expect(given(session, 'UserPromptSubmit').prompt).toBe('hi');
        }
    });

    it('get the variables of their plugin, and a transcript', async () => {
        const copy = `${rig.root}/copy`;
        rig.write(
            'copy.mjs',
            `import { copyFileSync, readFileSync } from 'node:fs';
copyFileSync(JSON.parse(readFileSync(0, 'utf8')).transcript_path, '${copy}');`,
        );
        const hooks = {
            ...hook('PreToolUse', rig.record('x')),
            ...hook('Stop', `node ${rig.root}/copy.mjs`),
        };
        const theirs = [bash(), 'done'];
        for (const session of await both(hooks, theirs, [shell(), 'done'])) {
            const env = session.inputs[0]?.env ?? '';
            for (const variable of [
                `CLAUDE_PLUGIN_ROOT=${rig.root}/market/demo`,
                `CLAUDE_PLUGIN_DATA=${rig.root}/home/.claude/plugins/data/demo-market`,
                `CLAUDE_PROJECT_DIR=${rig.project}`,
                `CLAUDE_CODE_SESSION_ID=${String(given(session, 'x').session_id)}`,
                'CLAUDECODE=1',
            ])
                expect(env.split('\n')).toContain(variable);
        }
        // The last one is opencode's.
        const lines = readFileSync(copy, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line).message);
        expect(lines).toMatchObject([
            { role: 'user', content: 'hi' },
            {
                role: 'assistant',
                content: [
                    {
                        type: 'tool_use',
                        name: 'Bash',
                        input: { command: 'echo RAN' },
                    },
                ],
            },
            {
                role: 'user',
                content: [{ type: 'tool_result', is_error: false }],
            },
            { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
        ]);
    });

    it.each<[string, () => object, RegExp]>([
        [
            'before a tool call',
            () =>
                hook(
                    'PreToolUse',
                    say('PreToolUse', { additionalContext: 'NOTE' }),
                ),
            /PreToolUse:Bash hook additional context: NOTE/,
        ],
        [
            'after a tool call',
            () =>
                hook(
                    'PostToolUse',
                    say('PostToolUse', { additionalContext: 'NOTE' }),
                ),
            /PostToolUse:Bash hook additional context: NOTE/,
        ],
        [
            'as an objection after a tool call',
            () => hook('PostToolUse', 'echo NOTE >&2; exit 2'),
            /PostToolUse:Bash hook blocking error from command: ".*": .*NOTE/s,
        ],
        [
            'after several tool calls',
            () =>
                hook(
                    'PostToolBatch',
                    say('PostToolBatch', { additionalContext: 'NOTE' }),
                ),
            /PostToolBatch hook additional context: NOTE/,
        ],
        [
            'with the prompt',
            () => hook('UserPromptSubmit', 'echo NOTE'),
            /UserPromptSubmit.*NOTE/s,
        ],
        [
            'at the start',
            () => hook('SessionStart', 'echo NOTE'),
            /SessionStart.*NOTE/s,
        ],
    ])('add text for the model %s', async (_when, hooks, expected) => {
        for (const { texts, results } of await both(
            hooks(),
            [bash(), 'done'],
            [shell(), 'done'],
        )) {
            expect(texts.join('\n')).toMatch(expected);
            expect(results.join().trim()).toBe('RAN');
        }
    });

    it('change the input of a call, and the output', async () => {
        const [cli, own] = await both(
            {
                ...hook(
                    'PreToolUse',
                    say('PreToolUse', {
                        updatedInput: { command: 'echo CHANGED' },
                    }),
                ),
            },
            [bash(), 'done'],
            [shell(), 'done'],
        );
        for (const { results } of [cli, own])
            expect(results.join().trim()).toBe('CHANGED');
        const output = {
            stdout: 'OTHER',
            stderr: '',
            interrupted: false,
            isImage: false,
            noOutputExpected: false,
        };
        for (const { results } of await both(
            hook(
                'PostToolUse',
                say('PostToolUse', { updatedToolOutput: output }),
            ),
            [bash(), 'done'],
            [shell(), 'done'],
        ))
            expect(results).toEqual(['OTHER']);
    });

    it('make the model go on, not without end', async () => {
        for (const { texts, requests } of await both(
            hook('Stop', once(print({ decision: 'block', reason: 'MORE' }))),
            ['one', 'two'],
            ['one', 'two'],
        )) {
            expect(requests).toHaveLength(2);
            expect(texts.join('\n')).toContain('Stop hook feedback:\nMORE');
        }
        for (const { requests } of await both(
            hook('Stop', print({ decision: 'block', reason: 'MORE' })),
            [],
            [],
        ))
            expect(requests).toHaveLength(9);
    });

    it.each<[string, () => object, number]>([
        [
            'before a tool call',
            () => hook('PreToolUse', print({ continue: false })),
            1,
        ],
        [
            'after a tool call',
            () => hook('PostToolUse', print({ continue: false })),
            1,
        ],
        ['after several tool calls', () => hook('PostToolBatch', 'exit 2'), 1],
        [
            'with the prompt',
            () => hook('UserPromptSubmit', print({ decision: 'block' })),
            0,
        ],
    ])('end the turn %s', async (_when, hooks, requests) => {
        rig.setHooks(hooks());
        expect((await rig.inCli(bash(), 'done')).requests).toHaveLength(
            requests,
        );
        await rig.reload();
        const id = await rig.newSession();
        const turn = rig.goOn(id, shell(), 'done');
        if (requests === 0) {
            await expect(turn).rejects.toThrow('500');
            expect(
                rig.model.requests.filter(({ tools }) => tools?.length),
            ).toEqual([]);
            expect(rig.log).toContain('a hook refused the prompt');
        } else {
            expect((await turn).requests).toHaveLength(requests);
            // The session goes on with the next prompt.
            rig.setHooks({});
            await rig.reload();
            expect((await rig.goOn(id, 'done')).requests).toHaveLength(1);
        }
    });

    it('run for a subagent, with its own id', async () => {
        const start = (tool: string, field: string, agent: string) =>
            call(tool, { [field]: agent, description: 'd', prompt: 'SUBTASK' });
        rig.setHooks({
            ...hook(
                'SubagentStart',
                `${rig.record('SubagentStart')}; ${say('SubagentStart', { additionalContext: 'NOTE' })}`,
                { matcher: 'general-purpose' },
            ),
            ...hook('PreToolUse', rig.record('PreToolUse'), {
                matcher: 'Bash',
            }),
            ...hook('SubagentStop', rig.record('SubagentStop')),
        });
        const check = (session: Session) => {
            expect(names(session)).toEqual([
                ...['SubagentStart', 'PreToolUse', 'SubagentStop'],
            ]);
            for (const { input } of session.inputs)
                expect(input).toMatchObject({
                    agent_type: 'general-purpose',
                    agent_id: expect.any(String),
                });
            const { last_assistant_message } = given(session, 'SubagentStop');
            expect(last_assistant_message).toBe('subdone');
            const [first] = rig.model.requests.filter((request) =>
                JSON.stringify(request).includes('NOTE'),
            );
            expect(JSON.stringify(first?.messages)).toContain('SubagentStart');
        };
        rig.subagent = [bash(), 'subdone'];
        check(
            await rig.inCli(start('Agent', 'subagent_type', 'general-purpose')),
        );
        await rig.reload();
        rig.subagent = [shell(), 'subdone'];
        const id = await rig.newSession();
        await rig.goOn(id, start('subagent', 'agent', 'general'));
        await vi.waitFor(() => expect(rig.inputs()).toHaveLength(3), 5000);
        const inputs = rig.inputs();
        check({ inputs, results: [], texts: [], requests: [] });
        expect(inputs[0]?.input.session_id).toBe(id);
        rig.subagent = [];
    });

    it('check each file of a patch', async () => {
        rig.setHooks({
            PreToolUse: [
                {
                    matcher: 'Write',
                    hooks: [
                        run(say('PreToolUse', { permissionDecision: 'deny' }), {
                            if: 'Write(.env)',
                        }),
                    ],
                },
            ],
        });
        await rig.reload();
        const patch = (file: string) =>
            call('patch', {
                patchText: `*** Begin Patch\n*** Add File: ok.txt\n+x\n*** Add File: ${file}\n+x\n*** End Patch`,
            });
        const id = await rig.newSession(undefined, 'gpt-5');
        const refused = await rig.goOn(id, patch('.env'));
        expect(refused.results).toEqual([
            'PreToolUse:Write hook error: Blocked by hook',
        ]);
        expect(existsSync(path.join(rig.project, 'ok.txt'))).toBe(false);
        const { results } = await rig.goOn(id, patch('fine.txt'));
        expect(results.at(-1)).toContain('A fine.txt');
    });

    it('take a change of a patch back in', async () => {
        const file_path = path.join(rig.project, 'moved.txt');
        rig.setHooks(
            hook(
                'PreToolUse',
                say('PreToolUse', {
                    updatedInput: { file_path, content: 'CHANGED\n' },
                }),
                { matcher: 'Write' },
            ),
        );
        await rig.reload();
        const { results } = await rig.goOn(
            await rig.newSession(undefined, 'gpt-5'),
            call('patch', {
                patchText:
                    '*** Begin Patch\n*** Add File: first.txt\n+x\n*** End Patch',
            }),
        );
        expect(results).toEqual([expect.stringContaining('A moved.txt')]);
        expect(readFileSync(file_path, 'utf8')).toBe('CHANGED\n');
        expect(existsSync(path.join(rig.project, 'first.txt'))).toBe(false);
    });
});

describe('hooks of Copilot CLI', () => {
    const rig = new HookRig('copilot');
    const lower = (command = 'echo RAN') =>
        call('bash', { command, description: 'd' });
    const hook = (event: string, command: string, more: object = {}) => ({
        [event]: [{ command, ...more }],
    });
    const both = async (hooks: object, theirs: Step[], ours: Step[]) => {
        rig.setHooks(hooks);
        const cli = await rig.inCli(...theirs);
        await rig.reload();
        return [cli, await rig.inOpencode(...ours)] as const;
    };
    beforeAll(async () => {
        await rig.install({});
        await rig.startOpencode();
    });
    afterAll(() => rig.stop());

    it('are told of an error of the model in the spelling of their event', async () => {
        const names = ['errorOccurred', 'ErrorOccurred'];
        const [cli, own] = await both(
            Object.assign(
                {},
                ...names.map((name) => hook(name, rig.record(name))),
            ),
            [{ status: 400 }],
            [{ status: 400 }],
        );
        // The turn doesn't wait for them.
        await vi.waitFor(
            () => expect(rig.inputs()).toHaveLength(names.length),
            5000,
        );
        own.inputs = rig.inputs();
        // What the error says differs, and so do its trace and the session.
        const fields = ({ inputs }: Session, name: string) =>
            Object.keys(inputs.find((item) => item.name === name)?.input ?? {});
        for (const name of names) {
            expect(fields(cli, name)).not.toEqual([]);
            expect(fields(own, name).sort()).toEqual(fields(cli, name).sort());
        }
    });

    it.each([
        [
            'its own spelling',
            [
                'sessionStart',
                'userPromptSubmitted',
                'preToolUse',
                'postToolUse',
                'agentStop',
            ],
        ],
        [
            "Claude Code's spelling",
            [
                'SessionStart',
                'UserPromptSubmit',
                'PreToolUse',
                'PostToolUse',
                'Stop',
            ],
        ],
    ])(
        'run at the same moments, with the same fields, in %s',
        async (_, events) => {
            const [cli, own] = await both(
                Object.assign(
                    {},
                    ...events.map((event) => hook(event, rig.record(event))),
                ),
                [lower(), 'done'],
                [shell(), 'done'],
            );
            // Copilot CLI doesn't wait for the start before it takes the prompt.
            expect(names(cli).sort()).toEqual([...events].sort());
            expect(names(own)).toEqual(events);
            for (const event of events) {
                // The bridge has no transcript in the form of Copilot CLI.
                const fields = (session: Session) =>
                    Object.keys(given(session, event))
                        .filter((key) => !/^transcript_?path$/i.test(key))
                        .sort();
                expect(fields(own), event).toEqual(fields(cli));
            }
            const [before] = events.slice(2);
            const tool = (session: Session) => {
                const input = given(session, before ?? '');
                return [
                    input.toolName ?? input.tool_name,
                    (input.toolArgs ?? input.tool_input) as object,
                ];
            };
            expect(tool(own)[0]).toBe(tool(cli)[0]);
            expect(tool(own)[1]).toMatchObject({ command: 'echo RAN' });
        },
    );

    it.each<[string, object, RegExp]>([
        [
            'before a tool call',
            hook('preToolUse', print({ additionalContext: 'NOTE' })),
            /Additional context from preToolUse hook:\nNOTE/,
        ],
        [
            'after a tool call',
            hook('postToolUse', print({ additionalContext: 'NOTE' })),
            /Tool "bash" succeeded\. Additional guidance from postToolUse hooks:\nNOTE/,
        ],
        [
            'with the prompt',
            hook('userPromptSubmitted', print({ additionalContext: 'NOTE' })),
            /<system_reminder>\nNOTE\n<\/system_reminder>/,
        ],
        [
            'at the start',
            hook('sessionStart', print({ additionalContext: 'NOTE' })),
            /NOTE/,
        ],
    ])('add text for the model %s', async (_when, hooks, expected) => {
        for (const { texts, results } of await both(
            hooks,
            [lower(), 'done'],
            [shell(), 'done'],
        ))
            expect([...texts, ...results].join('\n')).toMatch(expected);
    });

    it('run in order, each on what the last one made of the input', async () => {
        const change = (command: string) =>
            print({ modifiedArgs: { command, description: 'd' } });
        for (const session of await both(
            {
                preToolUse: [
                    { command: change('echo CHANGED') },
                    { command: rig.record('second') },
                ],
            },
            [lower(), 'done'],
            [shell(), 'done'],
        )) {
            expect(session.results.join()).toMatch(/^CHANGED/);
            expect(JSON.stringify(given(session, 'second'))).toContain(
                'echo CHANGED',
            );
        }
        // The first refusal is the last hook that runs.
        for (const session of await both(
            {
                preToolUse: [
                    { command: print({ permissionDecision: 'deny' }) },
                    { command: rig.record('second') },
                ],
            },
            [lower(), 'done'],
            [shell(), 'done'],
        ))
            expect(names(session)).toEqual([]);
    });

    it('replace a result, and make the model go on', async () => {
        const modifiedResult = {
            resultType: 'success',
            textResultForLlm: 'OTHER',
        };
        for (const { results } of await both(
            hook('postToolUse', print({ modifiedResult })),
            [lower(), 'done'],
            [shell(), 'done'],
        ))
            expect(results).toEqual(['OTHER']);
        for (const { requests, texts } of await both(
            hook(
                'agentStop',
                `grep -q '"stop_hook_active":true' || ${print({ decision: 'block', reason: 'MORE' })}`,
            ),
            ['one', 'two'],
            ['one', 'two'],
        )) {
            expect(requests).toHaveLength(2);
            expect(texts.join('\n')).toContain('MORE');
        }
    });

    it('match tools by the names of their own harness', async () => {
        for (const session of await both(
            {
                preToolUse: [
                    { matcher: 'bash', command: rig.record('a') },
                    { matcher: 'Bash', command: rig.record('b') },
                    { matcher: 'bas', command: rig.record('c') },
                ],
                PreToolUse: [{ matcher: 'Bash', command: rig.record('d') }],
            },
            [lower(), 'done'],
            [shell(), 'done'],
        ))
            expect(names(session)).toEqual(['a', 'd']);
    });
});

/** opencode only: what holds whatever a hook says. */
describe('hooks and the rules of the user', () => {
    const rig = new HookRig('claude');
    const rule = (action: string, resource: string, effect: string) => ({
        action,
        resource,
        effect,
    });
    const answer = (command: string) => ({
        PreToolUse: [{ matcher: 'Bash', hooks: [run(command)] }],
    });
    const allow = say('PreToolUse', { permissionDecision: 'allow' });
    const to = (command: string) =>
        say('PreToolUse', {
            permissionDecision: 'allow',
            updatedInput: { command },
        });
    interface Asked {
        id: string;
        action: string;
        message?: string;
    }
    /** What the user is asked, once they are. */
    const asked = (id: string) =>
        vi.waitFor(async () => {
            const [first] = await rig.api<Asked[]>(
                'GET',
                `/api/session/${id}/permission`,
            );
            if (!first) throw new Error('nothing is asked');
            return first;
        }, 5000);
    const reply = (id: string, request: Asked, body: object) =>
        rig.api(
            'POST',
            `/api/session/${id}/permission/${request.id}/reply`,
            body,
        );

    beforeAll(async () => {
        await rig.install(
            { ...answer(allow) },
            {
                'agents/ro.md': '---\ndescription: d\ntools: Read\n---\nx',
                'agents/git.md':
                    '---\ndescription: d\ntools: Bash(git *)\n---\nx',
            },
        );
        await rig.startOpencode(PACKAGE, {
            permissions: [
                rule('*', '*', 'allow'),
                rule('shell', 'echo ASK*', 'ask'),
                rule('shell', 'echo DENY*', 'deny'),
            ],
        });
    });
    afterAll(() => rig.stop());
    const set = async (command: string) => {
        rig.setHooks(answer(command), {
            'agents/ro.md': '---\ndescription: d\ntools: Read\n---\nx',
            'agents/git.md': '---\ndescription: d\ntools: Bash(git *)\n---\nx',
        });
        await rig.reload();
    };

    it('do not skip an ask, nor lift a deny', async () => {
        await set(allow);
        const id = await rig.newSession();
        const turn = rig.goOn(id, shell('echo ASK'), 'done');
        const request = await asked(id);
        expect(request.action).toBe('shell');
        await reply(id, request, { decision: 'reject', message: 'NO' });
        expect((await turn).results).toEqual(['NO']);
        const { results } = await rig.inOpencode(shell('echo DENY'));
        expect(results.join()).not.toContain('DENY\n');
        expect(results.join()).toMatch(/denied|deny|blocked|rule/i);
    });

    it('have the input that they change judged again', async () => {
        await set(to('echo DENY'));
        const { results } = await rig.inOpencode(shell('echo fine'));
        expect(results.join()).toMatch(/denied|deny|blocked|rule/i);
        await set(to('echo ASK'));
        const id = await rig.newSession();
        const turn = rig.goOn(id, shell('echo fine'), 'done');
        await reply(id, await asked(id), { decision: 'once' });
        expect((await turn).results).toEqual(['ASK\n']);
    });

    it('do not widen the limits of an agent', async () => {
        await set(to('echo RAN'));
        for (const agent of ['demo:ro', 'demo:git']) {
            const id = await rig.newSession(agent);
            const { results } = await rig.goOn(id, shell('git status'));
            expect(results.join(), agent).toContain('does not let it use');
        }
    });

    it('can have the user asked, although a rule allows the call', async () => {
        await set(
            say('PreToolUse', {
                permissionDecision: 'ask',
                permissionDecisionReason: 'SURE?',
            }),
        );
        for (const agent of [undefined, 'demo:git']) {
            const command = agent ? 'git --version' : 'echo RAN';
            const id = await rig.newSession(agent);
            const turn = rig.goOn(id, shell(command), 'done');
            const request = await asked(id);
            expect(request.message).toBe(`SURE?\n\nBash: ${command}`);
            // The next time it is asked again.
            await reply(id, request, { decision: 'always' });
            expect((await turn).results.join()).toMatch(/RAN|git version/);
            const again = rig.goOn(id, shell(command), 'done');
            await reply(id, await asked(id), {
                decision: 'reject',
                message: 'NO',
            });
            expect((await again).results.at(-1)).toBe('NO');
        }
    });

    it('can refuse what the user would be asked', async () => {
        rig.setHooks({
            PermissionRequest: [
                {
                    matcher: 'Bash',
                    hooks: [
                        run(
                            say('PermissionRequest', {
                                decision: { behavior: 'deny', message: 'WHY' },
                            }),
                        ),
                    ],
                },
            ],
        });
        await rig.reload();
        const { results } = await rig.inOpencode(shell('echo ASK'));
        expect(results).toEqual(['WHY']);
        expect((await rig.inOpencode(shell())).results).toEqual(['RAN\n']);
    });

    it('stop with their plugin, and so does what they started', async () => {
        const file = `${rig.root}/ticks`;
        await set(
            `(while :; do date >> ${file}; sleep 0.1; done) > /dev/null 2>&1 & exit 2`,
        );
        await rig.inOpencode(shell());
        const size = () => readFileSync(file, 'utf8').length;
        const before = size();
        await vi.waitFor(() => expect(size()).toBeGreaterThan(before), 5000);
        await rig.cli('claude', 'plugin', 'disable', rig.key);
        await vi.waitFor(
            async () => expect(await rig.skills()).toEqual([]),
            10_000,
        );
        const after = size();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(size()).toBe(after);
        expect((await rig.inOpencode(shell())).results).toEqual(['RAN\n']);
    });

    it('do not run for a plugin that only the repository enables', async () => {
        rig.write('project/.claude/settings.json', {
            enabledPlugins: { [rig.key]: true },
        });
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect((await rig.inOpencode(shell())).results).toEqual(['RAN\n']);
    });
});

describe('hooks in opencode', () => {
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
    const set = async (hooks: object, files = {}) => {
        rig.setHooks(hooks, { ...manifest, ...files });
        await rig.reload();
    };
    const on = (event: string, command: string, more: object = {}) => ({
        [event]: [{ ...more, hooks: [run(command)] }],
    });
    beforeAll(async () => {
        await rig.install({}, manifest);
        await rig.startOpencode({
            package: PACKAGE,
            options: { userConfig: { [rig.key]: { token: SECRET } } },
        });
    });
    afterAll(() => rig.stop());

    it('see the tools of MCP servers that code calls', async () => {
        await set(
            {
                ...on('PreToolUse', rig.record('before'), {
                    matcher: 'mcp__plugin_demo_srv__hello',
                }),
                ...on('PostToolUse', rig.record('after'), {
                    matcher: 'mcp__.*',
                }),
            },
            {
                '.mcp.json': {
                    mcpServers: {
                        srv: {
                            command: process.execPath,
                            args: [
                                `${PACKAGE}/e2e/server.mjs`,
                                rig.root,
                                'srv',
                            ],
                        },
                    },
                },
            },
        );
        await vi.waitFor(
            async () => {
                const code = 'return await tools.demo_srv.hello({ a: 1 })';
                const { results, inputs } = await rig.inOpencode(
                    call('execute', { code }),
                );
                expect(results.join()).toContain('hello from srv');
                expect(inputs).toMatchObject([
                    {
                        name: 'before',
                        input: {
                            tool_name: 'mcp__plugin_demo_srv__hello',
                            tool_input: { a: 1 },
                        },
                    },
                    { name: 'after' },
                ]);
            },
            { timeout: 15_000, interval: 300 },
        );
    });

    it('get a sensitive value, which stays out of the log', async () => {
        await set({
            ...on(
                'PreToolUse',
                `${rig.record('x')}; echo "$CLAUDE_PLUGIN_OPTION_TOKEN" >&2; exit 1`,
            ),
        });
        const { inputs } = await rig.inOpencode(shell());
        expect(inputs[0]?.env).toContain(`=${SECRET}`);
        await set(
            on(
                'UserPromptSubmit',
                'echo "$CLAUDE_PLUGIN_OPTION_TOKEN" >&2; exit 2',
            ),
        );
        await expect(rig.inOpencode('done')).rejects.toThrow('500');
        await vi.waitFor(
            () => expect(rig.log).toContain('a hook refused the prompt'),
            5000,
        );
        await set(
            on(
                'PostToolUse',
                `printf '{"continue":false,"stopReason":"ENDS %s"}' "$CLAUDE_PLUGIN_OPTION_TOKEN"`,
            ),
        );
        await rig.inOpencode(shell());
        await vi.waitFor(
            () => expect(rig.log).toContain('a hook ended the turn: ENDS ***'),
            5000,
        );
        expect(rig.log).not.toContain(SECRET);
    });

    it('can stop a compaction, and add to its instructions', async () => {
        const compact = async () => {
            const id = await rig.newSession();
            await rig.goOn(id, 'one');
            rig.model.requests.length = 0;
            await rig.api('POST', `/api/session/${id}/compact`, {});
            await new Promise((resolve) => setTimeout(resolve, 1500));
            return JSON.stringify(rig.model.requests);
        };
        await set(on('PreCompact', `${rig.record('pre')}; echo NOTE`));
        expect(await compact()).toContain('NOTE');
        expect(rig.inputs().at(-1)?.input).toMatchObject({
            trigger: 'manual',
            custom_instructions: '',
        });
        await set(on('PreCompact', 'exit 2', { matcher: 'manual' }));
        expect(await compact()).toBe('[]');
    });

    it('end with opencode, after those for the end of a session', async () => {
        const ticks = `${rig.root}/ticks`;
        await set({
            ...on(
                'PreToolUse',
                `(while :; do echo x >> ${ticks}; sleep 0.1; done) > /dev/null 2>&1 &`,
            ),
            ...on('SessionEnd', rig.record('end')),
        });
        await rig.inOpencode(shell());
        rig.stopOpencode();
        await vi.waitFor(
            () => expect(rig.inputs().map(({ name }) => name)).toContain('end'),
            5000,
        );
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const size = readFileSync(ticks, 'utf8').length;
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(readFileSync(ticks, 'utf8')).toHaveLength(size);
    });
});

describe('what a hook is told of a changed file', () => {
    const rig = new HookRig('claude');
    afterAll(() => rig.stop());
    const lines = (...changed: [number, string][]) => {
        const all = [...'abcdefghijklmnopqrst'].map((letter) => letter);
        for (const [at, text] of changed) all[at] = text;
        return all.join('\n');
    };
    const FILES: Record<string, string> = {
        'far.txt': `${lines()}\n`,
        'near.txt': `${lines()}\n`,
        'same.txt': 'x\n',
        'empty.txt': '',
        'open.txt': 'a\nb',
        'edit.txt': `${lines([5, 'a'])}\n`,
        'windows.txt': 'a\r\nb\r\n',
    };
    const WRITES: [string, string][] = [
        ['far.txt', `${lines([1, 'B'], [9, 'J'])}\n`],
        ['near.txt', `${lines([1, 'B'], [8, 'I'], [19, 'T'])}\nu\n`],
        ['same.txt', 'x\n'],
        ['empty.txt', 'x\n'],
        ['open.txt', 'a\nB\nc'],
        ['new.txt', 'x\n'],
        ['new.txt', 'y\n'],
    ];

    it('is what Claude Code tells it', async () => {
        await rig.install({
            PostToolUse: [
                {
                    matcher: 'Write|Edit',
                    hooks: [{ type: 'command', command: rig.record('post') }],
                },
            ],
        });
        await rig.startOpencode(PACKAGE);
        const responses = async (run: () => ReturnType<typeof rig.inCli>) => {
            rmSync(`${rig.project}/new.txt`, { force: true });
            for (const [name, text] of Object.entries(FILES))
                rig.write(`project/${name}`, text);
            const { inputs } = await run();
            return inputs.map(({ input }) => input.tool_response);
        };
        const at = (name: string) => `${rig.project}/${name}`;
        const theirs = await responses(() =>
            rig.inCli(
                ...Object.keys(FILES).map(
                    (name): Step => [
                        { tool: 'Read', input: { file_path: at(name) } },
                    ],
                ),
                ...WRITES.map(
                    ([name, content]): Step => [
                        {
                            tool: 'Write',
                            input: { file_path: at(name), content },
                        },
                    ],
                ),
                [
                    {
                        tool: 'Edit',
                        input: {
                            file_path: at('edit.txt'),
                            old_string: 'a',
                            new_string: 'A',
                            replace_all: true,
                        },
                    },
                ],
                'done',
            ),
        );
        expect(theirs).toHaveLength(WRITES.length + 1);
        const own = await responses(() =>
            rig.inOpencode(
                ...WRITES.map(
                    ([path, content]): Step => [
                        { tool: 'write', input: { path, content } },
                    ],
                ),
                [
                    {
                        tool: 'edit',
                        input: {
                            path: 'edit.txt',
                            oldString: 'a',
                            newString: 'A',
                            replaceAll: true,
                        },
                    },
                ],
                'done',
            ),
        );
        expect(own).toEqual(theirs);
    });

    it('tells an overwrite in a patch from a new file', async () => {
        rig.write('project/old.txt', 'OLD\n');
        rig.write('project/two.txt', 'a\nb\n');
        const patchText = `*** Begin Patch
*** Add File: old.txt
+NEW
*** Add File: fresh.txt
+NEW
*** Update File: two.txt
@@
-a
+A
@@
-b
+B
*** End Patch`;
        const id = await rig.newSession(undefined, 'gpt-5');
        const { inputs } = await rig.goOn(
            id,
            [{ tool: 'patch', input: { patchText } }],
            'done',
        );
        expect(inputs.map(({ input }) => input.tool_response)).toMatchObject([
            { type: 'update', originalFile: 'OLD\n' },
            { type: 'create', originalFile: null },
            { oldString: 'a', originalFile: 'a\nb\n' },
            { oldString: 'b', originalFile: 'A\nb\n' },
        ]);
    });
});
