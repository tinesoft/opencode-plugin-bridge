import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { HookRig, type Session } from './hooks-rig.ts';
import type { Step } from './rig.ts';

interface Message {
    id?: number;
    method?: string;
    params?: Record<string, unknown>;
    result?: Record<string, unknown>;
    error?: unknown;
}

/** What the server of Codex CLI can be asked, and what it has told. */
export interface CodexApp {
    call: (method: string, params: object) => Promise<Record<string, unknown>>;
    until: (method: string) => Promise<void>;
}

/** A hook, as Codex CLI lists it. */
export interface ListedHook {
    key: string;
    /** Both hashes, joined by a slash. */
    currentHash: string;
    trustStatus: string;
}

const ROOT = 'home/.codex/plugins/cache/market/demo/1.0.0';

/**
 * Runs the same Codex CLI plugin in that and in opencode. Its hooks are approved in the real CLI, in the same way
 * as its `/hooks` does.
 */
export class CodexRig extends HookRig {
    readonly store = path.join(this.root, ROOT);
    readonly config = path.join(this.root, 'home/.codex/config.toml');

    constructor(extra: NodeJS.ProcessEnv = {}) {
        super('claude', extra);
    }

    override async install(
        hooks: object,
        files: Record<string, object | string> = {},
    ): Promise<void> {
        const names = ['demo', 'marker'];
        this.write('market/.agents/plugins/marketplace.json', {
            name: 'market',
            plugins: names.map((name) => ({
                name,
                source: { source: 'local', path: `./${name}` },
            })),
        });
        for (const name of names)
            this.write(`market/${name}/.codex-plugin/plugin.json`, {
                name,
                version: '1.0.0',
                description: 'A test',
            });
        const add = ['plugin', 'marketplace', 'add', `${this.root}/market`];
        await this.cli('codex', ...add);
        for (const name of names)
            await this.cli('codex', 'plugin', 'add', `${name}@market`);
        await this.startModel();
        this.setHooks(hooks, files);
    }

    /** Puts other hooks in the installed plugin, and takes back every approval. */
    override setHooks(
        hooks: object | string,
        files: Record<string, object | string> = {},
    ): void {
        rmSync(this.store, { recursive: true, force: true });
        const manifest = { name: 'demo', version: '1.0.0', description: 'd' };
        this.write(`${ROOT}/.codex-plugin/plugin.json`, manifest);
        this.write(
            `${ROOT}/hooks/hooks.json`,
            typeof hooks === 'string' ? hooks : { hooks },
        );
        for (const [file, content] of Object.entries(files))
            this.write(`${ROOT}/${file}`, content);
        const [kept = ''] = readFileSync(this.config, 'utf8').split(
            /^\[hooks\.state/m,
        );
        this.write(path.relative(this.root, this.config), kept);
    }

    /** Waits until opencode has read the hooks and approvals as they are now. */
    override async reload(): Promise<void> {
        const id = `n${++this.changes}`;
        this.write(
            `home/.codex/plugins/cache/market/marker/1.0.0/skills/${id}/SKILL.md`,
            `---\nname: ${id}\ndescription: d\n---\nx`,
        );
        const text = readFileSync(this.config, 'utf8');
        this.write(path.relative(this.root, this.config), `${text}\n`);
        while (!(await this.skills()).includes(`marker:${id}`))
            await new Promise((resolve) => setTimeout(resolve, 50));
    }

    /** Uses the server of the real CLI. */
    async app<Value>(use: (app: CodexApp) => Promise<Value>): Promise<Value> {
        const child = this.codexServer();
        const waiting = new Map<number, (message: Message) => void>();
        const told: string[] = [];
        const send = (message: object) =>
            child.stdin?.write(`${JSON.stringify(message)}\n`);
        if (!child.stdout) throw new Error('no output');
        const onLine = (line: string) => {
            const message = JSON.parse(line) as Message;
            const { id, method } = message;
            if (method) told.push(method);
            // It asks for an approval.
            if (method && id !== undefined)
                send({ id, result: { decision: 'accept' } });
            else if (id !== undefined) waiting.get(id)?.(message);
        };
        // Not with `readline`, which also ends a line at U+2028. That can be in a command.
        let rest = '';
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
            const lines = (rest + chunk).split('\n');
            rest = lines.pop() ?? '';
            lines.filter(Boolean).forEach(onLine);
        });
        const call: CodexApp['call'] = async (method, params) => {
            const id = waiting.size + 1;
            const answer = new Promise<Message>((resolve) =>
                waiting.set(id, resolve),
            );
            send({ id, method, params });
            const { result, error } = await answer;
            if (error) throw new Error(`${method}: ${JSON.stringify(error)}`);
            return result ?? {};
        };
        const until = async (method: string) => {
            for (;;) {
                const index = told.indexOf(method);
                if (index >= 0) return void told.splice(0, index + 1);
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
        };
        const closed = new Promise((resolve) => child.on('close', resolve));
        try {
            await call('initialize', {
                clientInfo: { name: 'e2e', version: '0' },
                capabilities: { experimentalApi: true },
            });
            send({ method: 'initialized' });
            return await use({ call, until });
        } finally {
            child.stdin?.end();
            const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
            await closed;
            clearTimeout(timer);
        }
    }

    private readonly listed = async ({ call }: CodexApp) => {
        const { data } = await call('hooks/list', { cwds: [this.project] });
        return (data as { hooks: ListedHook[] }[])[0]?.hooks ?? [];
    };

    /** The hooks that the real CLI finds. */
    listHooks = (): Promise<ListedHook[]> => this.app(this.listed);

    /** Approves the hooks as they are now, as the user does in the real CLI. */
    async approve(which: (key: string) => boolean = () => true) {
        await this.app(async (app) => {
            const hooks = await this.listed(app);
            const value = Object.fromEntries(
                hooks
                    .filter(({ key }) => which(key))
                    .map(({ key, currentHash }) => {
                        const [trusted_hash, trusted_content_hash] =
                            currentHash.split('/');
                        return [key, { trusted_hash, trusted_content_hash }];
                    }),
            );
            await app.call('config/batchWrite', {
                edits: [
                    { keyPath: 'hooks.state', value, mergeStrategy: 'upsert' },
                ],
                reloadUserConfig: true,
            });
        });
    }

    /** One prompt in the real CLI. */
    override async inCli(...steps: Step[]): Promise<Session> {
        return this.inCodex([], ...steps);
    }

    async inCodex(flags: string[], ...steps: Step[]): Promise<Session> {
        const end = this.begin(steps);
        await this.codexPrompt('hi', ...flags);
        return end();
    }

    /** A session in the server of the real CLI, which can do more than one prompt. */
    async inApp(
        steps: Step[],
        use: (app: CodexApp, threadId: string) => Promise<void>,
        settings: object = {},
    ): Promise<Session> {
        const end = this.begin(steps);
        await this.app(async (app) => {
            const { thread } = await app.call('thread/start', {
                cwd: this.project,
                approvalPolicy: 'never',
                sandbox: 'danger-full-access',
                ...settings,
            });
            await use(app, (thread as { id: string }).id);
        });
        return end();
    }

    /** Whether a hook has made this file, which is removed then. */
    ran(name: string): boolean {
        const file = path.join(this.root, name);
        const isThere = existsSync(file);
        rmSync(file, { force: true });
        return isThere;
    }
}

export const say = (threadId: string, text = 'hi') => ({
    threadId,
    input: [{ type: 'text', text, text_elements: [] }],
});
