import { describe, expect, it } from 'vitest';
import type { AnnouncementInfo } from '../../api/client';
import {
  announcementSignature,
  detectNewlyArrivedAnnouncement,
  sortAnnouncementsByPriority
} from '../publicLive';

const makeAnn = (overrides: Partial<AnnouncementInfo>): AnnouncementInfo => ({
  id: 1,
  title: '系统通知',
  content: '正文内容',
  level: 'info',
  targetVersion: '',
  enabled: true,
  createdAt: '2026-12-28T10:00:00Z',
  updatedAt: '2026-12-28T10:00:00Z',
  ...overrides
});

describe('publicLive announcement priority & live arrival detection', () => {
  it('sorts urgent before warning before info and newer updates first within same level', () => {
    const input = [
      makeAnn({ id: 1, level: 'info', updatedAt: '2026-12-28T12:00:00Z' }),
      makeAnn({ id: 2, level: 'warning', updatedAt: '2026-12-28T10:00:00Z' }),
      makeAnn({ id: 3, level: 'urgent', updatedAt: '2026-12-28T09:00:00Z' }),
      makeAnn({ id: 4, level: 'warning', updatedAt: '2026-12-28T14:00:00Z' })
    ];
    const sorted = sortAnnouncementsByPriority(input);
    expect(sorted.map((a) => a.id)).toEqual([3, 4, 2, 1]);
  });

  it('produces unique signature when title, content or updatedAt changes so edited notices resurface', () => {
    const a1 = makeAnn({ id: 7, updatedAt: '2026-12-28T10:00:00Z' });
    const a2 = makeAnn({ id: 7, updatedAt: '2026-12-28T10:05:00Z' });
    expect(announcementSignature(a1)).not.toBe(announcementSignature(a2));
  });

  it('detects newly pushed or edited announcements while ignoring unchanged or deleted ones', () => {
    const existing = [makeAnn({ id: 1, updatedAt: '2026-12-28T10:00:00Z' })];
    const seen = new Set(existing.map(announcementSignature));

    // Unchanged list -> null
    expect(detectNewlyArrivedAnnouncement(existing, seen)).toBeNull();

    // New urgent announcement pushed -> returns it immediately
    const pushed = [
      makeAnn({ id: 2, level: 'urgent', title: '紧急热更', updatedAt: '2026-12-28T11:00:00Z' }),
      ...existing
    ];
    expect(detectNewlyArrivedAnnouncement(pushed, seen)?.id).toBe(2);

    // Existing announcement edited -> returns updated item
    const edited = [makeAnn({ id: 1, title: '编辑后标题', updatedAt: '2026-12-28T11:10:00Z' })];
    expect(detectNewlyArrivedAnnouncement(edited, seen)?.title).toBe('编辑后标题');

    // Empty list after admin delete -> null
    expect(detectNewlyArrivedAnnouncement([], seen)).toBeNull();
  });
});
