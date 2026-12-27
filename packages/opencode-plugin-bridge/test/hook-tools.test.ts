import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toTheirs, withInput, type OwnCall } from '../src/hooks/tools.ts';

// With a drive on Windows.
const at = path.resolve('/work/project');
const inAt = (file: string) => path.join(at, file);
const b = path.resolve('/b');
const claude = (call: OwnCall) => toTheirs(call, 'claude', at);
const change = (
    call: OwnCall,
    format: 'claude' | 'camel' | 'pascal',
    changed: unknown,
    index = 0,
) => withInput(call, format, at, index, changed);

describe('a call in the words of a harness', () => {
    it.each<[string, object, string, object, string, object]>([
        [
            'shell',
            { command: 'ls', background: true },
            'Bash',
            { command: 'ls', run_in_background: true },
            'bash',
            { command: 'ls', background: true },
        ],
        [
            'read',
            { path: 'a.txt', offset: 3, limit: 2 },
            'Read',
            { file_path: inAt('a.txt'), offset: 3, limit: 2 },
            'view',
            { path: 'a.txt', view_range: [3, 4] },
        ],
        [
            'write',
            { path: 'a.txt', content: 'x' },
            'Write',
            { file_path: inAt('a.txt'), content: 'x' },
            'create',
            { path: 'a.txt', file_text: 'x' },
        ],
        [
            'edit',
            { path: b, oldString: 'x', newString: 'y', replaceAll: true },
            'Edit',
            {
                file_path: b,
                old_string: 'x',
                new_string: 'y',
                replace_all: true,
            },
            'edit',
            { path: b, old_str: 'x', new_str: 'y', replaceAll: true },
        ],
        [
            'grep',
            { pattern: 'x', include: '*.ts', caseSensitive: false },
            'Grep',
            { pattern: 'x', glob: '*.ts', '-i': true },
            'grep',
            { pattern: 'x', glob: '*.ts', '-i': true },
        ],
        [
            'subagent',
            { agent: 'general', prompt: 'x' },
            'Agent',
            { subagent_type: 'general-purpose', prompt: 'x' },
            'task',
            { agent_type: 'general-purpose', prompt: 'x' },
        ],
        [
            'skill',
            { id: 'p:s' },
            'Skill',
            { skill: 'p:s' },
            'skill',
            { skill: 'p:s' },
        ],
        [
            'execute',
            { code: 'x' },
            'execute',
            { code: 'x' },
            'execute',
            { code: 'x' },
        ],
    ])(
        '%s, and back',
        (tool, input, claudeName, claudeInput, copilotName, copilotInput) => {
            const call = { tool, input };
            expect(claude(call)).toMatchObject([
                { name: claudeName, input: claudeInput },
            ]);
            expect(toTheirs(call, 'camel', at)).toEqual([
                { name: copilotName, input: copilotInput },
            ]);
            // Any change, so that it is translated back.
            for (const [format, theirs] of [
                ['claude', claudeInput],
                ['camel', copilotInput],
            ] as const) {
                const [key = ''] = Object.keys(theirs).filter(
                    (name) => name !== 'subagent_type' && name !== 'agent_type',
                );
                const changed = { ...theirs, [key]: '/other' };
                const back = change(call, format, changed) as object;
                expect(change({ tool, input: back }, format, theirs)).toEqual(
                    format === 'claude' && /read|write/.test(tool)
                        ? { ...input, path: inAt('a.txt') }
                        : input,
                );
            }
        },
    );

    it('uses the names of Claude Code for Copilot CLI events in that spelling', () => {
        const name = (tool: string) =>
            toTheirs({ tool, input: {} }, 'pascal', at)?.[0];
        expect(name('shell')).toMatchObject({ name: 'Bash', alias: 'bash' });
        expect(name('subagent')?.name).toBe('Agent');
        expect(name('skill')?.name).toBe('skill');
    });

    it('names the tools of MCP servers', () => {
        const call = (plugin?: string): OwnCall => ({
            tool: 'x',
            input: {},
            remote: {
                server: 'my.srv',
                tool: 'echo',
                ...(plugin && { plugin }),
            },
        });
        const names = (call: OwnCall) => [
            claude(call)?.[0]?.name,
            toTheirs(call, 'camel', at)?.[0]?.name,
        ];
        expect(names(call())).toEqual(['mcp__my_srv__echo', 'my.srv-echo']);
        expect(names(call('p'))).toEqual([
            'mcp__plugin_p_my_srv__echo',
            'my.srv-echo',
        ]);
    });
});

describe('a changed input', () => {
    it('replaces the whole one, but for fields that only opencode has', () => {
        const input = { command: 'a', workdir: 'sub', timeout: 5 };
        expect(
            change({ tool: 'shell', input }, 'claude', { command: 'b' }),
        ).toEqual({ command: 'b', workdir: 'sub' });
    });

    it('is refused when it is not an object', () => {
        expect(() =>
            change({ tool: 'shell', input: { command: 'a' } }, 'camel', 'x'),
        ).toThrow('not an object');
    });
});

describe('a patch', () => {
    const patch = (...lines: string[]): OwnCall => ({
        tool: 'patch',
        input: {
            patchText: ['*** Begin Patch', ...lines, '*** End Patch'].join(
                '\n',
            ),
        },
    });
    const update = patch(
        '*** Add File: new.txt',
        '+one',
        '+two',
        '*** Update File: a.txt',
        '@@',
        ' keep',
        '-old',
        '+new',
        '@@ here',
        '-x',
    );

    it('is one call per change for Claude Code, and the whole text for Copilot CLI', () => {
        expect(claude(update)).toEqual([
            {
                name: 'Write',
                input: { file_path: inAt('new.txt'), content: 'one\ntwo\n' },
            },
            {
                name: 'Edit',
                input: {
                    file_path: inAt('a.txt'),
                    old_string: 'keep\nold',
                    new_string: 'keep\nnew',
                },
            },
            {
                name: 'Edit',
                input: {
                    file_path: inAt('a.txt'),
                    old_string: 'x',
                    new_string: '',
                },
            },
        ]);
        expect(toTheirs(update, 'camel', at)).toEqual([
            {
                name: 'apply_patch',
                input: (update.input as { patchText: string }).patchText,
            },
        ]);
    });

    it('shows files that are deleted, or that one is moved to', () => {
        expect(
            claude(
                patch(
                    '*** Update File: a.txt',
                    '*** Move to: .env',
                    '@@',
                    '-x',
                    '+y',
                    '*** Delete File: b.txt',
                ),
            )?.map(({ input }) => (input as { file_path: string }).file_path),
        ).toEqual([inAt('.env'), inAt('a.txt'), inAt('b.txt')]);
    });

    it.each([
        ['has no beginning', '*** Add File: x\n+x\n*** End Patch'],
        [
            'could hide a file in its text',
            '*** Begin Patch\n*** Update File: a\n@@\n-x\n *** Add File: .env\n+y\n*** End Patch',
        ],
        ['has an unknown line', '*** Begin Patch\nhello\n*** End Patch'],
    ])('is not read when it %s', (_why, patchText) => {
        expect(claude({ tool: 'patch', input: { patchText } })).toBeUndefined();
    });

    it.each([
        "<<'EOF'\n*** Begin Patch\n*** Add File: x\n+x\n*** End Patch\nEOF",
        ' *** Begin Patch\r\n *** Add File: x \r\n+x\r\n*** End Patch ',
    ])('is read in the forms that opencode takes: %j', (patchText) => {
        expect(claude({ tool: 'patch', input: { patchText } })).toMatchObject([
            { name: 'Write', input: { file_path: inAt('x') } },
        ]);
    });

    it('takes a change back in, for Claude Code by the part', () => {
        const changed = change(
            update,
            'claude',
            { file_path: inAt('a.txt'), old_string: 'old', new_string: 'NEW' },
            1,
        );
        expect(claude({ tool: 'patch', input: changed })?.[1]?.input).toEqual({
            file_path: inAt('a.txt'),
            old_string: 'old',
            new_string: 'NEW',
        });
        expect(change(update, 'pascal', 'other')).toEqual({
            patchText: 'other',
        });
    });
});
