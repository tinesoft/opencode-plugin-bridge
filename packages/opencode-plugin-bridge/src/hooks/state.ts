import { harmless, forModel } from './answers.ts';
import type { Session } from './payload.ts';
import type { Original, OwnCall } from './tools.ts';

export interface Running {
    call: OwnCall;
    /** The files that it changes, as they were. */
    files: Map<string, Original>;
    startedAt: number;
}

/** What the bridge remembers of a session while opencode runs. */
export interface State extends Session {
    /** Set once the hooks for its start have run, or do. */
    started?: Promise<void>;
    /** The same for those of Codex CLI, which can refuse the start with a reason. */
    begun?: Promise<string | undefined>;
    /** Texts for the model, for its next step. */
    notes: string[];
    /** A hook wants the turn to end, for this reason. */
    ending?: string;
    /** The bridge has ended the turn, not the user. */
    ended?: boolean;
    /** How often hooks have made it go on in a row, and whether they have at all in this turn. */
    continued: number;
    isContinuing: boolean;
    /** Calls since the model's last step, as PostToolBatch gets them. */
    batch: object[];
    running: Map<string, Running>;
    idle?: NodeJS.Timeout;
}

export const newState = (session: Session): State => ({
    ...session,
    notes: [],
    continued: 0,
    isContinuing: false,
    batch: [],
    running: new Map(),
});

export const reminder = (text: string) =>
    `<system-reminder>\n${text}\n</system-reminder>`;

export const noteOf = (name: string, context: string) =>
    reminder(`${name} hook additional context: ${forModel(context)}`);

/** The same for a text that is cut already. */
export const wholeNoteOf = (name: string, context: string) =>
    reminder(`${name} hook additional context: ${harmless(context)}`);
