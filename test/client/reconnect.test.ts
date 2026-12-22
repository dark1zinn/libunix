import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';
import { Client, Server, type LibunixError } from '../../src/index.ts';
import { resolveReconnect, retryDelay } from '../../src/client/reconnect.ts';
import { ADAPTERS, tempSocketPath, waitFor } from '../_helpers.ts';

describe('retry policy', () => {
    test('true and explicit undefined fall back to the defaults', () => {
        const defaults = { delayMs: 1_000, backoff: 'fixed', maxDelayMs: 30_000, attempts: 5 };
        expect(resolveReconnect(true)).toEqual(defaults as never);
        expect(resolveReconnect({ delayMs: undefined })).toEqual(defaults as never);
        expect(resolveReconnect(false)).toBeUndefined();
    });

    test('exponential delay doubles up to maxDelayMs', () => {
        const policy = resolveReconnect({ delayMs: 10, backoff: 'exponential', maxDelayMs: 50 })!;
        expect([0, 1, 2, 3, 2_000].map((attempt) => retryDelay(policy, attempt))).toEqual([
            10, 20, 40, 50, 50,
        ]);
    });
});

describe.each(ADAPTERS)('reconnect (%s)', (adapter) => {
    let id: string;
    const servers: Server[] = [];

    beforeEach(() => {
        id = tempSocketPath();
    });

    afterEach(async () => {
        vi.useRealTimers();
        await Promise.all(servers.splice(0).map((server) => server.close()));
    });

    async function startServer(hello: () => unknown = () => 'welcome'): Promise<Server> {
        const server = await Server.create({ id, adapter });
        servers.push(server);
        server.on('connection', (peer) => peer.onRequest('hello', hello));
        return server;
    }

    function nextLoss(client: Client): Promise<void> {
        const lost = Promise.withResolvers<void>();
        client.onDisconnect(() => lost.resolve());
        return lost.promise;
    }

    test('comes back after a server restart with its handlers', async () => {
        const first = await startServer();
        let connects = 0;
        const client = await Client.connect({
            id,
            adapter,
            reconnect: { delayMs: 20 },
            onConnect: () => {
                connects++;
            },
        });
        const pushed = Promise.withResolvers<unknown>();
        client.on('push', (data) => pushed.resolve(data));

        const lost = nextLoss(client);
        await first.close();
        await lost;
        expect(client.connected).toBe(false);
        await expect(client.request('hello', null)).rejects.toMatchObject({
            code: 'CONNECTION_LOST',
        });

        const second = await startServer();
        await waitFor(() => client.connected);
        expect(connects).toBe(2);
        expect(await client.request<string, string>('hello', null)).toBe('welcome');
        await second.broadcast('push', 42);
        expect(await pushed.promise).toBe(42);
        await client.disconnect();
    });

    test('disconnect cancels a scheduled retry', async () => {
        const first = await startServer();
        const client = await Client.connect({ id, adapter, reconnect: true });
        vi.useFakeTimers();
        const lost = nextLoss(client);
        await first.close();
        await lost;
        expect(vi.getTimerCount()).toBe(1);

        await client.disconnect();
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();

        const second = await startServer();
        let connections = 0;
        second.on('connection', () => connections++);
        const other = await Client.connect({ id, adapter });
        await other.request('hello', null);
        expect(connections).toBe(1);
        await other.disconnect();
    });

    test('the first connect gives up after its attempts', async () => {
        const error = await Client.connect({
            id,
            adapter,
            reconnect: { attempts: 2, delayMs: 10 },
        }).then(
            () => undefined,
            (reason: LibunixError) => reason,
        );
        expect(error?.code).toBe('CONNECTION_LOST');
        expect(error?.cause).toMatchObject({ code: 'ENOENT' });
    });

    test('the first connect succeeds once the server appears', async () => {
        const connecting = Client.connect({
            id,
            adapter,
            reconnect: { attempts: 200, delayMs: 5 },
        });
        await startServer();
        const client = await connecting;
        expect(client.connected).toBe(true);
        await client.disconnect();
    });

    test('a hello refused on the first connect rejects without retrying', async () => {
        const server = await startServer(() => {
            throw new Error('duplicate name');
        });
        let connections = 0;
        server.on('connection', () => connections++);
        await expect(
            Client.connect({
                id,
                adapter,
                reconnect: { delayMs: 1 },
                onConnect: (session) => session.request('hello', null),
            }),
        ).rejects.toMatchObject({ code: 'HANDLER_THROW', message: 'duplicate name' });
        expect(connections).toBe(1);
    });

    test('a hello refused during a reconnect is reported and retried', async () => {
        const first = await startServer();
        const errors: string[] = [];
        const client = await Client.connect({
            id,
            adapter,
            reconnect: { delayMs: 5 },
            onError: (error) => errors.push(error.message),
            onConnect: (session) => session.request('hello', null),
        });
        const lost = nextLoss(client);
        await first.close();
        await lost;

        let hellos = 0;
        await startServer(() => {
            if (++hellos === 1) {
                throw new Error('still registered');
            }
            return 'welcome';
        });
        await waitFor(() => client.connected);
        expect(hellos).toBe(2);
        expect(errors).toEqual(['still registered']);
        await client.disconnect();
    });

    test('only the session can talk to the server while onConnect runs', async () => {
        const first = await startServer();
        const outcomes: unknown[] = [];
        let client: Client | undefined;
        client = await Client.connect({
            id,
            adapter,
            reconnect: { delayMs: 5 },
            onConnect: async (session) => {
                if (!client) {
                    return;
                }
                outcomes.push(client.connected);
                outcomes.push(
                    await client.request('hello', null).catch((e: LibunixError) => e.code),
                );
                outcomes.push(await session.request('hello', null));
            },
        });
        const lost = nextLoss(client);
        await first.close();
        await lost;
        await startServer();
        await waitFor(() => client.connected);
        expect(outcomes).toEqual([false, 'CONNECTION_LOST', 'welcome']);
        await client.disconnect();
    });
});
