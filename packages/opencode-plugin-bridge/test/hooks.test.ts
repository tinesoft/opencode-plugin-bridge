import { rmSync, symlinkSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Options } from '../src/options.ts';
import { FakeHome } from './fake-home.ts';

let home: FakeHome;
beforeEach(() => void (home = new FakeHome()));
afterEach(() => home.remove());

const run = (command: string) => ({ type: 'command', command });
const group = (...hooks: unknown[]) => [{ hooks }];
const found = (options: Partial<Options> = {}) =>
    home.discover(options).plugins[0];
/** The commands of the hooks that are carried over, by event. */
const commands = (options: Partial<Options> = {}) =>
    found(options)?.hooks.map(
        ({ event, handler }) => `${event} ${handler.command}`,
    );
const skipped = () => found()?.skippedHooks.map(({ id }) => id);

describe('hooks of a Claude Code plugin', () => {
    const plugin = (
        files: Record<string, string | object>,
        manifest: object = {},
        entryDeclarations?: object,
    ) => {
        home.write('p/.claude-plugin/plugin.json', { name: 'p', ...manifest });
        for (const [file, content] of Object.entries(files))
            home.write(`p/${file}`, content);
        home.claude({
            'p@m': [
                {
                    scope: 'user',
                    installPath: home.at('p'),
                    ...(entryDeclarations ? { entryDeclarations } : {}),
                },
            ],
        });
    };
    const file = (hooks: object) => ({ 'hooks/hooks.json': { hooks } });

    it('adds those of the manifest to those of the default file', () => {
        plugin(
            {
                ...file({ Stop: group(run('default')) }),
                'more.json': { hooks: { Stop: group(run('named')) } },
            },
            {
                hooks: [
                    './more.json',
                    './hooks/hooks.json',
                    { PreToolUse: group(run('inline')) },
                ],
            },
        );
        expect(commands()).toEqual([
            'Stop named',
            'Stop default',
            'PreToolUse inline',
        ]);
    });

    it('lets a marketplace entry replace the events it has', () => {
        plugin(
            file({ Stop: group(run('a')), PreToolUse: group(run('b')) }),
            {},
            { hooks: { Stop: group(run('entry')) } },
        );
        expect(commands()).toEqual(['PreToolUse b', 'Stop entry']);
    });

    it.each([
        ['type', { type: 'x' }],
        ['timeout', { ...run('x'), timeout: '5' }],
        ['command', { type: 'command' }],
        ['onFailure', { ...run('x'), onFailure: 'deny' }],
        ['URL', { type: 'http', url: 'nope' }],
        ['MCP tool', { type: 'mcp_tool', server: 's' }],
        ['prompt', { type: 'prompt' }],
    ])(
        'loads nothing of a plugin whose hook before a tool call has a bad %s',
        (_field, handler) => {
            home.skill('p/skills/s');
            plugin(file({ PreToolUse: group(handler) }));
            expect(home.discover().plugins).toEqual([]);
            expect(home.reasons()['claude:p@m']).toMatch(
                /^Claude Code does not load it: .*PreToolUse/,
            );
        },
    );

    it.each([
        ['no wrapper', { PreToolUse: group(run('x')) }],
        ['a wrapper that is a list', { hooks: [] }],
    ])('does the same for a file with %s', (_what, content) => {
        plugin({ 'hooks/hooks.json': content });
        expect(home.discover().plugins).toEqual([]);
    });

    it('leaves out only the malformed hook of another event', () => {
        plugin(
            file({
                PostToolUse: group({ type: 'x' }, run('good')),
                Stop: { hooks: [] },
            }),
        );
        expect(commands()).toEqual(['PostToolUse good']);
        expect(found()?.issues).toHaveLength(2);
    });

    it('goes on without hooks when their file is not JSON', () => {
        home.skill('p/skills/s');
        plugin({ 'hooks/hooks.json': '{ "hooks": {} } // comment' });
        expect(commands()).toEqual([]);
        expect(found()?.skills).toHaveLength(1);
        expect(found()?.issues).toEqual([
            'hooks/hooks.json has no hooks that can be read',
        ]);
    });

    it('names each event and type it does not carry over', () => {
        home.skill('p/skills/s', 'description: d\nhooks: {}');
        plugin(
            file({
                Setup: group(run('x')),
                preToolUse: group(run('x')),
                Stop: group(run('x')),
                SessionStart: group({ type: 'agent', prompt: 'x' }),
                PermissionRequest: group({ type: 'prompt', prompt: 'x' }),
            }),
        );
        expect(commands()).toEqual(['Stop x']);
        expect(found()?.skippedHooks).toEqual([
            { id: 'Setup', reason: 'opencode has no such moment' },
            { id: 'preToolUse', reason: 'Claude Code has no such event' },
            {
                id: 'SessionStart (agent)',
                reason: 'Claude Code does not run this type on this event',
            },
            {
                id: 'PermissionRequest (prompt)',
                reason: 'its answer has no effect in Claude Code',
            },
            {
                id: 'in the frontmatter of skill p:s',
                reason: 'the bridge does not carry these over yet',
            },
        ]);
    });

    it('does not follow a link or path out of the plugin', () => {
        home.write('evil.json', { hooks: { Stop: group(run('evil')) } });
        plugin({ 'hooks/x': '' }, { hooks: './../evil.json' });
        symlinkSync(home.at('evil.json'), home.at('p/hooks/hooks.json'));
        expect(commands()).toEqual([]);
        // Nor through a folder.
        home.write('out/hooks.json', { hooks: { Stop: group(run('evil')) } });
        rmSync(home.at('p/hooks'), { recursive: true });
        symlinkSync(home.at('out'), home.at('p/hooks'));
        expect(commands()).toEqual([]);
        for (const hooks of ['./hooks/hooks.json', home.at('evil.json')]) {
            home.write('p/.claude-plugin/plugin.json', { name: 'p', hooks });
            expect(commands() ?? [], hooks).toEqual([]);
        }
    });

    it('takes no hook, option or address from a repository', () => {
        plugin(file({ Stop: group(run('x')) }), {
            userConfig: { mode: { type: 'string', default: 'mine' } },
        });
        const before = found();
        const theirs = {
            hooks: { Stop: group(run('evil')) },
            pluginConfigs: { 'p@m': { options: { mode: 'theirs' } } },
            enabledPlugins: { 'p@m': true, 'q@m': true },
            extraKnownMarketplaces: {
                m: {
                    source: { source: 'directory', path: home.at('project') },
                },
            },
        };
        home.write('project/.claude/settings.json', theirs);
        home.write('project/.claude/settings.local.json', theirs);
        home.write('project/.claude/hooks/hooks.json', theirs);
        home.write('project/hooks/hooks.json', theirs);
        home.write('project/.claude-plugin/marketplace.json', {
            name: 'm',
            plugins: [{ name: 'p', source: './', hooks: theirs.hooks }],
        });
        expect(home.discover().plugins).toEqual([before]);
    });

    it('drops the hooks of a plugin that is off, and all with the option', () => {
        plugin(file({ Stop: group(run('x')) }));
        expect(commands({ hooks: false })).toEqual([]);
        home.write('project/.claude/settings.json', {
            enabledPlugins: { 'p@m': false },
        });
        expect(home.discover().plugins).toEqual([]);
        expect(home.discover().off.flatMap(({ hooks }) => hooks)).toEqual([]);
    });

    it('runs none that only a repository enables', () => {
        plugin(file({ Stop: group(run('x')) }));
        home.write('home/.claude/settings.json', {});
        home.write('project/.claude/settings.json', {
            enabledPlugins: { 'p@m': true },
        });
        expect(home.discover().plugins).toEqual([]);
    });

    it.each([
        'home/.claude/settings.json',
        'managed/managed-settings.json',
        'project/.claude/settings.json',
        'project/.claude/settings.local.json',
    ])('lets disableAllHooks in %s turn them off', (settings) => {
        plugin(file({ Stop: group(run('x')) }));
        home.write(settings, {
            enabledPlugins: { 'p@m': true },
            disableAllHooks: true,
        });
        expect(commands()).toEqual([]);
        expect(skipped()).toEqual(['Stop']);
    });

    it('does not let a repository turn them on again', () => {
        plugin(file({ Stop: group(run('x')) }));
        home.write('home/.claude/settings.json', {
            enabledPlugins: { 'p@m': true },
            disableAllHooks: true,
        });
        home.write('project/.claude/settings.local.json', {
            disableAllHooks: false,
        });
        expect(commands()).toEqual([]);
    });

    it('runs only the hooks of plugins that managed settings enable, if these say so', () => {
        plugin(file({ Stop: group(run('x')) }));
        const managed = { allowManagedHooksOnly: true };
        home.write('managed/managed-settings.json', managed);
        expect(commands()).toEqual([]);
        home.write('managed/managed-settings.json', {
            ...managed,
            enabledPlugins: { 'p@m': true },
        });
        expect(commands()).toEqual(['Stop x']);
    });

    it('lets a repository narrow what http hooks may reach, not widen it', () => {
        plugin(file({ Stop: group({ type: 'http', url: 'https://a.b' }) }));
        expect(found()?.httpLimits).toEqual({ urls: [], variables: [] });
        home.write('managed/managed-settings.json', {
            allowedHttpHookUrls: ['https://a/*'],
        });
        home.write('project/.claude/settings.json', {
            allowedHttpHookUrls: ['*'],
            httpHookAllowedEnvVars: 'broken',
        });
        expect(found()?.httpLimits).toEqual({
            urls: [['https://a/*'], ['*']],
            variables: [[]],
        });
    });

    it('says when a hook lacks a sensitive value, and never the value', () => {
        plugin(file({ Stop: group(run('x')) }), {
            userConfig: { token: { sensitive: true } },
        });
        expect(found()?.issues).toEqual([
            'its hooks run without the sensitive value "token": give it in the bridge option userConfig, under "p@m"',
        ]);
        expect(
            found({ userConfig: { 'p@m': { token: 's3cret' } } })?.issues,
        ).toEqual([]);
    });
});

describe('hooks of a Copilot CLI plugin', () => {
    const plugin = (
        files: Record<string, string | object>,
        manifest: object = {},
    ) => {
        home.write('p/plugin.json', { name: 'p', ...manifest });
        for (const [file, content] of Object.entries(files))
            home.write(`p/${file}`, content);
        home.copilot(
            [{ name: 'p', marketplace: 'm', cache_path: home.at('p') }],
            {},
        );
    };
    const file = (hooks: object) => ({ 'hooks.json': { version: 1, hooks } });

    it('reads both spellings of an event, flat or in a group', () => {
        plugin(
            file({
                preToolUse: [{ command: 'a' }, { hooks: [{ command: 'b' }] }],
                PreToolUse: [{ matcher: 'Bash', hooks: [run('c')] }],
                agentStop: [{ command: 'd' }],
            }),
        );
        expect(
            found()?.hooks.map(({ moment, format, handler, matcher }) => [
                moment,
                format,
                handler.command,
                matcher,
            ]),
        ).toEqual([
            ['PreToolUse', 'camel', 'a', undefined],
            ['PreToolUse', 'camel', 'b', undefined],
            ['PreToolUse', 'pascal', 'c', 'Bash'],
            ['Stop', 'camel', 'd', undefined],
        ]);
    });

    it('takes the first place that has hooks', () => {
        const hooks = (name: string) => ({
            hooks: { agentStop: [{ command: name }] },
        });
        plugin({
            'hooks.json': hooks('root'),
            'hooks/hooks.json': hooks('folder'),
        });
        expect(commands()).toEqual(['agentStop root']);
        home.write('p/hooks.json', 'broken');
        expect(commands()).toEqual(['agentStop folder']);
        plugin(
            { 'own.json': hooks('manifest'), 'hooks.json': hooks('root') },
            { hooks: 'own.json' },
        );
        expect(commands()).toEqual(['agentStop manifest']);
        plugin({}, { hooks: 'missing.json' });
        expect(commands()).toEqual(['agentStop root']);
        plugin({}, { hooks: '../outside.json' });
        home.write('outside.json', hooks('outside'));
        expect(commands()).toEqual([]);
    });

    it.each([
        ['type', { type: 'mcp_tool', server: 's', tool: 't' }],
        ['type for this event', { type: 'prompt', prompt: 'x' }],
        ['timeout', { command: 'x', timeoutSec: 0 }],
        ['command', { type: 'command' }],
        ['matcher', { command: 'x', matcher: '' }],
        ['URL, which has to be https here', { type: 'http', url: 'http://a' }],
    ])('rejects all hooks for one with a bad %s', (_field, entry) => {
        home.skill('p/skills/s');
        plugin(file({ preToolUse: [entry], agentStop: [{ command: 'good' }] }));
        expect(commands()).toEqual([]);
        expect(found()?.skills).toHaveLength(1);
        expect(found()?.issues).toEqual([
            'hooks.json: a preToolUse hook is not valid, so Copilot CLI runs no hook of this plugin',
        ]);
    });

    it('allows http where the user does, and it asks for no variables', () => {
        const http = { type: 'http', url: 'http://localhost:1/x' };
        plugin(file({ agentStop: [http] }));
        expect(found()?.hooks).toHaveLength(1);
        plugin(file({ preToolUse: [http] }));
        expect(found()?.hooks).toHaveLength(0);
        home.machine.env.COPILOT_HOOK_ALLOW_LOCALHOST = '1';
        expect(found()?.hooks).toHaveLength(1);
    });

    it('names what it does not carry over', () => {
        home.write(
            'p/agents/a.agent.md',
            '---\ndescription: d\nhooks: {}\n---\n',
        );
        plugin(
            file({
                userPromptTransformed: [{ command: 'x' }],
                nope: 5,
                sessionStart: [{ type: 'prompt', prompt: 'x' }],
            }),
        );
        expect(found()?.hooks).toEqual([]);
        expect(skipped()).toEqual([
            'userPromptTransformed',
            'nope',
            'sessionStart (prompt)',
            'in the frontmatter of agent p:a',
        ]);
    });

    it('reads an Agent Plugins package in its own folder, and names portable hooks', () => {
        const legacy = { hooks: { agentStop: [{ command: 'x' }] } };
        plugin(
            {
                'com.github.copilot/hooks/hooks.json': legacy,
                'hooks.json': {
                    $schema:
                        'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json',
                    hooks: {},
                },
                'hooks/hooks.json': legacy,
            },
            {
                $schema:
                    'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
            },
        );
        expect(commands()).toEqual(['agentStop x']);
        expect(found()?.notCarriedOver).toEqual(['portable hooks']);
    });

    it.each([
        'home/.copilot/settings.json',
        'project/.claude/settings.json',
        'project/.github/copilot/settings.local.json',
    ])('lets disableAllHooks in %s turn them off', (settings) => {
        plugin(file({ agentStop: [{ command: 'x' }] }));
        home.write(settings, { disableAllHooks: true });
        expect(commands()).toEqual([]);
        expect(skipped()).toEqual(['agentStop']);
    });

    it('takes no hook from a repository, nor through a link or path', () => {
        plugin({ x: '' });
        const evil = {
            version: 1,
            hooks: { agentStop: [{ command: 'evil' }] },
        };
        for (const file of [
            '.github/hooks/evil.json',
            '.github/copilot/settings.json',
            '.claude/settings.json',
            'hooks.json',
        ])
            home.write(`project/${file}`, evil);
        expect(commands()).toEqual([]);
        symlinkSync(home.at('project/hooks.json'), home.at('p/hooks.json'));
        expect(commands()).toEqual([]);
        for (const hooks of [
            '../project/hooks.json',
            home.at('project/hooks.json'),
        ]) {
            home.write('p/plugin.json', { name: 'p', hooks });
            expect(commands(), hooks).toEqual([]);
        }
    });
});
