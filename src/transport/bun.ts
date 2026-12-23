import type { Socket, SocketHandler, SocketListener } from 'bun';
import { toError } from '../utils/errors.ts';
import {
    CLOSE_FLUSH_TIMEOUT_MS,
    SUN_PATH_MAX_BYTES,
    type ProbeConnectResult,
    type TransportAdapter,
    type TransportListenHandle,
    type TransportSocket,
    type TransportSocketHandlers,
} from './adapter.ts';
import { DEFAULT_PROBE_TIMEOUT_MS, probeWith } from './probe.ts';
import { SendQueue } from './send-queue.ts';

type BunSocketData = {
    handle: BunSocketHandle;
};

type BunSocket = Socket<BunSocketData>;

function toUint8Array(data: string | ArrayBuffer | Uint8Array): Uint8Array {
    if (typeof data === 'string') {
        return new TextEncoder().encode(data);
    }
    if (data instanceof Uint8Array) {
        return data;
    }
    return new Uint8Array(data);
}

export class BunSocketHandle implements TransportSocket {
    readonly handleId: string;

    constructor(readonly native: BunSocket) {
        this.handleId = crypto.randomUUID();
    }

    static fromNative(native: BunSocket): BunSocketHandle {
        const existing = native.data?.handle;
        if (existing) {
            return existing;
        }
        const handle = new BunSocketHandle(native);
        native.data = { handle };
        return handle;
    }
}

const probeSocketHandlers: SocketHandler<BunSocketData> = {
    open() {},
    data() {},
    error() {},
};

export class BunTransportAdapter implements TransportAdapter {
    // On Linux, Bun reaches paths beyond sun_path.
    readonly maxPathBytes = process.platform === 'linux' ? Infinity : SUN_PATH_MAX_BYTES;

    private readonly outbound = new SendQueue((socket, data) =>
        (socket as BunSocketHandle).native.write(data),
    );

    async listen(path: string, handlers: TransportSocketHandlers): Promise<TransportListenHandle> {
        const listener: SocketListener<BunSocketData> = Bun.listen({
            unix: path,
            socket: this.createSocketHandlers(handlers),
        });

        return {
            close(closeActiveConnections = true) {
                listener.stop(closeActiveConnections);
            },
        };
    }

    async connect(path: string, handlers: TransportSocketHandlers): Promise<TransportSocket> {
        const native = await Bun.connect<BunSocketData>({
            unix: path,
            socket: this.createSocketHandlers(handlers),
        });
        return BunSocketHandle.fromNative(native);
    }

    probeConnect(path: string, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS): Promise<ProbeConnectResult> {
        return probeWith(async () => {
            const native = await Bun.connect<BunSocketData>({
                unix: path,
                socket: probeSocketHandlers,
            });
            return () => native.end();
        }, timeoutMs);
    }

    write(socket: TransportSocket, data: Uint8Array): number {
        this.outbound.enqueue(socket, data);
        return this.outbound.queuedBytes(socket);
    }

    async close(socket: TransportSocket): Promise<void> {
        const { native } = socket as BunSocketHandle;
        // end() would drop what is still queued here.
        if (
            this.outbound.pendingCount(socket) > 0 &&
            !(await this.outbound.flush(socket, CLOSE_FLUSH_TIMEOUT_MS))
        ) {
            native.terminate();
            return;
        }
        native.end();
    }

    private createSocketHandlers(handlers: TransportSocketHandlers): SocketHandler<BunSocketData> {
        const { outbound } = this;
        return {
            open(socket: BunSocket) {
                handlers.onOpen?.(BunSocketHandle.fromNative(socket));
            },
            data(socket: BunSocket, data: string | ArrayBuffer | Uint8Array) {
                handlers.onData(BunSocketHandle.fromNative(socket), toUint8Array(data));
            },
            drain(socket: BunSocket) {
                outbound.resume(BunSocketHandle.fromNative(socket));
            },
            close(socket: BunSocket, error?: Error) {
                const handle = BunSocketHandle.fromNative(socket);
                outbound.clear(handle);
                handlers.onClose?.(handle, error ? toError(error) : undefined);
            },
            error(socket: BunSocket, error: Error) {
                handlers.onError?.(BunSocketHandle.fromNative(socket), toError(error));
            },
        };
    }
}

export function createBunTransportAdapter(): TransportAdapter {
    return new BunTransportAdapter();
}
