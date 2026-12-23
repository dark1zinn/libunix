import { Channel, HandlerRegistry, type ChannelLimits } from '../connection/channel.ts';
import type { TransportAdapter, TransportSocket } from '../transport/adapter.ts';
import type { MessageHandler, PayloadSchema, RequestHandler } from '../types.ts';
import { toError } from '../utils/errors.ts';

type CloseCallback = (error?: Error) => void;

export class RemotePeer<
    IncomingEvents extends Record<string, unknown>,
    OutgoingEvents extends Record<string, unknown> = Record<string, unknown>,
> {
    readonly id: string;
    private readonly handlers = new HandlerRegistry();
    private readonly channel: Channel;
    private readonly closeCallbacks: CloseCallback[] = [];
    private isGone = false;
    private closeError: Error | undefined;

    constructor(
        readonly socket: TransportSocket,
        transport: TransportAdapter,
        private readonly onError: (error: Error) => void,
        limits: ChannelLimits = {},
    ) {
        this.id = socket.handleId;
        this.channel = new Channel(socket, transport, this.handlers, limits, {
            onError,
            onClosed: (error) => this.handleClosed(error),
        });
    }

    /** True as soon as the connection starts closing, from either side. */
    get closed(): boolean {
        return this.channel.closed;
    }

    on<K extends keyof IncomingEvents>(
        event: K,
        handler: MessageHandler<IncomingEvents[K]>,
        schema?: PayloadSchema,
    ): void {
        this.handlers.messages.set(event as string, { handler: handler as MessageHandler, schema });
    }

    onRequest<K extends keyof IncomingEvents, R>(
        event: K,
        handler: RequestHandler<IncomingEvents[K], R>,
        schema?: PayloadSchema,
    ): void {
        this.handlers.requests.set(event as string, { handler: handler as RequestHandler, schema });
    }

    /** Resolves once the message is queued, not once the client has read it. */
    async emit<K extends keyof OutgoingEvents>(event: K, data: OutgoingEvents[K]): Promise<void> {
        this.channel.emit(event as string, data);
    }

    /**
     * Asks the client and resolves with what its `onRequest` handler returns. Rejects with TIMEOUT
     * after `timeoutMs` (default: 30000); `Infinity` waits until the connection closes.
     */
    request<K extends keyof OutgoingEvents, ResponseType = unknown>(
        event: K,
        data: OutgoingEvents[K],
        timeoutMs?: number,
    ): Promise<ResponseType> {
        return this.channel.request(event as string, data, timeoutMs) as Promise<ResponseType>;
    }

    /**
     * Sends what is still queued, then closes the connection to this client. Replies of handlers
     * that are still running are not sent.
     */
    close(): Promise<void> {
        return this.channel.close();
    }

    /**
     * Runs once the connection is gone, or right away if it already is. `error` is set if a socket
     * error or a protocol violation ended it.
     */
    onClose(callback: CloseCallback): void {
        if (this.isGone) {
            queueMicrotask(() => this.runCloseCallback(callback));
            return;
        }
        this.closeCallbacks.push(callback);
    }

    /** @internal */
    sendFrame(frame: Uint8Array): void {
        this.channel.sendFrame(frame);
    }

    /** @internal */
    ingest(chunk: Uint8Array): void {
        this.channel.ingest(chunk);
    }

    /** @internal */
    fail(error: Error): void {
        this.channel.fail(error);
    }

    /** @internal */
    handleSocketClosed(error?: Error): void {
        this.channel.handleSocketClosed(error);
    }

    private handleClosed(error: Error | undefined): void {
        this.isGone = true;
        this.closeError = error;
        for (const callback of this.closeCallbacks.splice(0)) {
            this.runCloseCallback(callback);
        }
    }

    private runCloseCallback(callback: CloseCallback): void {
        try {
            callback(this.closeError);
        } catch (error) {
            this.onError(toError(error));
        }
    }
}
