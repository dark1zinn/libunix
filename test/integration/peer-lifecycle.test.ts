import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Client, Server, type RemotePeer } from '../../src/index.ts';
import { ADAPTERS, tempSocketPath } from '../_helpers.ts';

type Peer = RemotePeer<Record<string, unknown>>;

describe.each(ADAPTERS)('peer lifecycle (%s)', (adapter) => {
    let id: string;
    let server: Server;

    beforeEach(async () => {
        id = tempSocketPath();
        server = await Server.create({ id, adapter });
    });

    afterEach(() => server.close());

    function nextPeer(): Promise<Peer> {
        const connected = Promise.withResolvers<Peer>();
        server.on('connection', (peer) => connected.resolve(peer));
        return connected.promise;
    }

    test('disconnect fires once, after the peer has left server.peers', async () => {
        const connected = nextPeer();
        const events: { id: string; error: Error | undefined; peersLeft: number }[] = [];
        const gone = Promise.withResolvers<void>();
        server.on('disconnect', (peer, error) => {
            events.push({ id: peer.id, error, peersLeft: server.peers.size });
            gone.resolve();
        });

        const client = await Client.connect({ id, adapter });
        const peer = await connected;
        expect(server.peers.get(peer.id)).toBe(peer);

        await client.disconnect();
        await gone.promise;
        await server.close();
        expect(events).toEqual([{ id: peer.id, error: undefined, peersLeft: 0 }]);
    });

    test('peer.close drops the client and later emits reject', async () => {
        const connected = nextPeer();
        const client = await Client.connect({ id, adapter });
        const lost = Promise.withResolvers<Error | undefined>();
        client.onDisconnect((error) => lost.resolve(error));
        const peer = await connected;

        await peer.close();
        expect(await lost.promise).toBeUndefined();
        expect(peer.closed).toBe(true);
        await expect(peer.emit('late', null)).rejects.toMatchObject({ code: 'CONNECTION_LOST' });

        const lateCallback = Promise.withResolvers<void>();
        peer.onClose(() => lateCallback.resolve());
        await lateCallback.promise;
        await client.disconnect();
    });

    test('a throwing connection handler reports the error and drops the client', async () => {
        const errors: string[] = [];
        let laterHandlerRan = false;
        server.on('error', (error) => errors.push(error.message));
        server.on('connection', () => {
            throw new Error('not today');
        });
        server.on('connection', () => {
            laterHandlerRan = true;
        });
        const gone = Promise.withResolvers<void>();
        server.on('disconnect', () => gone.resolve());

        const client = await Client.connect({ id, adapter });
        await gone.promise;
        expect(errors).toEqual(['not today']);
        expect(laterHandlerRan).toBe(false);
        await client.disconnect();
    });

    test('server.close disconnects every client', async () => {
        const connected = nextPeer();
        let disconnects = 0;
        server.on('disconnect', () => disconnects++);
        const client = await Client.connect({ id, adapter });
        await connected;

        await Promise.all([server.close(), server.close()]);
        expect(disconnects).toBe(1);
        expect(server.peers.size).toBe(0);
        await client.disconnect();
    });

    test('broadcast reaches every client exactly once', async () => {
        await server.broadcast('news', 'nobody is listening');
        server.on('connection', (peer) => peer.onRequest('ping', () => 'pong'));

        const received: unknown[][] = [];
        const clients = await Promise.all(
            [0, 1, 2].map(async (n) => {
                const client = await Client.connect({ id, adapter });
                received[n] = [];
                client.on('news', (data) => void received[n]!.push(data));
                await client.request('ping', null);
                return client;
            }),
        );

        await server.broadcast('news', 'hello');
        // Frames keep their order, so the broadcast arrived before this reply.
        await Promise.all(clients.map((client) => client.request('ping', null)));
        expect(received).toEqual([['hello'], ['hello'], ['hello']]);
        await Promise.all(clients.map((client) => client.disconnect()));
    });
});
