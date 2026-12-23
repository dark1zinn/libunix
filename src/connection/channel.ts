import { StreamAccumulator } from '../protocol/accumulator.ts';
import { MessageType } from '../protocol/constants.ts';
import {
    decodeEnvelope,
    encodeEmit,
    encodeError,
    encodeRequest,
    encodeSuccess,
    type DecodeEnvelopeOptions,
    type ParsedEnvelope,
} from '../protocol/envelope.ts';
import {
    assertMaxFrameBytes,
    encodeFrame,
    zeroCorrelation,
    type DecodedFrame,
} from '../protocol/frame.ts';
import type { TransportAdapter, TransportSocket } from '../transport/adapter.ts';
import type { MessageHandler, PayloadSchema, RequestHandler } from '../types.ts';
import { correlationIdToKey, nextCorrelationId } from '../utils/correlation.ts';
import {
    LIBUNIX_ERROR_CODES,
    LibunixError,
    toError,
    type LibunixErrorCode,
} from '../utils/errors.ts';
import { DEFAULT_REQUEST_TIMEOUT_MS, PendingRequestRegistry } from './pending.ts';

const DEFAULT_MAX_CONCURRENT_REQUESTS = 64;
const DEFAULT_MAX_QUEUED_BYTES = 64 * 1024 * 1024;

/** Event handlers of one endpoint. A client keeps its registry across reconnects. */
export class HandlerRegistry {
    readonly messages = new Map<string, { handler: MessageHandler; schema?: PayloadSchema }>();
    readonly requests = new Map<string, { handler: RequestHandler; schema?: PayloadSchema }>();
}

export interface ChannelLimits extends DecodeEnvelopeOptions {
    maxFrameBytes?: number;
    maxConcurrentRequests?: number;
    maxPendingRequests?: number;
    maxQueuedBytes?: number;
}

export function assertChannelLimits(limits: ChannelLimits): void {
    assertMaxFrameBytes(limits.maxFrameBytes);
    const { maxQueuedBytes } = limits;
    // Negated, so that NaN fails too.
    if (maxQueuedBytes !== undefined && !(maxQueuedBytes > 0)) {
        throw new RangeError(`maxQueuedBytes must be a positive number, got ${maxQueuedBytes}`);
    }
}

export interface ChannelHooks {
    /** Every reportable problem, whether or not it ends the connection. */
    onError(error: Error): void;
    /** Runs exactly once, when the socket is gone. */
    onClosed(error?: Error): void;
}

export function encodeEmitFrame(event: string, data: unknown, maxFrameBytes?: number): Uint8Array {
    return encodeFrame(
        MessageType.EventEmit,
        zeroCorrelation(),
        encodeEmit(event, data),
        maxFrameBytes,
    );
}

/**
 * Messaging over one socket, the same for both ends: framing, dispatch to handlers, and
 * request/response in either direction. Lives exactly as long as its socket.
 */
export class Channel {
    private readonly accumulator: StreamAccumulator;
    private readonly pending: PendingRequestRegistry;
    private readonly maxConcurrentRequests: number;
    private readonly maxQueuedBytes: number;
    private inFlight = 0;

    private isClosed = false;
    private isSocketGone = false;
    private closeReason: Error | undefined;
    private closing: Promise<void> | undefined;

    constructor(
        readonly socket: TransportSocket,
        private readonly transport: TransportAdapter,
        private readonly handlers: HandlerRegistry,
        private readonly limits: ChannelLimits,
        private readonly hooks: ChannelHooks,
    ) {
        this.accumulator = new StreamAccumulator(limits.maxFrameBytes);
        this.pending = new PendingRequestRegistry(limits.maxPendingRequests);
        this.maxQueuedBytes = limits.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
        this.maxConcurrentRequests =
            limits.maxConcurrentRequests ?? DEFAULT_MAX_CONCURRENT_REQUESTS;
    }

    /** True as soon as closing starts. */
    get closed(): boolean {
        return this.isClosed;
    }

    emit(event: string, data: unknown): void {
        this.assertOpen();
        this.sendFrame(encodeEmitFrame(event, data, this.limits.maxFrameBytes));
        // The write may have closed the connection, for example over maxQueuedBytes.
        this.assertOpen();
    }

    async request(
        event: string,
        data: unknown,
        timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
    ): Promise<unknown> {
        this.assertOpen();
        const correlationId = nextCorrelationId();
        // Encode first: a payload that cannot be sent must not leave a pending entry behind.
        const frame = encodeFrame(
            MessageType.Request,
            correlationId,
            encodeRequest(event, data),
            this.limits.maxFrameBytes,
        );
        const response = this.pending.register(correlationIdToKey(correlationId), timeoutMs);
        this.sendFrame(frame);
        return response;
    }

    /**
     * Sends an encoded frame; does nothing once closed. Drops the connection if more than
     * `maxQueuedBytes` are left unsent.
     */
    sendFrame(frame: Uint8Array): void {
        if (this.isClosed) {
            return;
        }
        const queuedBytes = this.transport.write(this.socket, frame);
        if (queuedBytes > this.maxQueuedBytes) {
            this.fail(
                new LibunixError(
                    'QUEUE_FULL',
                    `The other side does not keep up: ${queuedBytes} bytes unsent, maxQueuedBytes is ${this.maxQueuedBytes}`,
                ),
            );
        }
    }

    ingest(chunk: Uint8Array): void {
        if (this.isClosed) {
            return;
        }
        let frames: DecodedFrame[];
        try {
            frames = this.accumulator.append(chunk);
        } catch (error) {
            this.fail(toError(error));
            return;
        }
        for (const frame of frames) {
            if (this.isClosed) {
                return;
            }
            this.dispatch(frame);
        }
    }

    /** Reports the error, then drops the connection because of it. */
    fail(error: Error): void {
        if (this.isClosed) {
            return;
        }
        try {
            this.hooks.onError(error);
        } finally {
            void this.close(error);
        }
    }

    /** Sends what is still queued, closes the socket and resolves once it is gone. */
    close(error?: Error): Promise<void> {
        if (this.isSocketGone) {
            return Promise.resolve();
        }
        if (!this.closing) {
            this.markClosed(error);
            this.closing = this.transport.close(this.socket).then(() => this.handleSocketClosed());
        }
        return this.closing;
    }

    /** The transport calls this when the socket closed; may run inside `transport.close()`. */
    handleSocketClosed(error?: Error): void {
        if (this.isSocketGone) {
            return;
        }
        this.isSocketGone = true;
        this.markClosed(error);
        this.hooks.onClosed(this.closeReason);
    }

    private markClosed(error: Error | undefined): void {
        if (this.isClosed) {
            return;
        }
        this.isClosed = true;
        this.closeReason = error;
        this.pending.rejectAll(
            new LibunixError(
                'CONNECTION_LOST',
                error?.message ?? 'Connection closed',
                error && { cause: error },
            ),
        );
    }

    private assertOpen(): void {
        if (this.isClosed) {
            throw new LibunixError(
                'CONNECTION_LOST',
                this.closeReason?.message ?? 'Connection is closed',
                this.closeReason && { cause: this.closeReason },
            );
        }
    }

    private dispatch(frame: DecodedFrame): void {
        let envelope: ParsedEnvelope;
        try {
            envelope = decodeEnvelope(frame.payload, frame.type, this.limits);
        } catch (error) {
            this.fail(toError(error));
            return;
        }

        switch (envelope.kind) {
            case 'emit':
                void this.handleMessage(envelope.event, envelope.data);
                return;
            case 'request':
                void this.handleRequest(frame.correlationId, envelope.event, envelope.data);
                return;
            // A response nobody waits for any more (late or duplicate) is ignored.
            case 'success':
                this.pending.resolve(correlationIdToKey(frame.correlationId), envelope.data);
                return;
            case 'error':
                this.pending.reject(
                    correlationIdToKey(frame.correlationId),
                    new LibunixError(
                        normalizeErrorCode(envelope.error.code),
                        envelope.error.message,
                    ),
                );
        }
    }

    private async handleMessage(event: string, data: unknown): Promise<void> {
        const entry = this.handlers.messages.get(event);
        if (!entry) {
            return;
        }
        let problem: LibunixError | undefined;
        try {
            // safeParse can throw as well, for example zod does for a schema with async checks.
            const parsed = entry.schema?.safeParse(data);
            if (parsed && !parsed.success) {
                problem = new LibunixError(
                    'INVALID_PAYLOAD',
                    `Invalid payload for "${event}": ${parsed.error.message}`,
                );
            } else {
                await entry.handler(parsed ? parsed.data : data);
            }
        } catch (error) {
            problem = new LibunixError(
                'HANDLER_THROW',
                `Handler for "${event}" threw: ${toError(error).message}`,
                { cause: error },
            );
        }
        if (problem) {
            this.hooks.onError(problem);
        }
    }

    private async handleRequest(
        correlationId: Uint8Array,
        event: string,
        data: unknown,
    ): Promise<void> {
        const entry = this.handlers.requests.get(event);
        if (!entry) {
            this.replyError(
                correlationId,
                'NO_HANDLER',
                `No handler registered for event "${event}"`,
            );
            return;
        }
        if (this.inFlight >= this.maxConcurrentRequests) {
            this.replyError(correlationId, 'BUSY', 'Too many concurrent requests');
            return;
        }

        this.inFlight++;
        try {
            const parsed = entry.schema?.safeParse(data);
            if (parsed && !parsed.success) {
                this.replyError(correlationId, 'INVALID_PAYLOAD', parsed.error.message);
                return;
            }
            const result = await entry.handler(parsed ? parsed.data : data);
            if (!this.isClosed) {
                this.sendFrame(
                    encodeFrame(
                        MessageType.ResponseSuccess,
                        correlationId,
                        encodeSuccess(result),
                        this.limits.maxFrameBytes,
                    ),
                );
            }
        } catch (error) {
            this.replyError(
                correlationId,
                'HANDLER_THROW',
                error instanceof Error ? error.message : 'Handler threw an error',
            );
        } finally {
            this.inFlight--;
        }
    }

    private replyError(correlationId: Uint8Array, code: LibunixErrorCode, message: string): void {
        if (this.isClosed) {
            return;
        }
        const encode = (text: string): Uint8Array =>
            encodeFrame(
                MessageType.ResponseError,
                correlationId,
                encodeError({ code, message: text }),
                this.limits.maxFrameBytes,
            );
        let frame: Uint8Array;
        try {
            // The envelope requires a non-empty string, but any value can end up in error.message.
            frame = encode(String(message || code));
        } catch {
            frame = encode('Error message exceeds the frame size limit');
        }
        this.sendFrame(frame);
    }
}

function normalizeErrorCode(code: string): LibunixErrorCode {
    return LIBUNIX_ERROR_CODES.find((known) => known === code) ?? 'PROTOCOL_ERROR';
}
