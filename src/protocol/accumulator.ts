import { LENGTH_PREFIX_SIZE, MAX_FRAME_SIZE } from './constants.ts';
import { decodeFrame, FrameError, type DecodedFrame, validateBodyLength } from './frame.ts';

function peekBodyLength(buffer: Uint8Array, maxFrameBytes: number): number {
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const bodyLength = view.getUint32(0, false);
    validateBodyLength(bodyLength);
    const frameSize = LENGTH_PREFIX_SIZE + bodyLength;
    if (frameSize > maxFrameBytes) {
        throw new FrameError(`Frame size ${frameSize} exceeds maxFrameBytes (${maxFrameBytes})`);
    }
    return bodyLength;
}

/**
 * Reassembles stream chunks into complete frames (§2.3).
 * Throws {@link FrameError} on invalid length prefix; caller should drop the connection.
 */
export class StreamAccumulator {
    private chunks: Uint8Array[] = [];
    private total = 0;

    constructor(private readonly maxFrameBytes: number = MAX_FRAME_SIZE) {}

    bufferedByteCount(): number {
        return this.total;
    }

    reset(): void {
        this.chunks = [];
        this.total = 0;
    }

    /** Copy exactly `n` bytes off the front of the queue without merging everything. */
    private take(n: number): Uint8Array {
        const out = new Uint8Array(n);
        let filled = 0;
        while (filled < n) {
            const head = this.chunks[0]!;
            const need = n - filled;
            if (head.length <= need) {
                out.set(head, filled);
                filled += head.length;
                this.chunks.shift();
            } else {
                out.set(head.subarray(0, need), filled);
                this.chunks[0] = head.subarray(need);
                filled += need;
            }
        }
        this.total -= n;
        return out;
    }

    private peekPrefix(): Uint8Array {
        const out = new Uint8Array(LENGTH_PREFIX_SIZE);
        let filled = 0;
        for (const c of this.chunks) {
            const n = Math.min(c.length, LENGTH_PREFIX_SIZE - filled);
            out.set(c.subarray(0, n), filled);
            filled += n;
            if (filled === LENGTH_PREFIX_SIZE) break;
        }
        return out;
    }

    append(chunk: Uint8Array): DecodedFrame[] {
        if (chunk.length === 0) {
            return [];
        }
        this.chunks.push(chunk);
        this.total += chunk.length;

        const frames: DecodedFrame[] = [];
        while (this.total >= LENGTH_PREFIX_SIZE) {
            const bodyLength = peekBodyLength(this.peekPrefix(), this.maxFrameBytes);
            const frameSize = LENGTH_PREFIX_SIZE + bodyLength;
            if (this.total < frameSize) {
                break;
            }
            frames.push(decodeFrame(this.take(frameSize)));
        }
        return frames;
    }
}
