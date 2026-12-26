export const CHUNK_HEADER_BYTES = 12;
// Exact 16384-byte (16 KB) SCTP frame (16372 payload + 12 header): RFC 8831 universal sweet spot
// that avoids 55-packet UDP fragmentation stalls and dcsctp EOR penalties over Wi-Fi.
export const DEFAULT_CHUNK_SIZE = 16 * 1024 - CHUNK_HEADER_BYTES;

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

export async function readBlobArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('读取文件数据失败'));
    reader.readAsArrayBuffer(blob);
  });
}

export async function sha256Hex(data: Uint8Array | Blob): Promise<string> {
  const buf =
    data instanceof Blob
      ? await readBlobArrayBuffer(data)
      : data.byteOffset === 0 && data.byteLength === data.buffer.byteLength && data.buffer instanceof ArrayBuffer
        ? data.buffer
        : toArrayBuffer(data);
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
