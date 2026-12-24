import { toArrayBuffer } from './frame';

const RELAY_KDF_DOMAIN = new TextEncoder().encode('LIUXIA-RELAY-E2EE-V1');
const BASE64_CHUNK = 0x8000;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let off = 0; off < bytes.byteLength; off += BASE64_CHUNK) {
    const slice = bytes.subarray(off, Math.min(off + BASE64_CHUNK, bytes.byteLength));
    let chunk = '';
    for (let i = 0; i < slice.byteLength; i++) {
      chunk += String.fromCharCode(slice[i]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function generateRelayKeyPair(): Promise<{
  keyPair: CryptoKeyPair;
  publicJwk: JsonWebKey;
}> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  return { keyPair, publicJwk };
}

/**
 * Derives a 256-bit AES-GCM key identical to Android's RelayE2eeCrypto:
 * SHA-256(raw 32-byte ECDH P-256 shared secret || "LIUXIA-RELAY-E2EE-V1").
 */
export async function deriveRelayAesKey(
  localPrivateKey: CryptoKey,
  remotePublicJwk: JsonWebKey
): Promise<CryptoKey> {
  const remotePub = await crypto.subtle.importKey(
    'jwk',
    remotePublicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedBits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: remotePub },
      localPrivateKey,
      256
    )
  );
  const kdfInput = new Uint8Array(sharedBits.byteLength + RELAY_KDF_DOMAIN.byteLength);
  kdfInput.set(sharedBits, 0);
  kdfInput.set(RELAY_KDF_DOMAIN, sharedBits.byteLength);
  const keyMaterial = await crypto.subtle.digest('SHA-256', toArrayBuffer(kdfInput));
  return crypto.subtle.importKey(
    'raw',
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptRelayText(key: CryptoKey, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(new TextEncoder().encode(plain))
  );
  return JSON.stringify({
    _enc: 1,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ct))
  });
}

export async function decryptRelayText(key: CryptoKey, raw: string): Promise<string> {
  let parsed: { _enc?: number; iv?: string; ct?: string };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('转发控制帧格式无效，已拒绝明文回退');
  }
  if (!parsed || parsed._enc !== 1 || typeof parsed.iv !== 'string' || typeof parsed.ct !== 'string') {
    throw new Error('转发通道拒绝未加密的控制消息');
  }
  const iv = base64ToBytes(parsed.iv);
  const ct = base64ToBytes(parsed.ct);
  if (iv.byteLength !== 12 || ct.byteLength < 16) {
    throw new Error('转发密文长度异常');
  }
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ct)
  );
  return new TextDecoder().decode(pt);
}

export async function encryptRelayBinary(
  key: CryptoKey,
  plain: Uint8Array,
  counter: number
): Promise<Uint8Array> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv.subarray(0, 8));
  new DataView(iv.buffer).setUint32(8, counter >>> 0, false);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(plain)
    )
  );
  const out = new Uint8Array(1 + 12 + ct.byteLength);
  out[0] = 0xee;
  out.set(iv, 1);
  out.set(ct, 13);
  return out;
}

export async function decryptRelayBinary(key: CryptoKey, raw: Uint8Array): Promise<Uint8Array> {
  if (raw.byteLength < 29 || raw[0] !== 0xee) {
    throw new Error('转发通道拒绝未加密的二进制数据帧');
  }
  const iv = raw.subarray(1, 13);
  const ct = raw.subarray(13);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ct)
  );
  return new Uint8Array(pt);
}
