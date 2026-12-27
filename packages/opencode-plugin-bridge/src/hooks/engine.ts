import { homedir } from 'node:os';
import { codexMatcher } from '../codex-matcher.ts';
import { record } from '../files.ts';
import { isRecord } from '../frontmatter.ts';
import type { BridgedPlugin, HookDef, HookType } from '../types.ts';
import { noAnswer, type Answer } from './answers.ts';
import { labelOf, ownerOf, runCommand, type Surroundings } from './command.ts';
import { runHttp } from './http.ts';
import { matchesRule, matchesSubject, type Subject } from './match.ts';
import { Processes } from './processes.ts';
import type { TheirCall } from './tools.ts';

/** A moment at which hooks can run. */
export interface Moment {
    /** Its event, in Claude Code's words. */
    name: string;
    sessionID: string;
    /** What matchers are compared with. Without it they don't count. */
    subject?: Subject;
    /** The tool call it is about. */
    call?: TheirCall;
    /** Counts every `if` as a match, for a call that can't be told in the harness's words. */
    ignoresRules?: boolean;
    /** Types of hook that don't run this time. */
    without?: HookType[];
    /** Where it happens in opencode: the session, and the one that all of it belongs to. */
    source?: { sessionID: string; root: string };
    /** Ends the hooks early, such as when opencode ends. */
    signal?: AbortSignal;
}

export interface Outcome extends Answer {
    hook: HookDef;
    owner: BridgedPlugin;
    /** What to call the hook towards the model. */
    label: string;
}

/** The part of a hook's input that depends on its harness. */
export type Payload = (hook: HookDef) => object | Promise<object>;

export type Runner = (
    owner: BridgedPlugin,
    hook: HookDef,
    input: object,
    surroundings: Surroundings & { moment: Moment },
) => Promise<Answer>;

/** Seconds, per type and event, when a hook says nothing itself. */
function timeoutOf({ format, moment, type, handler }: HookDef): number {
    const own = handler.timeoutSec ?? handler.timeout;
    if (typeof own === 'number') return own;
    if (format !== 'claude') return 30;
    if (type === 'prompt') return 30;
    if (type === 'agent') return 60;
    return moment === 'UserPromptSubmit' || moment === 'Interrupt' ? 30 : 600;
}

/** Claude Code runs the same hook of a plugin once, however often it is declared. */
const identity = ({ type, handler }: HookDef) => {
    const {
        command,
        args,
        url,
        prompt,
        server,
        tool,
        input,
        if: rule,
    } = handler;
    return JSON.stringify([
        ...[type, command, args, url, prompt, server, tool, input, rule],
    ]);
};

/** How many `async` hooks Codex CLI runs at once. */
const MAX_ASYNC = 8;

/** Whether the matcher of a Codex CLI hook covers a subject. */
const covers = ({ matcher }: HookDef, subject?: Subject): boolean => {
    const matches = codexMatcher(matcher);
    return (
        !subject ||
        [subject.name, ...(subject.also ?? [])].some((name) => matches?.(name))
    );
};

/** Finds the hooks of a moment and runs them, in the order and with the time their harness gives them. */
export class Engine {
    readonly processes = new Processes();
    private readonly running = new Map<string, AbortController>();
    /** The `async` hooks of Codex CLI that run now. */
    private readonly background = new Set<Promise<void>>();
    private readonly runners: Partial<Record<HookType, Runner>>;
    private isStopped = false;

    constructor(
        private readonly plugins: () => BridgedPlugin[],
        private readonly projectDir: string,
        private readonly env: Record<string, string | undefined>,
        /** Tells the user what went wrong. It must not print a secret. */
        private readonly warn: (text: string) => void,
        runners: Partial<Record<HookType, Runner>> = {},
    ) {
        this.runners = {
            command: (owner, hook, input, surroundings) =>
                runCommand(this.processes, owner, hook, input, surroundings),
            http: runHttp,
            ...runners,
        };
    }

    /** The hooks that a moment starts, by plugin, in the order that they have there. */
    matching(
        harness: BridgedPlugin['harness'],
        moment: Moment,
    ): { owner: BridgedPlugin; hook: HookDef }[] {
        const { name, subject, call, ignoresRules, without = [] } = moment;
        const places = { directory: this.projectDir, home: homedir() };
        return this.plugins()
            .filter((owner) => owner.harness === harness)
            .flatMap((owner) => {
                const seen = new Set<string>();
                return owner.hooks
                    .filter((hook) => {
                        const { format, matcher, handler } = hook;
                        const rule = handler.if;
                        if (format === 'codex')
                            return (
                                hook.moment === name && covers(hook, subject)
                            );
                        const seenAs =
                            format === 'pascal' || !subject
                                ? subject
                                : format === 'camel'
                                  ? {
                                        ...subject,
                                        name: subject.alias ?? subject.name,
                                    }
                                  : subject;
                        const matches =
                            hook.moment === name &&
                            !without.includes(hook.type) &&
                            (!seenAs ||
                                matchesSubject(format, matcher, seenAs)) &&
                            // Without a tool, such a hook never runs.
                            (harness !== 'claude' ||
                                ignoresRules === true ||
                                rule === undefined ||
                                rule === '' ||
                                (call !== undefined &&
                                    matchesRule(
                                        String(rule),
                                        { ...call, input: record(call.input) },
                                        places,
                                    )));
                        if (!matches || harness !== 'claude') return matches;
                        const id = identity(hook);
                        return !seen.has(id) && Boolean(seen.add(id));
                    })
                    .map((hook) => ({ owner, hook }));
            });
    }

    /**
     * Runs hooks of Claude Code, all at once. The outcomes come in the order in which the hooks ended,
     * without those of hooks that go on by themselves: `later` gets these.
     */
    async claude(
        moment: Moment,
        payload: Payload,
        later: (outcome: Outcome) => void = () => undefined,
    ): Promise<Outcome[]> {
        const found = this.matching('claude', moment);
        const outcomes: Outcome[] = [];
        await Promise.all(
            found.map(async ({ owner, hook }) => {
                const { async, asyncRewake } = hook.handler;
                const running = this.run(owner, hook, moment, payload);
                if (hook.type === 'command' && (async || asyncRewake))
                    void running.then(later);
                else outcomes.push(await running);
            }),
        );
        return outcomes;
    }

    /**
     * Runs hooks of Codex CLI, all at once. The outcomes come in the order in which the hooks are declared,
     * without those of `async` hooks: `later` gets these. `input` is from the last hook that ended with one.
     */
    async codex(
        moment: Moment,
        payload: Payload,
        later: (outcome: Outcome) => void = () => undefined,
    ): Promise<{ outcomes: Outcome[]; input?: Outcome }> {
        let input: Outcome | undefined;
        const outcomes = await Promise.all(
            this.matching('codex', moment).map(async ({ owner, hook }) => {
                const { signal } = this.controllerOf(owner);
                const run = () => this.run(owner, hook, moment, payload);
                const isOn = () =>
                    !signal.aborted &&
                    this.matching('codex', moment).some(
                        (now) =>
                            ownerOf(now.owner) === ownerOf(owner) &&
                            now.hook.approval?.key === hook.approval?.key,
                    );
                if (
                    hook.handler.async === true &&
                    moment.name !== 'SessionEnd'
                ) {
                    void this.inTurn(run, isOn).then(
                        (outcome) => outcome && later(outcome),
                    );
                    return [];
                }
                const outcome = await run();
                if (outcome.input !== undefined) input = outcome;
                return [outcome];
            }),
        );
        return { outcomes: outcomes.flat(), ...(input ? { input } : {}) };
    }

    /**
     * Runs what goes on by itself, not too much of it at once. What has waited may have been turned off since. The end of
     * the others is what gives it a place then, so it has to look.
     */
    private async inTurn<T>(
        run: () => Promise<T>,
        isOn: () => boolean,
    ): Promise<T | undefined> {
        while (this.background.size >= MAX_ASYNC)
            await Promise.race(this.background);
        if (!isOn()) return undefined;
        const running = run();
        const done = running.then(() => undefined);
        this.background.add(done);
        try {
            return await running;
        } finally {
            this.background.delete(done);
        }
    }

    /** Runs hooks of Copilot CLI one after the other. `next` can end that, and changes their input. */
    async copilot(
        moment: () => Moment,
        payload: Payload,
        next: (outcome: Outcome) => boolean = () => true,
    ): Promise<void> {
        const found = this.matching('copilot', moment()).map((item) => ({
            ...item,
            signal: this.controllerOf(item.owner).signal,
        }));
        for (const { owner, hook, signal } of found) {
            // It was turned off while an earlier one ran, if only for a while.
            if (signal.aborted || !running(this.plugins()).has(ownerOf(owner)))
                continue;
            if (!next(await this.run(owner, hook, moment(), payload))) return;
        }
    }

    /** Ends what plugins have running that are off now, or whose hooks are. */
    keepOnly(plugins: BridgedPlugin[]): void {
        const kept = running(plugins);
        for (const [owner, controller] of this.running)
            if (!kept.has(owner)) {
                controller.abort();
                this.running.delete(owner);
                this.processes.stop(owner);
            }
    }

    /** For good: no hook starts any more. */
    stop(): void {
        this.isStopped = true;
        this.keepOnly([]);
        this.processes.stop();
    }

    /** Ends the hooks of a plugin once it is turned off. One that is on again gets another. */
    private controllerOf(owner: BridgedPlugin): AbortController {
        const id = ownerOf(owner);
        const controller = this.running.get(id) ?? new AbortController();
        if (this.isStopped) controller.abort();
        else this.running.set(id, controller);
        return controller;
    }

    /** Runs one hook. It never throws: when it can't run, its harness says what that means (ADR 0007). */
    async run(
        owner: BridgedPlugin,
        hook: HookDef,
        moment: Moment,
        payload: Payload,
    ): Promise<Outcome> {
        const controller = this.controllerOf(owner);
        const run = this.runners[hook.type];
        const label = labelOf(hook);
        const failed = (why: string) =>
            noAnswer(hook, { label, key: owner.key }, why);
        // An `async` one may take as long as it likes.
        const isFree = hook.format === 'claude' && hook.handler.async === true;
        let answer: Answer;
        try {
            const input = await payload(hook);
            answer = controller.signal.aborted
                ? {}
                : run
                  ? await run(owner, hook, input, {
                        env: this.env,
                        projectDir: this.projectDir,
                        sessionID: moment.sessionID,
                        signal: moment.signal
                            ? AbortSignal.any([
                                  controller.signal,
                                  moment.signal,
                              ])
                            : controller.signal,
                        ...(isFree
                            ? {}
                            : { timeoutMs: timeoutOf(hook) * 1000 }),
                        moment,
                    })
                  : failed('the bridge cannot run this type');
        } catch (error) {
            answer = controller.signal.aborted
                ? {}
                : failed(
                      error instanceof Error ? error.message : String(error),
                  );
        }
        // All of it is for the model, the user or the log, but for the input of a tool.
        const { input, ...texts } = answer;
        const clean = withoutSecrets(owner, texts);
        if (clean.failure !== undefined && !controller.signal.aborted)
            this.warn(
                `the ${hook.event} hook of ${owner.key} failed: ${clean.failure}`,
            );
        return {
            ...clean,
            ...(input === undefined ? {} : { input }),
            hook,
            owner,
            label,
        };
    }
}

/** The plugins that have hooks to run. */
const running = (plugins: BridgedPlugin[]) =>
    new Set(plugins.filter(({ hooks }) => hooks.length > 0).map(ownerOf));

/** What a hook said without the plugin's sensitive values, in every text of it. */
export function withoutSecrets<T>(
    { secrets }: Pick<BridgedPlugin, 'secrets'>,
    said: T,
): T {
    const values = Object.values(secrets)
        .map(String)
        .filter(Boolean)
        // A longer one first: it can hold another.
        .sort((a, b) => b.length - a.length);
    const clean = (value: unknown): unknown => {
        if (typeof value === 'string')
            return values.reduce(
                (text, secret) => text.replaceAll(secret, '***'),
                value,
            );
        if (Array.isArray(value)) return value.map(clean);
        return isRecord(value)
            ? Object.fromEntries(
                  Object.entries(value).map(([key, item]) => [
                      String(clean(key)),
                      clean(item),
                  ]),
              )
            : value;
    };
    return (values.length ? clean(said) : said) as T;
}
