import { renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { LibunixError } from '../utils/errors.ts';

/** Starting takes well under a second, so an older lock was left behind by a crash. */
const STALE_LOCK_MS = 10_000;

/**
 * Lets one server at a time check, clean up and bind a socket path. Returns the release function;
 * release as soon as the socket is bound, because from then on the socket itself says "taken".
 */
export function acquireStartupLock(socketPath: string): () => void {
    const lockPath = `${socketPath}.lock`;
    if (!createLock(lockPath) && !(removeStaleLock(lockPath) && createLock(lockPath))) {
        throw new LibunixError(
            'EADDRINUSE',
            `Another process is starting a server on ${socketPath}`,
        );
    }
    return () => {
        ignoreErrorCode('ENOENT', () => unlinkSync(lockPath));
    };
}

function createLock(lockPath: string): boolean {
    return ignoreErrorCode('EEXIST', () =>
        writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 }),
    );
}

/** Returns whether creating the lock is worth another try. */
function removeStaleLock(lockPath: string): boolean {
    let seenMtimeMs = 0;
    if (!ignoreErrorCode('ENOENT', () => (seenMtimeMs = statSync(lockPath).mtimeMs))) {
        return true;
    }
    if (Date.now() - seenMtimeMs < STALE_LOCK_MS) {
        return false;
    }

    // Move it aside before deleting: another starter may have replaced it since the check above.
    const asidePath = `${lockPath}.${crypto.randomUUID()}`;
    if (!ignoreErrorCode('ENOENT', () => renameSync(lockPath, asidePath))) {
        return true;
    }
    if (statSync(asidePath).mtimeMs !== seenMtimeMs) {
        renameSync(asidePath, lockPath);
        return false;
    }
    unlinkSync(asidePath);
    return true;
}

/** Returns false if `action` failed with `code`; other errors are thrown. */
function ignoreErrorCode(code: string, action: () => void): boolean {
    try {
        action();
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === code) {
            return false;
        }
        throw error;
    }
}
