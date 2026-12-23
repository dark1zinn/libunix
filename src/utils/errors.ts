export const LIBUNIX_ERROR_CODES = [
    'EADDRINUSE',
    'ENOTSOCK',
    'TIMEOUT',
    'CONNECTION_LOST',
    'HANDLER_THROW',
    'NO_HANDLER',
    'BUSY',
    'QUEUE_FULL',
    'INVALID_PAYLOAD',
    'UNSUPPORTED_ENVELOPE_VERSION',
    'INVALID_PATH',
    'PROTOCOL_ERROR',
] as const;

export type LibunixErrorCode = (typeof LIBUNIX_ERROR_CODES)[number];

export class LibunixError extends Error {
    readonly code: LibunixErrorCode;

    constructor(code: LibunixErrorCode, message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'LibunixError';
        this.code = code;
    }
}

export function isLibunixError(value: unknown): value is LibunixError {
    return value instanceof LibunixError;
}

export function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}
