import { assertChannelLimits, Channel, HandlerRegistry } from '../connection/channel.ts';
import { createTransportAdapter } from '../server/transport-factory.ts';
import type { TransportAdapter, TransportSocket } from '../transport/adapter.ts';
import type {
    ClientOptions,
    ClientSession,
    MessageHandler,
    PayloadSchema,
    RequestHandler,
} from '../types.ts';
import { LibunixError, toError } from '../utils/errors.ts';
import { registerLifecycle, unregisterLifecycle } from '../utils/lifecycle.ts';
import { assertSocketPathLength, resolveSocketPath } from '../utils/path.ts';
import {
    connectWithRetry,
    HandshakeError,
    resolveReconnect,
    retryDelay,
    sleep,
    type RetryPolicy,
} from './reconnect.ts';

type Events = Record<string, unknown>;

export class Client<
    OutgoingEvents extends Events = Events,
    IncomingEvents extends Events = Events,
> {
    private readonly handlers = new HandlerRegistry();
    private readonly disconnectCallbacks: ((error?: Error) => void)[] = [];
    private readonly retryPolicy: RetryPolicy | undefined;
    private readonly stopped = new AbortController();

    /** Set while connected, that is, after `onConnect` has finished. */
    private channel: Channel | undefined;
    /** Set while `onConnect` runs. */
    private pendingChannel: Channel | undefined;
    private disconnecting: Promise<void> | undefined;
    private readonly lifecycleParticipant = {
        close: () => this.disconnect(),
    };

    private constructor(
        private readonly options: ClientOptions<OutgoingEvents, IncomingEvents>,
        private readonly socketPath: string,
        private readonly transport: TransportAdapter,
    ) {
        this.retryPolicy = resolveReconnect(options.reconnect);
    }

    static async connect<Out extends Events = Events, In extends Events = Events>(
        options: ClientOptions<Out, In>,
    ): Promise<Client<Out, In>> {
        assertChannelLimits(options);
        const transport = createTransportAdapter(options.adapter);
        const socketPath = resolveSocketPath(options.id);
        assertSocketPathLength(socketPath, transport.maxPathBytes);
        const client = new Client<Out, In>(options, socketPath, transport);
        await client.connectFirst();
        registerLifecycle(client.lifecycleParticipant, options.handleSignals);
        return client;
    }

    /** False while disconnected, reconnecting, or still running `onConnect`. */
    get connected(): boolean {
        return this.channel !== undefined && !this.channel.closed;
    }

    on<T>(event: keyof IncomingEvents, handler: MessageHandler<T>, schema: PayloadSchema<T>): void;
    on<K extends keyof IncomingEvents>(event: K, handler: MessageHandler<IncomingEvents[K]>): void;
    on(event: keyof IncomingEvents, handler: MessageHandler<never>, schema?: PayloadSchema): void {
        this.handlers.messages.set(event as string, { handler: handler as MessageHandler, schema });
    }

    /** Answers `peer.request()` calls from the server. */
    onRequest<T, R>(
        event: keyof IncomingEvents,
        handler: RequestHandler<T, R>,
        schema: PayloadSchema<T>,
    ): void;
    onRequest<K extends keyof IncomingEvents, R>(
        event: K,
        handler: RequestHandler<IncomingEvents[K], R>,
    ): void;
    onRequest(
        event: keyof IncomingEvents,
        handler: RequestHandler<never>,
        schema?: PayloadSchema,
    ): void {
        this.handlers.requests.set(event as string, { handler: handler as RequestHandler, schema });
    }

    /**
     * Runs whenever an established connection is lost, but not for `disconnect()`. `error` is set
     * if a socket error or a protocol violation ended the connection.
     */
    onDisconnect(callback: (error?: Error) => void): void {
        this.disconnectCallbacks.push(callback);
    }

    /** Resolves once the message is queued, not once the server has read it. */
    async emit<K extends keyof OutgoingEvents>(event: K, data: OutgoingEvents[K]): Promise<void> {
        this.requireChannel().emit(event as string, data);
    }

    /**
     * Asks the server and resolves with what its `onRequest` handler returns. Rejects with TIMEOUT
     * after `timeoutMs` (default: 30000); `Infinity` waits until the connection closes.
     */
    async request<K extends keyof OutgoingEvents, ResponseType = unknown>(
        event: K,
        data: OutgoingEvents[K],
        timeoutMs?: number,
    ): Promise<ResponseType> {
        return this.requireChannel().request(
            event as string,
            data,
            timeoutMs,
        ) as Promise<ResponseType>;
    }

    /** Sends what is still queued, closes the connection and stops reconnecting. */
    disconnect(): Promise<void> {
        this.disconnecting ??= this.shutDown();
        return this.disconnecting;
    }

    private async shutDown(): Promise<void> {
        this.stopped.abort();
        const channel = this.channel ?? this.pendingChannel;
        this.channel = undefined;
        await channel?.close();
        unregisterLifecycle(this.lifecycleParticipant);
    }

    private requireChannel(): Channel {
        if (!this.channel) {
            throw new LibunixError('CONNECTION_LOST', 'Client is not connected');
        }
        return this.channel;
    }

    private async connectFirst(): Promise<void> {
        try {
            if (this.retryPolicy) {
                await connectWithRetry(() => this.openConnection(), this.retryPolicy);
            } else {
                await this.openConnection();
            }
        } catch (error) {
            throw error instanceof HandshakeError ? error.reason : error;
        }
    }

    /** Connects and runs `onConnect`; the client counts as connected once this resolves. */
    private async openConnection(): Promise<void> {
        const channel = await this.openChannel();
        if (this.stopped.signal.aborted) {
            await channel.close();
            throw new LibunixError('CONNECTION_LOST', 'Client disconnected');
        }

        this.pendingChannel = channel;
        try {
            await this.options.onConnect?.(this.createSession(channel));
        } catch (error) {
            if (channel.closed) {
                throw new LibunixError('CONNECTION_LOST', 'Connection lost during onConnect', {
                    cause: error,
                });
            }
            await channel.close();
            throw new HandshakeError(error);
        } finally {
            this.pendingChannel = undefined;
        }
        if (channel.closed) {
            throw new LibunixError('CONNECTION_LOST', 'Connection lost during onConnect');
        }
        this.channel = channel;
    }

    private async openChannel(): Promise<Channel> {
        // Per attempt, so that late events of an old socket cannot reach a newer channel.
        const attempt: { channel?: Channel } = {};
        try {
            await this.transport.connect(this.socketPath, {
                onOpen: (socket) => {
                    attempt.channel = this.createChannel(socket);
                },
                onData: (_socket, chunk) => attempt.channel?.ingest(chunk),
                onClose: (_socket, error) => attempt.channel?.handleSocketClosed(error),
                onError: (_socket, error) => attempt.channel?.fail(error),
            });
        } catch (error) {
            throw new LibunixError(
                'CONNECTION_LOST',
                `Could not connect to ${this.socketPath}: ${toError(error).message}`,
                { cause: error },
            );
        }
        // Transports call onOpen before connect() resolves.
        return attempt.channel!;
    }

    private createChannel(socket: TransportSocket): Channel {
        const channel: Channel = new Channel(socket, this.transport, this.handlers, this.options, {
            onError: (error) => this.reportError(error),
            onClosed: (error) => this.handleClosed(channel, error),
        });
        return channel;
    }

    private createSession(channel: Channel): ClientSession<OutgoingEvents, IncomingEvents> {
        type Self = Client<OutgoingEvents, IncomingEvents>;
        return {
            on: this.on.bind(this) as Self['on'],
            onRequest: this.onRequest.bind(this) as Self['onRequest'],
            emit: async (event, data) => channel.emit(event as string, data),
            request: <K extends keyof OutgoingEvents, ResponseType = unknown>(
                event: K,
                data: OutgoingEvents[K],
                timeoutMs?: number,
            ) => channel.request(event as string, data, timeoutMs) as Promise<ResponseType>,
        };
    }

    private handleClosed(channel: Channel, error: Error | undefined): void {
        // Never got past onConnect, or closed by disconnect().
        if (this.channel !== channel) {
            return;
        }
        this.channel = undefined;
        for (const callback of this.disconnectCallbacks) {
            try {
                callback(error);
            } catch (callbackError) {
                this.reportError(toError(callbackError));
            }
        }
        if (this.retryPolicy) {
            void this.reconnect(this.retryPolicy);
        }
    }

    private async reconnect(policy: RetryPolicy): Promise<void> {
        // Waits before the first try too: a server that accepts and drops must not cause a busy loop.
        for (let attempt = 0; ; attempt++) {
            await sleep(retryDelay(policy, attempt), this.stopped.signal);
            if (this.stopped.signal.aborted) {
                return;
            }
            try {
                await this.openConnection();
                return;
            } catch (error) {
                // A server that is still down is expected here; a refused handshake is not.
                if (error instanceof HandshakeError) {
                    this.reportError(toError(error.reason));
                }
            }
        }
    }

    private reportError(error: Error): void {
        try {
            this.options.onError?.(error);
        } catch {
            // a throwing onError must not break dispatch
        }
    }
}
