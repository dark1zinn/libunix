import type { TransportSocket } from './adapter.ts';

type QueueState = {
    pending: Uint8Array[];
    /** Total length of `pending`. */
    bytes: number;
    draining: boolean;
    /** The socket accepted less than it was given; wait for `resume()`. */
    blocked: boolean;
    onFlushed: (() => void)[];
};

/** Writes to the socket and returns how many bytes it accepted (0 or less: none). */
export type SocketWriteFn = (socket: TransportSocket, data: Uint8Array) => number;

/**
 * Serializes outbound writes per socket and holds back what the socket does not accept (§4.4).
 */
export class SendQueue {
    private readonly states = new Map<string, QueueState>();

    constructor(private readonly writeBytes: SocketWriteFn) {}

    enqueue(socket: TransportSocket, data: Uint8Array): void {
        const state = this.getOrCreateState(socket.handleId);
        state.pending.push(data);
        state.bytes += data.length;
        if (!state.blocked) {
            this.drain(socket, state);
        }
    }

    /** Call when the socket is writable again. */
    resume(socket: TransportSocket): void {
        const state = this.states.get(socket.handleId);
        if (state) {
            state.blocked = false;
            this.drain(socket, state);
        }
    }

    /** Resolves `true` once nothing is queued any more, `false` if that takes over `timeoutMs`. */
    flush(socket: TransportSocket, timeoutMs: number): Promise<boolean> {
        const state = this.states.get(socket.handleId);
        if (!state) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), timeoutMs);
            state.onFlushed.push(() => {
                clearTimeout(timer);
                resolve(true);
            });
        });
    }

    /** Drops everything queued for the socket. */
    clear(socket: TransportSocket): void {
        const state = this.states.get(socket.handleId);
        if (state) {
            state.pending.length = 0;
            state.bytes = 0;
            this.finish(socket, state);
        }
    }

    pendingCount(socket: TransportSocket): number {
        return this.states.get(socket.handleId)?.pending.length ?? 0;
    }

    queuedBytes(socket: TransportSocket): number {
        return this.states.get(socket.handleId)?.bytes ?? 0;
    }

    private getOrCreateState(handleId: string): QueueState {
        let state = this.states.get(handleId);
        if (!state) {
            state = { pending: [], bytes: 0, draining: false, blocked: false, onFlushed: [] };
            this.states.set(handleId, state);
        }
        return state;
    }

    private drain(socket: TransportSocket, state: QueueState): void {
        if (state.draining) {
            return;
        }
        state.draining = true;

        while (state.pending.length > 0) {
            const next = state.pending[0]!;
            const written = this.writeBytes(socket, next);
            if (written < next.length) {
                if (written > 0) {
                    state.pending[0] = next.subarray(written);
                    state.bytes -= written;
                }
                state.blocked = true;
                state.draining = false;
                return;
            }
            state.pending.shift();
            state.bytes -= next.length;
        }

        state.draining = false;
        this.finish(socket, state);
    }

    private finish(socket: TransportSocket, state: QueueState): void {
        this.states.delete(socket.handleId);
        for (const callback of state.onFlushed.splice(0)) {
            callback();
        }
    }
}
