import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { encodeEmitFrame } from '../connection/channel.ts';
import { assertMaxFrameBytes } from '../protocol/frame.ts';
import type {
    TransportAdapter,
    TransportListenHandle,
    TransportSocket,
} from '../transport/adapter.ts';
import type { ServerOptions } from '../types.ts';
import { LibunixError, toError } from '../utils/errors.ts';
import { registerLifecycle, unregisterLifecycle } from '../utils/lifecycle.ts';
import { assertSocketPathLength, resolveSocketPath } from '../utils/path.ts';
import { RemotePeer } from './peer.ts';
import { createParentDirectory, prepareSocketPath } from './socket-hygiene.ts';
import { acquireStartupLock } from './startup-lock.ts';
import { createTransportAdapter } from './transport-factory.ts';

type Events = Record<string, unknown>;
type ConnectionHandler<In extends Events, Out extends Events> = (peer: RemotePeer<In, Out>) => void;
type DisconnectHandler<In extends Events, Out extends Events> = (
    peer: RemotePeer<In, Out>,
    error?: Error,
) => void;
type ErrorHandler = (err: Error) => void;

export class Server<
    IncomingEvents extends Events = Events,
    OutgoingEvents extends Events = Events,
> {
    private readonly connectionHandlers: ConnectionHandler<IncomingEvents, OutgoingEvents>[] = [];
    private readonly disconnectHandlers: DisconnectHandler<IncomingEvents, OutgoingEvents>[] = [];
    private readonly errorHandlers: ErrorHandler[] = [];
    private readonly peersById = new Map<string, RemotePeer<IncomingEvents, OutgoingEvents>>();

    private listener: TransportListenHandle | undefined;
    private closing: Promise<void> | undefined;
    private readonly lifecycleParticipant = {
        close: () => this.close(),
        disposeSync: () => this.stopListening(),
    };

    private constructor(
        private readonly options: ServerOptions,
        private readonly socketPath: string,
        private readonly transport: TransportAdapter,
    ) {}

    static async create<In extends Events = Events, Out extends Events = Events>(
        options: ServerOptions,
    ): Promise<Server<In, Out>> {
        assertMaxFrameBytes(options.maxFrameBytes);
        const transport = createTransportAdapter(options.adapter);
        const socketPath = resolveSocketPath(options.id);
        assertSocketPathLength(socketPath, transport.maxPathBytes);
        const { mkdirParent } = options;
        if (mkdirParent) {
            createParentDirectory(socketPath, mkdirParent === true ? undefined : mkdirParent.mode);
        }

        const server = new Server<In, Out>(options, socketPath, transport);
        const releaseLock = options.lockfile ? acquireStartupLock(socketPath) : undefined;
        try {
            await prepareSocketPath(socketPath, transport);
            await server.start();
        } finally {
            releaseLock?.();
        }
        registerLifecycle(server.lifecycleParticipant, options.handleSignals);
        return server;
    }

    /** Connected clients by `peer.id`. */
    get peers(): ReadonlyMap<string, RemotePeer<IncomingEvents, OutgoingEvents>> {
        return this.peersById;
    }

    on(event: 'connection', callback: ConnectionHandler<IncomingEvents, OutgoingEvents>): this;
    /**
     * Fires once per client when its connection is gone; the client has already left `peers`.
     * `error` is set if a socket error or a protocol violation ended it.
     */
    on(event: 'disconnect', callback: DisconnectHandler<IncomingEvents, OutgoingEvents>): this;
    on(event: 'error', callback: ErrorHandler): this;
    on(
        event: 'connection' | 'disconnect' | 'error',
        callback:
            | ConnectionHandler<IncomingEvents, OutgoingEvents>
            | DisconnectHandler<IncomingEvents, OutgoingEvents>
            | ErrorHandler,
    ): this {
        if (event === 'connection') {
            this.connectionHandlers.push(
                callback as ConnectionHandler<IncomingEvents, OutgoingEvents>,
            );
        } else if (event === 'disconnect') {
            this.disconnectHandlers.push(
                callback as DisconnectHandler<IncomingEvents, OutgoingEvents>,
            );
        } else {
            this.errorHandlers.push(callback as ErrorHandler);
        }
        return this;
    }

    /** Sends a one-way event to every connected client. */
    async broadcast<K extends keyof OutgoingEvents>(
        event: K,
        data: OutgoingEvents[K],
    ): Promise<void> {
        if (this.peersById.size === 0) {
            return;
        }
        const frame = encodeEmitFrame(event as string, data, this.options.maxFrameBytes);
        for (const peer of this.peersById.values()) {
            peer.sendFrame(frame);
        }
    }

    /**
     * Stops accepting clients and removes the socket file at once, then closes every connection
     * after sending what is still queued for it.
     */
    close(): Promise<void> {
        this.closing ??= this.shutDown();
        return this.closing;
    }

    [Symbol.dispose](): void {
        void this.close();
    }

    private async shutDown(): Promise<void> {
        this.stopListening();
        await Promise.all([...this.peersById.values()].map((peer) => peer.close()));
        unregisterLifecycle(this.lifecycleParticipant);
    }

    /** Unlinks together with the listener: any later, the path may belong to a new server. */
    private stopListening(): void {
        if (!this.listener) {
            return;
        }
        this.listener.close(false);
        this.listener = undefined;
        try {
            unlinkSync(this.socketPath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                this.emitError(toError(error));
            }
        }
    }

    private async start(): Promise<void> {
        // Restrict permissions at creation time so the socket is never briefly world-accessible.
        const mode = this.options.chmod ?? 0o600;
        const previousUmask = process.umask(~mode & 0o777);
        let listening: Promise<TransportListenHandle>;
        try {
            listening = this.transport.listen(this.socketPath, {
                onOpen: (socket) => this.addPeer(socket),
                onData: (socket, chunk) => this.peersById.get(socket.handleId)?.ingest(chunk),
                onClose: (socket, error) =>
                    this.peersById.get(socket.handleId)?.handleSocketClosed(error),
                onError: (socket, error) => this.peersById.get(socket.handleId)?.fail(error),
                onListenerError: (error) => this.emitError(error),
            });
        } finally {
            // The bind already happened; never hold the process-wide umask across an await.
            process.umask(previousUmask);
        }

        try {
            this.listener = await listening;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
                throw new LibunixError(
                    'EADDRINUSE',
                    `Another process is already listening on ${this.socketPath}`,
                    { cause: error },
                );
            }
            throw error;
        }

        if (existsSync(this.socketPath)) {
            chmodSync(this.socketPath, mode);
        }
    }

    private addPeer(socket: TransportSocket): void {
        const peer = new RemotePeer<IncomingEvents, OutgoingEvents>(
            socket,
            this.transport,
            (error) => this.emitError(error),
            this.options,
        );
        this.peersById.set(peer.id, peer);
        peer.onClose((error) => this.removePeer(peer, error));

        for (const handler of this.connectionHandlers) {
            try {
                handler(peer);
            } catch (error) {
                this.emitError(toError(error));
                void peer.close();
                return;
            }
        }
    }

    private removePeer(
        peer: RemotePeer<IncomingEvents, OutgoingEvents>,
        error: Error | undefined,
    ): void {
        this.peersById.delete(peer.id);
        for (const handler of this.disconnectHandlers) {
            try {
                handler(peer, error);
            } catch (handlerError) {
                this.emitError(toError(handlerError));
            }
        }
    }

    private emitError(error: Error): void {
        for (const handler of this.errorHandlers) {
            handler(error);
        }
    }
}

export { RemotePeer };
