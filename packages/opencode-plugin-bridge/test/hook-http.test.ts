import { expect, it } from 'vitest';
import { isListed, mayReach } from '../src/hooks/http.ts';
import { fillPaths } from '../src/hooks/mcp-tool.ts';
import { GOOD_TIME } from './good-time.ts';

const LOCAL = { COPILOT_HOOK_ALLOW_LOCALHOST: '1' };

it.each<[string, boolean, boolean, boolean]>([
    // address, Claude Code, Copilot CLI, Copilot CLI with local addresses allowed
    ['127.0.0.1', true, false, true],
    ['::1', true, false, true],
    ['::ffff:127.0.0.1', true, false, true],
    ['93.184.216.34', true, true, true],
    ['2606:2800:220:1::1', true, true, true],
    ['10.1.2.3', true, false, false],
    ['172.31.0.1', true, false, false],
    ['192.168.1.1', true, false, false],
    ['fd12::1', true, false, false],
    ['169.254.169.254', false, false, false],
    ['::ffff:169.254.169.254', false, false, false],
    ['64:ff9b::a9fe:a9fe', false, false, false],
    ['fe80::1', false, false, false],
    ['fd00:ec2::254', false, false, false],
    ['100.100.100.200', false, false, false],
    ['0.0.0.0', false, false, false],
    ['::', false, false, false],
    ['255.255.255.255', false, false, false],
])('may a hook reach %s', (address, claude, copilot, local) => {
    expect([
        mayReach(address, 'claude', {}),
        mayReach(address, 'camel', {}),
        mayReach(address, 'pascal', LOCAL),
    ]).toEqual([claude, copilot, local]);
});

it.each<[string, string[][], boolean]>([
    ['https://a.example/x', [], true],
    ['https://a.example/x', [[]], false],
    ['https://a.example/x', [['https://a.example/*']], true],
    ['https://A.example./x', [['https://a.EXAMPLE/*']], true],
    ['https://a.example', [['https://a.example']], true],
    ['https://a.example/x?y=1', [['https://a.example/x']], false],
    ['https://axexample/x', [['https://a.example/*']], false],
    ['https://a.example/x', [['http://a.example/*']], false],
    ['http://localhost:81/x', [['http://localhost:*']], true],
    ['https://a.example@b.example/x', [['https://a.example*']], false],
    // Every list counts.
    ['https://a.example/x', [['*'], ['https://b.example/*']], false],
    ['https://a.example/x', [['*'], ['https://a.example/*']], true],
])('is %s in the lists %j: %s', (url, lists, expected) => {
    expect(isListed(new URL(url), lists)).toBe(expected);
});

it('fills in the input of an mcp_tool hook, only from what the hook gets', () => {
    const input = { cwd: '/p', tool_input: { command: 'x ${cwd}', list: [1] } };
    expect(
        fillPaths(
            {
                a: '${tool_input.command}|${cwd}|${nope}|$cwd|${toString}',
                b: ['${tool_input.list}', '${tool_input.list.0}', 2],
            },
            input,
        ),
    ).toEqual({ a: 'x ${cwd}|/p||$cwd|', b: ['[1]', '1', 2] });
});

it('goes through a long text with open braces in good time', () => {
    const text = '${'.repeat(200_000);
    const start = performance.now();
    expect(fillPaths(`\${a}${text}`, { a: 1 })).toBe(`1${text}`);
    expect(performance.now() - start).toBeLessThan(GOOD_TIME);
    // The braces around a path end at the first closing one, as before.
    expect(fillPaths('${x${a}}${', { a: 1 })).toBe('}${');
});
