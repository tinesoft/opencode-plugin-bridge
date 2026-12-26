import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, expect, it, vi } from 'vitest';
import { PACKAGE, Rig } from './rig.ts';

const NAME = 'opencode-plugin-bridge';
const rig = new Rig();
let tarball: Buffer;

/** An npm registry that has the packed bridge, and sends every other request to npmjs.org. */
const registry = createServer((request, response) => {
    if (request.url === '/bridge.tgz') return void response.end(tarball);
    if (request.url !== `/${NAME}`)
        return void response
            .writeHead(302, {
                location: `https://registry.npmjs.org${request.url}`,
            })
            .end();
    const manifest = JSON.parse(
        readFileSync(`${PACKAGE}/package.json`, 'utf8'),
    );
    const version = {
        ...manifest,
        version: '0.1.0',
        devDependencies: undefined,
        dist: {
            tarball: `${address()}/bridge.tgz`,
            integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
        },
    };
    response.setHeader('content-type', 'application/json');
    response.end(
        JSON.stringify({
            name: NAME,
            'dist-tags': { latest: '0.1.0' },
            versions: { '0.1.0': version },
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
    rig.write('packed/.keep', '');
    const packed = `${rig.root}/packed`;
    execFileSync('npm', ['pack', PACKAGE], { cwd: packed, stdio: 'ignore' });
    const file = readdirSync(packed).find((name) => name.endsWith('.tgz'));
    tarball = readFileSync(`${packed}/${file}`);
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
