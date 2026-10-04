import { expect, test } from 'bun:test';
import { StreamAccumulator } from '../src/protocol/accumulator.ts';
import { MAX_FRAME_SIZE } from '../src/protocol/constants.ts';

test('garbage / oversized length prefix throws', () => {
    const acc = new StreamAccumulator();
    expect(() => acc.append(new Uint8Array([0xff, 0xff, 0xff, 0xff, 1, 2]))).toThrow();
    const acc2 = new StreamAccumulator();
    const big = new Uint8Array(4);
    new DataView(big.buffer).setUint32(0, MAX_FRAME_SIZE + 1, false);
    expect(() => acc2.append(big)).toThrow();
});

test('byte-by-byte split prefix buffers without frames', () => {
    const acc = new StreamAccumulator();
    expect(acc.append(new Uint8Array([0]))).toEqual([]);
    expect(acc.append(new Uint8Array([0]))).toEqual([]);
    expect(acc.bufferedByteCount()).toBe(2);
    acc.reset();
    expect(acc.bufferedByteCount()).toBe(0);
});
