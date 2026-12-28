import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { withoutDots } from '../src/codex-text.ts';
import { codexAnswer } from '../src/hooks/codex-answers.ts';
import type { Reply } from '../src/hooks/answers.ts';
import type { HookDef } from '../src/types.ts';
import { GOOD_TIME } from './good-time.ts';

type Case = [string, string, string, string, string, string[]];
const cases = readFileSync(
    new URL('codex-answers.txt', import.meta.url),
    'utf8',
)
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => JSON.parse(line) as Case);

function replyOf(what: string): Reply {
    const [, how, rest = ''] = /^(\w+):([^]*)$/.exec(what) ?? [];
    const ending = { code: 0, stdout: '', stderr: '' };
    if (how === 'out') return { ...ending, stdout: rest };
    if (how === 'kill')
        return { ...ending, code: null, error: 'killed by SIGKILL' };
    if (how === 'sleep')
        return { ...ending, code: null, error: 'timed out', timedOut: true };
    const [code, stderr = '', stdout = ''] = rest.split('|');
    return { code: Number(code), stderr, stdout };
}

const hook = (moment: string, handler: object) =>
    ({ moment, type: 'command', handler }) as unknown as HookDef;

it('reads each answer as Codex CLI does', () => {
    expect(cases).toHaveLength(320);
    for (const [event, name, onFailure, what, status, texts] of cases) {
        const said = (kind: string) =>
            texts
                .find((text) => text.startsWith(`${kind}:`))
                ?.slice(kind.length + 1);
        const answer = codexAnswer(
            hook(event, { onFailure, timeout: 3 }),
            replyOf(what),
        );
        const isKilled = what.startsWith('kill');
        const label = [event, name, onFailure].join();
        expect({ label, ...answer }).toEqual({
            label,
            ...(said('error') === undefined
                ? {}
                : { failure: isKilled ? 'killed by SIGKILL' : said('error') }),
            ...(status === 'blocked' ? { block: said('feedback') } : {}),
            // The output of a tool is replaced then, as by a refusal.
            ...(status === 'stopped'
                ? event === 'PostToolUse'
                    ? {
                          block: name.endsWith('+reason') ? 'RR' : said('stop'),
                      }
                    : { end: said('stop') }
                : {}),
            ...(said('context') === undefined
                ? {}
                : { context: said('context') }),
            ...(name.startsWith('allow+') && event === 'PreToolUse'
                ? { input: { command: 'echo REWRITTEN' } }
                : {}),
            ...(name === 'updatedInput bad shape' ? { input: { foo: 1 } } : {}),
        });
    }
});

it('takes no decision from a hook that goes on by itself', () => {
    const read = (moment: string, reply: Reply) =>
        codexAnswer(hook(moment, { async: true }), reply);
    const answer = {
        decision: 'block',
        reason: 'r',
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            additionalContext: 'c',
        },
    };
    const said = { code: 0, stdout: JSON.stringify(answer) };
    expect(read('PreToolUse', said)).toEqual({ context: 'c' });
    expect(read('Stop', { code: 2, stderr: 'no' })).toEqual({
        failure: 'hook exited with code 2',
    });
    expect(read('Stop', { code: 0, stdout: 'text' })).toEqual({});
});

it('takes the text of an MCP server for what a command prints', () => {
    const tool = hook('PreToolUse', {});
    const stdout = '{"decision":"block","reason":"r"}';
    expect(codexAnswer(tool, { stdout })).toEqual({ block: 'r' });
    expect(codexAnswer(tool, { error: 'gone' })).toEqual({ failure: 'gone' });
});

it('leaves a context as long as its hook wants it', () => {
    const read = (additionalContextLimit?: number) =>
        codexAnswer(hook('SessionStart', { additionalContextLimit }), {
            code: 0,
            stdout: 'x'.repeat(20_000),
        }).context?.length;
    expect(read()).toBeLessThan(10_100);
    expect(read(100)).toBeLessThan(500);
    expect(read(0)).toBe(20_000);
});

it('reads a long run of spaces or dots in good time', () => {
    const run = (sign: string) => `a${sign.repeat(200_000)}b`;
    const PLAIN = { code: 0, stderr: '' };
    const start = performance.now();
    for (const text of [run(' '), run('\u2003'), run('\n')]) {
        const said = { ...PLAIN, stdout: `  ${text}\n` };
        const limit = { additionalContextLimit: 0 };
        expect(codexAnswer(hook('SessionStart', limit), said)).toEqual({
            context: text,
        });
        const refusal = { code: 2, stdout: '', stderr: `\n${text} ` };
        expect(codexAnswer(hook('PreToolUse', {}), refusal)).toEqual({
            block: text,
        });
    }
    expect(withoutDots(`${run('.')}...`)).toBe(run('.'));
    // Where the time grows with the square of the length, each of these alone takes 10 seconds or more.
    expect(performance.now() - start).toBeLessThan(GOOD_TIME);
});
