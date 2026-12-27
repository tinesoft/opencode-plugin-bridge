import { expect, it } from 'vitest';
import { fillPrompt, readVerdict } from '../src/hooks/judge.ts';

it.each([
    ['Check $ARGUMENTS now', 'Check {"a":"$1"} now'],
    ['Check', 'Check\n\nARGUMENTS: {"a":"$1"}'],
    ['Costs \\$1.00', 'Costs $1.00\n\nARGUMENTS: {"a":"$1"}'],
    ['${tool_input} $HOME', '${tool_input} $HOME\n\nARGUMENTS: {"a":"$1"}'],
])('fills in %j', (prompt, expected) => {
    expect(fillPrompt(prompt, { a: '$1' })).toBe(expected);
});

it.each<[string, unknown, unknown]>([
    ['alone', '{"ok": true}', { ok: true }],
    [
        'fenced',
        '```json\n{"ok": false, "reason": "x"}\n```',
        { ok: false, reason: 'x' },
    ],
    [
        'as data',
        { ok: false, impossible: true },
        { ok: false, impossible: true },
    ],
    ['with text around it', 'It says {"ok": true}', undefined],
    ['of the wrong type', '{"ok": "true"}', undefined],
    ['that is a list', '[true]', undefined],
    ['that is missing', undefined, undefined],
])('reads a verdict %s', (_, said, expected) => {
    expect(readVerdict(said)).toEqual(expected);
});
