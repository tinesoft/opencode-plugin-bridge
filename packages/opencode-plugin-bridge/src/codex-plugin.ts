import { isUtf8 } from 'node:buffer';
import { lstatSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import path from 'node:path';
import { Budget } from './budget.ts';
import { readCodexSkill } from './codex-frontmatter.ts';
import { otherParts } from './components.ts';
import {
    contains,
    isDirectory,
    isFile,
    readObject,
    readText,
    record,
} from './files.ts';
import {
    asString,
    isRecord,
    parseYaml,
    Refused,
    REFUSED,
} from './frontmatter.ts';
import type { Components, SkillDef, SkippedComponent } from './types.ts';

/** A plugin of Codex CLI, as far as the bridge carries it over. */
export interface CodexPlugin extends Components {
    /** Whether it is an Agent Plugins package, which Codex CLI reads by other rules. */
    isStandard: boolean;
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
    if (!found) return undefined;
    const { manifest, isStandard } = found;
    const name = asString(manifest.name) ?? fallbackName;
    const issues: string[] = [];
    const skills = new Map<string, SkillDef>();
    const skippedSkills: SkippedComponent[] = [];
    const declared = isStandard
        ? []
        : manifestPaths(root, manifest.skills, 'skills', issues);
    const folders = declared.length ? declared : [path.join(root, 'skills')];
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
    const { apps, hooks } = isStandard
        ? record(record(manifest.extensions)['com.openai'])
        : manifest;
    const has = (field: unknown, ...names: string[]) =>
        field !== undefined ||
        names.some((item) => isFile(path.join(root, item)));
    return {
        name,
        isStandard,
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
            ...((
                isStandard
                    ? has(undefined, 'mcp.json')
                    : has(manifest.mcpServers, '.mcp.json')
            )
                ? ['MCP servers']
                : []),
            ...((isStandard ? has(hooks) : has(hooks, 'hooks/hooks.json'))
                ? ['hooks']
                : []),
            ...otherParts(root, manifest),
        ],
        issues,
    };
}

/** The first manifest there is. As in Codex CLI, one that is no plain file isn't made up for. */
function findManifest(
    root: string,
    budget: Budget,
): { manifest: Record<string, unknown>; isStandard: boolean } | undefined {
    const kind = (name: string) => {
        const entry = lstatSync(path.join(root, name), {
            throwIfNoEntry: false,
        });
        return entry && (entry.isFile() ? 'file' : 'other');
    };
    try {
        const standard = kind('plugin.json');
        if (standard === 'other') return undefined;
        const own = readObject(path.join(root, 'plugin.json'), budget);
        const schema = asString(own?.$schema);
        if (own && schema?.startsWith(STANDARD))
            return schema === `${STANDARD}1.0.0/plugin.schema.json`
                ? { manifest: own, isStandard: true }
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
            return manifest && { manifest, isStandard: false };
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
        return 'skill cannot be read, or is too large';
    const skill = readCodexSkill(text, budget);
    if (typeof skill === 'string') return skill;
    const { description, body } = skill;
    const leaf = skill.name || path.basename(path.dirname(file));
    if (/[\\/\0]/.test(leaf) || [...leaf].length > MAX_NAME)
        return 'skill name is not valid';
    if (!description) return 'skill has no description';
    const policy = readPolicy(
        path.join(path.dirname(file), 'agents', 'openai.yaml'),
        budget,
    );
    // It could keep the skill from the model.
    if (!policy)
        return 'skill is left out, since its openai.yaml is too large or nested too deep';
    const { implicit, products } = policy;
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
 * what it reads says nothing, and the skill stays. Undefined for one that is refused.
 */
function readPolicy(
    file: string,
    budget: Budget,
): { implicit: boolean; products: string[] } | undefined {
    const nothing = { implicit: true, products: [] };
    if (!isFile(file)) return nothing;
    const text = readText(file, budget);
    if (text === undefined || !budget.allowsYaml(text.length)) return undefined;
    let yaml: unknown;
    try {
        yaml = parseYaml(text);
    } catch (error) {
        return error instanceof Refused ? undefined : nothing;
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

/**
 * The parts of a command that Codex CLI looks at when it converts one. It repairs nothing here. Undefined
 * for one that is refused.
 */
function readCommand(
    text: string,
    budget: Budget,
): { description?: string; body: string } | undefined {
    const start = /^---\r?\n/.exec(text)?.[0].length ?? 0;
    const rest = text.slice(start);
    const end = /\r?\n---(?:\r?\n)?/.exec(rest);
    if (!start || !end) return { body: text };
    const body = rest.slice(end.index + end[0].length);
    if (!budget.allowsYaml(end.index)) return undefined;
    try {
        const data = record(parseYaml(rest.slice(0, end.index)));
        return { description: asString(data.description), body };
    } catch (error) {
        return error instanceof Refused ? undefined : { body };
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
    if (text === undefined) return 'it cannot be read, or is too large';
    const command = readCommand(text, budget);
    if (!command) return REFUSED;
    const { description, body } = command;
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
