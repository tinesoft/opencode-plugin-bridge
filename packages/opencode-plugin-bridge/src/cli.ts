#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { withLimits } from './agents.ts';
import { discover } from './discover.ts';
import { isFile, readObject, record } from './files.ts';
import { isRecord } from './frontmatter.ts';
import { withoutTaken } from './mcp.ts';
import { readOptions, type Options } from './options.ts';
import type {
    BridgedPlugin,
    Discovery,
    HookDef,
    SkippedComponent,
} from './types.ts';

const HELP = `Shows which Claude Code and Copilot CLI plugins opencode can use, and why others are left out.

Usage: opencode-plugin-bridge list [--json] [directory]`;

const NAME = 'opencode-plugin-bridge';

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
    const { env } = process;
    const global = path.join(
        env.XDG_CONFIG_HOME || path.join(homedir(), '.config'),
        'opencode',
    );
    let options: unknown;
    const servers: string[] = [];
    const agents: ((id: string) => boolean | undefined)[] = [];
    const folders = projectDirs.flatMap((folder) => [
        folder,
        path.join(folder, '.opencode'),
    ]);
    for (const folder of [global, ...folders]) {
        for (const file of ['opencode.json', 'opencode.jsonc']) {
            const {
                plugins,
                mcp,
                agents: own,
            } = record(readObject(path.join(folder, file)));
            servers.push(...Object.keys(record(record(mcp).servers)));
            const configs = record(own);
            agents.push((id) =>
                Object.hasOwn(configs, id)
                    ? record(configs[id]).disabled !== true
                    : undefined,
            );
            for (const item of Array.isArray(plugins) ? plugins : []) {
                const entry: Record<string, unknown> = isRecord(item)
                    ? item
                    : { package: item };
                const target = String(entry.package).replace(/[\\/]+$/, '');
                if (
                    target === NAME ||
                    target.startsWith(`${NAME}@`) ||
                    /[\\/]opencode-plugin-bridge$/.test(target)
                )
                    options = entry.options;
            }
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
    { hooks }: BridgedPlugin,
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
            return configured.includes(id)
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
    const issues = hooks
        .filter(({ type }) => type === 'mcp_tool')
        .flatMap(({ event, handler }) => {
            const server = String(handler.server);
            const reason = reasonOf(server);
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

/** The folders from the repository's root down to the given one. Only that one outside a repository. */
function foldersTo(directory: string): string[] {
    const folders = [directory];
    for (let at = directory; !existsSync(path.join(at, '.git')); ) {
        const parent = path.dirname(at);
        if (parent === at) return [directory];
        folders.unshift((at = parent));
    }
    return folders;
}

function describe(
    { plugins, skipped }: Discovery,
    yours: SkippedComponent[],
): string {
    const lines: string[] = [];
    for (const plugin of plugins) {
        lines.push(
            `+ ${plugin.key} (${plugin.harness}): ${count(plugin.skills.length, 'skill')}, ${count(plugin.commands.length, 'command')}, ${count(plugin.agents.length, 'agent')}, ${count(plugin.mcpServers.length, 'MCP server')}, ${count(plugin.hooks.length, 'hook')}`,
            `    from ${plugin.root}`,
        );
        const ids = [
            ...plugin.skills,
            ...plugin.commands,
            ...plugin.agents,
            ...plugin.mcpServers,
        ].map(({ id }) => id);
        if (ids.length) lines.push(`    ${ids.join(', ')}`);
        if (plugin.hooks.length)
            lines.push(`    hooks on ${hookNames(plugin.hooks).join(', ')}`);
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
        for (const { id, reason } of plugin.skippedAgents)
            lines.push(`    - agent ${id}: ${reason}`);
        for (const { id, reason } of plugin.skippedServers)
            lines.push(`    - MCP server ${id}: ${reason}`);
        for (const { id, reason } of plugin.skippedHooks)
            lines.push(`    - hook ${id}: ${reason}`);
        for (const issue of plugin.issues) lines.push(`    ! ${issue}`);
    }
    for (const { key, harness, reason } of skipped)
        lines.push(`- ${key} (${harness}): ${reason}`);
    for (const { id, reason } of yours)
        lines.push(`! your own agent ${id} ${reason}`);
    return lines.join('\n') || 'No Claude Code or Copilot CLI plugins found.';
}

/** Their events and types, once each. What they run can hold a secret. */
const hookNames = (hooks: HookDef[]) => [
    ...new Set(
        hooks.map(({ event, type }) =>
            type === 'command' ? event : `${event} (${type})`,
        ),
    ),
];

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function main(args: string[]): number {
    const [command, ...rest] = args;
    const flags = rest.filter((arg) => arg.startsWith('-'));
    const [directory = '.', ...extra] = rest.filter(
        (arg) => !arg.startsWith('-'),
    );
    if (command === undefined || command === '--help' || command === '-h') {
        console.log(HELP);
        return 0;
    }
    if (
        command !== 'list' ||
        extra.length ||
        flags.some((flag) => flag !== '--json')
    ) {
        console.error(HELP);
        return 2;
    }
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
    if (flags.length) {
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
            hooks: plugin.hooks.map(({ event, type }) => ({ event, type })),
            userConfig: undefined,
            secrets: undefined,
            httpLimits: undefined,
        }));
        console.log(
            JSON.stringify(
                { plugins, skipped: result.skipped, limited: yours },
                null,
                2,
            ),
        );
    } else console.log(describe(result, yours));
    return 0;
}

try {
    process.exitCode = main(process.argv.slice(2));
} catch (error) {
    console.error(`${NAME}: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
}
