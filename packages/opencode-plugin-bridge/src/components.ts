import { existsSync } from 'node:fs';
import path from 'node:path';
import { readAgent, Unusable } from './agents.ts';
import {
    contains,
    entries,
    isDirectory,
    isFile,
    readObject,
    readText,
    real,
    record,
} from './files.ts';
import { asBoolean, asString, isRecord, parseMarkdown } from './frontmatter.ts';
import { Budget } from './budget.ts';
import {
    claudeEvents,
    copilotEvents,
    isPortable,
    readClaudeHooks,
    readCopilotHooks,
    readHooksFile,
    type DeclaredHooks,
    type HookSource,
} from './hooks/declare.ts';
import type { DeclaredServers } from './mcp.ts';
import type {
    AgentDef,
    CommandDef,
    Components,
    Harness,
    Machine,
    SkillDef,
} from './types.ts';

/** What a marketplace says about a plugin, on top of the plugin's own manifest. */
export interface MarketplaceEntry {
    /** True when the plugin's source is the marketplace's own root directory. */
    isMarketplaceRoot?: boolean;
    strict?: boolean;
    name?: unknown;
    skills?: unknown;
    commands?: unknown;
    agents?: unknown;
    mcpServers?: unknown;
    /** An object by event. Only Claude Code takes them from here. */
    hooks?: unknown;
}

/** A plugin's files, before its MCP servers are made ready to start. */
export interface Loaded extends Components {
    declared: DeclaredServers;
    /** Why the plugin's harness doesn't load it, if so. */
    unusable?: string;
}

interface Target {
    harness: Harness;
    budget: Budget;
    root: string;
    /** Paths may not lead outside this directory: the plugin, or its local marketplace. */
    boundary: string;
    name: string;
    skills: Map<string, SkillDef>;
    commands: Map<string, CommandDef>;
    /** With the reason for one that is left out. */
    agents: Map<string, AgentDef | string>;
    /** Whether an agent was refused, whose name could be that of any other. */
    hasUnknownAgent: boolean;
    /** Skills and agents that have hooks of their own. */
    withHooks: string[];
    issues: string[];
}

const DEPTH = 6;

/**
 * Reads a plugin the way Claude Code does: `skills/<folder>/SKILL.md` named after the folder, the
 * manifest's `skills` added to that default, and its `commands` replacing the default folder.
 */
export function loadClaudePlugin(
    root: string,
    fallbackName: string,
    entry: MarketplaceEntry = {},
    boundary = root,
): Loaded {
    const manifestFile = path.join(root, '.claude-plugin', 'plugin.json');
    const budget = new Budget();
    const own = readObject(manifestFile, budget);
    const target = createTarget(
        'claude',
        budget,
        root,
        boundary,
        asString(own?.name) ?? fallbackName,
    );
    if (!own && existsSync(manifestFile))
        target.issues.push(`${manifestFile} is not valid JSON`);

    const conflict =
        own !== undefined &&
        entry.strict === false &&
        (entry.skills !== undefined ||
            entry.commands !== undefined ||
            entry.agents !== undefined ||
            entry.hooks !== undefined);
    if (conflict) {
        target.issues.push('plugin.json and the marketplace entry conflict');
        return finish(target, own, { rules: 'claude', servers: {} }, NO_HOOKS);
    }

    const defaultSkills = path.join(root, 'skills');
    const declared = [own?.skills, entry.skills].flatMap(list);
    const onlyDeclared = entry.isMarketplaceRoot && entry.skills !== undefined;
    if (!onlyDeclared) skillsIn(target, defaultSkills, folderName);
    for (const item of declared) {
        const directory = inside(target, item, 'skills');
        if (directory) skillsIn(target, directory, folderName);
    }
    if (declared.length === 0 && !isDirectory(defaultSkills))
        addSkill(target, path.join(root, 'SKILL.md'), rootName(target));

    const commands = [own?.commands, entry.commands].filter(
        (item) => item !== undefined,
    );
    if (commands.length === 0)
        commandsIn(target, path.join(root, 'commands'), true);
    for (const item of commands) declaredCommands(target, item);

    if (own?.agents === undefined)
        agentsIn(target, 'claude', path.join(root, 'agents'));
    for (const item of [own?.agents, entry.agents].flatMap(list)) {
        const file = inside(target, item, 'agents');
        if (file && isFile(file) && /\.md$/i.test(file))
            addAgent(target, 'claude', file);
        else if (file)
            target.issues.push(`"agents" path is not a .md file: ${item}`);
    }

    // Without a manifest, the marketplace entry takes its place.
    const servers = [
        defaultServers(target, '.mcp.json') ?? {},
        ...list((own ?? entry).mcpServers).map((item) =>
            declaredServers(target, item),
        ),
    ];
    return finish(
        target,
        own,
        { rules: 'claude', servers: Object.assign({}, ...servers) },
        claudeHooks(target, own, entry),
    );
}

const NO_HOOKS: DeclaredHooks = { hooks: [], skippedHooks: [], issues: [] };

/** The hooks of the manifest and those of the default file, in that order. */
function claudeHooks(
    target: Target,
    manifest: Record<string, unknown> | undefined,
    entry: MarketplaceEntry,
): DeclaredHooks {
    const sources: HookSource[] = [];
    const issues: string[] = [];
    let unusable: string | undefined;
    const drop = (name: string) =>
        (unusable ??= `Claude Code does not load it: ${name} is not valid`);
    const seen = new Set<string>();
    const addFile = (file: string, name: string) => {
        if (seen.has(real(file))) return;
        seen.add(real(file));
        const content = readHooksFile(file, false, target.budget);
        const events = content && claudeEvents(content);
        if (events === 'malformed') drop(name);
        else if (events)
            sources.push({ name, directory: path.dirname(file), events });
        else issues.push(`${name} has no hooks that can be read`);
    };
    const manifestName = '"hooks" in plugin.json';
    for (const item of list(manifest?.hooks)) {
        if (isRecord(item))
            sources.push({
                name: 'plugin.json',
                directory: target.root,
                events: item,
            });
        else if (typeof item !== 'string' || !item.startsWith('./'))
            drop(manifestName);
        else {
            const file = inside(target, item, 'hooks');
            if (file && isDirectory(file)) drop(manifestName);
            else if (file) addFile(file, item);
        }
    }
    const usual = path.join(target.root, 'hooks', 'hooks.json');
    if (isFile(usual)) {
        if (contains(target.boundary, usual))
            addFile(usual, 'hooks/hooks.json');
        else issues.push('hooks/hooks.json leads outside the plugin');
    }
    const result = readClaudeHooks(
        sources,
        entry.hooks === undefined
            ? undefined
            : {
                  name: 'the marketplace entry',
                  directory: target.root,
                  events: entry.hooks,
              },
    );
    unusable ??= result.unusable;
    return {
        ...result,
        issues: [...issues, ...result.issues],
        ...(unusable ? { unusable } : {}),
    };
}

const COPILOT_MANIFESTS = [
    '.plugin/plugin.json',
    'plugin.json',
    '.github/plugin/plugin.json',
    '.claude-plugin/plugin.json',
];

/**
 * Reads a plugin the way Copilot CLI does: skills found at any depth and named by their `name`
 * field, with the manifest's `skills` replacing the default folder. An Agent Plugins 1.x package
 * (a root `plugin.json` that declares the standard's `$schema`) follows that standard instead.
 */
export function loadCopilotPlugin(
    root: string,
    fallbackName: string,
    entry: MarketplaceEntry = {},
    boundary = root,
    env: Machine['env'] = {},
): Loaded {
    const budget = new Budget();
    const standard = readObject(path.join(root, 'plugin.json'), budget);
    if (
        /^https:\/\/agent-plugins\.org\/schemas\/1\./.test(
            String(standard?.$schema),
        )
    ) {
        const target = createTarget(
            'copilot',
            budget,
            root,
            boundary,
            asString(standard?.name) ?? fallbackName,
        );
        const skills = path.join(root, 'skills');
        for (const folder of entries(skills))
            addSkill(
                target,
                path.join(skills, folder, 'SKILL.md'),
                (_file, data) =>
                    data.name === folder && asString(data.description)
                        ? folder
                        : undefined,
            );
        commandsIn(
            target,
            path.join(root, 'com.github.copilot', 'commands'),
            false,
        );
        agentsIn(
            target,
            'copilot',
            path.join(root, 'com.github.copilot', 'agents'),
        );
        return finish(
            target,
            undefined,
            { rules: 'standard', servers: standardServers(target) },
            copilotHooks(target, env, 'com.github.copilot/hooks/hooks.json'),
            'com.github.copilot',
        );
    }

    const file = COPILOT_MANIFESTS.map((name) => path.join(root, name)).find(
        isFile,
    );
    const own = file === undefined ? undefined : readObject(file, budget);
    const target = createTarget(
        'copilot',
        budget,
        root,
        boundary,
        asString(own?.name) ?? fallbackName,
    );
    if (file && !own) target.issues.push(`${file} is not valid JSON`);

    if (own?.skills === undefined) {
        const directory = path.join(root, 'skills');
        if (isDirectory(directory))
            skillsIn(target, directory, givenName, DEPTH);
        else addSkill(target, path.join(root, 'SKILL.md'), givenName);
    }
    for (const item of list(own?.skills)) {
        const directory = inside(target, item, 'skills');
        if (directory) skillsIn(target, directory, givenName, DEPTH);
    }
    if (own?.commands === undefined)
        commandsIn(target, path.join(root, 'commands'), false);
    for (const item of list(own?.commands)) {
        const found = inside(target, item, 'commands');
        if (found && isFile(found))
            addCommandFile(target, found, [stem(found)]);
        else if (found) commandsIn(target, found, false);
    }

    if (own?.agents === undefined)
        agentsIn(target, 'copilot', path.join(root, 'agents'));
    for (const item of list(own?.agents)) {
        const found = inside(target, item, 'agents');
        if (found && isFile(found)) addAgent(target, 'copilot', found);
        else if (found) agentsIn(target, 'copilot', found);
    }

    // Copilot CLI takes the first place that has servers, and ignores the others.
    const declared = own?.mcpServers ?? entry.mcpServers;
    const servers =
        defaultServers(target, '.mcp.json') ??
        defaultServers(target, '.github/mcp.json') ??
        (declared === undefined ? {} : declaredServers(target, declared));
    return finish(
        target,
        own,
        { rules: 'copilot', servers },
        copilotHooks(target, env, own?.hooks, 'hooks.json', 'hooks/hooks.json'),
    );
}

/** The hooks of the first place that has some: Copilot CLI doesn't add those of the others. */
function copilotHooks(
    target: Target,
    env: Machine['env'],
    ...places: unknown[]
): DeclaredHooks {
    const issues: string[] = [];
    for (const [index, place] of places.entries()) {
        if (place === undefined) continue;
        if (isRecord(place)) {
            if (place.hooks === undefined)
                return readCopilotHooks(
                    {
                        name: 'plugin.json',
                        directory: target.root,
                        events: place,
                    },
                    env,
                );
        } else if (typeof place === 'string') {
            const file = path.resolve(target.root, place);
            // One that is missing leaves the usual places.
            if (!isFile(file)) continue;
            if (contains(target.boundary, file)) {
                const content = readHooksFile(file, true, target.budget);
                if (isPortable(content)) continue;
                const found = content && copilotEvents(content);
                if (found?.off) return { ...NO_HOOKS, issues };
                if (found)
                    return readCopilotHooks(
                        {
                            name: place,
                            directory: path.dirname(file),
                            events: found.events,
                        },
                        env,
                    );
                issues.push(`${place} is not a valid hooks file`);
                continue;
            }
        }
        // What the manifest says instead of a usable place isn't made up for.
        issues.push(
            index === 0 && places.length > 1
                ? '"hooks" in plugin.json is not valid, or leads outside the plugin'
                : `${String(place)} leads outside the plugin`,
        );
        return { ...NO_HOOKS, issues };
    }
    return { ...NO_HOOKS, issues };
}

function createTarget(
    harness: Harness,
    budget: Budget,
    root: string,
    boundary: string,
    name: string,
): Target {
    return {
        harness,
        budget,
        root,
        boundary,
        name,
        skills: new Map(),
        commands: new Map(),
        agents: new Map(),
        hasUnknownAgent: false,
        withHooks: [],
        issues: [],
    };
}

function finish(
    target: Target,
    manifest: Record<string, unknown> | undefined,
    declared: DeclaredServers,
    { hooks, skippedHooks, issues, unusable }: DeclaredHooks,
    base = '.',
): Loaded {
    if (target.hasUnknownAgent)
        for (const id of target.agents.keys())
            target.agents.set(id, 'a refused agent could have its name');
    return {
        name: target.name,
        skills: [...target.skills.values()],
        skippedSkills: [],
        commands: [...target.commands.values()],
        skippedCommands: [],
        agents: [...target.agents.values()].filter(
            (agent) => typeof agent !== 'string',
        ),
        skippedAgents: [...target.agents].flatMap(([id, reason]) =>
            typeof reason === 'string' ? [{ id, reason }] : [],
        ),
        hooks,
        skippedHooks: [
            ...skippedHooks,
            ...target.withHooks.map((id) => ({
                id: `in the frontmatter of ${id}`,
                reason: 'the bridge does not carry these over yet',
            })),
        ],
        notCarriedOver: [
            ...otherParts(target.root, manifest, base),
            ...(base !== '.' &&
            isPortable(
                readHooksFile(
                    path.join(target.root, 'hooks.json'),
                    true,
                    target.budget,
                ),
            )
                ? ['portable hooks']
                : []),
        ],
        issues: [...target.issues, ...issues],
        declared,
        ...(unusable ? { unusable } : {}),
        ...(target.budget.refused ? { refused: target.budget.refused } : {}),
    };
}

/** The parts of a plugin that the bridge carries over from no harness. */
export function otherParts(
    root: string,
    manifest: Record<string, unknown> | undefined,
    base = '.',
): string[] {
    const parts: [name: string, field: string, ...files: string[]][] = [
        [
            'LSP servers',
            'lspServers',
            '.lsp.json',
            'lsp.json',
            '.github/lsp.json',
        ],
        ['output styles', 'outputStyles', 'output-styles'],
        ['executables', 'bin', 'bin'],
    ];
    return parts
        .filter(
            ([, field, ...files]) =>
                manifest?.[field] !== undefined ||
                files.some(
                    (file) =>
                        existsSync(path.join(root, file)) ||
                        existsSync(path.join(root, base, file)),
                ),
        )
        .map(([name]) => name);
}

/** The servers of an MCP file in its usual place. Undefined when there is no such file. */
function defaultServers(
    target: Target,
    name: string,
): Record<string, unknown> | undefined {
    const file = path.join(target.root, name);
    if (!isFile(file)) return undefined;
    if (contains(target.boundary, file)) return serversIn(target, file);
    target.issues.push(`${name} leads outside the plugin`);
    return {};
}

/** The servers a manifest or marketplace entry gives: themselves, or the path of an MCP file. */
function declaredServers(
    target: Target,
    value: unknown,
): Record<string, unknown> {
    if (isRecord(value)) return value;
    const file = inside(target, value, 'mcpServers');
    return file === undefined ? {} : serversIn(target, file);
}

/** Reads `{ "mcpServers": {...} }`, or the servers without that key around them. */
function serversIn(target: Target, file: string): Record<string, unknown> {
    const content = readObject(file, target.budget);
    if (!content) target.issues.push(`${file} is not a valid MCP file`);
    if (content?.mcpServers !== undefined) return record(content.mcpServers);
    return Object.fromEntries(
        Object.entries(record(content)).filter(([key]) => key !== '$schema'),
    );
}

/** The Agent Plugins standard has one place, and wants its schema named there. */
function standardServers(target: Target): Record<string, unknown> {
    const servers = defaultServers(target, 'mcp.json');
    if (servers === undefined) return {};
    const { $schema } = record(
        readObject(path.join(target.root, 'mcp.json'), target.budget),
    );
    if (typeof $schema === 'string') return servers;
    target.issues.push('mcp.json has no "$schema"');
    return {};
}

function list(value: unknown): unknown[] {
    if (value === undefined) return [];
    return Array.isArray(value) ? value : [value];
}

/** Resolves a manifest path, which must exist and stay inside the plugin. */
function inside(
    target: Target,
    value: unknown,
    field: string,
): string | undefined {
    if (typeof value !== 'string') {
        target.issues.push(`"${field}" has an entry that is not a path`);
        return undefined;
    }
    const resolved = path.resolve(target.root, value);
    if (!existsSync(resolved)) {
        target.issues.push(`"${field}" path not found: ${value}`);
        return undefined;
    }
    if (!contains(target.boundary, resolved)) {
        target.issues.push(
            `"${field}" path leads outside the plugin: ${value}`,
        );
        return undefined;
    }
    return resolved;
}

type Naming = (
    file: string,
    data: Record<string, unknown>,
) => string | undefined;

const folderName: Naming = (file) => path.basename(path.dirname(file));
const givenName: Naming = (file, data) =>
    asString(data.name) ?? folderName(file, data);
/** A plugin that is itself one skill: its folder is a version number, so prefer the given name. */
const rootName =
    (target: Target): Naming =>
    (_file, data) =>
        asString(data.name) ?? target.name;

function skillsIn(
    target: Target,
    directory: string,
    naming: Naming,
    depth = 1,
): void {
    const own = path.join(directory, 'SKILL.md');
    if (isFile(own)) return addSkill(target, own, naming);
    if (depth === 0) return;
    for (const name of entries(directory)) {
        const child = path.join(directory, name);
        if (isDirectory(child)) skillsIn(target, child, naming, depth - 1);
    }
}

function addSkill(target: Target, file: string, naming: Naming): void {
    if (!isFile(file)) return;
    if (!contains(target.boundary, file)) {
        target.issues.push(`skill leads outside the plugin: ${file}`);
        return;
    }
    const text = readText(file, target.budget);
    if (text === undefined) {
        target.issues.push(`skill cannot be read: ${file}`);
        return;
    }
    const { data, body } = parseMarkdown(text, file, target.budget);
    const leaf = naming(file, data);
    if (leaf === undefined || /[\\/\0]/.test(leaf)) {
        target.issues.push(`skill name is not valid: ${file}`);
        return;
    }
    const id = `${target.name}:${leaf}`;
    if (target.skills.has(id)) return;
    // Copilot CLI ignores them there.
    if (target.harness === 'claude' && data.hooks !== undefined)
        target.withHooks.push(`skill ${id}`);
    const description = [asString(data.description), asString(data.when_to_use)]
        .filter(Boolean)
        .join(' ');
    target.skills.set(id, {
        id,
        ...(description ? { description } : {}),
        path: file,
        body,
        frontmatter: data,
        modelInvocable: asBoolean(data['disable-model-invocation']) !== true,
        userInvocable: asBoolean(data['user-invocable']) !== false,
    });
}

function stem(file: string): string {
    return path.basename(file).replace(/\.md$/i, '');
}

/** Adds every Markdown file of a folder. `nested` names subfolders too: `plugin:sub:command`. */
function commandsIn(
    target: Target,
    directory: string,
    nested: boolean,
    prefix: string[] = [],
): void {
    for (const name of entries(directory)) {
        const file = path.join(directory, name);
        if (isDirectory(file)) {
            if (nested && prefix.length < DEPTH)
                commandsIn(target, file, nested, [...prefix, name]);
        } else if (/\.md$/i.test(name))
            addCommandFile(target, file, [...prefix, stem(name)]);
    }
}

function declaredCommands(target: Target, value: unknown): void {
    if (isRecord(value)) {
        for (const [name, item] of Object.entries(value)) {
            const spec = record(item);
            if (typeof spec.content === 'string')
                addCommand(target, [name], spec.content, undefined, spec);
            else {
                const file = inside(target, spec.source, 'commands');
                if (file) addCommandFile(target, file, [name], spec);
            }
        }
        return;
    }
    for (const item of list(value)) {
        const found = inside(target, item, 'commands');
        if (!found) continue;
        if (isDirectory(found)) commandsIn(target, found, true);
        else addCommandFile(target, found, [stem(found)]);
    }
}

function addCommandFile(
    target: Target,
    file: string,
    names: string[],
    overrides: Record<string, unknown> = {},
): void {
    const text = contains(target.boundary, file)
        ? readText(file, target.budget)
        : undefined;
    if (text === undefined) {
        target.issues.push(`command cannot be read: ${file}`);
        return;
    }
    addCommand(target, names, text, file, overrides);
}

function addCommand(
    target: Target,
    names: string[],
    text: string,
    file: string | undefined,
    overrides: Record<string, unknown>,
): void {
    const id = [target.name, ...names].join(':');
    if (target.commands.has(id)) return;
    const { data, body } = parseMarkdown(text, file ?? id, target.budget);
    const description =
        asString(overrides.description) ?? asString(data.description);
    target.commands.set(id, {
        id,
        ...(description ? { description } : {}),
        ...(file ? { path: file } : {}),
        body,
        frontmatter: data,
    });
}

/** Adds every agent of a folder. Only Claude Code looks in subfolders, and names them: `plugin:sub:agent`. */
function agentsIn(
    target: Target,
    harness: Harness,
    directory: string,
    prefix: string[] = [],
): void {
    for (const name of entries(directory)) {
        const file = path.join(directory, name);
        if (isDirectory(file)) {
            if (harness === 'claude' && prefix.length < DEPTH)
                agentsIn(target, harness, file, [...prefix, name]);
        } else if (/\.md$/i.test(name)) addAgent(target, harness, file, prefix);
    }
}

function addAgent(
    target: Target,
    harness: Harness,
    file: string,
    prefix: string[] = [],
): void {
    const { refusals } = target.budget;
    const text = contains(target.boundary, file)
        ? readText(file, target.budget)
        : undefined;
    const markdown = parseMarkdown(text ?? '', file, target.budget);
    // Only Claude Code names an agent by what is in its file.
    if (harness === 'claude' && target.budget.refusals > refusals)
        target.hasUnknownAgent = true;
    const name =
        harness === 'claude'
            ? (asString(markdown.data.name) ?? stem(file))
            : stem(file).replace(/\.agent$/i, '');
    const id = [target.name, ...prefix, name].join(':');
    const other = target.agents.get(id);
    if (typeof other === 'string') return;
    if (other) {
        // Copilot CLI takes the first. In Claude Code either can win, and the other may be the stricter one.
        if (harness === 'claude' && other.path !== file)
            target.agents.set(id, 'another agent of the plugin has its name');
        return;
    }
    if (text === undefined) {
        target.agents.set(id, 'it cannot be read, or leads outside the plugin');
        return;
    }
    try {
        target.agents.set(id, readAgent(harness, id, file, markdown));
        // Claude Code ignores them there.
        if (harness === 'copilot' && markdown.data.hooks !== undefined)
            target.withHooks.push(`agent ${id}`);
    } catch (error) {
        if (!(error instanceof Unusable)) throw error;
        target.agents.set(id, error.message);
    }
}
