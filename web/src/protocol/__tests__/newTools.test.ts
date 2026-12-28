import { describe, expect, it, beforeEach } from 'vitest';
import { buildStoredZip } from '../localZip';
import { parsePageRanges, mergePdfBytes, extractPdfPages } from '../pdfTools';
import {
  appendTransferHistory,
  clearTransferHistory,
  getTransferHistory,
  getTrustedPeers,
  isTrustedPeer,
  trustPeer,
  untrustPeer
} from '../transferStorage';
import { PDFDocument } from 'pdf-lib';

describe('localZip pure-browser ZIP archive builder', () => {
  it('builds a valid PKZIP archive with UTF-8 flag and EOCD signature for Chinese filenames', () => {
    const data = new TextEncoder().encode('流匣本地打包测试内容');
    const zip = buildStoredZip([
      { path: '演示文件夹/说明文档.txt', data },
      { path: '演示文件夹/data.bin', data: new Uint8Array([1, 2, 3, 4]) }
    ]);
    // Local file header PK\x03\x04
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    // General purpose bit 11 (UTF-8) set: 0x0800 -> bytes [6]=0x00, [7]=0x08
    expect(zip[6]).toBe(0x00);
    expect(zip[7]).toBe(0x08);
    // End of central directory signature PK\x05\x06 near end
    const eocdOffset = zip.length - 22;
    expect(zip[eocdOffset]).toBe(0x50);
    expect(zip[eocdOffset + 1]).toBe(0x4b);
    expect(zip[eocdOffset + 2]).toBe(0x05);
    expect(zip[eocdOffset + 3]).toBe(0x06);
  });
});

describe('pdfTools offline page range parser and PDF merge/extract', () => {
  it('parses single pages, ranges, reversed ranges, and deduplicates in order', () => {
    expect(parsePageRanges('1, 3-5, 2, 4', 8)).toEqual([0, 2, 3, 4, 1]);
    expect(parsePageRanges('6-4', 8)).toEqual([3, 4, 5]);
    expect(() => parsePageRanges('99', 5)).toThrow();
    expect(() => parsePageRanges('', 5)).toThrow();
  });

  it('merges two real PDF documents and extracts selected pages locally', async () => {
    const d1 = await PDFDocument.create();
    d1.addPage([400, 500]);
    d1.addPage([400, 500]);
    const b1 = await d1.save();

    const d2 = await PDFDocument.create();
    d2.addPage([300, 300]);
    const b2 = await d2.save();

    const merged = await mergePdfBytes([b1, b2]);
    const mergedDoc = await PDFDocument.load(merged);
    expect(mergedDoc.getPageCount()).toBe(3);

    const extracted = await extractPdfPages(merged, '1, 3');
    expect(extracted.pageCount).toBe(3);
    expect(extracted.extractedCount).toBe(2);
    const exDoc = await PDFDocument.load(extracted.bytes);
    expect(exDoc.getPageCount()).toBe(2);
  });
});

describe('transferStorage trusted LAN peers and persistent history', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('persists and removes trusted LAN devices cleanly', () => {
    expect(getTrustedPeers()).toEqual([]);
    trustPeer('key_xiaomi_15', '我的小米 15', 'android');
    expect(isTrustedPeer('key_xiaomi_15')).toBe(true);
    expect(getTrustedPeers()[0].name).toBe('我的小米 15');
    untrustPeer('key_xiaomi_15');
    expect(isTrustedPeer('key_xiaomi_15')).toBe(false);
  });

  it('stores local transfer history newest-first and supports clear', () => {
    appendTransferHistory({
      id: 'h1',
      name: '合同扫描件.pdf',
      size: 204800,
      direction: 'receive',
      peerName: '小米 15',
      verified: true,
      timestamp: 1000
    });
    appendTransferHistory({
      id: 'h2',
      name: '截图.png',
      size: 102400,
      direction: 'send',
      peerName: '小米 15',
      verified: true,
      timestamp: 2000
    });
    const list = getTransferHistory();
    expect(list.map((x) => x.id)).toEqual(['h2', 'h1']);
    clearTransferHistory();
    expect(getTransferHistory()).toEqual([]);
  });
});
