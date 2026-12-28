import { homedir } from 'node:os';
import { expect, it } from 'vitest';
import { codexMatcher } from '../src/codex-matcher.ts';
import { fromCodex, toCodex } from '../src/hooks/codex-tools.ts';
import { fillCodexPaths } from '../src/hooks/mcp-tool.ts';
import type { OwnCall } from '../src/hooks/tools.ts';

// What a call is to the hooks of Codex CLI. Their input was seen in 0.180.0.

const patch = (...lines: string[]) =>
    ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
const names = ({ name, also = [] }: ReturnType<typeof toCodex>) => [
    name,
    ...also,
];

it('gives a command and nothing else', () => {
    const call = { tool: 'shell', input: { command: 'ls', workdir: '/usr' } };
    expect(toCodex(call)).toEqual({ name: 'Bash', input: { command: 'ls' } });
    expect(fromCodex(call, { command: 'pwd', more: 1 })).toEqual({
        command: 'pwd',
        workdir: '/usr',
    });
    for (const changed of [{ foo: 1 }, { command: 1 }, 'pwd', null])
        expect(() => fromCodex(call, changed)).toThrow(
            'hook returned updatedInput without string field `command`',
        );
});

it.each<[string, object, string, string, object]>([
    [
        'write',
        { path: '~/a', content: 'x\n+y\n' },
        patch(`*** Add File: ${homedir()}/a`, '+x', '++y'),
        patch('*** Add File: b', '+z'),
        { path: 'b', content: 'z\n' },
    ],
    [
        'edit',
        { path: 'a', oldString: 'x\ny', newString: 'z', replaceAll: true },
        patch('*** Update File: a', '@@', '-x', '-y', '+z'),
        patch('*** Update File: a', '@@', ' x', '-y', '+w'),
        { path: 'a', oldString: 'x\ny', newString: 'x\nw', replaceAll: true },
    ],
    [
        'patch',
        { patchText: patch('*** Delete File: a') },
        patch('*** Delete File: a'),
        patch('*** Delete File: b'),
        { patchText: patch('*** Delete File: b') },
    ],
])(
    'gives a %s as a patch, and takes one back',
    (tool, input, own, text, to) => {
        const call = { tool, input };
        const theirs = toCodex(call);
        expect(names(theirs)).toEqual(['apply_patch', 'Write', 'Edit']);
        expect(theirs.input).toEqual({ command: own });
        expect(fromCodex(call, { command: own })).toBe(input);
        expect(fromCodex(call, { command: text })).toEqual(to);
    },
);

it.each([
    ['another kind of change', patch('*** Delete File: a')],
    ['two files', patch('*** Add File: a', '+x', '*** Add File: b', '+x')],
    ['what is no patch', 'x'],
])('refuses %s in place of a write', (_, command) => {
    const call = { tool: 'write', input: { path: 'a', content: 'x' } };
    expect(() => fromCodex(call, { command })).toThrow(/does not fit/);
});

it('names the tools of a server as Codex CLI does', () => {
    const remote = {
        server: 'a b',
        plugin: 'p',
        tool: 't.u',
        also: [{ server: 'other' }],
    };
    const call: OwnCall = { tool: 'x', input: { q: 1 }, remote };
    expect(names(toCodex(call))).toEqual(['mcp__a_b__t_u', 'mcp__other__t_u']);
    expect(toCodex(call).input).toEqual({ q: 1 });
    expect(fromCodex(call, { q: 2 })).toEqual({ q: 2 });
    expect(() => fromCodex(call, 'q')).toThrow(/not an object/);
});

it('gives the start of a subagent, and any other tool by its own name', () => {
    const call = {
        tool: 'subagent',
        input: { agent: 'explore', prompt: 'x', description: 'd' },
    };
    const input = { agent_type: 'explore', message: 'x', description: 'd' };
    expect(names(toCodex(call))).toEqual(['spawn_agent', 'Agent']);
    expect(toCodex(call).input).toEqual(input);
    expect(fromCodex(call, { ...input, message: 'y' })).toEqual({
        ...call.input,
        prompt: 'y',
    });
    const read = { tool: 'read', input: { path: 'a' } };
    expect(toCodex(read)).toEqual({ name: 'read', input: { path: 'a' } });
});

it.each<[string | undefined, string[], string[]]>([
    [undefined, ['Bash', ''], []],
    ['', ['Bash'], []],
    ['*', ['Bash'], []],
    ['Bash|Edit', ['Bash', 'Edit'], ['bash', 'BashX', 'Bash|Edit']],
    ['Ba', [], ['Bash']],
    ['mcp__srv', [], ['mcp__srv__echo']],
    ['mcp__srv__.*', ['mcp__srv__echo'], ['mcp__other__echo']],
    ['B.sh', ['Bash', 'xBashx'], ['bash']],
    ['^Bash$', ['Bash'], ['xBash']],
    ['(?i)^bash$', ['BASH'], ['b']],
    [String.raw`\ABash\z`, ['Bash'], ['Bashx']],
    [String.raw`a\-b\_c\@`, ['a-b_c@'], ['ab']],
    [String.raw`[\-\]x]y`, ['-y', ']y', 'xy'], ['y']],
    ['(?P<n>Ba)sh', ['Bash'], ['sh']],
    [String.raw`mcp__\w+__(read|get)`, ['mcp__a__get'], ['mcp__a__set']],
])('covers with the matcher %s what Codex CLI does', (matcher, yes, no) => {
    const covers = codexMatcher(matcher);
    expect(yes.filter((name) => !covers?.(name))).toEqual([]);
    expect(no.filter((name) => covers?.(name))).toEqual([]);
});

it.each([
    ...['(', '[', '(?!Bash)', '(?<=a)b', String.raw`(a)\1`, '[[:alpha:]]'],
    ...['[a&&b]', '[a--b]', '[]a]', '[a[b]]', String.raw`\pL{`, '(?x) a'],
    String.raw`\<Bash\>`,
])('cannot tell what %s covers', (matcher) => {
    expect(codexMatcher(matcher)).toBeUndefined();
});

it('fills in the input of an mcp_tool hook, with the types that it has', () => {
    const input = {
        cwd: '/p',
        gone: null,
        tool_input: { count: 3, list: ['a'], $: '$&' },
    };
    const fill = (value: unknown) => fillCodexPaths(value, input);
    expect(
        fill({
            a: '${tool_input.count}',
            b: ['${tool_input}', true, 2],
            c: 'in ${cwd}: ${tool_input.list} ${tool_input.$} ${gone}',
            d: '$cwd ${} {cwd}',
        }),
    ).toEqual({
        a: 3,
        b: [input.tool_input, true, 2],
        c: 'in /p: ["a"] $& null',
        d: '$cwd ${} {cwd}',
    });
    for (const path of [
        'nothing',
        'tool_input.list.0',
        'cwd.length',
        'toString',
    ])
        expect(() => fill(`\${${path}}`)).toThrow(
            `hook input placeholder \`\${${path}}\` was not found`,
        );
});
