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
}

export interface ServerOptions extends ConnectionOptions {
    chmod?: number;
    /** Max in-flight request handlers per peer (default: 64). Extra requests get a BUSY error. */
    maxConcurrentRequests?: number;
}

export interface ClientOptions extends ConnectionOptions {
    /** Called when an emit handler throws or an emitted payload fails schema validation. */
    onError?: (error: Error) => void;
    /** Max in-flight requests tracked by the client (default: 1024). Extra requests reject with BUSY. */
    maxPendingRequests?: number;
    reconnect?: {
        attempts: number;
        backoff: 'fixed' | 'exponential';
        initialDelay: number;
    };
}

export type MessageHandler<T = unknown> = (data: T) => void | Promise<void>;
export type RequestHandler<T = unknown, R = unknown> = (data: T) => R | Promise<R>;

/** Structural subset of a zod schema (zod v3/v4 compatible), so zod stays an optional dependency. */
export interface PayloadSchema<T = unknown> {
    safeParse(data: unknown): { success: true; data: T } | { success: false; error: { message: string } };
}
