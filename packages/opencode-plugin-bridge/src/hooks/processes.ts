import {
    execFile,
    spawn,
    type ChildProcess,
    type ChildProcessWithoutNullStreams,
} from 'node:child_process';

export interface Launch {
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string | undefined>;
    /** What it reads. */
    input: string;
    timeoutMs?: number;
    signal: AbortSignal;
    /**
     * How long to wait, once it has ended, for a process it started that still holds its output. Copilot
     * CLI waits for that one's end too.
     */
    graceMs?: number;
}

export interface Ending {
    /** Set when it could not start, was killed or said too much. */
    error?: string;
    code: number | null;
    timedOut: boolean;
    stdout: string;
    stderr: string;
    /** Something it started still held its output, so there could have been more. */
    held: boolean;
}

const MAX_OUTPUT = 16 * 1024 * 1024;
const CHECK_MS = 5000;

/**
 * Runs the commands of hooks, each in a process group of its own, so that all it started can be
 * stopped with it: at its timeout, when its plugin goes, and when opencode ends.
 */
export class Processes {
    /** Groups in which something may still run, by the plugin they belong to. */
    private readonly groups = new Map<ChildProcess, string>();
    private timer?: NodeJS.Timeout;

    run(owner: string, launch: Launch): Promise<Ending> {
        const { file, args, cwd, env, input, signal, timeoutMs, graceMs } =
            launch;
        return new Promise((resolve) => {
            const ending: Ending = {
                code: null,
                timedOut: false,
                stdout: '',
                stderr: '',
                held: false,
            };
            if (signal.aborted) return resolve({ ...ending, error: 'stopped' });
            let child: ChildProcessWithoutNullStreams;
            try {
                child = spawn(file, args, {
                    cwd,
                    env: env as NodeJS.ProcessEnv,
                    detached: process.platform !== 'win32',
                    windowsHide: true,
                });
            } catch (error) {
                // Such as an argument that no program can be given.
                return resolve({ ...ending, error: String(error) });
            }
            if (child.pid !== undefined) this.follow(child, owner);
            const output = { stdout: [], stderr: [] } as Record<
                'stdout' | 'stderr',
                Buffer[]
            >;
            let size = 0;
            let grace: NodeJS.Timeout | undefined;
            const finish = (more: Partial<Ending> = {}) => {
                clearTimeout(timer);
                clearTimeout(grace);
                signal.removeEventListener('abort', onAbort);
                child.stdout.destroy();
                child.stderr.destroy();
                resolve({
                    ...ending,
                    stdout: Buffer.concat(output.stdout).toString(),
                    stderr: Buffer.concat(output.stderr).toString(),
                    ...more,
                });
            };
            const kill = (more: Partial<Ending>) => {
                this.kill(child);
                finish(more);
            };
            const onAbort = () => kill({ error: 'stopped' });
            const timer =
                timeoutMs === undefined
                    ? undefined
                    : setTimeout(
                          () => kill({ error: 'timed out', timedOut: true }),
                          // A longer one would count as none in Node.
                          Math.min(timeoutMs, 2 ** 31 - 1),
                      );
            signal.addEventListener('abort', onAbort);
            for (const name of ['stdout', 'stderr'] as const)
                child[name].on('data', (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > MAX_OUTPUT)
                        kill({ error: 'its output is too long' });
                    else output[name].push(chunk);
                });
            child.on('error', ({ message }) => finish({ error: message }));
            child.on('exit', (code, killedBy) => {
                ending.code = code;
                if (killedBy) ending.error = `killed by ${killedBy}`;
                if (graceMs !== undefined)
                    grace = setTimeout(() => finish({ held: true }), graceMs);
            });
            child.on('close', () => finish());
            // It may end without reading its input.
            child.stdin.on('error', () => undefined);
            child.stdin.end(input);
        });
    }

    /** Ends what the hooks of a plugin started, or those of all. */
    stop(owner?: string): void {
        for (const [child, name] of this.groups)
            if (owner === undefined || name === owner) this.kill(child);
    }

    private follow(child: ChildProcess, owner: string): void {
        this.groups.set(child, owner);
        // The number of a group that has ended can come back as another's.
        child.on('exit', () => this.forget());
        this.timer ??= setInterval(() => this.forget(), CHECK_MS).unref();
    }

    private forget(): void {
        for (const child of this.groups.keys())
            if (!isRunning(child)) this.groups.delete(child);
        if (this.groups.size || !this.timer) return;
        clearInterval(this.timer);
        this.timer = undefined;
    }

    private kill(child: ChildProcess): void {
        if (!this.groups.delete(child) || child.pid === undefined) return;
        if (process.platform === 'win32') {
            if (child.exitCode === null)
                execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'])
                    // Without it the process itself is all that can be ended.
                    .on('error', () => child.kill());
            return;
        }
        try {
            process.kill(-child.pid, 'SIGKILL');
        } catch {
            // It has just ended.
        }
    }
}

function isRunning({ pid, exitCode, signalCode }: ChildProcess): boolean {
    if (pid === undefined) return false;
    if (exitCode === null && signalCode === null) return true;
    if (process.platform === 'win32') return false;
    try {
        process.kill(-pid, 0);
        return true;
    } catch {
        return false;
    }
}
