import type { ReleaseInfo } from '../api/client';
import { formatBytes } from '../protocol/filename';
import { IconCopy, IconDownload, IconShield } from '../components/Icons';
import { useState } from 'react';

interface ChangelogPageProps {
  releases: ReleaseInfo[];
  onDownloadRelease: (url: string) => void;
}

export function ChangelogPage({ releases, onDownloadRelease }: ChangelogPageProps) {
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const copyHash = async (id: number, hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <main className="band" style={{ paddingBlock: '44px 80px' }}>
      <div className="container">
        <div className="section-header">
          <h1 style={{ fontSize: 'clamp(28px, 3.6vw, 40px)' }}>版本发布与开源透明</h1>
          <p className="section-desc">
            每个正式安装包均提供完整 SHA-256 校验摘要与架构标识。安卓端应用内自更新同样执行强制哈希比对。
          </p>
        </div>

        {releases.length === 0 ? (
          <div className="panel">
            <h2 style={{ fontSize: 18, marginBlockEnd: 8 }}>暂未上传正式安装包</h2>
            <p style={{ margin: 0, color: 'var(--ink-secondary)' }}>
              站长可在独立管理后台上传首版 APK，上传后官网首页与本页面将自动同步最新下载入口与 SHA-256 校验值。
            </p>
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 18 }}>
            {releases.map((rel) => (
              <article key={rel.id} className="panel">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    flexWrap: 'wrap',
                    gap: 14,
                    marginBlockEnd: 14
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <h2 style={{ fontSize: 22 }}>v{rel.versionName}</h2>
                      <span className="badge badge-accent">{rel.abi}</span>
                      <span className="badge">版本编码 {rel.versionCode}</span>
                      {rel.forceUpdate && <span className="badge badge-warning">关键安全更新</span>}
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--ink-tertiary)', marginBlockStart: 6 }}>
                      发布时间：{rel.createdAt.slice(0, 10)} · 体积：{formatBytes(rel.fileSize)} · 累计下载：{rel.downloadCount} 次
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onDownloadRelease(rel.downloadUrl)}
                  >
                    <IconDownload size={15} />
                    <span>下载此架构 APK</span>
                  </button>
                </div>

                <p style={{ margin: '0 0 14px', whiteSpace: 'pre-line', color: 'var(--ink-secondary)' }}>
                  {rel.changelog || '常规功能完善与稳定性提升。'}
                </p>

                <div className="switch-row" style={{ fontSize: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minInlineSize: 0 }}>
                    <IconShield size={15} />
                    <span className="mono" style={{ wordBreak: 'break-all' }}>
                      SHA-256: {rel.sha256}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copyHash(rel.id, rel.sha256)}
                  >
                    <IconCopy size={14} />
                    <span>{copiedId === rel.id ? '已复制' : '复制校验值'}</span>
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
