import { CORRELATION_ID_SIZE } from '../protocol/constants.ts';

let sequence = 0n;

function writeUint64Be(view: DataView, offset: number, value: bigint): void {
    const hi = Number((value >> 32n) & 0xffff_ffffn);
    const lo = Number(value & 0xffff_ffffn);
    view.setUint32(offset, hi, false);
    view.setUint32(offset + 4, lo, false);
}

/** 16-byte correlation id: timestamp + counter + 8 random bytes (crypto). */
export function nextCorrelationId(): Uint8Array {
    const id = new Uint8Array(CORRELATION_ID_SIZE);
    const view = new DataView(id.buffer, id.byteOffset, id.byteLength);
    // 4-byte BE seconds-ish timestamp, 4-byte counter, 8 random bytes: unique and unpredictable.
    sequence = (sequence + 1n) & 0xffff_ffffn;
    view.setUint32(0, Math.floor(Date.now() / 1000) >>> 0, false);
    view.setUint32(4, Number(sequence), false);
    crypto.getRandomValues(id.subarray(8));
    return id;
}

/** For tests: reset monotonic sequence. */
export function resetCorrelationSequence(): void {
    sequence = 0n;
}

export function correlationIdToKey(id: Uint8Array): string {
    return Buffer.from(id).toString('hex');
}
