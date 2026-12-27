import path from 'node:path';
import { asString, REFUSED, type Markdown } from './frontmatter.ts';
import { ownServer, toolPrefix } from './mcp.ts';
import type { AgentDef, BridgedPlugin, Harness, Rule } from './types.ts';

/** Why an agent is left out. */
export class Unusable extends Error {}

const deny = (action: string, resource = '*'): Rule => ({
    action,
    resource,
    effect: 'deny',
});
const allow = (action: string, resource = '*'): Rule => ({
    action,
    resource,
    effect: 'allow',
});

/** The limits of an agent that may do nothing. */
export const NOTHING: Rule[] = [deny('*')];

/** Reads an agent's file as its harness does. Throws `Unusable` when its limits can't be known. */
export function readAgent(
    harness: Harness,
    id: string,
    file: string,
    { data, body, state }: Markdown,
): AgentDef {
    if (state === 'refused') throw new Unusable(REFUSED);
    // Copilot CLI wants valid YAML. Claude Code repairs it; what the bridge can't repair could hold a limit.
    if (state === 'broken' || (harness === 'copilot' && state !== 'valid'))
        throw new Unusable('its frontmatter cannot be read');
    if (harness === 'copilot') {
        if (typeof data.description !== 'string' || !data.description.trim())
            throw new Unusable('it has no description');
        if (data.name !== undefined && typeof data.name !== 'string')
            throw new Unusable('its name is not a text');
    }
    const description = asString(data.description);
    const model = asString(data.model);
    const turns = asString(data.maxTurns);
    const tools = toolNames(harness, data.tools);
    if (harness === 'copilot' && 'tools' in data && !tools)
        throw new Unusable('its tools are not a list of names');
    const disallowed = toolNames(harness, data.disallowedTools ?? []);
    if (!disallowed)
        throw new Unusable('its disallowedTools is not a list of names');
    return {
        id,
        ...(description ? { description } : {}),
        path: file,
        prompt: body,
        ...(model && model !== 'inherit' ? { model } : {}),
        ...(turns && /^[1-9]\d{0,8}$/.test(turns)
            ? { steps: Number(turns) }
            : {}),
        // As in Claude Code, a `tools` field that holds no names allows nothing.
        ...('tools' in data ? { tools: tools ?? [] } : {}),
        disallowedTools: disallowed,
        // Nothing, until `withLimits` knows the MCP servers.
        limits: NOTHING,
        notes: [],
    };
}

/** The names in a list, or in a text. Undefined for anything else. */
function toolNames(harness: Harness, value: unknown): string[] | undefined {
    // `Bash(a, b)` is one name. Only Claude Code also splits at spaces.
    const name =
        harness === 'claude'
            ? /(?:\([^)]*\)|[^,\s])+/g
            : /(?:\([^)]*\)|[^,])+/g;
    const split = (text: string) =>
        (text.match(name) ?? []).map((item) => item.trim()).filter(Boolean);
    if (typeof value === 'string') return split(value);
    return Array.isArray(value) &&
        value.every((item) => typeof item === 'string')
        ? value.flatMap(split)
        : undefined;
}

/** What each harness's tools are in opencode. Copilot CLI ignores case, and takes these names too. */
const CLAUDE_TOOLS: Record<string, Rule[]> = {
    Read: [allow('read')],
    // opencode has one permission for all of these.
    Write: [allow('edit')],
    Edit: [allow('edit')],
    NotebookEdit: [allow('edit', '*.ipynb')],
    Bash: [allow('shell')],
    Glob: [allow('glob')],
    Grep: [allow('grep')],
    WebFetch: [allow('webfetch')],
    WebSearch: [allow('websearch')],
    Agent: [allow('subagent')],
    Task: [allow('subagent')],
    Skill: [allow('skill')],
};
const COPILOT_TOOLS: Record<string, Rule[]> = {
    ...Object.fromEntries(
        Object.entries(CLAUDE_TOOLS).map(([name, rules]) => [
            name.toLowerCase(),
            rules,
        ]),
    ),
    view: [allow('read')],
    notebookread: [allow('read')],
    create: [allow('edit')],
    multiedit: [allow('edit')],
    notebookedit: [allow('edit')],
    execute: [allow('shell')],
    shell: [allow('shell')],
    search: [allow('glob'), allow('grep')],
    'custom-agent': [allow('subagent')],
    web: [allow('webfetch'), allow('websearch')],
    web_fetch: [allow('webfetch')],
    web_search: [allow('websearch')],
};

/** Tools of the harnesses that opencode has no counterpart for. */
const WITHOUT_COUNTERPART = new Set(
    `AgentOutputTool Artifact AskUserQuestion BashOutput EnterPlanMode ExitPlanMode KillBash KillShell
    ListAgents LS LSP Monitor MultiEdit NotebookRead PowerShell PushNotification ReportFindings
    SendUserMessage SlashCommand StructuredOutput TaskCreate TaskGet TaskList TaskOutput TaskStop
    TaskUpdate TeamCreate TeamDelete TodoRead TodoWrite ToolSearch Workflow
    ask_user exit_plan_mode fetch_copilot_cli_documentation list_agents list_bash read_agent read_bash
    report_intent session_store_sql sql stop_bash store_memory task_complete todo update_todo write_agent
    write_bash`
        .split(/\s+/)
        .map((name) => name.toLowerCase()),
);

/** With these, an agent could hand its work to one with more tools. */
export const DELEGATION = [
    'opencode_session_create',
    'opencode_session_prompt',
    'automation_create',
    'automation_update',
];

/**
 * Tools that do more in opencode than in Claude Code, such as start a session that has every tool. So
 * disallowing one takes these away, but a list that names one doesn't allow them.
 */
const ONLY_DISALLOWED: Record<string, string[]> = {
    CronCreate: ['automation_create', 'automation_update'],
    CronDelete: ['automation_delete'],
    CronList: ['automation_list'],
    EnterWorktree: ['opencode_worktree_create'],
    ExitWorktree: ['opencode_worktree_remove'],
    ListMcpResourcesTool: ['opencode_list_mcp_resources'],
    ReadMcpResourceDirTool: [
        'opencode_list_mcp_resources',
        'opencode_read_mcp_resource',
    ],
    ReadMcpResourceTool: ['opencode_read_mcp_resource'],
    RemoteTrigger: ['automation_create', 'automation_update'],
    ScheduleWakeup: ['automation_create', 'automation_update'],
    SendMessage: ['opencode_session_prompt'],
};

/**
 * What the names of opencode's own tools begin with. The tools of a server whose name begins so can't be
 * told from them.
 */
export const RESERVED = [
    'automation',
    'browser',
    'console_watch',
    'generate',
    'machine',
    'opencode',
];
const isReserved = (prefix: string) =>
    RESERVED.some(
        (own) =>
            `${prefix}_`.startsWith(`${own}_`) ||
            `${own}_`.startsWith(`${prefix}_`),
    );

interface Server {
    /** What opencode puts in front of its tools' names. */
    prefix: string;
    /** What the agent's harness calls it. */
    names: string[];
    /** Those of them that a list of allowed tools can use. */
    allowed: string[];
    /** Of the agent's plugin, or configured by the user. */
    reachable: boolean;
}

/**
 * Works out what each agent may do. It takes the MCP servers there are, so the host and `list` call it
 * once they know those the user configured in opencode. Of `others` a list allows no tools, but they can
 * be disallowed.
 */
export function withLimits(
    plugins: BridgedPlugin[],
    configured: string[] = [],
    others: string[] = [],
): BridgedPlugin[] {
    const ids = plugins.flatMap(({ mcpServers }) =>
        mcpServers.map(({ id }) => id),
    );
    return plugins.map((plugin) => {
        const servers = [...new Set([...ids, ...configured, ...others])]
            .map((id): Server => {
                const own = ownServer(plugin, id);
                const isTheirs = plugin.mcpServers.some(
                    (server) => server.id === id,
                );
                // One in the place of the plugin's has its own name as well.
                const known = [
                    ...(own === undefined
                        ? []
                        : [
                              {
                                  bare: own,
                                  full: `plugin:${plugin.name}:${own}`,
                              },
                          ]),
                    ...(isTheirs ? [] : [{ bare: id, full: id }]),
                ];
                const full = known.map((name) => toolPrefix(name.full));
                const bare = known.map((name) =>
                    toolPrefix(name.bare).toLowerCase(),
                );
                return {
                    prefix: toolPrefix(id),
                    names:
                        plugin.harness === 'claude' ? full : [...bare, ...full],
                    allowed: plugin.harness === 'claude' ? full : bare,
                    reachable:
                        id.startsWith(`${plugin.name}:`) ||
                        configured.includes(id),
                };
            })
            // A longer name comes later, so its rules win over those of a server it begins with.
            .sort((a, b) => a.prefix.length - b.prefix.length);
        return {
            ...plugin,
            agents: plugin.agents.map((agent) => ({
                ...agent,
                ...limitsOf(agent, plugin.harness, servers),
            })),
        };
    });
}

function limitsOf(
    { tools, disallowedTools }: AgentDef,
    harness: Harness,
    servers: Server[],
): Pick<AgentDef, 'limits' | 'notes'> {
    const limits: Rule[] = [];
    const notes = new Set<string>();
    const known = harness === 'claude' ? CLAUDE_TOOLS : COPILOT_TOOLS;
    const lookUp = (name: string): Rule[] | undefined => {
        const key = harness === 'claude' ? name : name.toLowerCase();
        if (Object.hasOwn(known, key)) return known[key];
        if (WITHOUT_COUNTERPART.has(name.toLowerCase())) return [];
        if (onlyDisallowed(name)) return [];
        const server = serverTool(name, harness, servers)?.server;
        notes.add(
            server
                ? `opencode has tools of its own that begin with "${server.prefix}", so "${name}" is left out`
                : /^mcp__|\//.test(name)
                  ? `no MCP server for "${name}"`
                  : `unknown tool "${name}"`,
        );
        return undefined;
    };

    if (tools && !tools.includes('*')) {
        limits.push(deny('*'));
        const remote = new Map<Server, string[]>();
        for (const name of tools) {
            const found = serverTool(name, harness, servers);
            if (found && !isReserved(found.server.prefix)) {
                const { server, tool } = found;
                remote.set(server, [...(remote.get(server) ?? []), tool]);
                continue;
            }
            const [, base = name, part] =
                /^([^()]+)\((.*)\)$/s.exec(name) ?? [];
            const rules = lookUp(base) ?? [];
            const narrowed =
                part === undefined || part.trim() === '*'
                    ? rules
                    : rules.flatMap((rule) => narrow(rule, part.trim()));
            if (rules.length && !narrowed.length)
                notes.add(`"${name}" has no counterpart, so it is left out`);
            limits.push(...narrowed);
        }
        for (const server of servers) {
            const names = remote.get(server);
            if (!names) continue;
            for (const tool of names)
                limits.push(allow(`${server.prefix}_${tool}`));
            for (const { prefix } of servers)
                if (prefix.startsWith(`${server.prefix}_`))
                    limits.push(deny(`${prefix}_*`));
        }
        // opencode offers MCP tools through this one.
        if (remote.size) limits.push(allow('execute'));
        // Copilot CLI leaves an agent its skills, whatever its list says.
        if (harness === 'copilot') limits.push(allow('skill'));
        limits.push(...hostRules(limits));
    }

    for (const name of disallowedTools) {
        // As in Claude Code, naming a part takes the whole tool away.
        const base = name.replace(/\(.*$/s, '');
        if (base === '*') {
            limits.push(deny('*'));
            continue;
        }
        const others = [
            ...deniedServerTools(base, servers),
            ...(onlyDisallowed(base) ?? []),
        ];
        if (others.length) {
            limits.push(...others.map((action) => deny(action)));
            continue;
        }
        if (base.toLowerCase() === 'powershell') limits.push(deny('shell'));
        for (const { action, resource } of lookUp(base) ?? []) {
            limits.push(deny(action, resource));
            if (action === 'subagent')
                limits.push(...DELEGATION.map((tool) => deny(tool)));
        }
    }
    return { limits, notes: [...notes] };
}

const onlyDisallowed = (name: string): string[] | undefined =>
    Object.entries(ONLY_DISALLOWED).find(
        ([key]) => key.toLowerCase() === name.toLowerCase(),
    )?.[1];

/** opencode's own rules for folders outside the project and for `.env` files, which limits leave alone. */
function hostRules(limits: Rule[]): Rule[] {
    const env = limits
        .filter(({ action }) => action === 'read')
        .flatMap(({ action, resource }): Rule[] =>
            resource.endsWith('*')
                ? [
                      { action, resource: `${resource}.env`, effect: 'ask' },
                      { action, resource: `${resource}.env.*`, effect: 'ask' },
                      allow(action, `${resource}.env.example`),
                  ]
                : [],
        );
    return [...env, allow('external_directory')];
}

/** The part of a tool that `Tool(part)` allows. Nothing when opencode's rules can't say the same. */
function narrow({ action }: Rule, part: string): Rule[] {
    if (action === 'shell') {
        const pattern = part.replace(/:\*$/, ' *');
        // opencode takes `?` for any character, and `\` for `/`.
        return pattern && !/[?\\]/.test(pattern)
            ? [allow(action, pattern)]
            : [];
    }
    if (action === 'read' || action === 'edit') {
        const folder = /^(?:\.?\/)?([^/*?[\]{}!\\~][^*?[\]{}!\\]*)\/\*\*$/.exec(
            part,
        )?.[1];
        return folder && path.posix.normalize(folder) === folder
            ? [allow(action, `${folder}/*`)].filter(
                  () => !folder.startsWith('..'),
              )
            : [];
    }
    if (action === 'webfetch') {
        const host = /^domain:([a-z0-9-]+(?:\.[a-z0-9-]+)*)$/i.exec(part)?.[1];
        return host
            ? ['https', 'http'].flatMap((scheme) => [
                  allow(action, `${scheme}://${host}`),
                  allow(action, `${scheme}://${host}/*`),
              ])
            : [];
    }
    if (/[*?\\]/.test(part)) return [];
    if (action === 'skill') return [allow(action, part)];
    if (action === 'subagent')
        return part
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean)
            .map((name) => allow(action, BUILT_IN[name] ?? name));
    return [];
}

/** Claude Code's own agents, and opencode's for the same work. */
const BUILT_IN: Record<string, string | undefined> = {
    Explore: 'explore',
    'general-purpose': 'general',
};

/** The server and tool that an allowed name means: `mcp__server__tool`, `server/tool` or `server-tool`. */
function serverTool(
    name: string,
    harness: Harness,
    servers: Server[],
): { server: Server; tool: string } | undefined {
    // The longest name first: one server's name can go on where another's ends.
    for (const server of servers.toReversed()) {
        if (!server.reachable) continue;
        for (const own of server.allowed) {
            const tool =
                harness === 'claude'
                    ? name === `mcp__${own}`
                        ? '*'
                        : after(name, `mcp__${own}__`)
                    : (after(name, `${own}/`) ?? after(name, `${own}-`));
            if (tool === '*') return { server, tool };
            if (tool && !/[*?\\]/.test(tool))
                return { server, tool: toolPrefix(tool) };
        }
    }
    return undefined;
}

const after = (name: string, start: string) =>
    name.toLowerCase().startsWith(start.toLowerCase())
        ? name.slice(start.length)
        : undefined;

/** The tools that a disallowed name means, in the way either harness writes it. */
function deniedServerTools(name: string, servers: Server[]): string[] {
    const fixed = name.replace(/\*.*$/s, '');
    return servers.flatMap(({ prefix, names }) =>
        names
            .flatMap((own) => [`mcp__${own}__`, `${own}/`, `${own}-`])
            .flatMap((start) => {
                const tool = after(name, start);
                if (tool) return [`${prefix}_${tool.replace(/[^\w*-]/g, '_')}`];
                const whole =
                    name === start.replace(/__$/, '') ||
                    (fixed !== name && after(start, fixed) !== undefined);
                return whole && fixed ? [`${prefix}_*`] : [];
            }),
    );
}

/** As opencode compares a rule's action or resource: `*` is any text, and a final ` *` may be missing. */
function matches(pattern: string, text: string): boolean {
    const source = pattern
        .replaceAll('\\', '/')
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replaceAll('*', '.*')
        .replaceAll('?', '.')
        .replace(/ \.\*$/, '( .*)?');
    return new RegExp(`^${source}$`, 's').test(text.replaceAll('\\', '/'));
}

/** What opencode makes of rules: the last match wins, and without any it asks. The strictest resource counts. */
export function effectOf(
    rules: readonly Rule[],
    action: string,
    resources: readonly string[],
): Rule['effect'] {
    const effects = (resources.length ? resources : ['*']).map(
        (resource) =>
            rules.findLast(
                (rule) =>
                    matches(rule.action, action) &&
                    matches(rule.resource, resource),
            )?.effect ?? 'ask',
    );
    return stricter(effects);
}

const stricter = (effects: Rule['effect'][]): Rule['effect'] =>
    (['deny', 'ask'] as const).find((effect) => effects.includes(effect)) ??
    'allow';

/** True when the limits deny an action on any of the resources. As in opencode, the last match counts. */
export function isDenied(
    limits: Rule[],
    action: string,
    resources: readonly string[],
): boolean {
    return (resources.length ? resources : ['*']).some(
        (resource) =>
            limits.findLast(
                (rule) =>
                    matches(rule.action, action) &&
                    matches(rule.resource, resource),
            )?.effect === 'deny',
    );
}

/** True when the limits deny an action whatever it is done to. */
export function isToolDenied(limits: Rule[], action: string): boolean {
    const last = limits.findLast(
        (rule) =>
            matches(rule.action, action) &&
            (rule.effect !== 'deny' || rule.resource === '*'),
    );
    return last?.effect === 'deny';
}
