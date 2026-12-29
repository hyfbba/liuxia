import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatEta,
  formatSpeedBps,
  isMiniRoute,
  upsertTransferItem,
  type TransferProgress,
} from '../appStore';

describe('appStore helpers & transfer queue reducer', () => {
  it('formats byte sizes, tabular speeds, and ETAs in pure Chinese', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024 * 1024 * 1024 * 3.42)).toContain('GB');
    expect(formatSpeedBps(108.6 * 1024 * 1024)).toBe('108.6 MB/s');
    expect(formatEta(0)).toBe('即将完成');
    expect(formatEta(75)).toBe('1 分 15 秒');
  });

  it('upserts and updates transfer queue items keeping newest active first', () => {
    const t1: TransferProgress = {
      transferId: 'tx-1',
      fileName: '旅行素材合集',
      direction: 'send',
      bytesDone: 500,
      totalBytes: 1000,
      speedBps: 100_000_000,
      etaSecs: 5,
      status: 'transferring',
    };
    const t2: TransferProgress = { ...t1, transferId: 'tx-2', fileName: '备份.zip' };
    let list = upsertTransferItem([], t1);
    list = upsertTransferItem(list, t2);
    list = upsertTransferItem(list, { ...t1, bytesDone: 1000, status: 'completed' });
    expect(list).toHaveLength(2);
    expect(list.find((x) => x.transferId === 'tx-1')?.status).toBe('completed');
    expect(list[0].transferId).toBe('tx-1');
  });

  it('detects /mini hash or pathname route cleanly', () => {
    expect(isMiniRoute('#/mini', '/index.html')).toBe(true);
    expect(isMiniRoute('', '/mini')).toBe(true);
    expect(isMiniRoute('', '/index.html')).toBe(false);
  });
});
