import { describe, expect, test } from 'bun:test';
import { Client, Server } from '../../src/index.ts';
import { MessageType } from '../../src/protocol/constants.ts';
import { encodeEmit } from '../../src/protocol/envelope.ts';
import { encodeFrame, zeroCorrelation } from '../../src/protocol/frame.ts';
import { createTransportAdapter } from '../../src/server/transport-factory.ts';
import { ADAPTERS, tempSocketPath, waitFor } from '../_helpers.ts';

function emitFrame(data: unknown): Uint8Array {
    return encodeFrame(MessageType.EventEmit, zeroCorrelation(), encodeEmit('x', data));
}

function unknownTypeFrame(): Uint8Array {
    const frame = emitFrame(null);
    frame[4] = 0xff;
    return frame;
}

describe.each(ADAPTERS)('protocol violations (%s)', (adapter) => {
    test.each([
        ['an unknown message type', {}, unknownTypeFrame()],
        [
            'an over-deep envelope',
            { strictEnvelope: true, maxEnvelopeDepth: 3 },
            emitFrame([[[[1]]]]),
        ],
        ['a frame over maxFrameBytes', { maxFrameBytes: 4096 }, emitFrame('a'.repeat(5_000))],
    ])('server drops a client that sends %s', async (_name, options, frame) => {
        const id = tempSocketPath();
        const server = await Server.create({ id, adapter, ...options });
        const errors: Error[] = [];
        const disconnects: (Error | undefined)[] = [];
        server.on('error', (error) => errors.push(error));
        server.on('disconnect', (_peer, error) => disconnects.push(error));

        const transport = createTransportAdapter(adapter);
        const rawClosed = Promise.withResolvers<void>();
        const raw = await transport.connect(id, {
            onData() {},
            onClose: () => rawClosed.resolve(),
        });
        transport.write(raw, frame);

        await rawClosed.promise;
        await waitFor(() => disconnects.length > 0);
        expect(errors).toHaveLength(1);
        expect(disconnects).toEqual([errors[0]]);
        await server.close();
    });

    test('client drops a server that sends an unknown message type', async () => {
        const id = tempSocketPath();
        const transport = createTransportAdapter(adapter);
        const serverSideClosed = Promise.withResolvers<void>();
        const listener = await transport.listen(id, {
            onData: (socket) => transport.write(socket, unknownTypeFrame()),
            onClose: () => serverSideClosed.resolve(),
        });

        const client = await Client.connect({ id, adapter });
        const lost = Promise.withResolvers<Error | undefined>();
        client.onDisconnect((error) => lost.resolve(error));
        await client.emit('go', null);

        expect((await lost.promise)?.message).toContain('Unknown message type');
        expect(client.connected).toBe(false);
        await serverSideClosed.promise;
        await client.disconnect();
        listener.close(true);
    });

    test('maxFrameBytes also rejects outbound messages and invalid values', async () => {
        const id = tempSocketPath();
        const server = await Server.create({ id, adapter });
        const client = await Client.connect({ id, adapter, maxFrameBytes: 4096 });
        await expect(client.emit('x', 'a'.repeat(5_000))).rejects.toThrow('maxFrameBytes');
        await client.disconnect();
        await server.close();

        await expect(Server.create({ id, adapter, maxFrameBytes: 10 })).rejects.toThrow(RangeError);
        await expect(Server.create({ id, adapter, maxQueuedBytes: 0 })).rejects.toThrow(RangeError);
        await expect(Client.connect({ id, adapter, maxFrameBytes: 10 })).rejects.toThrow(
            RangeError,
        );
    });
});
