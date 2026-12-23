import net from 'node:net';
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

const handleBySocket = new WeakMap<net.Socket, NodeSocketHandle>();

function toUint8Array(data: string | Buffer | Uint8Array): Uint8Array {
    if (typeof data === 'string') {
        return new TextEncoder().encode(data);
    }
    if (data instanceof Uint8Array) {
        return data;
    }
    return new Uint8Array(data);
}

export class NodeSocketHandle implements TransportSocket {
    readonly handleId: string;

    constructor(readonly native: net.Socket) {
        this.handleId = crypto.randomUUID();
    }

    static fromNative(native: net.Socket): NodeSocketHandle {
        const existing = handleBySocket.get(native);
        if (existing) {
            return existing;
        }
        const handle = new NodeSocketHandle(native);
        handleBySocket.set(native, handle);
        return handle;
    }
}

function wireSocketHandlers(
    native: net.Socket,
    handle: NodeSocketHandle,
    handlers: TransportSocketHandlers,
    onSocketEnd?: () => void,
): void {
    native.on('data', (buf) => {
        handlers.onData(handle, toUint8Array(buf));
    });
    native.on('close', (hadError) => {
        onSocketEnd?.();
        handlers.onClose?.(handle, hadError ? new Error('socket closed with error') : undefined);
    });
    native.on('error', (error) => {
        handlers.onError?.(handle, toError(error));
    });
}

export class NodeTransportAdapter implements TransportAdapter {
    readonly maxPathBytes = SUN_PATH_MAX_BYTES;

    // net.Socket buffers what the kernel does not take, so every write counts as accepted.
    private readonly outbound = new SendQueue((socket, data) => {
        (socket as NodeSocketHandle).native.write(data);
        return data.length;
    });

    listen(path: string, handlers: TransportSocketHandlers): Promise<TransportListenHandle> {
        const activeSockets = new Set<net.Socket>();
        const server = net.createServer((native) => {
            activeSockets.add(native);
            const handle = NodeSocketHandle.fromNative(native);
            wireSocketHandlers(native, handle, handlers, () => {
                activeSockets.delete(native);
            });
            handlers.onOpen?.(handle);
        });

        const listenHandle: TransportListenHandle = {
            close(closeActiveConnections = true) {
                if (closeActiveConnections) {
                    for (const socket of activeSockets) {
                        socket.destroy();
                    }
                    activeSockets.clear();
                }
                server.close();
            },
        };

        return new Promise((resolve, reject) => {
            server.once('error', reject);
            server.once('listening', () => {
                server.off('error', reject);
                server.on('error', (error) => handlers.onListenerError?.(toError(error)));
                resolve(listenHandle);
            });
            server.listen(path);
        });
    }

    connect(path: string, handlers: TransportSocketHandlers): Promise<TransportSocket> {
        return new Promise((resolve, reject) => {
            const native = net.connect({ path });
            native.once('error', reject);
            native.once('connect', () => {
                native.off('error', reject);
                const handle = NodeSocketHandle.fromNative(native);
                wireSocketHandlers(native, handle, handlers);
                handlers.onOpen?.(handle);
                resolve(handle);
            });
        });
    }

    probeConnect(path: string, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS): Promise<ProbeConnectResult> {
        return probeWith(
            () =>
                new Promise((resolve, reject) => {
                    const native = net.connect({ path });
                    native.once('connect', () => resolve(() => native.destroy()));
                    native.once('error', reject);
                }),
            timeoutMs,
        );
    }

    write(socket: TransportSocket, data: Uint8Array): number {
        this.outbound.enqueue(socket, data);
        return (socket as NodeSocketHandle).native.writableLength;
    }

    close(socket: TransportSocket): Promise<void> {
        const { native } = socket as NodeSocketHandle;
        if (native.destroyed) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            const timer = setTimeout(() => native.destroy(), CLOSE_FLUSH_TIMEOUT_MS);
            native.once('close', () => {
                clearTimeout(timer);
                resolve();
            });
            native.end(() => native.destroy());
        });
    }
}

export function createNodeTransportAdapter(): TransportAdapter {
    return new NodeTransportAdapter();
}
