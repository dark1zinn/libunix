import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, Server } from '../../src/index.ts';
import { ADAPTERS, makeStaleSocket } from '../_helpers.ts';

describe.each(ADAPTERS)('server startup (%s)', (adapter) => {
    let dir: string;
    let id: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'libunix-'));
        id = join(dir, 'a.sock');
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    /** Runs two creates at once; expects one server and one EADDRINUSE. */
    async function expectOneWinner(options: { lockfile?: boolean }): Promise<void> {
        const results = await Promise.allSettled([
            Server.create({ id, adapter, ...options }),
            Server.create({ id, adapter, ...options }),
        ]);
        const servers = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
        const reasons = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
        expect(servers).toHaveLength(1);
        expect(reasons).toMatchObject([{ code: 'EADDRINUSE' }]);

        const client = await Client.connect({ id, adapter });
        await client.disconnect();
        await servers[0]!.close();
    }

    test('refuses a path that is not a socket', async () => {
        writeFileSync(id, 'precious');
        await expect(Server.create({ id, adapter })).rejects.toMatchObject({ code: 'ENOTSOCK' });
        expect(existsSync(id)).toBe(true);
    });

    test('handles paths beyond sun_path without cutting them off', async () => {
        const longDir = join(dir, 'd'.repeat(120 - dir.length - '//x.sock'.length));
        mkdirSync(longDir);
        const longId = join(longDir, 'x.sock');
        expect(longId).toHaveLength(120);

        if (adapter === 'bun' && process.platform === 'linux') {
            const server = await Server.create({ id: longId, adapter });
            const client = await Client.connect({ id: longId, adapter });
            await client.disconnect();
            await server.close();
        } else {
            const expected = { code: 'INVALID_PATH' };
            await expect(Server.create({ id: longId, adapter })).rejects.toMatchObject(expected);
            await expect(Client.connect({ id: longId, adapter })).rejects.toMatchObject(expected);
        }
    });

    test('mkdirParent creates a private directory but leaves an existing one alone', async () => {
        const parent = join(dir, 'run', 'app');
        const options = { id: join(parent, 'a.sock'), adapter };
        await expect(Server.create(options)).rejects.toThrow();
        expect(existsSync(parent)).toBe(false);

        const first = await Server.create({ ...options, mkdirParent: true });
        await first.close();
        expect(statSync(parent).mode & 0o777).toBe(0o700);

        chmodSync(parent, 0o755);
        const second = await Server.create({ ...options, mkdirParent: true });
        await second.close();
        expect(statSync(parent).mode & 0o777).toBe(0o755);
    });

    test('two servers starting on a free path: one wins', () => expectOneWinner({}));

    test('lockfile: two servers starting over a stale socket: one wins', async () => {
        await makeStaleSocket(id);
        await expectOneWinner({ lockfile: true });
        expect(readdirSync(dir)).toEqual([]);
    });

    test('lockfile: respects a fresh lock and replaces an abandoned one', async () => {
        const lockPath = `${id}.lock`;
        writeFileSync(lockPath, '');
        await expect(Server.create({ id, adapter, lockfile: true })).rejects.toMatchObject({
            code: 'EADDRINUSE',
        });

        const past = Date.now() / 1_000 - 11;
        utimesSync(lockPath, past, past);
        const server = await Server.create({ id, adapter, lockfile: true });
        expect(readdirSync(dir)).toEqual(['a.sock']);
        await server.close();
    });
});
