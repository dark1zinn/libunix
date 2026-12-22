import type { ReconnectOptions } from '../types.ts';

export type RetryPolicy = Required<ReconnectOptions>;

export function resolveReconnect(
    option: boolean | ReconnectOptions | undefined,
): RetryPolicy | undefined {
    if (!option) {
        return undefined;
    }
    const {
        delayMs = 1_000,
        backoff = 'fixed',
        maxDelayMs = 30_000,
        attempts = 5,
    }: ReconnectOptions = option === true ? {} : option;
    return { delayMs, backoff, maxDelayMs, attempts };
}

/** Delay before the retry that follows failed attempt number `attempt` (from 0). */
export function retryDelay(policy: RetryPolicy, attempt: number): number {
    return policy.backoff === 'exponential'
        ? Math.min(policy.delayMs * 2 ** attempt, policy.maxDelayMs)
        : policy.delayMs;
}

/** Resolves after `ms`, or at once when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve();
            return;
        }
        const done = (): void => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal?.addEventListener('abort', done);
    });
}

/** `onConnect` failed although the connection was up, so connecting again would not help. */
export class HandshakeError extends Error {
    constructor(readonly reason: unknown) {
        super('onConnect failed');
        this.name = 'HandshakeError';
    }
}

export async function connectWithRetry<T>(
    connectOnce: () => Promise<T>,
    policy: RetryPolicy,
): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await connectOnce();
        } catch (error) {
            if (error instanceof HandshakeError || attempt >= policy.attempts) {
                throw error;
            }
        }
        await sleep(retryDelay(policy, attempt));
    }
}
