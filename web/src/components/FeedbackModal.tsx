import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api/client';
import { collectBrowserContext, detectFriendlyDeviceLabel } from '../protocol/telemetryBeacon';
import { IconCheck, IconClose, IconShield } from './Icons';

interface FeedbackModalProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORIES = [
  { id: 'bug', label: '问题反馈' },
  { id: 'feature', label: '功能建议' },
  { id: 'experience', label: '界面与体验' },
  { id: 'other', label: '其他咨询' }
] as const;

export function FeedbackModal({ open, onClose }: FeedbackModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [category, setCategory] = useState<'bug' | 'feature' | 'experience' | 'other'>('feature');
  const [content, setContent] = useState('');
  const [contact, setContact] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedId, setSubmittedId] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      setError('');
      setSubmittedId(null);
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const onNativeClose = () => onCloseRef.current();
    el.addEventListener('close', onNativeClose);
    if ('closedBy' in HTMLDialogElement.prototype) {
      return () => el.removeEventListener('close', onNativeClose);
    }
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && el.open) el.close();
      pressedOutside = false;
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('close', onNativeClose);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (content.trim().length < 2) {
      setError('请至少输入 2 个字的反馈内容');
      return;
    }
    setSubmitting(true);
    try {
      const ctx = collectBrowserContext();
      const res = await api.submitPublicFeedback({
        category,
        content: content.trim(),
        contact: contact.trim(),
        clientType: ctx.clientType || 'desktop',
        appVersion: '网页版',
        deviceModel: detectFriendlyDeviceLabel()
      });
      setSubmittedId(res.id);
      setContent('');
      setContact('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      className="native-modal-dialog"
      style={{ inlineSize: 'min(540px, calc(100vw - 24px))' }}
    >
      <div className="native-modal-shell">
        <header className="native-modal-head">
          <div>
            <h1 id={titleId} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
              意见反馈与问题上报
            </h1>
            <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--ink-secondary)' }}>
              直达开发者后台工单系统，帮助流匣越做越好
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" aria-label="关闭反馈窗口" onClick={onClose}>
            <IconClose size={16} />
          </button>
        </header>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="native-modal-body" style={{ display: 'grid', gap: 14 }}>
            {error && <div className="notice-banner notice-banner-danger">{error}</div>}
            {submittedId !== null && (
              <div className="notice-banner notice-banner-success" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconCheck size={15} />
                <span>感谢反馈！已生成工单 #{submittedId} 并实时同步给开发者处理。</span>
              </div>
            )}

            <div className="field-group">
              <label>反馈类型</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`btn btn-sm ${category === c.id ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setCategory(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="feedback-content">具体描述（必填）</label>
              <textarea
                id="feedback-content"
                className="input"
                rows={4}
                maxLength={1000}
                required
                placeholder="请描述你遇到的问题、操作步骤或希望新增的功能..."
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="feedback-contact">联系方式（选填）</label>
              <input
                id="feedback-contact"
                className="input"
                maxLength={120}
                placeholder="邮箱 / QQ / 微信（仅用于必要时回访，不会公开展示）"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
              />
            </div>
          </div>

          <footer className="native-modal-foot">
            <span style={{ fontSize: 12, color: 'var(--ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconShield size={13} />
              <span>不收集本地文件与隐私数据</span>
            </span>
            <div style={{ display: 'inline-flex', gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
                关闭
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={submitting}>
                {submitting ? '提交中...' : '提交反馈'}
              </button>
            </div>
          </footer>
        </form>
      </div>
    </dialog>
  );
}
