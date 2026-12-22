import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client, Server } from '../../src/index.ts';
import {
    lifecycleDebugState,
    registerLifecycle,
    unregisterLifecycle,
} from '../../src/utils/lifecycle.ts';
import { tempSocketPath, waitFor } from '../_helpers.ts';

describe('lifecycle registry', () => {
    test('attaches listeners on first register', () => {
        const participant = { close: async () => {} };
        registerLifecycle(participant);
        expect(lifecycleDebugState().listenersAttached).toBe(true);
        expect(lifecycleDebugState().refCount).toBe(1);
        unregisterLifecycle(participant);
        expect(lifecycleDebugState().listenersAttached).toBe(false);
        expect(lifecycleDebugState().refCount).toBe(0);
    });

    test('ref-counts multiple participants', () => {
        const a = { close: async () => {} };
        const b = { close: async () => {} };
        registerLifecycle(a);
        registerLifecycle(b);
        expect(lifecycleDebugState().refCount).toBe(2);
        unregisterLifecycle(a);
        expect(lifecycleDebugState().listenersAttached).toBe(true);
        unregisterLifecycle(b);
        expect(lifecycleDebugState().listenersAttached).toBe(false);
    });

    test('handleSignals: false installs no signal listener', async () => {
        const id = tempSocketPath();
        const before = process.listenerCount('SIGTERM');
        const server = await Server.create({ id, handleSignals: false });
        const client = await Client.connect({ id, handleSignals: false });
        expect(process.listenerCount('SIGTERM')).toBe(before);
        await client.disconnect();
        await server.close();
    });
});

describe('signals', () => {
    async function startFixture(handleSignals: unknown, extraListener = false) {
        const path = tempSocketPath();
        const child = Bun.spawn(
            [
                process.execPath,
                join(import.meta.dir, '../fixtures/signal-server.ts'),
                path,
                JSON.stringify(handleSignals),
                String(extraListener),
            ],
            { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
        );
        const reader = child.stdout.getReader();
        const nextOutput = async (): Promise<string> =>
            new TextDecoder().decode((await reader.read()).value).trim();
        expect(await nextOutput()).toBe('ready');
        expect(existsSync(path)).toBe(true);
        return { path, child, nextOutput };
    }

    test.each([
        ['SIGTERM', 143],
        ['SIGINT', 130],
    ] as const)('%s cleans up and ends the process by default', async (signal, exitCode) => {
        const { path, child } = await startFixture(true);
        child.kill(signal);
        expect(await child.exited).toBe(exitCode);
        expect(child.signalCode).toBe(signal);
        expect(existsSync(path)).toBe(false);
    });

    test.each([
        ['swallow is set', { swallow: true }, false],
        ['the app listens for the signal too', true, true],
    ])('cleans up but keeps running when %s', async (_name, handleSignals, extraListener) => {
        const { path, child, nextOutput } = await startFixture(handleSignals, extraListener);
        child.kill('SIGTERM');
        await waitFor(() => !existsSync(path));
        child.stdin.write('still there?\n');
        child.stdin.flush();
        expect(await nextOutput()).toBe('alive');
        child.kill('SIGKILL');
        await child.exited;
    });
});
