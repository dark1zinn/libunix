import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';
import { Client, Server, type RemotePeer } from '../../src/index.ts';
import { z } from 'zod';
import { FrameError } from '../../src/protocol/frame.ts';
import { ADAPTERS, tempSocketPath } from '../_helpers.ts';

type ToServer = { hello: { name: string }; [event: string]: unknown };
type ToClient = { set_model: { model: string }; [event: string]: unknown };

const TOO_LARGE = 'x'.repeat(2_000_000);

describe.each(ADAPTERS)('request/response (%s)', (adapter) => {
    let server: Server<ToServer, ToClient>;
    let peer: RemotePeer<ToServer, ToClient>;
    let client: Client<ToServer, ToClient>;

    beforeEach(async () => {
        const id = tempSocketPath();
        server = await Server.create<ToServer, ToClient>({ id, adapter });
        const connected = Promise.withResolvers<RemotePeer<ToServer, ToClient>>();
        server.on('connection', (p) => connected.resolve(p));
        client = await Client.connect<ToServer, ToClient>({ id, adapter });
        peer = await connected.promise;
    });

    afterEach(async () => {
        await client.disconnect();
        await server.close();
    });

    test('peer.request resolves with what the client handler returns', async () => {
        client.onRequest('set_model', async ({ model }) => ({ ok: true, model }));
        const reply = await peer.request('set_model', { model: 'opus' });
        expect(reply).toEqual({ ok: true, model: 'opus' });
    });

    test('peer.request rejects with NO_HANDLER, TIMEOUT and CONNECTION_LOST', async () => {
        await expect(peer.request('missing', null)).rejects.toMatchObject({ code: 'NO_HANDLER' });

        client.onRequest('hang', () => new Promise(() => {}));
        await expect(peer.request('hang', null, 20)).rejects.toMatchObject({ code: 'TIMEOUT' });

        const outcome = peer.request('hang', null).catch((error: unknown) => error);
        await client.disconnect();
        expect(await outcome).toMatchObject({ code: 'CONNECTION_LOST' });
    });

    test('event maps type both directions', () => {
        const typeOnly = async (): Promise<void> => {
            // @ts-expect-error wrong payload for a server-to-client event
            await peer.request('set_model', { model: 1 });
            // @ts-expect-error wrong payload for a client-to-server event
            await client.request('hello', { name: 1 });
            client.on('set_model', ({ model }) => void model.toUpperCase());
        };
        expect(typeOnly).toBeFunction();
    });

    test('a request too large to send rejects at once and leaves nothing behind', async () => {
        vi.useFakeTimers();
        try {
            await expect(client.request('big', TOO_LARGE)).rejects.toBeInstanceOf(FrameError);
            // A leaked pending entry would hold its timeout and reject later, unobserved.
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    test('a schema that throws is reported instead of crashing the process', async () => {
        // zod refuses to run async checks in safeParse.
        const asyncSchema = z.string().refine(async () => true);
        const reported = Promise.withResolvers<Error>();
        server.on('error', (error) => reported.resolve(error));
        peer.on('note', () => {}, asyncSchema);
        peer.onRequest('ask', () => 'unreachable', asyncSchema);
        peer.onRequest('ping', () => 'pong');

        await client.emit('note', 'x');
        expect(await reported.promise).toMatchObject({ code: 'HANDLER_THROW' });
        await expect(client.request('ask', 'x', 1_000)).rejects.toMatchObject({
            code: 'HANDLER_THROW',
        });
        const reply = await client.request('ping', null);
        expect(reply).toBe('pong');
    });

    describe.each([['client asks server'], ['server asks client']])('%s', (direction) => {
        type Handler = () => unknown;
        const onRequest = (event: string, handler: Handler): void =>
            direction === 'client asks server'
                ? peer.onRequest(event, handler)
                : client.onRequest(event, handler);
        const request = (event: string): Promise<unknown> =>
            direction === 'client asks server'
                ? client.request(event, null, 1_000)
                : peer.request(event, null, 1_000);

        beforeEach(() => onRequest('ping', () => 'pong'));

        test('a handler returning undefined resolves to null', async () => {
            onRequest('void', () => undefined);
            expect(await request('void')).toBeNull();
            expect(await request('ping')).toBe('pong');
        });

        test.each([
            ['empty', ''],
            ['oversized', TOO_LARGE],
        ])('a handler error with an %s message rejects and keeps the connection', async (_n, m) => {
            onRequest('fail', () => {
                throw new Error(m);
            });
            await expect(request('fail')).rejects.toMatchObject({ code: 'HANDLER_THROW' });
            expect(await request('ping')).toBe('pong');
        });

        test('a handler error whose message is not a string keeps the connection', async () => {
            onRequest('fail', () => {
                throw Object.assign(new Error(), { message: { reason: 1 } });
            });
            await expect(request('fail')).rejects.toMatchObject({ code: 'HANDLER_THROW' });
            expect(await request('ping')).toBe('pong');
        });

        test('an oversized result rejects and keeps the connection', async () => {
            onRequest('huge', () => TOO_LARGE);
            await expect(request('huge')).rejects.toMatchObject({ code: 'HANDLER_THROW' });
            expect(await request('ping')).toBe('pong');
        });
    });
});
