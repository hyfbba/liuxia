export const CHUNK_HEADER_BYTES = 12;
// 128 KB payload (+12 B header) stays safely below WebRTC's universal 256 KB SCTP limit while maximizing Gigabit LAN throughput
export const DEFAULT_CHUNK_SIZE = 128 * 1024;

export interface ChunkFrame {
  transferHash: number;
  fileId: number;
  chunkIndex: number;
  payload: Uint8Array;
}

export function hashTransferId(transferId: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < transferId.length; i++) {
    h ^= transferId.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function encodeChunkFrame(
  transferHash: number,
  fileId: number,
  chunkIndex: number,
  payload: Uint8Array
): Uint8Array {
  const out = new Uint8Array(CHUNK_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, CHUNK_HEADER_BYTES);
  view.setUint32(0, transferHash >>> 0, false);
  view.setUint32(4, fileId >>> 0, false);
  view.setUint32(8, chunkIndex >>> 0, false);
  out.set(payload, CHUNK_HEADER_BYTES);
  return out;
}

export function decodeChunkFrame(raw: Uint8Array): ChunkFrame {
  if (raw.byteLength < CHUNK_HEADER_BYTES) {
    throw new Error(`分片帧长度无效：${raw.byteLength}`);
  }
  const view = new DataView(raw.buffer, raw.byteOffset, CHUNK_HEADER_BYTES);
  return {
    transferHash: view.getUint32(0, false),
    fileId: view.getUint32(4, false),
    chunkIndex: view.getUint32(8, false),
    payload: raw.subarray(CHUNK_HEADER_BYTES)
  };
}

export async function sha256Hex(data: Uint8Array | Blob): Promise<string> {
  const buf = data instanceof Blob ? await data.arrayBuffer() : toArrayBuffer(data);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
