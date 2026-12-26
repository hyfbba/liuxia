import { useState } from 'react';
import type { RoutePath } from './Navbar';
import {
  IconArrowUpRight,
  IconChevronDown,
  IconLock,
  IconMedia,
  IconScan,
  IconSparkClean,
  IconTransfer
} from './Icons';

interface ProductMatrixAccordionProps {
  onNavigate: (path: RoutePath, hash?: string, search?: string) => void;
  onTriggerDownload: () => void;
}

interface MatrixItem {
  id: string;
  title: string;
  shortDesc: string;
  actionLabel: string;
  actionType: 'transfer' | 'download';
  tags: string[];
  metrics: Array<{ label: string; value: string }>;
  icon: 'transfer' | 'scan' | 'media' | 'lock' | 'clean';
}

const MATRIX_ITEMS: MatrixItem[] = [
  {
    id: 'lan-transfer',
    title: '局域网极速互传',
    shortDesc:
      '电脑打开本网页、手机打开流匣，同 Wi-Fi 自动发现附近设备并建立端到端加密点对点直连；支持相册原图、大视频、系统文档与已安装 APK 双向秒传，接收前必弹确认保存并可自选本地保存目录。',
    actionLabel: '打开网页互传',
    actionType: 'transfer',
    tags: ['点对点加密直连', '确认保存弹窗', '自选保存目录'],
    metrics: [
      { label: '同网通道', value: '0 字节经过服务器' },
      { label: '跨网兜底', value: '纯内存加密流式转发' }
    ],
    icon: 'transfer'
  },
  {
    id: 'doc-scan',
    title: '计算视觉扫描',
    shortDesc:
      '自研纯本地边缘检测与八自由度透视拉正，配合积分图光照均衡去阴影与高清黑白增强；支持多页合同整理、合并拆分、手写签章及按需离线文字识别，输出双层可搜索 PDF。',
    actionLabel: '下载安卓版',
    actionType: 'download',
    tags: ['透视拉正', '双层可检索 PDF', '离线文字识别'],
    metrics: [
      { label: '文档处理', value: '全程本机离线运算' },
      { label: '图像品质', value: '原图无损保留 + 透明文字层' }
    ],
    icon: 'scan'
  },
  {
    id: 'media-studio',
    title: '硬件音视频工坊',
    shortDesc:
      '直接调用系统硬件编解码器，输入目标体积即可自动反推最优视频码率；支持帧级缩略图时间轴裁剪、提取纯音频、消除原声与 LZW 动态 GIF 制作，流畅省电不发烫。',
    actionLabel: '下载安卓版',
    actionType: 'download',
    tags: ['目标体积压缩', '帧级裁剪', '视频转 GIF'],
    metrics: [
      { label: '编码管线', value: '系统硬件加速' },
      { label: '兼容保障', value: '云控参数适配旧机型' }
    ],
    icon: 'media'
  },
  {
    id: 'privacy-vault',
    title: '离线隐私加密箱',
    shortDesc:
      '内置照片局部涂抹打码、证件防盗平铺水印与一键清除 EXIF 拍摄定位；更可将任意文件流式封装为 AES-256-GCM 加密包（.lxvault），直接在本网页离线解密并验证完整性。',
    actionLabel: '网页离线解密',
    actionType: 'transfer',
    tags: ['.lxvault 加密', '去 EXIF 信息', '证件防盗水印'],
    metrics: [
      { label: '密钥体系', value: 'PBKDF2 + AES-256-GCM' },
      { label: '网页解密', value: '零上传纯浏览器执行' }
    ],
    icon: 'lock'
  },
  {
    id: 'clean-storage',
    title: '零膨胀空间治理',
    shortDesc:
      '拒绝越用越大的臃肿设计：安装包轻量化分架构编译，文字识别语言包按需下载并随时可删；全链路流式直写不留双份拷贝，内置存储空间治理中心随时一键清空缓存。',
    actionLabel: '下载安卓版',
    actionType: 'download',
    tags: ['轻量化包体', '按需语言包', '一键回收缓存'],
    metrics: [
      { label: '删除开关', value: '传输后自动释放缓存' },
      { label: '导航体验', value: '实时折射液态玻璃底栏' }
    ],
    icon: 'clean'
  }
];

function renderMatrixIcon(kind: MatrixItem['icon']) {
  switch (kind) {
    case 'transfer':
      return <IconTransfer size={22} />;
    case 'scan':
      return <IconScan size={22} />;
    case 'media':
      return <IconMedia size={22} />;
    case 'lock':
      return <IconLock size={22} />;
    case 'clean':
      return <IconSparkClean size={22} />;
  }
}

export function ProductMatrixAccordion({
  onNavigate,
  onTriggerDownload
}: ProductMatrixAccordionProps) {
  const [activeId, setActiveId] = useState<string>(MATRIX_ITEMS[0].id);

  return (
    <div className="pm-accordion" role="list" aria-label="流匣五大核心产品矩阵">
      {MATRIX_ITEMS.map((item) => {
        const isActive = item.id === activeId;
        return (
          <article
            key={item.id}
            role="listitem"
            className="pm-card"
            data-active={isActive ? 'true' : 'false'}
            tabIndex={isActive ? undefined : 0}
            aria-label={isActive ? undefined : `展开 ${item.title}`}
            onClick={() => setActiveId(item.id)}
            onKeyDown={(e) => {
              if (!isActive && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                setActiveId(item.id);
              }
            }}
            onMouseEnter={(e) => {
              if (e.currentTarget.ownerDocument.defaultView && window.innerWidth > 960) {
                setActiveId(item.id);
              }
            }}
          >
            <div className="pm-card-head">
              <div style={{ minInlineSize: 0 }}>
                <h3 className="pm-card-title">{item.title}</h3>
              </div>

              <button
                type="button"
                className="pm-card-action"
                onClick={(e) => {
                  e.stopPropagation();
                  if (item.actionType === 'transfer') {
                    onNavigate('/transfer', undefined, item.id === 'privacy-vault' ? '?tool=vault' : undefined);
                  } else {
                    onTriggerDownload();
                  }
                }}
              >
                <span>{item.actionLabel}</span>
                <IconArrowUpRight size={13} />
              </button>

              <button
                type="button"
                className="pm-card-chevron"
                aria-expanded={isActive}
                aria-label={`${isActive ? '已展开' : '展开'} ${item.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveId(item.id);
                }}
              >
                <IconChevronDown size={15} />
              </button>
            </div>

            {isActive ? (
              <div className="pm-card-expanded">
                <div style={{ display: 'grid', gap: 12 }}>
                  <p className="pm-card-desc">{item.shortDesc}</p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {item.tags.map((tag) => (
                      <span key={tag} className="badge">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="pm-card-preview">
                  {item.metrics.map((m) => (
                    <div
                      key={m.label}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        fontSize: 13
                      }}
                    >
                      <span style={{ color: 'var(--ink-tertiary)' }}>{m.label}</span>
                      <strong style={{ color: 'var(--ink-primary)', fontWeight: 600 }}>{m.value}</strong>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="pm-card-wireframe" aria-hidden="true">
                <div className="pm-wireframe-art">{renderMatrixIcon(item.icon)}</div>
                <span style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>点击展开</span>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
