import { describe, expect, it } from 'vitest';
import { CHUNK_HEADER_BYTES, decodeChunkFrame, encodeChunkFrame } from '../frame';

describe('transfer binary chunk frame codec', () => {
  it('encodes and decodes 12-byte big-endian header and payload losslessly', () => {
    const payload = new Uint8Array([1, 2, 3, 250, 251, 255]);
    const encoded = encodeChunkFrame(0x1a2b3c4d, 7, 42, payload);

    expect(encoded.byteLength).toBe(CHUNK_HEADER_BYTES + payload.byteLength);
    expect(encoded[0]).toBe(0x1a);
    expect(encoded[3]).toBe(0x4d);

    const decoded = decodeChunkFrame(encoded);
    expect(decoded.transferHash).toBe(0x1a2b3c4d);
    expect(decoded.fileId).toBe(7);
    expect(decoded.chunkIndex).toBe(42);
    expect(Array.from(decoded.payload)).toEqual(Array.from(payload));
  });

  it('rejects frames shorter than 12 bytes', () => {
    expect(() => decodeChunkFrame(new Uint8Array(11))).toThrow();
  });
});
