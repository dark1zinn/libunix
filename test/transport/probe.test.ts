import { describe, expect, test } from 'bun:test';
import { probeWith } from '../../src/transport/probe.ts';

function failWith(code: string): () => Promise<() => void> {
    return () => Promise.reject(Object.assign(new Error(code), { code }));
}

describe('probeWith', () => {
    test('counts a server that never answers as alive', async () => {
        expect(await probeWith(() => new Promise(() => {}), 10)).toBe('alive');
    });

    test('closes a probe socket that connects after the timeout', async () => {
        const connect = Promise.withResolvers<() => void>();
        const closed = Promise.withResolvers<void>();
        expect(await probeWith(() => connect.promise, 10)).toBe('alive');
        connect.resolve(() => closed.resolve());
        await closed.promise;
    });

    test('counts a full accept backlog as alive', async () => {
        expect(await probeWith(failWith('EAGAIN'), 1_000)).toBe('alive');
    });

    test('reports refused when nothing listens', async () => {
        expect(await probeWith(failWith('ECONNREFUSED'), 1_000)).toBe('refused');
        expect(await probeWith(failWith('ENOENT'), 1_000)).toBe('refused');
    });

    test('rethrows errors that say nothing about liveness', async () => {
        await expect(probeWith(failWith('EACCES'), 1_000)).rejects.toMatchObject({
            code: 'EACCES',
        });
    });
});
