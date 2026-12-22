import { expect, test } from 'bun:test';
import { z } from 'zod';
import { RemotePeer } from '../../src/server/peer.ts';
import { MessageType } from '../../src/protocol/constants.ts';
import { encodeFrame } from '../../src/protocol/frame.ts';
import { encodeRequest } from '../../src/protocol/envelope.ts';

test('zod schema rejects invalid request payload and passes valid one', async () => {
    const writes: Uint8Array[] = [];
    const transport: any = {
        write: (_s: unknown, f: Uint8Array) => writes.push(f),
        close: async () => {},
    };
    const peer = new RemotePeer<any>({ handleId: 'p' } as any, transport, () => {});
    let got: unknown;
    peer.onRequest(
        'add',
        (d: any) => ((got = d), d.a + d.b),
        z.object({ a: z.number(), b: z.number() }),
    );
    const mk = (n: number, data: unknown) =>
        encodeFrame(MessageType.Request, new Uint8Array(16).fill(n), encodeRequest('add', data));
    peer.ingest(mk(1, { a: 'x' }));
    peer.ingest(mk(2, { a: 1, b: 2 }));
    await new Promise((r) => setTimeout(r, 10));
    expect(writes.length).toBe(2);
    expect(got).toEqual({ a: 1, b: 2 });
    expect(new TextDecoder().decode(writes[0]!)).toContain('INVALID_PAYLOAD');
});
