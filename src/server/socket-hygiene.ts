import { lstatSync, unlinkSync } from 'node:fs';
import type { TransportAdapter } from '../transport/adapter.ts';
import { LibunixError } from '../utils/errors.ts';

export async function prepareSocketPath(
    socketPath: string,
    transport: TransportAdapter,
): Promise<void> {
    let stat;
    try {
        stat = lstatSync(socketPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return;
        }
        throw error;
    }

    // Never delete something that is not a socket (e.g. a regular file the caller pointed at by mistake).
    if (!stat.isSocket()) {
        throw new LibunixError(
            'EADDRINUSE',
            `${socketPath} exists and is not a socket; refusing to remove it`,
        );
    }

    const probe = await transport.probeConnect(socketPath);
    if (probe === 'alive') {
        throw new LibunixError(
            'EADDRINUSE',
            `Another process is already listening on ${socketPath}`,
        );
    }

    try {
        unlinkSync(socketPath);
    } catch (error) {
        // Another process may have removed the stale socket between probe and unlink; that is fine.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
        }
    }
}
