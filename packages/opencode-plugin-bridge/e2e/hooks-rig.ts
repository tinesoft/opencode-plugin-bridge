import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Rig, type ModelRequest, type Step } from './rig.ts';

export type Cli = 'claude' | 'copilot';

/** What a session with the scripted model came to. */
export interface Session {
    /** What the model got back from its tools. */
    results: string[];
    /** All other text that it got after its first answer, and with the prompt. */
    texts: string[];
    /** The requests of the main loop. */
    requests: ModelRequest[];
    /** What the hooks were given, by name. */
    inputs: { name: string; input: Record<string, unknown>; env: string }[];
}

/** What a tool's answer says, also when opencode has wrapped it as an error. */
const messageOf = (text: string): string =>
    text.startsWith('{"error":') ? JSON.parse(text).error.message : text;

const textsIn = (content: unknown): string[] =>
    typeof content === 'string'
        ? [content]
        : Array.isArray(content)
          ? content.flatMap((part: { text?: unknown }) =>
                typeof part.text === 'string' ? [part.text] : [],
            )
          : [];

const isSubagent = ({ messages }: ModelRequest) =>
    messages
        .filter(({ role }) => role === 'user')
        .slice(0, 3)
        .flatMap(({ content }) => textsIn(content))
        .some((text) => text.includes('SUBTASK'));

/** Whether a model is asked by a `prompt` or `agent` hook, whose check has THECHECK in it. */
export const isCheck = ({ system, messages }: ModelRequest) => {
    const first = messages.find(({ role }) => role === 'user')?.content;
    return (
        /You are (evaluating|verifying) a/.test(JSON.stringify(system) ?? '') ||
        textsIn(first).some((text) => text.includes('THECHECK'))
    );
};

/** Runs the same plugin in its own CLI and in opencode, with the same answers of the model. */
export class HookRig extends Rig {
    /** The answers for a subagent, whose task has the word SUBTASK in it. */
    subagent: Step[] = [];
    /** Answers the model that a hook asks. */
    check?: (request: ModelRequest) => Step;
    protected changes = 0;
    protected readonly records = path.join(this.root, 'records');

    constructor(
        readonly harness: Cli,
        extra: NodeJS.ProcessEnv = {},
    ) {
        super({ COPILOT_HOOK_ALLOW_LOCALHOST: '1', ...extra });
        const records = this.records.replaceAll('\\', '/');
        this.write(
            'record.sh',
            `#!/bin/sh
# record.sh NAME [OUTPUT] [CODE]: keeps what a hook is given, and answers.
mkdir -p "${records}"
file="${records}/$(date +%s%N)-$1-$$"
cat > "$file.part"; env > "$file.env"; mv "$file.part" "$file.in"
[ -n "$2" ] && printf '%s' "$2"
exit "\${3:-0}"
`,
        );
    }

    /** The command of a hook that keeps its input under a name, and gives this answer. */
    record(name: string, answer?: object | string, code = 0): string {
        const text =
            typeof answer === 'object'
                ? JSON.stringify(answer)
                : (answer ?? '');
        return `sh ${this.root.replaceAll('\\', '/')}/record.sh ${name} '${text}' ${code}`;
    }

    get key(): string {
        return 'demo@market';
    }

    async install(hooks: object, files: Record<string, object | string> = {}) {
        this.write('market/.claude-plugin/marketplace.json', {
            name: 'market',
            owner: { name: 'Test' },
            plugins: [
                { name: 'demo', source: './demo', description: 'A test' },
            ],
        });
        this.setHooks(hooks, files);
        await this.cli(
            this.harness,
            'plugin',
            'marketplace',
            'add',
            `${this.root}/market`,
        );
        await this.cli(this.harness, 'plugin', 'install', this.key);
        await this.startModel();
    }

    /** Puts other hooks in the plugin, which both CLIs read in place. */
    setHooks(hooks: object, files: Record<string, object | string> = {}): void {
        rmSync(path.join(this.root, 'market/demo'), {
            recursive: true,
            force: true,
        });
        const isClaude = this.harness === 'claude';
        this.write(
            `market/demo/${isClaude ? '.claude-plugin/' : ''}plugin.json`,
            { name: 'demo', version: '1.0.0', description: 'A test' },
        );
        this.write(
            `market/demo/${isClaude ? 'hooks/' : ''}hooks.json`,
            isClaude ? { hooks } : { version: 1, hooks },
        );
        this.write(
            `market/demo/skills/n${++this.changes}/SKILL.md`,
            '---\ndescription: d\n---\nx',
        );
        for (const [file, content] of Object.entries(files))
            this.write(`market/demo/${file}`, content);
    }

    private get settings(): string {
        return path.join(
            this.root,
            'home',
            this.harness === 'claude' ? '.claude' : '.copilot',
            'settings.json',
        );
    }

    /** Waits until opencode has the hooks that were put in last. */
    async reload(): Promise<void> {
        const text = readFileSync(this.settings, 'utf8');
        this.write(path.relative(this.root, this.settings), `${text}\n`);
        while (!(await this.skills()).includes(`demo:n${this.changes}`))
            await new Promise((resolve) => setTimeout(resolve, 50));
    }

    protected begin(steps: Step[]): () => Session {
        rmSync(this.records, { recursive: true, force: true });
        const left = [...steps];
        const ofSubagent = [...this.subagent];
        this.model.requests.length = 0;
        this.model.script = (request) =>
            isCheck(request)
                ? (this.check?.(request) ?? 'no verdict')
                : request.tools?.length
                  ? ((isSubagent(request) ? ofSubagent : left).shift() ??
                    'done')
                  : 'untitled';
        return () => {
            const requests = this.model.requests.filter(
                (request) =>
                    request.tools?.length &&
                    !isSubagent(request) &&
                    !isCheck(request),
            );
            const messages = requests.at(-1)?.messages ?? [];
            return {
                requests,
                results: messages.flatMap(({ role, content }) =>
                    role === 'tool'
                        ? [messageOf(String(content))]
                        : (Array.isArray(content) ? content : []).flatMap(
                              (part: { type?: string; content?: unknown }) =>
                                  part.type === 'tool_result'
                                      ? [
                                            typeof part.content === 'string'
                                                ? part.content
                                                : JSON.stringify(part.content),
                                        ]
                                      : [],
                          ),
                ),
                texts: messages
                    .filter(({ role }) => role !== 'tool')
                    .flatMap(({ content }) => textsIn(content)),
                inputs: this.inputs(),
            };
        };
    }

    inputs(): Session['inputs'] {
        if (!existsSync(this.records)) return [];
        return readdirSync(this.records)
            .filter((name) => name.endsWith('.in'))
            .sort()
            .map((file) => {
                const base = path.join(this.records, file.slice(0, -3));
                return {
                    name: file.split('-')[1] ?? '',
                    input: JSON.parse(readFileSync(`${base}.in`, 'utf8')),
                    env: readFileSync(`${base}.env`, 'utf8'),
                };
            });
    }

    /** One prompt in the plugin's own CLI. */
    async inCli(...steps: Step[]): Promise<Session> {
        const end = this.begin(steps);
        await this.promptCli(this.harness, 'hi');
        return end();
    }

    /** One prompt in opencode, until it is idle again. */
    async inOpencode(...steps: Step[]): Promise<Session & { id: string }> {
        const id = await this.newSession();
        return { id, ...(await this.goOn(id, ...steps)) };
    }

    newSession = async (agent?: string, model?: string): Promise<string> =>
        (
            await this.api<{ id: string }>('POST', '/api/session', {
                location: { directory: this.project },
                ...(agent ? { agent } : {}),
                ...(model ? { model: { providerID: 'stub', id: model } } : {}),
            })
        ).id;

    async goOn(id: string, ...steps: Step[]): Promise<Session> {
        const end = this.begin(steps);
        const before = await this.busySince(id);
        await this.api('POST', `/api/session/${id}/prompt`, { text: 'hi' });
        await this.untilIdle(id, before);
        return end();
    }

    private times = async (id: string) =>
        (
            await this.api<{ time: { busy?: number; idle?: number } }>(
                'GET',
                `/api/session/${id}`,
            )
        ).time;

    /** When the last turn of a session began. */
    busySince = async (id: string): Promise<number> =>
        (await this.times(id)).busy ?? 0;

    /** Waits for the end of a turn that began after `before`: a prompt is taken before its turn begins. */
    async untilIdle(id: string, before = 0): Promise<void> {
        for (;;) {
            const { busy = 0, idle = 0 } = await this.times(id);
            if (busy > before && idle >= busy) return;
            await new Promise((resolve) => setTimeout(resolve, 30));
        }
    }
}
