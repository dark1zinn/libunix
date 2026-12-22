import type { ProbeConnectResult } from './adapter.ts';

export const DEFAULT_PROBE_TIMEOUT_MS = 200;

function classifyConnectError(error: unknown): ProbeConnectResult {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'ECONNREFUSED' || code === 'ENOENT') {
        return 'refused';
    }
    // The accept backlog is full: a server is there, it just does not keep up.
    if (code === 'EAGAIN') {
        return 'alive';
    }
    throw error;
}

/**
 * Finds out whether a server answers. `connect` resolves to a function that closes the probe
 * socket. No answer within `timeoutMs` counts as alive, so that a busy server's socket file is
 * never removed.
 */
export async function probeWith(
    connect: () => Promise<() => void>,
    timeoutMs: number,
): Promise<ProbeConnectResult> {
    // Also closes a probe socket that connects after the timeout.
    const attempt = connect().then((closeProbe): ProbeConnectResult => {
        closeProbe();
        return 'alive';
    }, classifyConnectError);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ProbeConnectResult>((resolve) => {
        timer = setTimeout(() => resolve('alive'), timeoutMs);
    });

    try {
        return await Promise.race([attempt, timeout]);
    } finally {
        clearTimeout(timer);
    }
}
