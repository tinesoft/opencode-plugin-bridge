import { mkdtempSync, rmSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Plugin } from '@opencode/plugin';
import { isDirectory, record } from '../files.ts';
import { toolPrefix } from '../mcp.ts';
import { textIn, toTheirs } from './tools.ts';

type Session = Plugin.Context['session'];
export type Messages = Awaited<ReturnType<Session['context']>>;
type Message = Messages[number];

const isAssistant = (
    message: Message,
): message is Extract<Message, { type: 'assistant' }> =>
    message.type === 'assistant';

/** The text of the model's last answer. */
export function lastAnswer(messages: Messages): string {
    const content = messages.findLast(isAssistant)?.content ?? [];
    return textIn(content);
}

/** The lines of a session in the way Claude Code keeps them, for hooks that read its transcript. */
export function toLines(
    messages: Messages,
    { sessionID, cwd }: { sessionID: string; cwd: string },
): object[] {
    let parentUuid: string | null = null;
    const line = (
        { id, time }: Message,
        role: 'user' | 'assistant',
        content: unknown,
        more: object = {},
    ) => {
        const uuid: string = `${id}${role === 'user' ? '' : '-a'}`;
        const result = {
            type: role,
            uuid,
            parentUuid,
            sessionId: sessionID,
            cwd,
            isSidechain: false,
            timestamp: new Date(time.created).toISOString(),
            message: { role, content, ...more },
        };
        parentUuid = uuid;
        return result;
    };
    return messages.flatMap((message) => {
        if (!isAssistant(message)) {
            const { text } = message as { text?: unknown };
            return typeof text === 'string'
                ? [line(message, 'user', text)]
                : [];
        }
        const results: object[] = [];
        const content = message.content.flatMap((part): object[] => {
            if (part.type === 'text')
                return [{ type: 'text', text: part.text }];
            if (part.type !== 'tool') return [];
            const state = record(part.state);
            const input = state.input ?? {};
            const [call = { name: part.name, input }] =
                toTheirs({ tool: part.name, input }, 'claude', cwd) ?? [];
            if (state.status === 'completed' || state.status === 'error')
                results.push({
                    type: 'tool_result',
                    tool_use_id: part.id,
                    content:
                        state.status === 'error'
                            ? String(record(state.error).message ?? '')
                            : textIn(state.content),
                    is_error: state.status === 'error',
                });
            return [
                {
                    type: 'tool_use',
                    id: part.id,
                    name: call.name,
                    input: call.input,
                },
            ];
        });
        return [
            line(message, 'assistant', content, {
                model: String(message.model.id),
            }),
            ...(results.length ? [line(message, 'user', results)] : []),
        ];
    });
}

/** Writes transcripts where only the user can read them, and takes them away again. */
export class Transcripts {
    private folder?: string;
    private drafts = 0;

    constructor(private readonly cwd: string) {}

    /** Writes a session down as it is now, and returns the file. */
    async write(sessionID: string, messages: Messages): Promise<string> {
        // Whoever cleans up the temporary files can have taken it away.
        if (!this.folder || !isDirectory(this.folder))
            // `mkdtemp` makes a folder that is closed to others.
            this.folder = mkdtempSync(path.join(tmpdir(), 'opencode-bridge-'));
        const file = path.join(this.folder, `${toolPrefix(sessionID)}.jsonl`);
        const lines = toLines(messages, { sessionID, cwd: this.cwd });
        // Another hook may be reading it.
        const draft = `${file}.${++this.drafts}`;
        await writeFile(
            draft,
            lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
            { mode: 0o600 },
        );
        await rename(draft, file);
        return file;
    }

    remove(): void {
        if (this.folder) rmSync(this.folder, { recursive: true, force: true });
        this.folder = undefined;
    }
}
