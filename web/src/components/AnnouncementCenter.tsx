import { useEffect, useId, useRef } from 'react';
import { formatLocalTime, type AnnouncementInfo } from '../api/client';
import { announcementSignature } from '../protocol/publicLive';
import { IconBell, IconClose } from './Icons';

export interface LiveToastPayload {
  id: string;
  kind: 'announcement' | 'notice';
  level: 'info' | 'warning' | 'urgent';
  title: string;
  body: string;
  announcementId?: number;
}

const LEVEL_META: Record<string, { label: string; toneClass: string }> = {
  urgent: { label: '紧急维护', toneClass: 'ann-tone-urgent' },
  warning: { label: '重要提醒', toneClass: 'ann-tone-warning' },
  info: { label: '官方公告', toneClass: 'ann-tone-info' }
};

interface AnnouncementCenterProps {
  announcements: AnnouncementInfo[];
  dismissedSigs: string[];
  modalOpen: boolean;
  liveToast: LiveToastPayload | null;
  onDismissBanner: (sig: string) => void;
  onOpenModal: () => void;
  onCloseModal: () => void;
  onDismissToast: () => void;
}

export function AnnouncementCenter({
  announcements,
  dismissedSigs,
  modalOpen,
  liveToast,
  onDismissBanner,
  onOpenModal,
  onCloseModal,
  onDismissToast
}: AnnouncementCenterProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const toastRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const hoverPauseRef = useRef(false);

  // Sync native modal <dialog> with modalOpen state + Safari pointer-outside light-dismiss fallback
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (modalOpen && !el.open && typeof el.showModal === 'function') {
      el.showModal();
    } else if (!modalOpen && el.open) {
      el.close();
    }
  }, [modalOpen]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const onClose = () => onCloseModal();
    el.addEventListener('close', onClose);
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && el.open) {
        el.close();
      }
      pressedOutside = false;
    };
    const needsFallback = typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype);
    if (needsFallback) {
      el.addEventListener('pointerdown', onDown);
      el.addEventListener('pointerup', onUp);
    }
    return () => {
      el.removeEventListener('close', onClose);
      if (needsFallback) {
        el.removeEventListener('pointerdown', onDown);
        el.removeEventListener('pointerup', onUp);
      }
    };
  }, [onCloseModal]);

  // Modern Web Guidance: open manual popover for live toast when supported & not hidden behind modal
  useEffect(() => {
    const el = toastRef.current as (HTMLDivElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    }) | null;
    if (!el) return;
    if (liveToast && !modalOpen) {
      if (typeof el.showPopover === 'function') {
        try {
          if (!el.matches(':popover-open')) el.showPopover();
        } catch {
          // fallback fixed styling handles browsers without popover
        }
      }
      // Announce politely via ariaNotify when available
      const docWithAria = document as Document & { ariaNotify?: (msg: string) => void };
      if (typeof docWithAria.ariaNotify === 'function') {
        try {
          docWithAria.ariaNotify(`${liveToast.title}：${liveToast.body}`);
        } catch {
          // ignore
        }
      }
      const timer = window.setInterval(() => {
        if (!hoverPauseRef.current) {
          onDismissToast();
        }
      }, 9000);
      return () => window.clearInterval(timer);
    } else if (typeof el.hidePopover === 'function') {
      try {
        if (el.matches(':popover-open')) el.hidePopover();
      } catch {
        // ignore
      }
    }
  }, [liveToast, modalOpen, onDismissToast]);

  const topVisible = announcements.find((a) => !dismissedSigs.includes(announcementSignature(a))) || null;
  const topMeta = topVisible ? LEVEL_META[topVisible.level] || LEVEL_META.info : LEVEL_META.info;
  const toastMeta = liveToast ? LEVEL_META[liveToast.level] || LEVEL_META.info : LEVEL_META.info;

  return (
    <>
      {/* 1. Compact Warm-Porcelain Editorial Announcement Strip */}
      {topVisible && (
        <div className="ann-ribbon-wrap" role="region" aria-label="站内公告通知">
          <div className={`container ann-ribbon-inner ${topMeta.toneClass}`}>
            <button
              type="button"
              className="ann-ribbon-trigger"
              onClick={onOpenModal}
              aria-label={`查看公告详情：${topVisible.title}`}
            >
              <span className="ann-level-pill">
                <span className="ann-level-dot" aria-hidden="true" />
                <span>{topMeta.label}</span>
              </span>
              <strong className="ann-ribbon-title">{topVisible.title}</strong>
              <span className="ann-ribbon-excerpt">{topVisible.content}</span>
              <span className="ann-ribbon-more">
                {announcements.length > 1 ? `全部 ${announcements.length} 条` : '查看全文'}
              </span>
            </button>
            <button
              type="button"
              className="ann-ribbon-close"
              aria-label="暂时收起此条公告"
              onClick={() => onDismissBanner(announcementSignature(topVisible))}
            >
              <IconClose size={14} />
            </button>
          </div>
        </div>
      )}

      {/* 2. Native Top-Layer Editorial Announcement Reader Modal (<dialog closedby="any">) */}
      <dialog
        ref={dialogRef}
        className="native-modal-dialog ann-modal-dialog"
        aria-labelledby={titleId}
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="native-modal-shell">
          <header className="native-modal-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="ann-modal-emblem" aria-hidden="true">
                <IconBell size={16} />
              </span>
              <div>
                <h1 id={titleId} style={{ fontSize: 16.5, margin: 0, lineHeight: 1.3 }}>
                  流匣官方公告中心
                </h1>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ink-tertiary)' }}>
                  与服务端实时同步 · 当前生效 {announcements.length} 条通告
                </p>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minBlockSize: 32, padding: '0 10px' }}
              onClick={onCloseModal}
              aria-label="关闭公告中心"
            >
              <IconClose size={15} />
            </button>
          </header>

          <div className="native-modal-body">
            {announcements.length === 0 ? (
              <div className="ann-empty-card">
                <strong>当前暂无生效公告</strong>
                <span>站长发布新通知时，页面将自动即时推送提醒，无需手动刷新。</span>
              </div>
            ) : (
              <div className="ann-card-list">
                {announcements.map((item) => {
                  const meta = LEVEL_META[item.level] || LEVEL_META.info;
                  return (
                    <article key={item.id} className={`ann-detail-card ${meta.toneClass}`}>
                      <div className="ann-detail-head">
                        <span className="ann-level-pill">
                          <span className="ann-level-dot" aria-hidden="true" />
                          <span>{meta.label}</span>
                        </span>
                        <span className="mono ann-detail-time">
                          {formatLocalTime(item.updatedAt || item.createdAt)}
                        </span>
                      </div>
                      <h2 className="ann-detail-title">{item.title}</h2>
                      <p className="ann-detail-body">{item.content}</p>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          <footer className="native-modal-foot">
            <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>
              所有公告均通过实时推送通道同步至官网与安卓客户端
            </span>
            <button type="button" className="btn btn-primary btn-sm" onClick={onCloseModal} autoFocus>
              我知道了
            </button>
          </footer>
        </div>
      </dialog>

      {/* 3. Non-Blocking Live Arrival Toast (popover="manual" + ARIA live fallback) */}
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {liveToast ? `${liveToast.title}：${liveToast.body}` : ''}
      </div>

      {liveToast && !modalOpen && (
        <div
          ref={toastRef}
          role="region"
          aria-label="实时通知"
          className={`ann-live-toast ${toastMeta.toneClass}`}
          {...({ popover: 'manual' } as Record<string, string>)}
          onMouseEnter={() => {
            hoverPauseRef.current = true;
          }}
          onMouseLeave={() => {
            hoverPauseRef.current = false;
          }}
          onFocus={() => {
            hoverPauseRef.current = true;
          }}
          onBlur={() => {
            hoverPauseRef.current = false;
          }}
        >
          <div className="ann-toast-top">
            <span className="ann-level-pill">
              <span className="ann-level-dot" aria-hidden="true" />
              <span>{liveToast.kind === 'notice' ? '站长实时提醒' : `新${toastMeta.label}即时送达`}</span>
            </span>
            <button
              type="button"
              className="ann-toast-close"
              aria-label="关闭通知提醒"
              onClick={onDismissToast}
            >
              <IconClose size={14} />
            </button>
          </div>
          <strong className="ann-toast-title">{liveToast.title}</strong>
          <p className="ann-toast-body">{liveToast.body}</p>
          <div className="ann-toast-actions">
            {liveToast.kind === 'announcement' && announcements.length > 0 && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ minBlockSize: 30, padding: '0 12px', fontSize: 12 }}
                onClick={() => {
                  onDismissToast();
                  onOpenModal();
                }}
              >
                立即查看全文
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ minBlockSize: 30, padding: '0 10px', fontSize: 12 }}
              onClick={onDismissToast}
            >
              知道了
            </button>
          </div>
        </div>
      )}
    </>
  );
}
