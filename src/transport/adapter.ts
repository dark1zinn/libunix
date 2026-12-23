/** Longest socket path, in bytes, that fits `sockaddr_un.sun_path` with its NUL terminator. */
export const SUN_PATH_MAX_BYTES = process.platform === 'darwin' ? 103 : 107;

/** How long `close()` waits for the peer to drain queued bytes before destroying the socket. */
export const CLOSE_FLUSH_TIMEOUT_MS = 1_000;

export interface TransportSocket {
    readonly handleId: string;
}

export interface TransportListenHandle {
    close(closeActiveConnections?: boolean): void;
}

/**
 * Socket handlers run only for sockets that opened: `onOpen`, then `onData` any number of times,
 * then `onClose` once. After `onError` the owner must close the socket.
 */
export interface TransportSocketHandlers {
    onOpen?: (socket: TransportSocket) => void;
    onData: (socket: TransportSocket, chunk: Uint8Array) => void;
    onClose?: (socket: TransportSocket, error?: Error) => void;
    onError?: (socket: TransportSocket, error: Error) => void;
    /** The listener itself failed after it had started listening. */
    onListenerError?: (error: Error) => void;
}

export type ProbeConnectResult = 'alive' | 'refused';

export interface TransportAdapter {
    /** Longest socket path, in bytes, this transport can bind and connect to. */
    readonly maxPathBytes: number;

    /**
     * Binds synchronously, before the returned promise settles, so that callers can scope
     * `process.umask` around the call.
     */
    listen(path: string, handlers: TransportSocketHandlers): Promise<TransportListenHandle>;

    connect(path: string, handlers: TransportSocketHandlers): Promise<TransportSocket>;

    /**
     * Short-lived connect attempt for socket file hygiene (§4.1).
     */
    probeConnect(path: string, timeoutMs?: number): Promise<ProbeConnectResult>;

    /**
     * Queues `data`; bytes the kernel does not accept yet are sent once the socket drains. Returns
     * how many bytes are still queued for the socket.
     */
    write(socket: TransportSocket, data: Uint8Array): number;

    /**
     * Sends what is still queued, then closes. Destroys the socket if the peer has not drained it
     * within {@link CLOSE_FLUSH_TIMEOUT_MS}.
     */
    close(socket: TransportSocket): Promise<void>;
}
