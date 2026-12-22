import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TransportAdapter } from '../transport/adapter.ts';
import { LibunixError } from '../utils/errors.ts';

export function createParentDirectory(socketPath: string, mode = 0o700): void {
    const directory = dirname(socketPath);
    // mkdir returns undefined if the directory exists; its permissions are not ours to change.
    if (mkdirSync(directory, { recursive: true, mode }) !== undefined) {
        chmodSync(directory, mode);
    }
}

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
            'ENOTSOCK',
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
