import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LXVAULT_MAGIC,
  LXVAULT_VERSION,
  decryptVaultBytes,
  encryptVaultBytes
} from '../lxvault';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

describe('lxvault offline WebCrypto AES-256-GCM streaming format', () => {
  it('round-trips multi-chunk payloads (~200KB) and preserves metadata', async () => {
    const plaintext = new Uint8Array(200 * 1024 + 137);
    for (let i = 0; i < plaintext.length; i++) {
      plaintext[i] = (i * 31 + 17) & 0xff;
    }

    const encrypted = await encryptVaultBytes(
      plaintext,
      { fileName: '机密合同扫描件.pdf', mimeType: 'application/pdf', originalSize: plaintext.length },
      'LiuXia!Pass2026'
    );

    expect(new TextDecoder().decode(encrypted.slice(0, 4))).toBe(LXVAULT_MAGIC);
    expect(encrypted[4]).toBe(LXVAULT_VERSION);

    const decrypted = await decryptVaultBytes(encrypted, 'LiuXia!Pass2026');
    expect(decrypted.meta.fileName).toBe('机密合同扫描件.pdf');
    expect(decrypted.meta.originalSize).toBe(plaintext.length);
    expect(decrypted.plaintext).toEqual(plaintext);
  });

  it('rejects wrong password, tampered ciphertext byte, and truncated final chunk', async () => {
    const plaintext = new TextEncoder().encode('流匣零落盘端到端加密测试文本'.repeat(2000));
    const encrypted = await encryptVaultBytes(
      plaintext,
      { fileName: 'note.txt', mimeType: 'text/plain', originalSize: plaintext.length },
      'Correct#1234'
    );

    await expect(decryptVaultBytes(encrypted, 'Wrong#1234')).rejects.toThrow();

    // Flip a single byte in the ciphertext payload
    const tampered = new Uint8Array(encrypted);
    tampered[tampered.length - 12] ^= 0x01;
    await expect(decryptVaultBytes(tampered, 'Correct#1234')).rejects.toThrow();

    // Truncate final end-of-stream marker / final chunk
    const truncated = encrypted.slice(0, encrypted.length - 4);
    await expect(decryptVaultBytes(truncated, 'Correct#1234')).rejects.toThrow();
  });

  it('matches cross-language golden vector file byte-for-byte on encrypt and decrypt', async () => {
    const goldenPath = path.resolve(process.cwd(), '../docs/test-vectors/lxvault-golden.json');
    const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
    const salt = hexToBytes(golden.saltHex);
    const baseNonce = hexToBytes(golden.baseNonceHex);
    const expectedCipher = hexToBytes(golden.ciphertextHex);
    const plaintext = new TextEncoder().encode(golden.plaintextUtf8);

    const actualCipher = await encryptVaultBytes(plaintext, golden.meta, golden.password, {
      salt,
      baseNonce,
      chunkSize: golden.chunkSize
    });
    expect(actualCipher).toEqual(expectedCipher);

    const decoded = await decryptVaultBytes(expectedCipher, golden.password);
    expect(decoded.meta).toEqual(golden.meta);
    expect(new TextDecoder().decode(decoded.plaintext)).toBe(golden.plaintextUtf8);
  });
});
