import { isRecord } from '../frontmatter.ts';

/** Fields that Claude Code's spelling has under another word. */
const RENAMED: Record<string, string> = {
    toolCallId: 'tool_use_id',
    toolArgs: 'tool_input',
    response: 'last_assistant_message',
};

const toSnake = (name: string) =>
    name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** What Copilot CLI gives a hook in Claude Code's spelling, from what it gives one in its own. */
export const toPascal = (
    fields: object,
    /** The tool's name in that spelling. */
    tool?: string,
): object =>
    Object.fromEntries(
        Object.entries(fields)
            // It is in the fields that every event of a subagent has.
            .filter(([name]) => name !== 'agentName')
            .map(([name, value]) => [
                RENAMED[name] ?? toSnake(name),
                name === 'toolName' && tool !== undefined
                    ? tool
                    : // An input has the names of the tool.
                      isRecord(value) && name !== 'toolArgs'
                      ? toPascal(value)
                      : value,
            ]),
    );
