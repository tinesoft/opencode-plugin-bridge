import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeHome } from './fake-home.ts';

// A fault in the bridge itself, where nobody expected one.
const fault = vi.hoisted(() => ({ plugin: '', reader: false }));
vi.mock('../src/codex-plugin.ts', async (load) => {
    const real = await load<typeof import('../src/codex-plugin.ts')>();
    return {
        ...real,
        loadCodexPlugin: (...args: Parameters<typeof real.loadCodexPlugin>) => {
            if (args[1] === fault.plugin) throw new Error('SECRET-123');
            return real.loadCodexPlugin(...args);
        },
    };
});
vi.mock('../src/codex-policy.ts', async (load) => {
    const real = await load<typeof import('../src/codex-policy.ts')>();
    return {
        ...real,
        marketplacePolicy: (
            ...args: Parameters<typeof real.marketplacePolicy>
        ) => {
            if (fault.reader) throw new Error('SECRET-123');
            return real.marketplacePolicy(...args);
        },
    };
});

let home: FakeHome;
beforeEach(() => {
    home = new FakeHome();
    for (const name of ['bad', 'good', 'off']) home.codexPlugin(name);
    home.skill('c/skills/s')
        .claude({ 'claude@m': [{ scope: 'user', installPath: home.at('c') }] })
        .codex(
            '[plugins."bad@m"]\n[plugins."good@m"]\n[plugins."off@m"]\nenabled = false\n',
        );
});
afterEach(() => {
    Object.assign(fault, { plugin: '', reader: false });
    home.remove();
});

it('loses only the plugin that a fault is in', () => {
    fault.plugin = 'bad';
    expect(home.ids()).toEqual(['claude:s', 'good:s']);
    expect(home.reasons()).toEqual({
        'codex:bad@m':
            'the bridge failed to read it, which is a fault in the bridge',
        'codex:off@m': 'disabled in Codex CLI',
    });
});

it('loses only Codex CLI when the fault is in its reader, and goes on watching', () => {
    const { watched } = home.discover();
    fault.reader = true;
    const result = home.discover();
    expect(home.ids()).toEqual(['claude:s']);
    expect(home.reasons()).toEqual({
        [`codex:${home.at('home/.codex')}`]:
            'the bridge failed to read it, which is a fault in the bridge',
    });
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(result.watched).toContain(home.at('home/.codex/config.toml'));
    expect(watched).toContain(home.at('home/.codex/config.toml'));
});
