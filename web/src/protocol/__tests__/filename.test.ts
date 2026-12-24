import { describe, expect, it } from 'vitest';
import { resolveUniqueFileName, sanitizeFileName } from '../filename';

describe('filename sanitization and collision disambiguation', () => {
  it('strips path traversal and unsafe filesystem characters while keeping Chinese names', () => {
    expect(sanitizeFileName('../合同(终版)#1.pdf')).toBe('合同(终版)#1.pdf');
    expect(sanitizeFileName('a/b\\c:*.png')).toBe('c__.png');
    expect(sanitizeFileName('   ')).toBe('未命名文件');
    expect(sanitizeFileName('...')).toBe('未命名文件');
  });

  it('auto-disambiguates duplicate filenames without overwriting existing entries', () => {
    const existing = new Set<string>(['合同(终版)#1.pdf']);
    const first = resolveUniqueFileName('../合同(终版)#1.pdf', existing);
    expect(first).toBe('合同(终版)#1 (1).pdf');
    existing.add(first);

    const second = resolveUniqueFileName('合同(终版)#1.pdf', existing);
    expect(second).toBe('合同(终版)#1 (2).pdf');
  });
});
