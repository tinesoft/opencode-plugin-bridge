import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, expect, it, vi } from 'vitest';
import { PACKAGE, Rig } from './rig.ts';

const NAME = 'opencode-plugin-bridge';
const rig = new Rig();
/** The packed bridge and what it depends on, by name. */
const packages = new Map<string, { manifest: object; tarball: Buffer }>();

/** An npm registry that has only these, so that nothing comes from the internet. */
const registry = createServer((request, response) => {
    const [, name = '', isTarball] =
        /^\/([^/?]+)(\/-\/package\.tgz)?/.exec(request.url ?? '') ?? [];
    const found = packages.get(name);
    if (!found) return void response.writeHead(404).end('{}');
    const { manifest, tarball } = found;
    if (isTarball) return void response.end(tarball);
    const { version } = manifest as { version: string };
    response.setHeader('content-type', 'application/json');
    response.end(
        JSON.stringify({
            name,
            'dist-tags': { latest: version },
            versions: {
                [version]: {
                    ...manifest,
                    devDependencies: undefined,
                    dist: {
                        tarball: `${address()}/${name}/-/package.tgz`,
                        integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
                    },
                },
            },
        }),
    );
});
const address = () =>
    `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;

afterAll(() => {
    rig.stop();
    registry.close();
});

it('loads by its npm name', async () => {
    const own = JSON.parse(readFileSync(`${PACKAGE}/package.json`, 'utf8'));
    for (const name of [NAME, ...Object.keys(own.dependencies)]) {
        const folder =
            name === NAME ? PACKAGE : `${PACKAGE}/node_modules/${name}`;
        rig.write(`packed/${name}/.keep`, '');
        const packed = `${rig.root}/packed/${name}`;
        // pnpm can make files with the same content one file with two names, on which npm fails silently.
        const copy = `${rig.root}/copies/${name}`;
        if (name !== NAME)
            cpSync(realpathSync(folder), copy, { recursive: true });
        const from = name === NAME ? folder : copy;
        const options = ['pack', '--ignore-scripts', from];
        execFileSync('npm', options, { cwd: packed, stdio: 'pipe' });
        const file = readdirSync(packed).find((item) => item.endsWith('.tgz'));
        const manifest = JSON.parse(
            readFileSync(`${folder}/package.json`, 'utf8'),
        );
        packages.set(name, {
            manifest: {
                ...manifest,
                // The one in the repository is no release yet.
                version: name === NAME ? '0.1.0' : manifest.version,
            },
            tarball: readFileSync(`${packed}/${file}`),
        });
    }
    await new Promise<void>((resolve) =>
        registry.listen(0, '127.0.0.1', resolve),
    );
    rig.write('home/.npmrc', `registry=${address()}/\n`);

    rig.write(
        'plugin/skills/greet/SKILL.md',
        '---\ndescription: Greets\n---\nhi\n',
    );
    rig.write('home/.claude/plugins/installed_plugins.json', {
        version: 2,
        plugins: {
            'alpha@m': [{ scope: 'user', installPath: `${rig.root}/plugin` }],
        },
    });
    rig.write('home/.claude/settings.json', {
        enabledPlugins: { 'alpha@m': true },
    });
    await rig.startOpencode(NAME);
    await vi.waitFor(
        async () => expect(await rig.skills()).toEqual(['alpha:greet']),
        { timeout: 60_000, interval: 200 },
    );
});
