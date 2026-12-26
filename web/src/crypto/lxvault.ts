import { toArrayBuffer } from '../protocol/frame';

export const LXVAULT_MAGIC = 'LXV1';
export const LXVAULT_VERSION = 1;
export const LXVAULT_PBKDF2_ITERATIONS = 200_000;
export const LXVAULT_DEFAULT_CHUNK_SIZE = 64 * 1024;

export interface VaultMeta {
  fileName: string;
  mimeType: string;
  originalSize: number;
}

export interface EncryptOptions {
  salt?: Uint8Array;
  baseNonce?: Uint8Array;
  chunkSize?: number;
  onProgress?: (ratio: number) => void;
}

const META_AAD = new TextEncoder().encode('LXV1:META');

function deriveChunkNonce(baseNonce: Uint8Array, counter: number): Uint8Array {
  const nonce = new Uint8Array(12);
  nonce.set(baseNonce);
  const view = new DataView(nonce.buffer);
  const low = view.getUint32(8, false);
  view.setUint32(8, (low ^ counter) >>> 0, false);
  return nonce;
}

function makeChunkAad(chunkIndex: number, isFinal: boolean): Uint8Array {
  const buf = new Uint8Array(9);
  buf.set([0x4c, 0x58, 0x56, 0x31], 0); // "LXV1"
  const view = new DataView(buf.buffer);
  view.setUint32(4, chunkIndex >>> 0, false);
  buf[8] = isFinal ? 1 : 0;
  return buf;
}

async function deriveAesKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const passBytes = new TextEncoder().encode(password);
  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(passBytes),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      iterations: LXVAULT_PBKDF2_ITERATIONS
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function u32be(v: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, v >>> 0, false);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

export async function encryptVaultBytes(
  plaintext: Uint8Array,
  meta: VaultMeta,
  password: string,
  options: EncryptOptions = {}
): Promise<Uint8Array> {
  if (!password) {
    throw new Error('加密口令不能为空');
  }
  const salt = options.salt ? new Uint8Array(options.salt) : crypto.getRandomValues(new Uint8Array(16));
  const baseNonce = options.baseNonce ? new Uint8Array(options.baseNonce) : crypto.getRandomValues(new Uint8Array(12));
  const chunkSize = options.chunkSize ?? LXVAULT_DEFAULT_CHUNK_SIZE;
  if (salt.byteLength !== 16 || baseNonce.byteLength !== 12 || chunkSize < 16) {
    throw new Error('无效的加密参数');
  }

  const key = await deriveAesKey(password, salt);
  const metaJson = new TextEncoder().encode(
    JSON.stringify({
      fileName: meta.fileName,
      mimeType: meta.mimeType || 'application/octet-stream',
      originalSize: meta.originalSize
    })
  );

  // Header metadata encrypted with counter = 0
  const encMetaBuf = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(deriveChunkNonce(baseNonce, 0)),
      additionalData: toArrayBuffer(META_AAD)
    },
    key,
    toArrayBuffer(metaJson)
  );
  const encMeta = new Uint8Array(encMetaBuf);

  const parts: Uint8Array[] = [
    new TextEncoder().encode(LXVAULT_MAGIC),
    new Uint8Array([LXVAULT_VERSION]),
    salt,
    baseNonce,
    u32be(chunkSize),
    u32be(encMeta.byteLength),
    encMeta
  ];

  // Encrypt chunks with 1-based counter; empty files still produce one final empty chunk
  const totalChunks = Math.max(1, Math.ceil(plaintext.byteLength / chunkSize));
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(start + chunkSize, plaintext.byteLength);
    const slice = plaintext.subarray(start, end);
    const isFinal = i === totalChunks - 1;
    const counter = i + 1;
    const cipherBuf = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(deriveChunkNonce(baseNonce, counter)),
        additionalData: toArrayBuffer(makeChunkAad(i, isFinal))
      },
      key,
      toArrayBuffer(slice)
    );
    const cipherBytes = new Uint8Array(cipherBuf);
    parts.push(u32be(cipherBytes.byteLength), cipherBytes);
    options.onProgress?.((i + 1) / totalChunks);
  }

  // Explicit 4-byte end-of-stream marker (0x00000000) to detect truncation cleanly
  parts.push(u32be(0));
  return concatBytes(parts);
}

export async function decryptVaultBytes(
  encrypted: Uint8Array,
  password: string,
  onProgress?: (ratio: number) => void
): Promise<{ meta: VaultMeta; plaintext: Uint8Array }> {
  if (encrypted.byteLength < 41) {
    throw new Error('无效的流匣加密包：文件头不完整');
  }
  const magic = new TextDecoder().decode(encrypted.subarray(0, 4));
  if (magic !== LXVAULT_MAGIC) {
    throw new Error('文件格式不匹配，不是流匣加密包（.lxvault）');
  }
  const version = encrypted[4];
  if (version !== LXVAULT_VERSION) {
    throw new Error(`不支持的加密包版本：${version}`);
  }

  const salt = encrypted.subarray(5, 21);
  const baseNonce = encrypted.subarray(21, 33);
  const headerView = new DataView(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength);
  const chunkSize = headerView.getUint32(33, false);
  const metaLen = headerView.getUint32(37, false);
  if (chunkSize < 16 || metaLen < 16 || 41 + metaLen > encrypted.byteLength) {
    throw new Error('加密包元数据长度异常');
  }

  const key = await deriveAesKey(password, salt);
  let offset = 41;
  const encMeta = encrypted.subarray(offset, offset + metaLen);
  offset += metaLen;

  let meta: VaultMeta;
  try {
    const plainMetaBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(deriveChunkNonce(baseNonce, 0)),
        additionalData: toArrayBuffer(META_AAD)
      },
      key,
      toArrayBuffer(encMeta)
    );
    meta = JSON.parse(new TextDecoder().decode(plainMetaBuf)) as VaultMeta;
  } catch {
    throw new Error('口令错误或加密包头已被篡改');
  }

  const outParts: Uint8Array[] = [];
  let chunkIndex = 0;
  let sawEndMarker = false;

  while (offset + 4 <= encrypted.byteLength) {
    const cipherLen = headerView.getUint32(offset, false);
    offset += 4;
    if (cipherLen === 0) {
      sawEndMarker = true;
      break;
    }
    if (offset + cipherLen > encrypted.byteLength) {
      throw new Error('加密包数据块不完整（疑似截断）');
    }
    const cipherChunk = encrypted.subarray(offset, offset + cipherLen);
    offset += cipherLen;

    // Peek whether the next 4 bytes are the final 0x00000000 marker
    const isFinal = offset + 4 <= encrypted.byteLength && headerView.getUint32(offset, false) === 0;
    try {
      const plainBuf = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(deriveChunkNonce(baseNonce, chunkIndex + 1)),
          additionalData: toArrayBuffer(makeChunkAad(chunkIndex, isFinal))
        },
        key,
        toArrayBuffer(cipherChunk)
      );
      outParts.push(new Uint8Array(plainBuf));
    } catch {
      throw new Error('数据完整性校验失败：密文已被篡改或截断');
    }
    chunkIndex++;
    onProgress?.(Math.min(1, offset / encrypted.byteLength));
  }

  if (!sawEndMarker || offset !== encrypted.byteLength || chunkIndex === 0) {
    throw new Error('加密包结尾校验失败：文件被截断或存在多余尾部字节');
  }

  const plaintext = concatBytes(outParts);
  if (
    typeof meta.originalSize !== 'number' ||
    !Number.isFinite(meta.originalSize) ||
    meta.originalSize < 0 ||
    plaintext.byteLength !== meta.originalSize
  ) {
    throw new Error('解密后文件大小与元信息不一致');
  }
  return { meta, plaintext };
}

function readBlobSlice(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  const sliced = blob.slice(start, end);
  if (typeof sliced.arrayBuffer === 'function') {
    return sliced.arrayBuffer().then((buf) => new Uint8Array(buf));
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error || new Error('读取文件分片失败'));
    reader.readAsArrayBuffer(sliced);
  });
}

/**
 * Streaming Blob-slice encryptor writing 64KB AES-256-GCM chunks directly to a
 * WritableStreamDefaultWriter (e.g. File System Access API) in constant RAM.
 */
export async function encryptVaultStream(
  source: Blob,
  meta: VaultMeta,
  password: string,
  writer: WritableStreamDefaultWriter<Uint8Array>,
  options: EncryptOptions = {}
): Promise<void> {
  if (!password) {
    throw new Error('加密口令不能为空');
  }
  const salt = options.salt ? new Uint8Array(options.salt) : crypto.getRandomValues(new Uint8Array(16));
  const baseNonce = options.baseNonce ? new Uint8Array(options.baseNonce) : crypto.getRandomValues(new Uint8Array(12));
  const chunkSize = options.chunkSize ?? LXVAULT_DEFAULT_CHUNK_SIZE;
  if (salt.byteLength !== 16 || baseNonce.byteLength !== 12 || chunkSize < 16) {
    throw new Error('无效的加密参数');
  }

  try {
    const key = await deriveAesKey(password, salt);
    const metaJson = new TextEncoder().encode(
      JSON.stringify({
        fileName: meta.fileName,
        mimeType: meta.mimeType || 'application/octet-stream',
        originalSize: source.size
      })
    );
    const encMeta = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(deriveChunkNonce(baseNonce, 0)),
          additionalData: toArrayBuffer(META_AAD)
        },
        key,
        toArrayBuffer(metaJson)
      )
    );

    await writer.write(
      concatBytes([
        new TextEncoder().encode(LXVAULT_MAGIC),
        new Uint8Array([LXVAULT_VERSION]),
        salt,
        baseNonce,
        u32be(chunkSize),
        u32be(encMeta.byteLength),
        encMeta
      ])
    );

    const totalChunks = Math.max(1, Math.ceil(source.size / chunkSize));
    for (let i = 0; i < totalChunks; i++) {
      const start = i * chunkSize;
      const end = Math.min(start + chunkSize, source.size);
      const slice = await readBlobSlice(source, start, end);
      const isFinal = i === totalChunks - 1;
      const cipherBytes = new Uint8Array(
        await crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: toArrayBuffer(deriveChunkNonce(baseNonce, i + 1)),
            additionalData: toArrayBuffer(makeChunkAad(i, isFinal))
          },
          key,
          toArrayBuffer(slice)
        )
      );
      await writer.write(u32be(cipherBytes.byteLength));
      await writer.write(cipherBytes);
      options.onProgress?.((i + 1) / totalChunks);
    }

    await writer.write(u32be(0));
    await writer.close();
  } catch (err) {
    try {
      await writer.abort(err);
    } catch {
      // ignore abort errors
    }
    throw err;
  }
}

/**
 * Streaming Blob-slice decryptor verifying every AES-GCM chunk and explicit EOF marker;
 * aborts the output writer immediately on any authentication or truncation failure.
 */
export async function decryptVaultStream(
  encryptedBlob: Blob,
  password: string,
  createWriter: (meta: VaultMeta) => Promise<WritableStreamDefaultWriter<Uint8Array>>,
  onProgress?: (ratio: number) => void
): Promise<VaultMeta> {
  if (encryptedBlob.size < 41) {
    throw new Error('无效的流匣加密包：文件头不完整');
  }
  const fixedHeader = await readBlobSlice(encryptedBlob, 0, 41);
  if (new TextDecoder().decode(fixedHeader.subarray(0, 4)) !== LXVAULT_MAGIC) {
    throw new Error('文件格式不匹配，不是流匣加密包（.lxvault）');
  }
  if (fixedHeader[4] !== LXVAULT_VERSION) {
    throw new Error(`不支持的加密包版本：${fixedHeader[4]}`);
  }
  const salt = fixedHeader.subarray(5, 21);
  const baseNonce = fixedHeader.subarray(21, 33);
  const hv = new DataView(fixedHeader.buffer, fixedHeader.byteOffset, fixedHeader.byteLength);
  const chunkSize = hv.getUint32(33, false);
  const metaLen = hv.getUint32(37, false);
  if (chunkSize < 16 || metaLen < 16 || 41 + metaLen > encryptedBlob.size) {
    throw new Error('加密包元数据长度异常');
  }

  const key = await deriveAesKey(password, salt);
  let offset = 41;
  const encMeta = await readBlobSlice(encryptedBlob, offset, offset + metaLen);
  offset += metaLen;

  let meta: VaultMeta;
  try {
    const plainMetaBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(deriveChunkNonce(baseNonce, 0)),
        additionalData: toArrayBuffer(META_AAD)
      },
      key,
      toArrayBuffer(encMeta)
    );
    meta = JSON.parse(new TextDecoder().decode(plainMetaBuf)) as VaultMeta;
  } catch {
    throw new Error('口令错误或加密包头已被篡改');
  }

  const writer = await createWriter(meta);
  let writtenBytes = 0;
  let chunkIndex = 0;
  let sawEndMarker = false;

  try {
    while (offset + 4 <= encryptedBlob.size) {
      const lenBuf = await readBlobSlice(encryptedBlob, offset, offset + 4);
      const cipherLen = new DataView(lenBuf.buffer, lenBuf.byteOffset, 4).getUint32(0, false);
      offset += 4;
      if (cipherLen === 0) {
        sawEndMarker = true;
        break;
      }
      if (offset + cipherLen > encryptedBlob.size) {
        throw new Error('加密包数据块不完整（疑似截断）');
      }
      const cipherChunk = await readBlobSlice(encryptedBlob, offset, offset + cipherLen);
      offset += cipherLen;

      let isFinal = false;
      if (offset + 4 <= encryptedBlob.size) {
        const peek = await readBlobSlice(encryptedBlob, offset, offset + 4);
        isFinal = new DataView(peek.buffer, peek.byteOffset, 4).getUint32(0, false) === 0;
      }

      let plainBytes: Uint8Array;
      try {
        plainBytes = new Uint8Array(
          await crypto.subtle.decrypt(
            {
              name: 'AES-GCM',
              iv: toArrayBuffer(deriveChunkNonce(baseNonce, chunkIndex + 1)),
              additionalData: toArrayBuffer(makeChunkAad(chunkIndex, isFinal))
            },
            key,
            toArrayBuffer(cipherChunk)
          )
        );
      } catch {
        throw new Error('数据完整性校验失败：密文已被篡改或截断');
      }
      await writer.write(plainBytes);
      writtenBytes += plainBytes.byteLength;
      chunkIndex++;
      onProgress?.(Math.min(1, offset / encryptedBlob.size));
    }

    if (!sawEndMarker || offset !== encryptedBlob.size || chunkIndex === 0) {
      throw new Error('加密包结尾校验失败：文件被截断或存在多余尾部字节');
    }
    if (
      typeof meta.originalSize !== 'number' ||
      !Number.isFinite(meta.originalSize) ||
      meta.originalSize < 0 ||
      writtenBytes !== meta.originalSize
    ) {
      throw new Error('解密后文件大小与元信息不一致');
    }
    await writer.close();
    return meta;
  } catch (err) {
    try {
      await writer.abort(err);
    } catch {
      // ignore
    }
    throw err;
  }
}
