import { IconShield, IconTransfer } from './Icons';

export function DeviceStage() {
  return (
    <div className="device-stage" aria-label="电脑网页与流匣安卓端协同传输示意">
      <div className="desktop-mockup">
        <div className="mockup-bar">
          <div className="mockup-dots">
            <span />
            <span />
            <span />
          </div>
          <span>流匣网页互传 · 局域网端到端直连</span>
          <span className="badge badge-success">零落盘</span>
        </div>
        <div className="mockup-body">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600 }}>已连接：我的安卓手机</div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>保存位置：桌面 / 流匣接收</div>
            </div>
            <span className="badge badge-accent">48.6 MB/秒</span>
          </div>

          <div className="transfer-row">
            <div>
              <div style={{ fontWeight: 500 }}>入职材料高清扫描件.pdf</div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>4.2 MB · SHA-256 校验通过</div>
            </div>
            <span className="badge badge-success">已保存</span>
          </div>

          <div className="transfer-row">
            <div>
              <div style={{ fontWeight: 500 }}>产品演示视频_压缩版.mp4</div>
              <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>18.4 MB · 硬件编码压至 20 MB 内</div>
            </div>
            <span className="badge badge-accent">传输中 86%</span>
          </div>
        </div>
      </div>

      <div className="stage-bridge">
        <span className="icon-tile" style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}>
          <IconTransfer size={20} />
        </span>
        <span>内网满速直连</span>
        <span style={{ color: 'var(--ink-tertiary)', fontWeight: 400 }}>0 字节留存服务器</span>
      </div>

      <div className="phone-mockup">
        <div className="phone-notch" />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
          <strong>流匣</strong>
          <span className="badge badge-success" style={{ paddingBlock: 2 }}>已配对</span>
        </div>

        <div style={{ background: 'var(--surface-secondary)', borderRadius: 14, padding: 12, display: 'grid', gap: 8 }}>
          <div style={{ fontSize: 12, color: 'var(--ink-tertiary)' }}>手机本地深度处理</div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>文档扫描 · 离线识别 · 音视频压缩</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span className="badge">透视拉正</span>
            <span className="badge">一键去阴影</span>
            <span className="badge">提取 APK</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--ink-tertiary)', paddingInline: 4 }}>
          <IconShield size={13} />
          <span>接收前必弹确认保存与路径选择</span>
        </div>

        <div className="phone-glass-nav" aria-hidden="true">
          <span className="active-pill">互传</span>
          <span>处理</span>
          <span>工具</span>
          <span>我的</span>
        </div>
      </div>
    </div>
  );
}
