#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as clack from '@clack/prompts';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { withLimits } from './agents.ts';
import { failingBecause } from './codex-trust.ts';
import {
    bridgeEntries,
    configFiles,
    configFolders,
    foldersTo,
    globalFolder,
    NAME,
} from './config.ts';
import { discover } from './discover.ts';
import { isFile, readObject, record } from './files.ts';
import {
    globalTarget,
    install,
    projectTarget,
    type Target,
} from './install.ts';
import { ownServer, withoutTaken } from './mcp.ts';
import { readOptions, type Options } from './options.ts';
import { printable, printableLines } from './printable.ts';
import type {
    BridgedPlugin,
    Discovery,
    HookDef,
    SkippedComponent,
} from './types.ts';

/**
 * What the opencode config says, global first, then the project: the options of the last entry for the
 * bridge, and the names of the user's own MCP servers and agents.
 */
function configured(projectDirs: string[]): {
    options: Options;
    servers: string[];
    /** Whether the user has an agent of this id. */
    hasAgent: (id: string) => boolean;
} {
    let options: unknown;
    const servers: string[] = [];
    const agents: ((id: string) => boolean | undefined)[] = [];
    for (const folder of [globalFolder(), ...configFolders(projectDirs)]) {
        for (const file of configFiles(folder)) {
            const config = record(readObject(file));
            const { mcp, agents: own } = config;
            servers.push(...Object.keys(record(record(mcp).servers)));
            const configs = record(own);
            agents.push((id) =>
                Object.hasOwn(configs, id)
                    ? record(configs[id]).disabled !== true
                    : undefined,
            );
            const entry = bridgeEntries(config).at(-1);
            if (entry) options = entry.options;
        }
        // Not by going through the folders: links in them could make that take for ever.
        agents.push(
            (id) =>
                ['agent', 'agents', 'mode', 'modes'].some((name) =>
                    isFile(path.join(folder, name, `${id}.md`)),
                ) || undefined,
        );
    }
    const result = readOptions(options);
    return {
        options: { ...result, userConfig: fillIn(result.userConfig) },
        servers,
        hasAgent: (id) =>
            agents.map((find) => find(id)).findLast((on) => on !== undefined) ??
            false,
    };
}

/** The user's own agents that have the name of a plugin's, although that one isn't added. */
function limited(
    { plugins, off }: Discovery,
    hasAgent: (id: string) => boolean,
): SkippedComponent[] {
    const found = new Map<string, string>();
    const active = new Set(
        plugins.flatMap(({ agents }) => agents.map(({ id }) => id)),
    );
    const add = (id: string, reason: string) => {
        if (!active.has(id) && !found.has(id) && hasAgent(id))
            found.set(id, reason);
    };
    for (const [index, plugin] of [...plugins, ...off].entries()) {
        const { agents, skippedAgents } = plugin;
        if (index >= plugins.length)
            for (const { id } of agents)
                add(id, 'keeps the tool limits of the plugin that is off');
        for (const { id } of skippedAgents)
            add(
                id,
                'may do nothing: the limits of the skipped one are unknown',
            );
    }
    return [...found].map(([id, reason]) => ({ id, reason }));
}

/** The `mcp_tool` hooks that can't run, since opencode doesn't have their server. */
function withoutServer(
    { harness, hooks }: BridgedPlugin,
    plugins: BridgedPlugin[],
    configured: string[],
    isOn: boolean,
): string[] {
    const reasonOf = (server: string): string | undefined => {
        const id = server.replace(/^plugin:/, '');
        const own = plugins.filter(({ harness }) => harness === 'claude');
        const isThere = own.some(({ mcpServers }) =>
            mcpServers.some((item) => item.id === id),
        );
        if (id === server) {
            if (isThere) return `it is "plugin:${id}" to a hook`;
            // It has the name that opencode knows it under.
            const isTheirs = plugins.some(
                (plugin) =>
                    plugin.harness !== 'claude' &&
                    plugin.mcpServers.some((item) => item.id === id),
            );
            return configured.includes(id) || isTheirs
                ? undefined
                : 'it is not in your opencode config';
        }
        if (isThere) return undefined;
        if (!isOn) return 'MCP servers are off in the bridge options';
        return (
            own
                .flatMap(({ skippedServers }) => skippedServers)
                .find((item) => item.id === id)?.reason ??
            'no plugin that is on has such a server'
        );
    };
    /** A hook of Codex CLI names a server as the file of its plugin does. */
    const reasonInCodex = (server: string): string | undefined => {
        const isThere = plugins.some(
            (plugin) =>
                plugin.harness === 'codex' &&
                plugin.mcpServers.some(
                    ({ id }) => ownServer(plugin, id) === server,
                ),
        );
        if (isThere) return undefined;
        return isOn
            ? 'no Codex CLI plugin that is on has such a server'
            : 'MCP servers are off in the bridge options';
    };
    const issues = hooks
        .filter(({ type }) => type === 'mcp_tool')
        .flatMap(({ event, handler }) => {
            const server = String(handler.server);
            const reason =
                harness === 'codex' ? reasonInCodex(server) : reasonOf(server);
            return reason === undefined
                ? []
                : [
                      `the ${event} (mcp_tool) hook cannot run: MCP server "${server}": ${reason}`,
                  ];
        });
    return [...new Set(issues)];
}

/** Fills in `{env:NAME}` as opencode does, so a secret that isn't set counts as missing. */
function fillIn(userConfig: Options['userConfig']): Options['userConfig'] {
    const filled = (value: unknown) =>
        typeof value === 'string'
            ? value.replace(
                  /\{env:([^}]+)\}/g,
                  (_whole, name: string) => process.env[name] ?? '',
              )
            : value;
    return Object.fromEntries(
        Object.entries(userConfig).map(([key, values]) => [
            key,
            Object.fromEntries(
                Object.entries(values).map(([name, value]) => [
                    name,
                    filled(value),
                ]),
            ),
        ]),
    );
}

function describe(
    { plugins, skipped, guards }: Discovery,
    yours: SkippedComponent[],
    failing: Map<HookDef, string>,
): string {
    const lines: string[] = [];
    for (const plugin of plugins) {
        const hooks = plugin.hooks.filter((hook) => !failing.has(hook));
        lines.push(
            `+ ${plugin.key} (${plugin.harness}): ${count(plugin.skills.length, 'skill')}, ${count(plugin.commands.length, 'command')}, ${count(plugin.agents.length, 'agent')}, ${count(plugin.mcpServers.length, 'MCP server')}, ${count(hooks.length, 'hook')}`,
            `    from ${plugin.root}`,
        );
        const ids = [
            ...plugin.skills,
            ...plugin.commands,
            ...plugin.agents,
            ...plugin.mcpServers,
        ].map(({ id }) => id);
        if (ids.length) lines.push(`    ${ids.join(', ')}`);
        if (hooks.length)
            lines.push(`    hooks on ${hookNames(hooks).join(', ')}`);
        if (plugin.notCarriedOver.length)
            lines.push(
                `    not carried over: ${plugin.notCarriedOver.join(', ')}`,
            );
        for (const { id, model, notes } of plugin.agents) {
            if (model)
                lines.push(
                    `    agent ${id} names the model ${model}, and runs on that of the session`,
                );
            for (const note of notes) lines.push(`    ! agent ${id}: ${note}`);
        }
        for (const { id, reason } of plugin.skippedSkills)
            lines.push(`    - skill ${id}: ${reason}`);
        for (const { id, reason } of plugin.skippedCommands)
            lines.push(`    - command ${id}: ${reason}`);
        for (const { id, reason } of plugin.skippedAgents)
            lines.push(`    - agent ${id}: ${reason}`);
        for (const { id, reason } of plugin.skippedServers)
            lines.push(`    - MCP server ${id}: ${reason}`);
        for (const { id, reason } of plugin.skippedHooks)
            lines.push(`    - hook ${id}: ${reason}`);
        const texts = plugin.hooks.flatMap((hook) => {
            const reason = failing.get(hook);
            return reason === undefined
                ? []
                : [`    ! hook ${hookNames([hook]).join()}: ${reason}`];
        });
        lines.push(...new Set(texts));
        for (const issue of plugin.issues) lines.push(`    ! ${issue}`);
    }
    for (const { key, harness, reason } of skipped) {
        lines.push(`- ${key} (${harness}): ${reason}`);
        const hooks = guards
            .filter(
                (plugin) => plugin.key === key && plugin.harness === harness,
            )
            .flatMap((plugin) => plugin.hooks);
        lines.push(
            ...new Set(
                hooks.map(
                    (hook) =>
                        `    ! hook ${hookNames([hook]).join()}: ${guardText(hook)}`,
                ),
            ),
        );
    }
    for (const { id, reason } of yours)
        lines.push(`! your own agent ${id} ${reason}`);
    return (
        lines.map(printable).join('\n') ||
        'No Claude Code, Copilot CLI or Codex CLI plugins found.'
    );
}

/** What becomes of an approved hook whose plugin doesn't load. */
const guardText = ({ handler, approval }: HookDef) =>
    `you approved it in Codex CLI, so it counts as a hook that fails${handler.onFailure === 'block' ? `, and blocks. ${approval?.wayOut ?? ''}` : ''}`;

/** Their events and types, once each. What they run can hold a secret. */
const hookNames = (hooks: HookDef[]) => [
    ...new Set(
        hooks.map(({ event, type }) =>
            type === 'command' ? event : `${event} (${type})`,
        ),
    ),
];

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

async function list(directory: string, asJson: boolean): Promise<void> {
    const target = path.resolve(directory);
    const folders = foldersTo(target);
    const { options, servers, hasAgent } = configured(folders);
    // As in opencode: the root of the project, and the folder it was opened in.
    const projectDirs = [...new Set([folders[0] ?? target, target])];
    const result = discover(projectDirs, options);
    result.plugins = withLimits(withoutTaken(result.plugins, servers), servers);
    for (const plugin of result.plugins)
        plugin.issues.push(
            ...withoutServer(plugin, result.plugins, servers, options.mcp),
        );
    const yours = limited(result, hasAgent);
    const failing = new Map<HookDef, string>();
    // Those of one plugin together: then its files are read once.
    for (const { hooks } of result.plugins)
        await Promise.all(
            hooks.map(async (hook) => {
                const reason = await failingBecause(hook);
                if (reason !== undefined) failing.set(hook, reason);
            }),
        );
    if (asJson) {
        const plugins = result.plugins.map((plugin) => ({
            ...plugin,
            skills: plugin.skills.map(({ id, path }) => ({ id, path })),
            commands: plugin.commands.map(({ id, path }) => ({ id, path })),
            agents: plugin.agents.map(({ id, path, model, notes }) => ({
                id,
                path,
                model,
                notes,
            })),
            // A server's configuration can hold secrets.
            mcpServers: plugin.mcpServers.map(({ id }) => ({ id })),
            hooks: plugin.hooks.map((hook) => ({
                event: hook.event,
                type: hook.type,
                failing: failing.get(hook),
            })),
            userConfig: undefined,
            secrets: undefined,
            httpLimits: undefined,
        }));
        const guards = result.guards.map(({ key, harness, hooks }) => ({
            key,
            harness,
            hooks: hooks.map((hook) => ({
                event: hook.event,
                type: hook.type,
                failing: guardText(hook),
            })),
        }));
        // JSON leaves some of them as they are, and reads these escapes too.
        console.log(
            printableLines(
                JSON.stringify(
                    {
                        plugins,
                        skipped: result.skipped,
                        guards,
                        limited: yours,
                    },
                    null,
                    2,
                ),
            ),
        );
    } else console.log(describe(result, yours, failing));
}

/** Asks where to add the bridge. Undefined when the user cancels. */
async function askTarget(): Promise<Target | undefined> {
    const scope = await clack.select({
        message: 'Where do you want to use the bridge?',
        options: [
            {
                value: 'global' as const,
                label: 'In every project',
                hint: globalTarget().folder,
            },
            {
                value: 'project' as const,
                label: 'In this project only',
                hint: path.join(
                    foldersTo(process.cwd())[0] ?? '.',
                    '.opencode',
                ),
            },
        ],
    });
    if (clack.isCancel(scope)) return undefined;
    return scope === 'global' ? globalTarget() : projectTarget('.');
}

/** Returns the exit code. */
async function runInstall(chosen: Target | undefined): Promise<number> {
    clack.intro(NAME);
    const target = chosen ?? (await askTarget());
    if (!target) {
        clack.cancel('Nothing was changed.');
        return 1;
    }
    if (target.listed) {
        clack.outro(`Already installed: ${target.listed} lists the bridge.`);
        return 0;
    }
    if (target.hidesOptions) {
        clack.log.warn(
            'Your own opencode config gives the bridge options, such as plugins to leave out. They will not count in this project: opencode uses those of the project instead.',
        );
        // A flag is an answer already.
        const goOn =
            chosen !== undefined ||
            (await clack.confirm({
                message: 'Add it to the project anyway?',
                initialValue: false,
            }));
        if (goOn !== true) {
            clack.cancel('Nothing was changed.');
            return 1;
        }
    }
    const spinner = clack.spinner();
    spinner.start('opencode is installing the bridge');
    try {
        spinner.stop(await install(target));
    } catch (error) {
        spinner.error('The bridge was not installed');
        throw error;
    }
    clack.outro(`See which plugins it finds: npx ${NAME} list`);
    return 0;
}

/** Wrong arguments. The help was shown already. */
class UsageError extends Error {}

const { version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const cli = yargs(hideBin(process.argv));

try {
    await cli
        .scriptName(NAME)
        // The rest of what the command prints is in English too.
        .locale('en')
        .usage(
            '$0 <command>\n\nUse your Claude Code, Copilot CLI and Codex CLI plugins in opencode.',
        )
        .command('$0', false, {}, () => {
            cli.showHelp('log');
        })
        .command(
            'install [directory]',
            'Add the bridge to opencode, for every project or for one',
            (command) =>
                command
                    .positional('directory', {
                        type: 'string',
                        describe:
                            'The project to add it to (default: the current one)',
                    })
                    .option('global', {
                        alias: 'g',
                        type: 'boolean',
                        describe:
                            'Add it to your own config, for every project',
                    })
                    .option('project', {
                        alias: 'p',
                        type: 'boolean',
                        describe: 'Add it to the config of a project',
                    })
                    .check(({ global, project, directory }) => {
                        if (global && (project || directory !== undefined))
                            throw new Error(
                                'Choose either --global or a project',
                            );
                        if (
                            !global &&
                            !project &&
                            directory === undefined &&
                            !(process.stdin.isTTY && process.stdout.isTTY)
                        )
                            throw new Error(
                                'Say where to install: --global or --project',
                            );
                        return true;
                    }),
            async ({ global, project, directory }) => {
                process.exitCode = await runInstall(
                    global
                        ? globalTarget()
                        : project || directory !== undefined
                          ? projectTarget(directory ?? '.')
                          : undefined,
                );
            },
        )
        .command(
            'list [directory]',
            'Show which plugins opencode can use, and why others are left out',
            (command) =>
                command
                    .positional('directory', {
                        type: 'string',
                        default: '.',
                        describe: 'The project to look at',
                    })
                    .option('json', {
                        type: 'boolean',
                        default: false,
                        describe: 'Print JSON, for scripts',
                    }),
            ({ directory, json }) => list(directory, json),
        )
        .strict()
        .version(version)
        .alias({ help: 'h', version: 'v' })
        .exitProcess(false)
        .fail((message, error) => {
            // What a command throws comes without a message.
            if (!message) throw error;
            cli.showHelp('error');
            console.error(`\n${message}`);
            throw new UsageError(message);
        })
        .parseAsync();
} catch (error) {
    if (error instanceof UsageError) process.exitCode = 2;
    else {
        console.error(
            `${NAME}: ${printableLines(error instanceof Error ? error.message : String(error))}`,
        );
        process.exitCode = 1;
    }
}
