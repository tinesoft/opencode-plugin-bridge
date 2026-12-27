import { isUtf8 } from 'node:buffer';
import { lstatSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import path from 'node:path';
import { Budget } from './budget.ts';
import { readCodexSkill } from './codex-frontmatter.ts';
import { readCodexHooks, type CodexHooks } from './codex-hooks.ts';
import type { CodexServers } from './codex-servers.ts';
import { otherParts } from './components.ts';
import {
    contains,
    isDirectory,
    isFile,
    readObject,
    readText,
    record,
} from './files.ts';
import { asString, isRecord, parseYaml } from './frontmatter.ts';
import type { Components, SkillDef, SkippedComponent } from './types.ts';

/** A plugin of Codex CLI, as far as the bridge carries it over. */
export interface CodexPlugin extends Components {
    /** Its MCP servers, before they are made ready to start. */
    declared: CodexServers;
    /** Its hooks, whether the user approved them or not. */
    declaredHooks: CodexHooks;
}

const MANIFESTS = [
    '.codex-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    '.cursor-plugin/plugin.json',
];
const STANDARD = 'https://agent-plugins.org/schemas/';
const CONVERTED = '.codex-plugin/migrated-command-skills';
const DEPTH = 6;
/** How many folders Codex CLI goes through. Links can make far more of them than there are. */
const MAX_FOLDERS = 2_000;
const MAX_NAME = 64;

/**
 * Reads a plugin the way Codex CLI does: skills at any depth, named by their `name` field, and the skills
 * that it made of the plugin's commands when it installed them. Undefined when Codex CLI finds no valid
 * manifest. `isOff` tells which skills the user turned off.
 */
export function loadCodexPlugin(
    root: string,
    fallbackName: string,
    isOff: (id: string, file: string) => boolean,
): CodexPlugin | undefined {
    const budget = new Budget();
    const found = findManifest(root, budget);
    if (!found && !budget.refused) return undefined;
    const { file, manifest, isStandard } = found ?? {
        file: '',
        manifest: {} as Record<string, unknown>,
        isStandard: false,
    };
    const name = asString(manifest.name) ?? fallbackName;
    const { apps, hooks } = isStandard
        ? record(record(manifest.extensions)['com.openai'])
        : manifest;
    const issuesOfHooks: string[] = [];
    // Before any other file can use up the budget: hooks count even when the plugin is refused.
    const declaredHooks = readCodexHooks(
        root,
        { file, hooks, isStandard },
        (value) => manifestPaths(root, value, 'hooks', issuesOfHooks),
        issuesOfHooks,
        budget,
    );
    // The manifest could have named others.
    if (!found) declaredHooks.isIncomplete = true;
    const issues: string[] = [];
    const skills = new Map<string, SkillDef>();
    const skippedSkills: SkippedComponent[] = [];
    const own = isStandard
        ? []
        : manifestPaths(root, manifest.skills, 'skills', issues);
    const folders = own.length ? own : [path.join(root, 'skills')];
    // Its own skills come first: they win over a converted command of the same name.
    const files = folders.flatMap((folder) =>
        skillFiles(folder, isStandard ? 1 : DEPTH, isStandard).map((file) => ({
            file,
            fromCommand: false,
        })),
    );
    if (!isStandard)
        for (const file of skillFiles(path.join(root, CONVERTED), DEPTH))
            files.push({ file, fromCommand: true });
    for (const { file, fromCommand } of files) {
        if (!contains(root, file)) {
            issues.push(`skill leads outside the plugin: ${file}`);
            continue;
        }
        const skill = readSkill(name, file, budget);
        if (typeof skill === 'string') issues.push(`${skill}: ${file}`);
        else if (isOff(skill.id, file))
            skippedSkills.push({
                id: skill.id,
                reason: 'disabled in Codex CLI',
            });
        else if (!skills.has(skill.id))
            skills.set(skill.id, {
                ...skill,
                ...(fromCommand ? { fromCommand } : {}),
            });
        else if (!fromCommand)
            issues.push(`another skill has its name, ${skill.id}: ${file}`);
    }
    const declared = readServers(root, manifest, isStandard, issues, budget);
    const has = (field: unknown, ...names: string[]) =>
        field !== undefined ||
        names.some((item) => isFile(path.join(root, item)));
    issues.push(...issuesOfHooks);
    return {
        name,
        declared,
        declaredHooks,
        skills: [...skills.values()],
        skippedSkills,
        commands: [],
        skippedCommands: leftCommands(
            root,
            name,
            manifest,
            isStandard,
            issues,
            budget,
        ),
        agents: [],
        skippedAgents: [],
        hooks: [],
        skippedHooks: [],
        notCarriedOver: [
            ...(manifest.agents !== undefined ||
            isDirectory(path.join(root, 'agents'))
                ? ['agents']
                : []),
            ...(has(apps, '.app.json') ? ['apps'] : []),
            ...otherParts(root, manifest),
        ],
        issues,
        ...(budget.refused ? { refused: budget.refused } : {}),
    };
}

/** The first manifest there is. As in Codex CLI, one that is no plain file isn't made up for. */
function findManifest(
    root: string,
    budget: Budget,
):
    | { file: string; manifest: Record<string, unknown>; isStandard: boolean }
    | undefined {
    const kind = (name: string) => {
        const entry = lstatSync(path.join(root, name), {
            throwIfNoEntry: false,
        });
        return entry && (entry.isFile() ? 'file' : 'other');
    };
    try {
        const standard = kind('plugin.json');
        if (standard === 'other') return undefined;
        const file = path.join(root, 'plugin.json');
        const own = readObject(file, budget);
        const schema = asString(own?.$schema);
        if (own && schema?.startsWith(STANDARD))
            return schema === `${STANDARD}1.0.0/plugin.schema.json`
                ? { file, manifest: own, isStandard: true }
                : undefined;
        for (const name of MANIFESTS) {
            const folder = path.join(root, path.dirname(name));
            const entry = lstatSync(folder, { throwIfNoEntry: false });
            if (entry && !entry.isDirectory()) return undefined;
            const found = kind(name);
            if (found === undefined) continue;
            const manifest =
                found === 'file'
                    ? readObject(path.join(root, name), budget)
                    : undefined;
            return (
                manifest && {
                    file: path.join(root, name),
                    manifest,
                    isStandard: false,
                }
            );
        }
    } catch {
        // No permission.
    }
    return undefined;
}

/** The paths that a manifest gives, which have to start with `./` and stay inside the plugin. */
function manifestPaths(
    root: string,
    value: unknown,
    field: string,
    issues: string[],
): string[] {
    if (value === undefined || value === null) return [];
    return [value].flat().flatMap((item) => {
        if (
            typeof item !== 'string' ||
            !/^\.\/[^/]/.test(item) ||
            item.split(/[\\/]/).includes('..')
        ) {
            issues.push(
                `"${field}" has an entry that Codex CLI does not take for a path`,
            );
            return [];
        }
        const found = path.join(root, item);
        if (isFile(found) || isDirectory(found)) return [found];
        issues.push(`"${field}" path not found: ${item}`);
        return [found];
    });
}

/** The servers of a plugin, from the one place that Codex CLI takes them from. */
function readServers(
    root: string,
    manifest: Record<string, unknown>,
    isStandard: boolean,
    issues: string[],
    budget: Budget,
): CodexServers {
    if (!isStandard)
        return {
            isStandard,
            servers: ownServers(root, manifest, issues, budget),
            beside: new Map(),
        };
    const servers = standardServers(root, issues, budget);
    const beside = servers.size
        ? readObject(path.join(root, '.codex-plugin/plugin.json'), budget)
        : undefined;
    return {
        isStandard,
        servers,
        // What is wrong with them doesn't matter: the package has its own.
        beside: beside ? ownServers(root, beside, [], budget) : new Map(),
    };
}

/** What Codex CLI's own format has: the manifest's servers, or the file it names, or `.mcp.json`. */
function ownServers(
    root: string,
    { mcpServers: value }: Record<string, unknown>,
    issues: string[],
    budget: Budget,
): Map<string, unknown> {
    const named =
        typeof value === 'string'
            ? manifestPaths(root, value, 'mcpServers', issues)
            : [];
    const file = named[0] ?? path.join(root, '.mcp.json');
    const content = isRecord(value)
        ? value
        : readServerFile(root, file, issues, budget);
    const { mcpServers: inner } = content ?? {};
    return new Map(Object.entries(isRecord(inner) ? inner : (content ?? {})));
}

function standardServers(
    root: string,
    issues: string[],
    budget: Budget,
): Map<string, unknown> {
    const file = path.join(root, 'mcp.json');
    const content = readServerFile(root, file, issues, budget);
    if (!content) return new Map();
    const { $schema: schema, mcpServers: servers, ...rest } = content;
    if (
        schema === `${STANDARD}1.0.0/mcp.schema.json` &&
        isRecord(servers) &&
        !Object.keys(rest).length
    )
        return new Map(Object.entries(servers));
    issues.push(`${file} does not follow the Agent Plugins standard`);
    return new Map();
}

/** As strict as Codex CLI: no comments, no byte order mark. */
function readServerFile(
    root: string,
    file: string,
    issues: string[],
    budget: Budget,
): Record<string, unknown> | undefined {
    if (!isFile(file)) return undefined;
    if (!contains(root, file)) {
        issues.push(`MCP file leads outside the plugin: ${file}`);
        return undefined;
    }
    const text = readText(file, budget);
    if (budget.refused) return undefined;
    try {
        const content: unknown = JSON.parse(text ?? '');
        if (isRecord(content)) return content;
    } catch (error) {
        if (!(error instanceof SyntaxError))
            budget.refuse(file, 'is nested too deep');
    }
    issues.push(`${file} is not a valid MCP file`);
    return undefined;
}

function list(directory: string): Dirent[] {
    try {
        return readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
            a.name < b.name ? -1 : 1,
        );
    } catch {
        return [];
    }
}

/** Every SKILL.md below a folder, also inside another skill. `onlyLast` wants them at the full depth. */
function skillFiles(
    directory: string,
    depth: number,
    onlyLast = false,
    left = { folders: MAX_FOLDERS },
): string[] {
    if (left.folders-- <= 0) return [];
    return list(directory).flatMap((entry) => {
        const file = path.join(directory, entry.name);
        if (entry.name === 'SKILL.md' && isFile(file))
            return onlyLast && depth > 0 ? [] : [file];
        return depth > 0 && !entry.name.startsWith('.') && isDirectory(file)
            ? skillFiles(file, depth - 1, onlyLast, left)
            : [];
    });
}

/** A skill, or why Codex CLI doesn't offer it. */
function readSkill(
    plugin: string,
    file: string,
    budget: Budget,
): SkillDef | string {
    const text = readText(file, budget);
    // What isn't UTF-8 shows as this sign, which a text can also hold.
    if (
        text === undefined ||
        (text.includes('\uFFFD') && !isUtf8(readFileSync(file)))
    )
        return 'skill cannot be read';
    const skill = readCodexSkill(text, file, budget);
    if (typeof skill === 'string') return skill;
    const { description, body } = skill;
    const leaf = skill.name || path.basename(path.dirname(file));
    if (/[\\/\0]/.test(leaf) || [...leaf].length > MAX_NAME)
        return 'skill name is not valid';
    if (!description) return 'skill has no description';
    const { implicit, products } = readPolicy(
        path.join(path.dirname(file), 'agents', 'openai.yaml'),
        budget,
    );
    if (products.length && !products.includes('codex'))
        return 'skill is for other products than Codex CLI';
    return {
        id: `${plugin}:${leaf}`,
        description,
        path: file,
        body,
        // Codex CLI knows none of the other fields, such as `disable-model-invocation`.
        frontmatter: {},
        modelInvocable: implicit,
        userInvocable: true,
    };
}

const PRODUCT = /^(?:chatgpt|codex|atlas|CHATGPT|CODEX|ATLAS)$/;

/**
 * What a skill's `agents/openai.yaml` says about its use. As in Codex CLI, one with a wrong type anywhere in
 * what it reads says nothing, and the skill stays.
 */
function readPolicy(
    file: string,
    budget: Budget,
): { implicit: boolean; products: string[] } {
    const nothing = { implicit: true, products: [] };
    const text = readText(file, budget) ?? '';
    let yaml: unknown;
    try {
        yaml = budget.readYaml(file, text, () => parseYaml(text));
    } catch {
        return nothing;
    }
    const { interface: look, dependencies, policy } = record(yaml);
    const parts = [look, dependencies, policy].map((part) => part ?? {});
    const { allow_implicit_invocation: implicit, products = [] } =
        record(policy);
    if (
        !parts.every(isRecord) ||
        !Array.isArray(record(dependencies).tools ?? []) ||
        !Object.values(record(look)).every(
            (value) => typeof value !== 'object' || value === null,
        ) ||
        !['boolean', 'undefined'].includes(typeof (implicit ?? undefined)) ||
        !Array.isArray(products) ||
        !products.every(
            (item): item is string =>
                typeof item === 'string' && PRODUCT.test(item),
        )
    )
        return nothing;
    return {
        implicit: implicit !== false,
        products: products.map((item) => item.toLowerCase()),
    };
}

interface Command {
    /** The folders it is in, and its file's name. */
    parts: string[];
    file: string;
}

/** The commands that Codex CLI made no skill of, and why. */
function leftCommands(
    root: string,
    plugin: string,
    manifest: Record<string, unknown>,
    isStandard: boolean,
    issues: string[],
    budget: Budget,
): SkippedComponent[] {
    const places =
        isStandard || (manifest.commands ?? undefined) === undefined
            ? [path.join(root, 'commands')]
            : manifestPaths(root, manifest.commands, 'commands', issues);
    const commands = places.flatMap((place) =>
        isFile(place)
            ? commandFile(place, path.basename(place))
            : commandFiles(place),
    );
    const count = new Map<string, number>();
    for (const { parts } of commands)
        count.set(slug(parts), (count.get(slug(parts)) ?? 0) + 1);
    return commands
        .filter(
            ({ parts }) =>
                isStandard ||
                !isFile(path.join(root, CONVERTED, slug(parts), 'SKILL.md')),
        )
        .map(({ parts, file }) => ({
            id: [plugin, ...parts].join(':'),
            reason: isStandard
                ? 'Codex CLI takes no commands from an Agent Plugins package'
                : whyLeft(
                      parts,
                      file,
                      (count.get(slug(parts)) ?? 0) > 1,
                      budget,
                  ),
        }));
}

function commandFile(file: string, name: string, folders: string[] = []) {
    return /.\.md$/.test(name)
        ? [{ parts: [...folders, name.slice(0, -3)], file }]
        : [];
}

function commandFiles(directory: string, folders: string[] = []): Command[] {
    return list(directory).flatMap((entry) => {
        const file = path.join(directory, entry.name);
        // Links are not followed.
        if (entry.isDirectory())
            return commandFiles(file, [...folders, entry.name]);
        return entry.isFile() ? commandFile(file, entry.name, folders) : [];
    });
}

/** The name of the skill that Codex CLI makes of a command. */
const slug = (parts: string[]) =>
    `source-command-${parts.join('-')}`
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase();

/** The parts of a command that Codex CLI looks at when it converts one. It repairs nothing here. */
function readCommand(
    text: string,
    file: string,
    budget: Budget,
): { description?: string; body: string } {
    const start = /^---\r?\n/.exec(text)?.[0].length ?? 0;
    const rest = text.slice(start);
    const end = /\r?\n---(?:\r?\n)?/.exec(rest);
    if (!start || !end) return { body: text };
    const body = rest.slice(end.index + end[0].length);
    const yaml = rest.slice(0, end.index);
    try {
        const data = record(budget.readYaml(file, yaml, () => parseYaml(yaml)));
        return { description: asString(data.description), body };
    } catch {
        return { body };
    }
}

/** By the rules in Codex CLI's source. That there is no skill is what counts, whatever these say. */
function whyLeft(
    parts: string[],
    file: string,
    isTwice: boolean,
    budget: Budget,
): string {
    const text = readText(file, budget);
    if (text === undefined) return 'it cannot be read';
    const { description, body } = readCommand(text, file, budget);
    if (parts.at(-1) === 'README')
        return 'Codex CLI takes no command from a README';
    if (!description) return 'Codex CLI converts none without a description';
    if (slug(parts).length > MAX_NAME) return 'its name is too long';
    if (
        /\$ARGUMENTS|\$\d/.test(body) ||
        (body.includes('{{') && body.includes('}}'))
    )
        return 'Codex CLI converts none that uses arguments';
    if (/! ?`/.test(body))
        return 'Codex CLI converts none that embeds shell commands';
    if (/(?:^|\s)@\S/.test(body))
        return 'Codex CLI converts none that refers to a file with @';
    if (isTwice) return 'another command gets the same name';
    // Codex CLI allows 4000 bytes, with what it writes around the command.
    return Buffer.byteLength(text) > 3500
        ? 'it is too long for Codex CLI'
        : 'Codex CLI made no skill of it. Installing the plugin there again can help';
}
