import { execFile, spawn, type ChildProcess } from 'node:child_process';
import {
    mkdirSync,
    mkdtempSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const PACKAGE = path.resolve(fileURLToPath(import.meta.url), '../..');
/** The CLIs of the harnesses. */
type Cli = 'claude' | 'copilot' | 'codex';
const BIN = path.join(PACKAGE, 'node_modules', '.bin');
const isWindows = process.platform === 'win32';
/** Windows can't start the launchers in `.bin` without a shell. */
const binary = (name: Cli) =>
    isWindows && name === 'claude'
        ? path.join(
              PACKAGE,
              'node_modules/@anthropic-ai/claude-code/bin/claude.exe',
          )
        : path.join(BIN, name);
/** What programs need on Windows, with the folders of the user in the throwaway home. */
const windowsEnv = (home: string): NodeJS.ProcessEnv => ({
    ...Object.fromEntries(
        ['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'ProgramFiles'].map(
            (name) => [name, process.env[name]],
        ),
    ),
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
});
const run = promisify(execFile);

interface AcpMessage {
    id?: number;
    result?: { sessionId?: string };
    params?: { update?: { availableCommands?: { name: string }[] } };
}

interface ResponseItem {
    type: string;
    role?: string;
    content?: unknown;
    output?: unknown;
}

export interface ModelRequest {
    model: string;
    /** Only in Anthropic's format. */
    system?: unknown;
    /** Only in the format of OpenAI's Responses API, which Codex CLI uses. `messages` has the same then. */
    input?: ResponseItem[];
    messages: { role: string; content: unknown }[];
    tools?: {
        name?: string;
        function?: { name: string };
        /** Those of a namespace, for Codex CLI. */
        tools?: { name: string }[];
    }[];
}

/** What the stub model answers: a text, calls of tools, an error, or nothing at all. */
export type Step =
    | string
    // Codex CLI has the tools of an MCP server in a namespace. Its patch is a tool whose input is a text.
    | { tool: string; input: object | string; namespace?: string }[]
    | { status: number }
    | 'HANG';

/** A prompt that makes the stub model call a tool. The input can hold such a prompt, for a subagent. */
export const use = (tool: string, input: object) =>
    `USE ${tool} ${Buffer.from(JSON.stringify(input)).toString('base64url')} .`;

function requestedCall(text: string) {
    const [, name, input] = /USE ([\w.-]+) ([\w-]+) \./.exec(text) ?? [];
    return name && input
        ? { name, input: Buffer.from(input, 'base64url').toString() }
        : undefined;
}

export const toolNames = ({ tools = [] }: ModelRequest) =>
    tools.map((tool) => String(tool.name ?? tool.function?.name));

/** A model that records requests, in the formats of OpenAI and Anthropic. `use()` makes it call a tool, `CALL <id>` the skill
 * tool, and `RUN <code>` the execute tool, through which opencode offers MCP tools. */
class StubModel {
    readonly requests: ModelRequest[] = [];
    /** Decides an answer, in place of what the prompt says. */
    script?: (request: ModelRequest) => Step;
    private calls = 0;
    private readonly server: Server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            // Codex CLI also asks which models there are.
            if (request.method === 'GET')
                return void response.end('{"object":"list","data":[]}');
            const parsed = JSON.parse(body) as ModelRequest;
            const isCodex = request.url?.startsWith('/v1/responses');
            if (isCodex) parsed.messages = (parsed.input ?? []).map(toMessage);
            this.requests.push(parsed);
            const step = this.script?.(parsed);
            if (isCodex)
                return void this.follow(
                    response,
                    step ?? answerCodex(parsed),
                    sendCodex,
                );
            if (step !== undefined) {
                const isClaude = request.url?.startsWith('/v1/messages');
                return void this.follow(
                    response,
                    step,
                    isClaude ? sendClaude : undefined,
                );
            }
            if (request.url?.startsWith('/v1/messages'))
                return void answerClaude(response, parsed);
            const last = parsed.messages.at(-1);
            const text = JSON.stringify(last?.content);
            const id = /CALL ([\w:-]+)/.exec(text)?.[1];
            const code = /RUN ([^"\\]+)/.exec(text)?.[1];
            const used = requestedCall(text);
            const call =
                parsed.tools && last?.role === 'user' && (used ?? id ?? code);
            const delta = call
                ? {
                      tool_calls: [
                          {
                              index: 0,
                              id: 'call_1',
                              type: 'function',
                              function: {
                                  name:
                                      used?.name ?? (id ? 'skill' : 'execute'),
                                  arguments:
                                      used?.input ??
                                      JSON.stringify(id ? { id } : { code }),
                              },
                          },
                      ],
                  }
                : { content: 'done' };
            const chunk = (choice: object) =>
                `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, ...choice }] })}\n\n`;
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.end(
                chunk({
                    delta: { role: 'assistant', ...delta },
                    finish_reason: null,
                }) +
                    chunk({
                        delta: {},
                        finish_reason: call ? 'tool_calls' : 'stop',
                    }) +
                    'data: [DONE]\n\n',
            );
        });
    });

    private follow(
        response: ServerResponse,
        step: Step,
        send?: typeof sendClaude,
    ): void {
        if (step === 'HANG') return;
        if (typeof step === 'object' && 'status' in step) {
            response.writeHead(step.status, {
                'content-type': 'application/json',
            });
            const error = { type: 'invalid_request_error', message: 'no' };
            response.end(JSON.stringify({ type: 'error', error }));
            return;
        }
        const calls = (typeof step === 'string' ? [] : step).map(
            ({ tool, input, namespace }) => ({
                namespace,
                id: `call_${++this.calls}`,
                name: tool,
                input:
                    typeof input === 'string' ? input : JSON.stringify(input),
                isText: typeof input === 'string',
            }),
        );
        const text = typeof step === 'string' ? step : '';
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        if (send) return send(response, text, calls);
        const chunk = (choice: object) =>
            `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, ...choice }] })}\n\n`;
        const delta = calls.length
            ? {
                  tool_calls: calls.map(({ id, name, input }, index) => ({
                      index,
                      id,
                      type: 'function',
                      function: { name, arguments: input },
                  })),
              }
            : { content: text };
        response.end(
            chunk({
                delta: { role: 'assistant', ...delta },
                finish_reason: null,
            }) +
                chunk({
                    delta: {},
                    finish_reason: calls.length ? 'tool_calls' : 'stop',
                }) +
                'data: [DONE]\n\n',
        );
    }

    async start(): Promise<number> {
        if (this.server.listening)
            return (this.server.address() as AddressInfo).port;
        await new Promise<void>((resolve) =>
            this.server.listen(0, '127.0.0.1', resolve),
        );
        return (this.server.address() as AddressInfo).port;
    }

    stop(): void {
        this.server.close();
        this.server.closeAllConnections();
    }
}

/** Answers in Anthropic's format. Claude Code adds messages of its own after the prompt. */
function answerClaude(
    response: ServerResponse,
    { messages }: ModelRequest,
): void {
    const text = JSON.stringify(messages);
    const call = text.includes('"tool_result"')
        ? undefined
        : requestedCall(text);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    sendClaude(response, 'done', call ? [{ ...call, id: 'call_1' }] : []);
}

const toMessage = ({ type, role, content, output }: ResponseItem) => ({
    role: role ?? (type.endsWith('_output') ? 'tool' : 'assistant'),
    content: content ?? output,
});

/** Calls the tool that the prompt asks for, once. */
function answerCodex({ messages }: ModelRequest): Step {
    const last = messages.at(-1);
    const call =
        last?.role === 'user'
            ? requestedCall(JSON.stringify(last.content))
            : undefined;
    return call
        ? [{ tool: call.name, input: JSON.parse(call.input) as object }]
        : 'done';
}

function sendCodex(
    response: ServerResponse,
    text: string,
    calls: {
        id: string;
        name: string;
        input: string;
        namespace?: string;
        isText?: boolean;
    }[],
): void {
    const send = (type: string, data: object) =>
        response.write(
            `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
        );
    const items = calls.length
        ? calls.map(({ id, name, input, namespace, isText }) => ({
              type: isText ? 'custom_tool_call' : 'function_call',
              namespace,
              id: `item_${id}`,
              call_id: id,
              name,
              ...(isText ? { input } : { arguments: input }),
          }))
        : [
              {
                  type: 'message',
                  id: 'item_1',
                  role: 'assistant',
                  content: [{ type: 'output_text', text, annotations: [] }],
              },
          ];
    send('response.created', { response: { id: 'r' } });
    for (const [output_index, item] of items.entries()) {
        send('response.output_item.added', { output_index, item });
        send('response.output_item.done', { output_index, item });
    }
    const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
    send('response.completed', { response: { id: 'r', usage } });
    response.end();
}

function sendClaude(
    response: ServerResponse,
    text: string,
    calls: { id: string; name: string; input: string }[],
): void {
    const send = (type: string, data: object) =>
        response.write(
            `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
        );
    const usage = { input_tokens: 1, output_tokens: 1 };
    send('message_start', {
        message: {
            id: 'm',
            type: 'message',
            role: 'assistant',
            model: 'm',
            content: [],
            usage,
        },
    });
    const blocks = calls.length
        ? calls.map(({ id, name, input }) => ({
              block: { type: 'tool_use', id, name, input: {} },
              delta: { type: 'input_json_delta', partial_json: input },
          }))
        : [
              {
                  block: { type: 'text', text: '' },
                  delta: { type: 'text_delta', text },
              },
          ];
    for (const [index, { block, delta }] of blocks.entries()) {
        send('content_block_start', { index, content_block: block });
        send('content_block_delta', { index, delta });
        send('content_block_stop', { index });
    }
    send('message_delta', {
        delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' },
        usage,
    });
    send('message_stop', {});
    response.end();
}

/** The npm launchers start the real binary as a child, so stop the whole process group. */
function stopGroup(child: ChildProcess): void {
    try {
        if (child.pid) process.kill(-child.pid);
    } catch {
        // It has already stopped.
    }
}

/** Nothing listens there, so what a CLI sends anywhere but to this machine fails. */
const NOWHERE = 'http://127.0.0.1:9';
const OFFLINE = Object.fromEntries(
    Object.entries({
        HTTP_PROXY: NOWHERE,
        HTTPS_PROXY: NOWHERE,
        ALL_PROXY: NOWHERE,
        NO_PROXY: '127.0.0.1,127.0.0.2,localhost,.localhost,::1',
    }).flatMap(([name, value]) => [
        [name, value],
        [name.toLowerCase(), value],
    ]),
);

/** A throwaway home where the real CLIs install plugins and a real opencode server runs. */
export class Rig {
    readonly root = realpathSync.native(
        mkdtempSync(path.join(tmpdir(), 'bridge-e2e-')),
    );
    /** The folder that every CLI runs in. */
    project = path.join(this.root, 'project');
    readonly model = new StubModel();
    /** The environment of every CLI. */
    readonly env: NodeJS.ProcessEnv;
    /** What opencode has printed. */
    log = '';
    private server?: ChildProcess;
    modelUrl = '';
    private url = '';
    private password = '';

    /** `extra` is added to the environment of every CLI. */
    constructor(extra: NodeJS.ProcessEnv = {}) {
        const home = path.join(this.root, 'home');
        this.env = {
            PATH: process.env.PATH,
            HOME: home,
            ...(isWindows ? windowsEnv(home) : {}),
            DISABLE_AUTOUPDATER: '1',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            COPILOT_AUTO_UPDATE: 'false',
            ...OFFLINE,
            ...extra,
        };
        for (const directory of [home, this.project])
            mkdirSync(directory, { recursive: true });
    }

    write(file: string, content: string | object): void {
        const target = path.join(this.root, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(
            target,
            typeof content === 'string' ? content : JSON.stringify(content),
        );
    }

    /** An opencode plugin that adds an MCP server, and keeps the tools there are in `tools.json`. */
    pluginWithServer(name: string): string {
        this.write('extra/package.json', {
            name: 'extra',
            version: '1.0.0',
            type: 'module',
            exports: { '.': './index.js' },
        });
        const server = {
            type: 'local',
            command: [
                process.execPath,
                path.join(PACKAGE, 'e2e/server.mjs'),
                this.root,
                name,
            ],
        };
        this.write(
            'extra/index.js',
            `import { writeFileSync } from 'node:fs';
export default {
    id: 'extra',
    setup: async (ctx) => {
        await ctx.mcp.transform((editor) => editor.set('${name}', ${JSON.stringify(server)}));
        const timer = setInterval(async () => {
            const tools = (await ctx.tool.list()).map(
                ({ id, name, options }) => ({ id, name, namespace: options?.namespace }));
            writeFileSync('${this.root}/tools.json', JSON.stringify(tools));
        }, 300);
        return () => clearInterval(timer);
    },
};`,
        );
        return path.join(this.root, 'extra');
    }

    async cli(name: Cli, ...args: string[]): Promise<string> {
        const { stdout } = await run(binary(name), args, {
            cwd: this.project,
            env: this.env,
        });
        return stdout;
    }

    async bridge(...args: string[]): Promise<string> {
        const { stdout } = await run(
            process.execPath,
            [path.join(PACKAGE, 'dist', 'cli.js'), ...args],
            {
                cwd: this.project,
                env: {
                    ...this.env,
                    // `install` runs the pinned opencode.
                    PATH: `${BIN}${path.delimiter}${this.env.PATH}`,
                },
            },
        );
        return stdout;
    }

    /**
     * What Claude Code itself lists at the start of a session. It never reaches a model. The session
     * goes on until `done`.
     */
    async claudeInit(
        done?: () => Promise<unknown>,
        ...flags: string[]
    ): Promise<{
        agents: string[];
        tools: string[];
        mcp_servers: { name: string }[];
        skills: string[];
        slash_commands: string[];
    }> {
        const child = spawn(
            path.join(BIN, 'claude'),
            [
                '-p',
                'hi',
                '--output-format',
                'stream-json',
                '--verbose',
                ...flags,
            ],
            {
                cwd: this.project,
                env: {
                    ...this.env,
                    ANTHROPIC_API_KEY: 'sk-ant-not-a-key',
                    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
                    STARTED_BY: 'claude',
                },
                stdio: ['ignore', 'pipe', 'ignore'],
                detached: true,
            },
        );
        let output = '';
        try {
            for await (const chunk of child.stdout) {
                output += chunk;
                const init = output
                    .split('\n')
                    .slice(0, -1)
                    .find((line) => line.includes('"subtype":"init"'));
                if (init) {
                    await done?.();
                    return JSON.parse(init);
                }
            }
        } finally {
            stopGroup(child);
        }
        throw new Error(`Claude Code sent no init message: ${output}`);
    }

    /** Runs one prompt in a real Claude Code session with the stub as its model, and returns its requests. */
    async claudePrompt(
        prompt: string,
        ...flags: string[]
    ): Promise<ModelRequest[]> {
        const before = this.model.requests.length;
        const child = run(path.join(BIN, 'claude'), ['-p', prompt, ...flags], {
            cwd: this.project,
            env: {
                ...this.env,
                ANTHROPIC_API_KEY: 'sk-ant-not-a-key',
                ANTHROPIC_BASE_URL: this.modelUrl.replace(/\/v1$/, ''),
            },
        });
        child.child.stdin?.end();
        await child;
        return this.model.requests.slice(before);
    }

    /** Runs one prompt in a CLI that may use every tool, whatever comes of it. */
    async promptCli(
        name: 'claude' | 'copilot',
        prompt: string,
        ...flags: string[]
    ): Promise<string> {
        const isClaude = name === 'claude';
        const child = run(
            binary(name),
            [
                '-p',
                prompt,
                ...(isClaude
                    ? ['--allowedTools', 'Bash Read Write Edit Agent Skill']
                    : ['--allow-all-tools']),
                ...flags,
            ],
            {
                cwd: this.project,
                env: isClaude
                    ? {
                          ...this.env,
                          ANTHROPIC_API_KEY: 'sk-ant-not-a-key',
                          ANTHROPIC_BASE_URL: this.modelUrl.replace(
                              /\/v1$/,
                              '',
                          ),
                      }
                    : this.copilotEnv,
            },
        );
        child.child.stdin?.end();
        return child.then(
            ({ stdout }) => stdout,
            (error: { stdout?: string }) => String(error.stdout),
        );
    }

    /** The ids of the skills that Codex CLI offers its model in the project. Needs no model. */
    async codexSkills(): Promise<string[]> {
        const input = JSON.parse(
            await this.cli('codex', 'debug', 'prompt-input'),
        ) as ResponseItem[];
        const texts = input.flatMap(({ content }) =>
            Array.isArray(content)
                ? content.map(({ text }: { text?: string }) => text ?? '')
                : [],
        );
        // The description can be missing: Codex CLI has a budget for this list.
        return [
            ...texts.join('\n').matchAll(/^- ([^:\n]+:[^:\n]+): .*\(file: /gm),
        ]
            .map(([, id = '']) => id)
            .sort();
    }

    /** The flags that give Codex CLI the stub as its model. */
    get codexModel(): string[] {
        const provider = `{name="stub",base_url="${this.modelUrl}",wire_api="responses"}`;
        return [
            ...['-c', 'model="stub"', '-c', 'model_provider="stub"'],
            ...['-c', `model_providers.stub=${provider}`],
        ];
    }

    /** Starts the server through which other programs use Codex CLI. It ends with its input. */
    codexServer(): ChildProcess {
        return spawn(binary('codex'), ['app-server', ...this.codexModel], {
            cwd: this.project,
            env: { ...this.env, STARTED_BY: 'codex' },
            stdio: ['pipe', 'pipe', 'ignore'],
        });
    }

    /** Runs one prompt in a real Codex CLI session with the stub as its model, and returns its requests. */
    async codexPrompt(
        prompt: string,
        ...flags: string[]
    ): Promise<ModelRequest[]> {
        const before = this.model.requests.length;
        const child = run(
            binary('codex'),
            [
                'exec',
                '--skip-git-repo-check',
                ...(flags.includes('-s') ? [] : ['-s', 'danger-full-access']),
                ...this.codexModel,
                ...flags,
                prompt,
            ],
            { cwd: this.project, env: { ...this.env, STARTED_BY: 'codex' } },
        );
        child.child.stdin?.end();
        await child;
        return this.model.requests.slice(before);
    }

    /** Copilot CLI with the stub as its model, which needs no sign-in. */
    private get copilotEnv(): NodeJS.ProcessEnv {
        return {
            ...this.env,
            COPILOT_OFFLINE: 'true',
            COPILOT_PROVIDER_BASE_URL: this.modelUrl,
            COPILOT_PROVIDER_API_KEY: 'x',
            COPILOT_MODEL: 'gpt-4.1',
            STARTED_BY: 'copilot',
        };
    }

    /** Runs one prompt in a real Copilot session, and returns the requests its model got. */
    async copilotPrompt(...flags: string[]): Promise<string> {
        return JSON.stringify(await this.copilotRequests(...flags));
    }

    async copilotRequests(...flags: string[]): Promise<ModelRequest[]> {
        const before = this.model.requests.length;
        await run(
            path.join(BIN, 'copilot'),
            ['-p', 'hi', '--allow-all-tools', ...flags],
            { cwd: this.project, env: this.copilotEnv },
        );
        return this.model.requests.slice(before);
    }

    /**
     * Types a slash command in a real Copilot session, and returns the message its model got. The
     * session goes on until `done`.
     */
    async copilotSlash(
        text: string,
        done?: () => Promise<unknown>,
    ): Promise<string> {
        const child = spawn(
            path.join(BIN, 'copilot'),
            ['--acp', '--allow-all-tools'],
            {
                cwd: this.project,
                env: this.copilotEnv,
                stdio: ['pipe', 'pipe', 'ignore'],
                detached: true,
            },
        );
        const waiting = new Map<number, (message: AcpMessage) => void>();
        let commands: string[] = [];
        createInterface({ input: child.stdout }).on('line', (line) => {
            const message = JSON.parse(line) as AcpMessage;
            const update = message.params?.update;
            if (update?.availableCommands)
                commands = update.availableCommands.map(({ name }) => name);
            if (message.id !== undefined) waiting.get(message.id)?.(message);
        });
        const call = (method: string, params: object) =>
            new Promise<AcpMessage>((resolve) => {
                const id = waiting.size + 1;
                waiting.set(id, resolve);
                child.stdin.write(
                    `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
                );
            });
        try {
            await call('initialize', {
                protocolVersion: 1,
                clientCapabilities: {},
            });
            const session = await call('session/new', {
                cwd: this.project,
                mcpServers: [],
            });
            // Until the plugins are loaded, a slash command is plain text.
            const name = text.slice(1).split(' ')[0] ?? '';
            while (!commands.includes(name))
                await new Promise((resolve) => setTimeout(resolve, 50));
            await call('session/prompt', {
                sessionId: session.result?.sessionId,
                prompt: [{ type: 'text', text }],
            });
            await done?.();
        } finally {
            stopGroup(child);
        }
        return String(
            this.model.requests
                .at(-1)
                ?.messages.findLast(({ role }) => role === 'user')?.content,
        );
    }

    async startModel(): Promise<void> {
        this.modelUrl = `http://127.0.0.1:${await this.model.start()}/v1`;
    }

    async startOpencode(
        plugin: string | object = PACKAGE,
        config: object = {},
    ): Promise<void> {
        await this.startModel();
        this.write('home/.config/opencode/opencode.json', {
            plugins: [plugin],
            providers: {
                stub: {
                    name: 'stub',
                    package: '@opencode/ai/providers/openai-compatible',
                    settings: {
                        baseURL: this.modelUrl,
                        apiKey: 'x',
                    },
                    // opencode gives models of this family other tools.
                    models: { m: { name: 'm' }, 'gpt-5': { name: 'g' } },
                },
            },
            model: 'stub/m',
            ...config,
        });
        const child = spawn(
            path.join(BIN, 'opencode'),
            ['serve', '--port', '0', '--print-logs'],
            {
                cwd: this.project,
                env: { ...this.env, STARTED_BY: 'opencode' },
                detached: true,
            },
        );
        this.server = child;
        this.url = '';
        this.password = '';
        await new Promise<void>((resolve, reject) => {
            let output = '';
            const read = (chunk: Buffer) => {
                this.log += chunk;
                // One that was stopped can still print.
                if (this.server !== child) return;
                if (this.url && this.password) return;
                output += chunk;
                this.url = /listening on (http\S+)/.exec(output)?.[1] ?? '';
                this.password = /server password (\S+)/.exec(output)?.[1] ?? '';
                if (this.url && this.password) resolve();
            };
            child.stdout.on('data', read);
            child.stderr.on('data', read);
            child.on('exit', () =>
                reject(new Error(`opencode stopped: ${output}`)),
            );
        });
    }

    async api<T>(method: string, route: string, body?: object): Promise<T> {
        const url = new URL(route, this.url);
        url.searchParams.set('location[directory]', this.project);
        const response = await fetch(url, {
            method,
            headers: {
                authorization: `Basic ${Buffer.from(`opencode:${this.password}`).toString('base64')}`,
                'content-type': 'application/json',
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const text = await response.text();
        if (!response.ok)
            throw new Error(`${method} ${route}: ${response.status} ${text}`);
        return (text ? JSON.parse(text).data : undefined) as T;
    }

    async skills(): Promise<string[]> {
        const skills = await this.api<{ id: string }[]>('GET', '/api/skill');
        return skills.map(({ id }) => id).filter((id) => id.includes(':'));
    }

    async commands(): Promise<string[]> {
        const commands = await this.api<{ name: string }[]>(
            'GET',
            '/api/command',
        );
        return commands
            .map(({ name }) => name)
            .filter((name) => name.includes(':'));
    }

    /** Sends a prompt or a command in a new session, and returns the text of the last request. */
    async send(
        route: 'prompt' | 'command',
        body: object,
        requests = 1,
    ): Promise<string> {
        const { id } = await this.api<{ id: string }>('POST', '/api/session', {
            location: { directory: this.project },
        });
        const seen = () =>
            this.model.requests.filter(({ tools }) => tools?.length);
        const before = seen().length;
        await this.api('POST', `/api/session/${id}/${route}`, body);
        while (seen().length < before + requests)
            await new Promise((resolve) => setTimeout(resolve, 50));
        return (seen().at(-1)?.messages ?? [])
            .map(({ content }) =>
                typeof content === 'string' ? content : JSON.stringify(content),
            )
            .join('\n');
    }

    /** Has an agent of opencode call a tool, and returns what the tool answered. */
    async callAs(
        agent: string,
        tool: string,
        input: object,
        sessionID?: string,
    ): Promise<{ sessionID: string; answer: string; offered: string[] }> {
        const id =
            sessionID ??
            (
                await this.api<{ id: string }>('POST', '/api/session', {
                    location: { directory: this.project },
                    agent,
                })
            ).id;
        const before = this.model.requests.length;
        await this.api('POST', `/api/session/${id}/prompt`, {
            text: use(tool, input),
        });
        for (;;) {
            const request = this.model.requests
                .slice(before)
                .find(({ messages }) => messages.at(-1)?.role === 'tool');
            if (request)
                return {
                    sessionID: id,
                    answer: JSON.stringify(request.messages.at(-1)?.content),
                    offered: toolNames(request),
                };
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }

    stopOpencode(): void {
        if (this.server) stopGroup(this.server);
        this.server = undefined;
    }

    stop(): void {
        this.model.stop();
        this.stopOpencode();
        rmSync(this.root, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 200,
        });
    }
}
