import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CodexRig } from './codex-rig.ts';
import { HookRig } from './hooks-rig.ts';
import { PACKAGE, type Step } from './rig.ts';

// opencode stops the bridge and starts another when the options of the bridge change, also in the middle of a turn. A
// call that waits for a guard goes on in the meantime, so the bridge has to refuse it (docs/adr/0007).

const CONFIG = 'home/.config/opencode/opencode.json';
const HARNESSES = ['claude', 'copilot', 'codex'] as const;

describe.each(HARNESSES)('a guard of %s', (harness) => {
    const rig = harness === 'codex' ? new CodexRig() : new HookRig(harness);
    const at = (name: string) => path.join(rig.root, name);
    const shell = (name: string): Step => [
        { tool: 'shell', input: { command: `echo x > ${at(name)}; echo RAN` } },
    ];
    /** The first time it takes long, and the next time it says no. */
    const guard = `[ -e ${at('asked')} ] || { echo x > ${at('asked')}; sleep 30; }; ${
        harness === 'copilot'
            ? `echo '{"permissionDecision":"deny","permissionDecisionReason":"WHY"}'`
            : 'echo WHY >&2; exit 2'
    }`;
    const slow = `echo x > ${at('asked')}; sleep 1.5; echo '{}'`;
    const second = `echo x > ${at('second')}; ${guard}`;
    const hooks = (...commands: string[]) =>
        harness === 'copilot'
            ? {
                  preToolUse: commands.map((bash) => ({
                      type: 'command',
                      bash,
                      timeoutSec: 60,
                  })),
              }
            : {
                  PreToolUse: [
                      {
                          hooks: commands.map((command) => ({
                              type: 'command',
                              command,
                          })),
                      },
                  ],
              };
    const configure = (...plugins: unknown[]) => {
        const config = JSON.parse(readFileSync(at(CONFIG), 'utf8'));
        rig.write(CONFIG, { ...config, plugins });
    };
    const withOptions = (options: object) => ({ package: PACKAGE, options });
    const until = async (isDone: () => boolean | Promise<boolean>) => {
        while (!(await isDone()))
            await new Promise((resolve) => setTimeout(resolve, 20));
    };
    /** Starts opencode, and makes a change while the guard is asked about the first of two calls. */
    const changing = async (
        change: () => void,
        prepare?: () => Promise<unknown>,
    ) => {
        rmSync(at('asked'), { force: true });
        rmSync(at('one'), { force: true });
        await rig.startOpencode();
        await prepare?.();
        const id = await rig.newSession();
        const end = rig.goOn(id, shell('one'), shell('two'));
        await until(() => existsSync(at('asked')));
        change();
        const { results } = await end;
        rig.stopOpencode();
        return { results, ran: existsSync(at('one')) };
    };
    const during = (...plugins: unknown[]) =>
        changing(() => configure(...plugins));

    beforeAll(async () => {
        if (harness === 'codex') {
            await rig.install({});
            rig.setHooks(hooks(guard));
            await (rig as CodexRig).approve();
        } else await rig.install(hooks(guard));
    });
    afterAll(() => rig.stop());

    it('refuses the call when other options change, and guards the next one', async () => {
        const { results, ran } = await during(withOptions({ skills: false }));
        expect(results).toEqual([
            expect.stringContaining(
                `The bridge stopped before the ${harness === 'copilot' ? 'preToolUse' : 'PreToolUse'} hook of demo@market had answered`,
            ),
            expect.stringContaining('WHY'),
        ]);
        expect(ran).toBe(false);
    });

    it('refuses the call when the bridge is taken out', async () => {
        const { results, ran } = await during();
        expect(results[0]).toContain('The bridge stopped before');
        expect(ran).toBe(false);
    });

    it.each([
        ['hooks', { hooks: false }],
        ['the plugin', { disable: ['demo'] }],
        ['the harness', { [harness]: false }],
    ])('lets it through when the user turns off %s', async (_, options) => {
        const { results, ran } = await during(withOptions(options));
        expect(results).toEqual(['RAN\n', 'RAN\n']);
        expect(ran).toBe(true);
    });

    /** A plugin of opencode that takes its time to start, once the guard is asked. */
    const slowPlugin = (seconds: number) => {
        const folder = `slow-${seconds}`;
        rig.write(`${folder}/package.json`, {
            name: folder,
            version: '1.0.0',
            type: 'module',
            exports: { '.': './index.js' },
        });
        rig.write(
            `${folder}/index.js`,
            `export default {
    id: '${folder}',
    setup: () => new Promise((resolve) => setTimeout(resolve, ${seconds * 1000})),
};`,
        );
        return at(folder);
    };

    it('asks a next bridge that starts slowly', async () => {
        const plugins = [slowPlugin(1), withOptions({ hooks: false })];
        const { results, ran } = await during(...plugins);
        expect(results).toEqual(['RAN\n', 'RAN\n']);
        expect(ran).toBe(true);
    });

    it('refuses the call when the next bridge starts too late', async () => {
        const plugins = [slowPlugin(5), withOptions({ hooks: false })];
        const { results, ran } = await during(...plugins);
        expect(results[0]).toContain('The bridge stopped before');
        expect(ran).toBe(false);
    });

    it('refuses the call when the next bridge does not start for its options', async () => {
        const { results, ran } = await during(
            withOptions({ hooks: false, nope: true }),
        );
        expect(results[0]).toContain('The bridge stopped before');
        expect(ran).toBe(false);
        expect(/unknown option \\*"nope/.test(rig.log)).toBe(true);
    });

    it('does not ask the bridge of another folder', async () => {
        const inOther = (options: object) =>
            rig.write('other/opencode.json', {
                plugins: [withOptions({ hooks: false, ...options })],
            });
        inOther({});
        const { results, ran } = await changing(
            () => {
                // Only the other project has a next one, which has no hooks.
                inOther({ skills: false });
                configure();
            },
            async () => {
                // A turn there starts its bridge.
                const { id } = await rig.api<{ id: string }>(
                    'POST',
                    '/api/session',
                    { location: { directory: at('other') } },
                );
                await rig.goOn(id);
            },
        );
        expect(results[0]).toContain('The bridge stopped before');
        expect(ran).toBe(false);
    });

    it('does not keep opencode from ending', async () => {
        rmSync(at('asked'), { force: true });
        rmSync(at('one'), { force: true });
        await rig.startOpencode();
        const id = await rig.newSession();
        void rig.goOn(id, shell('one')).catch(() => undefined);
        await until(() => existsSync(at('asked')));
        rig.stopOpencode();
        await until(() =>
            rig.api('GET', '/api/session').then(
                () => false,
                (error: Error) => error.message === 'fetch failed',
            ),
        );
        expect(existsSync(at('one'))).toBe(false);
    });

    if (harness === 'copilot')
        it('refuses the call when a hook has yet to start', async () => {
            rig.setHooks(hooks(slow, second));
            const { results, ran } = await during(withOptions({ mcp: false }));
            expect(results[0]).toContain('The bridge stopped before');
            expect(ran).toBe(false);
        });
});
