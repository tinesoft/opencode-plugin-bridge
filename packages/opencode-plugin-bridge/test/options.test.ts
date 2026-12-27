import { expect, it } from 'vitest';
import { readOptions } from '../src/options.ts';

it('accepts secrets by plugin key, and rejects any other shape', () => {
    const userConfig = { 'p@m': { token: 'x', port: 1, on: true } };
    expect(readOptions({ userConfig }).userConfig).toEqual(userConfig);
    for (const value of [[], { 'p@m': 'x' }, { 'p@m': { token: ['x'] } }])
        expect(() => readOptions({ userConfig: value })).toThrow(
            /option "userConfig"/,
        );
    expect(() => readOptions({ mcp: 'false' })).toThrow(/option "mcp"/);
});

it('has a switch for each harness', () => {
    expect(readOptions({})).toMatchObject({
        claude: true,
        copilot: true,
        codex: true,
    });
    expect(readOptions({ codex: false }).codex).toBe(false);
    expect(() => readOptions({ codex: 'no' })).toThrow(/option "codex"/);
});
