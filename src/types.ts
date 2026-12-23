import type { Client } from './client/client.ts';

export interface ConnectionOptions {
    id: string;
    /** Transport backend. Omitted: Bun runtime if available, else `node:net` (Node.js 20+). */
    adapter?: 'bun' | 'node';
    /** When true, reject oversized or deeply nested envelope JSON before dispatch. */
    strictEnvelope?: boolean;
    /** Max envelope JSON bytes when strictEnvelope is true (default: max frame payload). */
    maxEnvelopeBytes?: number;
    /** Max JSON nesting depth when strictEnvelope is true (default: 64). */
    maxEnvelopeDepth?: number;
    /**
     * Max size of one frame in bytes, 1024 to 1048576 (default: 1048576). Applies both ways:
     * sending a larger message rejects, receiving one closes the connection.
     */
    maxFrameBytes?: number;
    /**
     * Max request handlers running at once per connection (default: 64). Extra requests get a BUSY
     * error.
     */
    maxConcurrentRequests?: number;
    /**
     * Max unanswered outgoing requests per connection (default: 1024). Extra requests reject with
     * BUSY.
     */
    maxPendingRequests?: number;
    /**
     * Max bytes waiting per connection for the other side to read them (default: 64 MiB). Going
     * over it closes the connection with QUEUE_FULL. `Infinity` removes the limit.
     */
    maxQueuedBytes?: number;
    /**
     * What to do on SIGINT/SIGTERM (default: `true`).
     * - `true`: close, then let the signal end the process, unless the app listens for it too.
     * - `{ swallow: true }`: close, but keep the process running.
     * - `false`: do not listen for signals. A server still removes its socket file on exit.
     */
    handleSignals?: boolean | HandleSignalsOptions;
}

export interface HandleSignalsOptions {
    /** Keep the process running after closing (default: false). */
    swallow?: boolean;
}

export interface ServerOptions extends ConnectionOptions {
    /** Permissions of the socket file (default: 0o600). */
    chmod?: number;
    /** Create the socket's parent directory if it is missing (default: false). */
    mkdirParent?: boolean | MkdirParentOptions;
    /**
     * Hold `<socket path>.lock` while starting (default: false), so that two servers starting at
     * once cannot remove each other's socket. Only works if every server on the path sets it.
     */
    lockfile?: boolean;
}

export interface MkdirParentOptions {
    /** Permissions of a newly created directory (default: 0o700). Existing ones stay as they are. */
    mode?: number;
}

export interface ReconnectOptions {
    /** Delay before a retry in milliseconds (default: 1000). */
    delayMs?: number;
    /** `exponential` doubles the delay after every failed retry (default: `fixed`). */
    backoff?: 'fixed' | 'exponential';
    /** Upper limit for the exponential delay in milliseconds (default: 30000). */
    maxDelayMs?: number;
    /**
     * Retries of the first connect before `Client.connect()` rejects (default: 5). After a later
     * loss the client retries until `disconnect()`.
     */
    attempts?: number;
}

export interface ClientOptions<
    OutgoingEvents extends Record<string, unknown> = Record<string, unknown>,
    IncomingEvents extends Record<string, unknown> = Record<string, unknown>,
> extends ConnectionOptions {
    /**
     * Called when an emit handler throws, an emitted payload fails schema validation, the
     * connection breaks because of an error, or `onConnect` fails during a reconnect.
     */
    onError?: (error: Error) => void;
    /** Keep the connection up. `true` uses the defaults of {@link ReconnectOptions}. */
    reconnect?: boolean | ReconnectOptions;
    /**
     * Runs on every successful connect and reconnect, before the client counts as connected. Use
     * `session` to talk to the server here; the client itself rejects until this has finished.
     * Register handlers for server events before the first request: the server's first message can
     * arrive together with the reply.
     *
     * If it throws, the connection is closed. During the first connect `Client.connect()` rejects
     * with that error; during a reconnect it goes to `onError` and the client tries again.
     */
    onConnect?: (session: ClientSession<OutgoingEvents, IncomingEvents>) => void | Promise<unknown>;
}

/** The messaging part of a client, bound to a connection that is still being set up. */
export type ClientSession<
    OutgoingEvents extends Record<string, unknown> = Record<string, unknown>,
    IncomingEvents extends Record<string, unknown> = Record<string, unknown>,
> = Pick<Client<OutgoingEvents, IncomingEvents>, 'on' | 'onRequest' | 'emit' | 'request'>;

export type MessageHandler<T = unknown> = (data: T) => void | Promise<void>;
export type RequestHandler<T = unknown, R = unknown> = (data: T) => R | Promise<R>;

/** Structural subset of a zod schema (zod v3/v4 compatible), so zod stays an optional dependency. */
export interface PayloadSchema<T = unknown> {
    safeParse(
        data: unknown,
    ): { success: true; data: T } | { success: false; error: { message: string } };
}
