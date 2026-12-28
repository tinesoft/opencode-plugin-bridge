import {
    mkdirSync,
    mkdtempSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discover } from '../src/discover.ts';
import { DEFAULTS, type Options } from '../src/options.ts';
import type { Machine } from '../src/types.ts';

/** A throwaway home and project, laid out like the real stores. */
export class FakeHome {
    readonly root = realpathSync(mkdtempSync(path.join(tmpdir(), 'bridge-')));
    readonly project = this.at('project');
    readonly machine: Machine = {
        home: this.at('home'),
        env: { OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR: this.at('managed') },
        platform: process.platform,
    };

    constructor() {
        mkdirSync(this.project, { recursive: true });
    }

    at(...parts: string[]): string {
        return path.join(this.root, ...parts);
    }

    write(file: string, content: string | object): this {
        const target = this.at(file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(
            target,
            typeof content === 'string' ? content : JSON.stringify(content),
        );
        return this;
    }

    skill(
        folder: string,
        frontmatter = 'description: A skill',
        body = 'Body',
    ): this {
        return this.write(
            `${folder}/SKILL.md`,
            `---\n${frontmatter}\n---\n${body}\n`,
        );
    }

    /** Installs `name@market` in Claude Code's store. Returns the plugin's directory. */
    claude(
        records: Record<string, object[]>,
        // Installing a plugin also enables it there.
        enabledPlugins: Record<string, boolean> = Object.fromEntries(
            Object.keys(records).map((key) => [key, true]),
        ),
    ): this {
        return this.write('home/.claude/plugins/installed_plugins.json', {
            version: 2,
            plugins: records,
        }).write('home/.claude/settings.json', { enabledPlugins });
    }

    copilot(installedPlugins: object[], settings: object): this {
        return this.write(
            'home/.copilot/config.json',
            `// This file is managed automatically.\n${JSON.stringify({ installedPlugins })}`,
        ).write('home/.copilot/settings.json', settings);
    }

    /** Writes the user's config of Codex CLI. */
    codex(config: string): this {
        return this.write('home/.codex/config.toml', config);
    }

    /** Puts `name@m` in Codex CLI's cache, with one skill. Returns its folder, for more files. */
    codexPlugin(name: string, version = '1.0.0', skill = 's'): string {
        const folder = `home/.codex/plugins/cache/m/${name}/${version}`;
        this.write(`${folder}/.codex-plugin/plugin.json`, { name });
        this.skill(
            `${folder}/skills/${skill}`,
            `name: ${skill}\ndescription: d`,
        );
        return folder;
    }

    discover(options: Partial<Options> = {}) {
        return discover(
            [this.project],
            { ...DEFAULTS, ...options },
            this.machine,
        );
    }

    ids(options: Partial<Options> = {}): string[] {
        return this.discover(options)
            .plugins.flatMap(({ skills, commands }) => [...skills, ...commands])
            .map(({ id }) => id);
    }

    reasons(options: Partial<Options> = {}): Record<string, string> {
        return Object.fromEntries(
            this.discover(options).skipped.map(({ harness, key, reason }) => [
                `${harness}:${key}`,
                reason,
            ]),
        );
    }

    /**
     * On Windows, a folder can't go while a program runs in it, and one that was told to end takes a moment. One that
     * goes on makes this fail. `rmSync` doesn't try again for this error in each version of Node 24.
     */
    remove(): void {
        for (let left = process.platform === 'win32' ? 100 : 0; ; left--)
            try {
                return rmSync(this.root, { recursive: true, force: true });
            } catch (error) {
                if (left === 0) throw error;
                Atomics.wait(
                    new Int32Array(new SharedArrayBuffer(4)),
                    0,
                    0,
                    100,
                );
            }
    }
}
