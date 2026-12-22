import { expect, test } from 'bun:test';
import { RemotePeer } from '../../src/server/peer.ts';
import { MessageType } from '../../src/protocol/constants.ts';
import { encodeFrame } from '../../src/protocol/frame.ts';
import { encodeRequest } from '../../src/protocol/envelope.ts';

test('peer replies BUSY beyond maxConcurrentRequests', async () => {
    const writes: Uint8Array[] = [];
    const transport: any = {
        write: (_s: unknown, f: Uint8Array) => writes.push(f),
        close: async () => {},
    };
    const peer = new RemotePeer<any>({ handleId: 'p' } as any, transport, () => {}, {
        maxConcurrentRequests: 1,
    });
    let release!: () => void;
    peer.onRequest('slow', () => new Promise((r) => (release = () => r(1))));
    const mk = (n: number) =>
        encodeFrame(MessageType.Request, new Uint8Array(16).fill(n), encodeRequest('slow', {}));
    peer.ingest(mk(1));
    peer.ingest(mk(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(writes.length).toBe(1);
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(writes.length).toBe(2);
});
