import { LibunixError } from '../utils/errors.ts';

type PendingEntry = {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout> | undefined;
};

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_PENDING_REQUESTS = 1024;

/** Longest delay setTimeout supports (about 24 days); it fires at once for anything longer. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export class PendingRequestRegistry {
    private readonly pending = new Map<string, PendingEntry>();

    constructor(private readonly maxPending: number = DEFAULT_MAX_PENDING_REQUESTS) {}

    /** Throws, rather than returning a rejected promise, so that callers never send the request. */
    register(correlationKey: string, timeoutMs: number): Promise<unknown> {
        if (this.pending.size >= this.maxPending) {
            throw new LibunixError('BUSY', 'Too many pending requests');
        }
        if (this.pending.has(correlationKey)) {
            throw new LibunixError('PROTOCOL_ERROR', 'Duplicate correlation id');
        }

        return new Promise((resolve, reject) => {
            const onTimeout = (): void => {
                this.pending.delete(correlationKey);
                reject(new LibunixError('TIMEOUT', `Request timed out after ${timeoutMs}ms`));
            };
            const timer = timeoutMs > MAX_TIMER_MS ? undefined : setTimeout(onTimeout, timeoutMs);

            this.pending.set(correlationKey, { resolve, reject, timer });
        });
    }

    resolve(correlationKey: string, data: unknown): boolean {
        const entry = this.pending.get(correlationKey);
        if (!entry) {
            return false;
        }
        clearTimeout(entry.timer);
        this.pending.delete(correlationKey);
        entry.resolve(data);
        return true;
    }

    reject(correlationKey: string, error: Error): boolean {
        const entry = this.pending.get(correlationKey);
        if (!entry) {
            return false;
        }
        clearTimeout(entry.timer);
        this.pending.delete(correlationKey);
        entry.reject(error);
        return true;
    }

    rejectAll(error: Error): void {
        for (const entry of this.pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(error);
        }
        this.pending.clear();
    }

    pendingCount(): number {
        return this.pending.size;
    }
}
