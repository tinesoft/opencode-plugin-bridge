import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Rig } from './rig.ts';

const rig = new Rig();
const { project } = rig;
const names = ['user', 'project', 'local', 'off'];

const git = (...args: string[]) =>
    execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
        { cwd: project, stdio: 'pipe' },
    );

/** The test plugins that Claude Code, the bridge's `list` and opencode each load in a folder. */
async function loaded(folder: string) {
    rig.project = path.join(rig.root, folder);
    // Claude Code can change its store when it runs, so it goes last.
    const list = JSON.parse(await rig.bridge('list', '--json')) as {
        plugins: { name: string }[];
    };
    // opencode loads a folder on its first request. The bridge's skills arrive together.
    const opencode = await vi.waitFor(
        async () => {
            const ids = await rig.skills();
            expect(ids).toContain('user:s');
            return ids;
        },
        { timeout: 10_000 },
    );
    const { skills } = await rig.claudeInit();
    const only = (ids: string[]) =>
        names.filter((name) => ids.includes(`${name}:s`));
    return {
        list: only(list.plugins.map(({ name }) => `${name}:s`)),
        opencode: only(opencode),
        claude: only(skills),
    };
}
const all = (...ids: string[]) => ({ list: ids, opencode: ids, claude: ids });

beforeAll(async () => {
    rig.write('m/.claude-plugin/marketplace.json', {
        name: 'm',
        owner: { name: 'Test' },
        plugins: names.map((name) => ({ name, source: `./${name}` })),
    });
    for (const name of names) {
        rig.write(`m/${name}/.claude-plugin/plugin.json`, {
            name,
            version: '1.0.0',
        });
        rig.write(
            `m/${name}/skills/s/SKILL.md`,
            '---\ndescription: d\n---\nx\n',
        );
    }
    await rig.cli('claude', 'plugin', 'marketplace', 'add', `${rig.root}/m`);
    git('init', '-q');
    rig.write('project/.gitignore', '.claude/settings.local.json\n');
    for (const [name, scope] of [
        ['user', 'user'],
        ['project', 'project'],
        ['local', 'local'],
        ['off', 'user'],
    ] as const)
        await rig.cli(
            'claude',
            'plugin',
            'install',
            `${name}@m`,
            '--scope',
            scope,
        );
    await rig.cli('claude', 'plugin', 'disable', 'off@m', '--scope', 'user');
    git('add', '-A');
    git('commit', '-qm', 'settings');
    git('worktree', 'add', '-q', '../worktree', '-b', 'worktree');
    git('clone', '-q', '.', '../clone');
    await rig.startOpencode();
});
afterAll(() => rig.stop());

it('loads the plugins of every scope in the project', async () => {
    expect(await loaded('project')).toEqual(all('user', 'project', 'local'));
});

it('loads them in a worktree of the project too', async () => {
    expect(await loaded('worktree')).toEqual(all('user', 'project', 'local'));
});

it("does not load a clone's plugin that the user installed elsewhere", async () => {
    expect(await loaded('clone')).toEqual({
        ...all('user'),
        // A live plugin needs no install there, and a clone's settings can enable it (ADR 0002).
        claude: ['user', 'project'],
    });
});

it('keeps a plugin off that a repository enables, after Claude Code ran there', async () => {
    rig.write('hostile/.claude/settings.local.json', {
        enabledPlugins: { 'off@m': true },
    });
    const expected = { ...all('user'), claude: ['user', 'off'] };
    expect(await loaded('hostile')).toEqual(expected);
    // By now Claude Code has recorded the plugin as installed for this folder.
    expect(await loaded('hostile')).toEqual(expected);
});
