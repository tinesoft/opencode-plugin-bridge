import { accessSync, constants, readFileSync } from 'node:fs';
import path from 'node:path';
import { withoutPrivate } from '../codex-private.ts';
import { approvedRoot } from '../codex-trust.ts';
import { isFile, readText } from '../files.ts';
import { asString } from '../frontmatter.ts';
import type { BridgedPlugin, HookDef } from '../types.ts';
import { claudeAnswer, copilotAnswer, type Answer } from './answers.ts';
import { waitable } from '../time.ts';
import { codexAnswer } from './codex-answers.ts';
import { powershellFor, withExitCode } from './powershell.ts';
import type { Launch, Processes } from './processes.ts';

export interface Surroundings {
    env: Record<string, string | undefined>;
    projectDir: string;
    sessionID: string;
    timeoutMs?: number;
    signal: AbortSignal;
}

/** Claude Code waits this long for what a hook left running, when that still holds its output. */
const GRACE_MS = 600;

class Unstartable extends Error {}

/** Runs a `command` hook as its harness does, and reads its answer. */
export async function runCommand(
    processes: Processes,
    owner: BridgedPlugin,
    hook: HookDef,
    input: object,
    surroundings: Surroundings,
): Promise<Answer> {
    if (hook.format === 'codex')
        return runApproved(processes, owner, hook, input, surroundings);
    const isClaude = hook.format === 'claude';
    const about = { label: labelOf(hook), key: owner.key };
    const read = isClaude ? claudeAnswer : copilotAnswer;
    let launch: Pick<Launch, 'file' | 'args' | 'cwd' | 'env'>;
    try {
        launch = isClaude
            ? claudeLaunch(owner, hook, surroundings)
            : copilotLaunch(owner, hook, surroundings);
    } catch (error) {
        if (!(error instanceof Unstartable)) throw error;
        return read(hook, about, { error: error.message });
    }
    const { timeoutMs, signal } = surroundings;
    const ending = await processes.run(ownerOf(owner), {
        ...launch,
        input: JSON.stringify(input),
        signal,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(isClaude ? { graceMs: GRACE_MS } : {}),
    });
    // Its plugin was turned off meanwhile, so it has no say any more.
    return signal.aborted ? {} : read(hook, about, ending);
}

/**
 * Runs a `command` hook of Codex CLI, once it is sure that the user's approval still holds. In Codex CLI
 * that takes from the hook's own time. The bridge is slower at it, so the hook gets all of its time here: a guard must
 * not let a call through for the time that its check took.
 */
async function runApproved(
    processes: Processes,
    owner: BridgedPlugin,
    hook: HookDef,
    input: object,
    { env, projectDir, signal, timeoutMs = 0 }: Surroundings,
): Promise<Answer> {
    const text = JSON.stringify(input);
    const file = userShell(env);
    let root: string | undefined;
    try {
        root = await approvedRootOf(hook, signal, timeoutMs);
    } catch (error) {
        if (signal.aborted) return {};
        return codexAnswer(hook, {
            error: error instanceof Error ? error.message : String(error),
        });
    }
    // The plugin is gone, and its hooks with it.
    if (root === undefined || signal.aborted) return {};
    // Nothing may wait from here on: the files could change.
    const ending = await processes.run(ownerOf(owner), {
        ...codexLaunch({ ...owner, root }, hook, { env, projectDir, file }),
        input: text,
        signal,
        timeoutMs,
    });
    return signal.aborted ? {} : codexAnswer(hook, ending);
}

/** What the check of a plugin's files may take at least, however little time a hook has itself. */
const CHECK_MS = 60_000;

/** The folder that a hook of Codex CLI may run from now. */
export async function approvedRootOf(
    { approval }: HookDef,
    signal: AbortSignal,
    timeoutMs = 0,
): Promise<string | undefined> {
    if (!approval) throw new Error('the user has not approved it');
    const limit = AbortSignal.timeout(waitable(Math.max(CHECK_MS, timeoutMs)));
    try {
        return await approvedRoot(approval, AbortSignal.any([signal, limit]));
    } catch (error) {
        if (!limit.aborted) throw error;
        throw new Error('the check of its files took too long', {
            cause: error,
        });
    }
}

/** The same key can be in both stores. */
export const ownerOf = ({ harness, key }: BridgedPlugin) => `${harness}:${key}`;

const texts = (value: unknown) =>
    Array.isArray(value) ? value.map(String) : undefined;

/** The command as its plugin wrote it, so without the values that are filled in. */
export function labelOf({ handler }: HookDef): string {
    const { command, bash, exec, args, url, server, tool, prompt } = handler;
    if (url !== undefined) return String(url);
    if (server !== undefined) return `${String(server)}/${String(tool)}`;
    if (prompt !== undefined) return String(prompt);
    return [exec ?? command ?? bash ?? '', ...(texts(args) ?? [])].join(' ');
}

/** The user's settings for a plugin, sensitive ones included. */
const configOf = ({ userConfig, secrets }: BridgedPlugin) => ({
    ...userConfig,
    ...secrets,
});

function claudeLaunch(
    owner: BridgedPlugin,
    { handler }: HookDef,
    { env, projectDir, sessionID }: Surroundings,
) {
    const command = String(handler.command);
    const args = texts(handler.args);
    const config = configOf(owner);
    const own = {
        CLAUDE_PROJECT_DIR: projectDir,
        CLAUDE_PLUGIN_ROOT: owner.root,
        CLAUDE_PLUGIN_DATA: owner.dataDir,
    };
    const common = {
        cwd: projectDir,
        env: {
            ...env,
            ...own,
            CLAUDECODE: '1',
            CLAUDE_CODE_SESSION_ID: sessionID,
            ...Object.fromEntries(
                Object.entries(config)
                    .filter(([, value]) => value !== undefined)
                    .map(([name, value]) => [
                        `CLAUDE_PLUGIN_OPTION_${name.toUpperCase()}`,
                        String(value),
                    ]),
            ),
        },
    };
    if (args) {
        const fill = (text: string) =>
            text.replace(
                /\$\{(?:user_config\.(\w+)|(\w+))\}/g,
                (whole, option: string | undefined, name: string) => {
                    if (option === undefined)
                        return Object.hasOwn(own, name)
                            ? own[name as keyof typeof own]
                            : whole;
                    const value = asString(config[option]);
                    if (value === undefined)
                        throw new Unstartable(
                            `the plugin's option "${option}" has no value`,
                        );
                    return value;
                },
            );
        return { ...common, file: fill(command), args: args.map(fill) };
    }
    if (command.includes('${user_config.'))
        // The value would be read by the shell.
        throw new Unstartable('it has ${user_config.*} in a shell command');
    if (handler.shell === 'powershell')
        return { ...common, ...powershell(command, env) };
    return {
        ...common,
        file: process.platform === 'win32' ? 'bash' : '/bin/sh',
        args: ['-c', command],
    };
}

/** The variables of Codex CLI for the folders of a plugin. */
const codexPaths = ({
    root,
    dataDir,
}: Pick<BridgedPlugin, 'root' | 'dataDir'>): Record<string, string> => ({
    PLUGIN_ROOT: root,
    CLAUDE_PLUGIN_ROOT: root,
    PLUGIN_DATA: dataDir,
    CLAUDE_PLUGIN_DATA: dataDir,
});

function codexLaunch(
    owner: BridgedPlugin,
    { handler }: HookDef,
    {
        env,
        projectDir,
        file,
    }: Pick<Surroundings, 'env' | 'projectDir'> & { file: string },
) {
    const paths = codexPaths(owner);
    // In the text itself, so also between single quotes.
    const command = Object.entries(paths).reduce(
        (text, [name, value]) => text.replaceAll(`\${${name}}`, () => value),
        String(handler.command),
    );
    return {
        cwd: projectDir,
        env: { ...withoutPrivate(env), ...paths },
        ...(process.platform === 'win32'
            ? {
                  file: powershellFor(env),
                  // Without `-NonInteractive`, as in Codex CLI: a hook can then get its input by `Read-Host`.
                  args: ['-NoProfile', '-Command', withExitCode(command)],
              }
            : { file, args: ['-lc', command] }),
    };
}

/**
 * The shell that the user logs in with, if it is one that Codex CLI knows. That goes by the user database, whatever
 * `$SHELL` says. On macOS most users aren't in its file, so there the variable has to do.
 */
function userShell(env: Surroundings['env']): string {
    const isMac = process.platform === 'darwin';
    const id = String(process.getuid?.());
    const entry = (readText('/etc/passwd') ?? '')
        .split('\n')
        .map((line) => line.split(':'))
        .find((fields) => fields[2] === id);
    const own = entry?.[6]?.trim() ?? (isMac ? env.SHELL : undefined) ?? '';
    const others = isMac ? ['zsh', 'bash'] : ['bash', 'zsh'];
    return (
        [
            ...(/^\/.*\/(?:ba|z)?sh$/.test(own) ? [own] : []),
            ...others.flatMap((name) => [`/bin/${name}`, `/usr/bin/${name}`]),
        ].find(isFile) ?? '/bin/sh'
    );
}

const powershell = (command: string, env: Surroundings['env']) => ({
    file: powershellFor(env),
    args: ['-NoProfile', '-NonInteractive', '-Command', command],
});

/** Copilot CLI's variables for the folders of a plugin. */
export const copilotPaths = ({
    root,
    dataDir,
}: BridgedPlugin): Record<string, string> =>
    Object.fromEntries(
        ['', 'CLAUDE_', 'COPILOT_'].flatMap((prefix) => [
            [`${prefix}PLUGIN_ROOT`, root],
            [`${prefix}PLUGIN_DATA`, dataDir],
        ]),
    );

function copilotLaunch(
    owner: BridgedPlugin,
    { handler, directory }: HookDef,
    { env, projectDir }: Surroundings,
) {
    const plugin = copilotPaths(owner);
    const own: Record<string, string> = {
        ...plugin,
        CLAUDE_PROJECT_DIR: projectDir,
        COPILOT_PROJECT_DIR: projectDir,
    };
    // In the text itself, so also between single quotes.
    const fill = (text: string, values = own) =>
        text.replace(/\$\{(\w+)\}/g, (whole, name: string) =>
            Object.hasOwn(values, name) ? (values[name] ?? whole) : whole,
        );
    const cwd =
        handler.cwd === undefined
            ? owner.root
            : path.resolve(projectDir, fill(String(handler.cwd)));
    const extra = Object.entries((handler.env ?? {}) as Record<string, string>);
    // Without `PLUGIN_DATA`: that is a variable of Agent Plugins' own format.
    const variables = Object.fromEntries(
        Object.entries(own).filter(([name]) => name !== 'PLUGIN_DATA'),
    );
    const common = {
        cwd,
        env: {
            ...env,
            ...variables,
            COPILOT_HOOK_DIR: directory,
            COPILOT_HOOK_DEPTH: '1',
            COPILOT_CLI: '1',
            ...Object.fromEntries(
                extra.map(([name, value]) => [name, fill(value, plugin)]),
            ),
        },
    };
    if (handler.exec !== undefined) {
        const file = fill(String(handler.exec));
        const args = (texts(handler.args) ?? []).map((item) => fill(item));
        const [first, ...more] = [...interpreterOf(file, cwd), file, ...args];
        return { ...common, file: first ?? file, args: more };
    }
    const here = { linux: 'linux', darwin: 'osx', win32: 'windows' }[
        process.platform as string
    ];
    const command = (here && handler[here]) ?? handler.bash ?? handler.command;
    if (command === undefined) {
        if (handler.powershell === undefined)
            throw new Unstartable('it has no command for this system');
        return {
            ...common,
            ...powershell(fill(String(handler.powershell)), env),
        };
    }
    return {
        ...common,
        file: process.platform === 'win32' ? 'bash' : '/bin/bash',
        args: ['-c', throughInterpreter(fill(String(command)), cwd)],
    };
}

/**
 * Copilot CLI makes a script that isn't executable so. The bridge doesn't change a store: it starts the
 * program that the script's first line names.
 */
function interpreterOf(file: string, cwd: string): string[] {
    const target = path.resolve(cwd, file);
    if (!/[\\/]/.test(file) || process.platform === 'win32' || !isFile(target))
        return [];
    try {
        accessSync(target, constants.X_OK);
        return [];
    } catch {
        let line: string | undefined;
        try {
            [line] = readFileSync(target, 'latin1').split(/\r?\n/, 1);
        } catch {
            return [];
        }
        // In two steps: one pattern for all of it takes ages for a long line.
        const text = (line ?? '').trimEnd();
        const [start = '', program] = /^#!\s*(\S+)/.exec(text) ?? [];
        const rest = text.slice(start.length).replace(/^[ \t]+/, '');
        if (program === undefined || rest.includes('\r')) return ['/bin/sh'];
        return rest ? [program, rest] : [program];
    }
}

/** The same for the script that a shell command begins with. */
function throughInterpreter(command: string, cwd: string): string {
    const [, quoted, single, plain] =
        /^\s*(?:"([^"$`\\]+)"|'([^']+)'|([^\s"'$`\\;&|<>()]+))/.exec(command) ??
        [];
    const program = quoted ?? single ?? plain;
    const interpreter = program ? interpreterOf(program, cwd) : [];
    return [
        ...interpreter.map((item) => `'${item.replaceAll("'", `'\\''`)}'`),
        command.trimStart(),
    ].join(' ');
}
