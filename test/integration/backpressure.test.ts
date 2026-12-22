import { describe, expect, test } from 'bun:test';
import { Client, Server } from '../../src/index.ts';
import { ADAPTERS, tempSocketPath, waitFor } from '../_helpers.ts';

type Blob = { n: number; body: string };

const BODY_LENGTH = 1_000_000;

function blob(n: number): Blob {
    return { n, body: String.fromCharCode(97 + (n % 26)).repeat(BODY_LENGTH) };
}

function expectBlobs(received: Blob[], count: number): void {
    expect(received.map((b) => b.n)).toEqual(Array.from({ length: count }, (_, n) => n));
    expect(received.every((b) => b.body === blob(b.n).body)).toBe(true);
}

describe.each(ADAPTERS)('backpressure (%s)', (adapter) => {
    test('server to client keeps 32 large frames intact and in order', async () => {
        const id = tempSocketPath();
        const server = await Server.create({ id, adapter });
        server.on('connection', (peer) => {
            peer.on('start', async () => {
                for (let n = 0; n < 32; n++) {
                    await peer.emit('blob', blob(n));
                }
            });
        });
        const client = await Client.connect({ id, adapter });
        const received: Blob[] = [];
        client.on('blob', (data) => {
            received.push(data as Blob);
        });

        await client.emit('start', null);
        await waitFor(() => received.length === 32);
        expectBlobs(received, 32);

        await client.disconnect();
        await server.close();
    });

    test('client to server keeps 32 large frames intact and in order', async () => {
        const id = tempSocketPath();
        const server = await Server.create({ id, adapter });
        const received: Blob[] = [];
        server.on('connection', (peer) => {
            peer.on('blob', (data) => {
                received.push(data as Blob);
            });
        });
        const client = await Client.connect({ id, adapter });

        for (let n = 0; n < 32; n++) {
            await client.emit('blob', blob(n));
        }
        await waitFor(() => received.length === 32);
        expectBlobs(received, 32);

        await client.disconnect();
        await server.close();
    });
});
