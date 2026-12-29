import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../App';
import { Navbar } from '../components/Navbar';
import { HomePage } from '../pages/HomePage';
import { ConfirmSaveModal } from '../components/ConfirmSaveModal';
import { WeChatGuideOverlay } from '../components/WeChatGuideOverlay';

const FORBIDDEN_DECORATIVE_ENGLISH = [
  /\bFEATURES\b/,
  /\bABOUT US\b/,
  /\bNEXT-GEN\b/i,
  /\bPOWERED BY\b/i,
  /\bGET STARTED\b/i,
  /\bDASHBOARD\b/,
  /\bHERO\b/,
  /\bWORKFLOW\b/
];

const EMOJI_PATTERN = /[\u{1F300}-\u{1FAFF}]/u;

describe('website visual copy compliance and mandatory UX safeguards', () => {
  it('renders flagship Chinese homepage without decorative English labels, emojis, admin links, or version/open-source sections', () => {
    const html = renderToStaticMarkup(
      <HomePage
        latestRelease={{
          id: 1,
          versionName: '1.0.0',
          versionCode: 100,
          abi: 'arm64-v8a',
          channel: 'stable',
          fileSize: 21 * 1024 * 1024,
          sha256: 'abc123def456',
          changelog: '首个正式版本',
          minOsSdk: 26,
          forceUpdate: false,
          rolloutPercent: 100,
          targetModels: [],
          status: 'published',
          downloadCount: 128,
          downloadUrl: '/dl/latest?abi=arm64-v8a',
          createdAt: '2026-12-24T00:00:00Z'
        }}
        onNavigate={() => {}}
        onTriggerDownload={() => {}}
      />
    );

    expect(html).toContain('流匣');
    expect(html).toContain('下载安卓版');
    expect(html).toContain('下载电脑桌面端');
    expect(html).toContain('/downloads/liuxia-desktop-v1.0.0-x64-setup.exe');
    expect(html).toContain('/downloads/liuxia-desktop-v1.0.0-x64-portable.zip');
    expect(html).toContain('打开网页互传');
    expect(html).toContain('五大核心模块');
    expect(html).toContain('三步安全互传');
    expect(html).toContain('暂停动效');
    expect(html).not.toContain('管理后台');
    expect(html).not.toContain('/admin');
    expect(html).not.toContain('版本与开源');
    expect(html).not.toContain('版本校验');
    expect(html).not.toContain('/changelog');
    for (const pattern of FORBIDDEN_DECORATIVE_ENGLISH) {
      expect(html).not.toMatch(pattern);
    }
    expect(html).not.toMatch(EMOJI_PATTERN);
  });

  it('hides admin portal and version/open-source links from public navbar and footer', () => {
    const navHtml = renderToStaticMarkup(
      <Navbar currentPath="/" onNavigate={() => {}} onDownload={() => {}} />
    );
    expect(navHtml).toContain('产品概览');
    expect(navHtml).toContain('网页互传');
    expect(navHtml).not.toContain('版本与开源');
    expect(navHtml).not.toContain('管理后台');
    expect(navHtml).not.toContain('/changelog');
    expect(navHtml).not.toContain('/admin');

    window.history.replaceState({}, '', '/');
    const appHtml = renderToStaticMarkup(<App />);
    expect(appHtml).not.toContain('管理后台');
    expect(appHtml).not.toContain('href="/admin"');
    expect(appHtml).not.toContain('版本与开源');
    expect(appHtml).not.toContain('版本校验');
    expect(appHtml).not.toContain('href="/changelog"');
  });

  it('renders native dialog confirm-save modal with file list, save location, and explicit actions', () => {
    const html = renderToStaticMarkup(
      <ConfirmSaveModal
        offer={{
          transferId: 'tx_1',
          senderName: '小米 15 Pro',
          totalSize: 204800,
          items: [{ fileId: 1, name: '入职合同扫描.pdf', size: 204800, mime: 'application/pdf' }]
        }}
        saveLocationLabel="浏览器默认下载目录"
        canPickDirectory={true}
        onPickDirectory={() => {}}
        onAccept={() => {}}
        onReject={() => {}}
      />
    );

    expect(html).toContain('<dialog');
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('入职合同扫描.pdf');
    expect(html).toContain('更改位置');
    expect(html).toContain('确认保存');
    expect(html).toContain('拒绝接收');
  });

  it('renders WeChat/QQ in-app browser download guide overlay with copy link action', () => {
    const html = renderToStaticMarkup(
      <WeChatGuideOverlay
        visible={true}
        browserKind="wechat"
        downloadUrl="https://example.com/dl/latest"
        onClose={() => {}}
      />
    );

    expect(html).toContain('在默认浏览器中打开');
    expect(html).toContain('复制下载链接');
  });

  it('ensures all UI pages avoid decorative English slogans and emojis in source', () => {
    const pagesDir = path.resolve(process.cwd(), 'src/pages');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.tsx')) files.push(full);
      }
    };
    walk(pagesDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN_DECORATIVE_ENGLISH) {
        expect(content, `${file} matched ${pattern}`).not.toMatch(pattern);
      }
      expect(content, `${file} contained emoji`).not.toMatch(EMOJI_PATTERN);
    }
  });

  it('prevents mobile header CTA cascade override, vertical badge wrapping, and respects modern reduced-motion CSS', () => {
    const tokensCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/tokens.css'),
      'utf8'
    );
    const componentsCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/components.css'),
      'utf8'
    );
    const layoutCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/layout.css'),
      'utf8'
    );
    const badgeBlock = componentsCss.match(/\.badge\s*\{[^}]+\}/)?.[0] ?? '';
    expect(badgeBlock).toContain('white-space: nowrap');
    expect(badgeBlock).toContain('flex-shrink: 0');
    expect(layoutCss).toMatch(/\.btn\.header-desktop-cta[\s\S]*display:\s*none/);
    expect(tokensCss).not.toContain('animation-duration: 0.01ms');
  });

  it('keeps all admin panels pure Chinese without raw API/JSON/APK/Windows/UV jargon and translates audit & cloud rules', () => {
    const adminDir = path.resolve(process.cwd(), 'src/pages/admin');
    const adminFiles = fs
      .readdirSync(adminDir)
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => path.join(adminDir, name));

    expect(adminFiles.length).toBeGreaterThanOrEqual(8);

    const forbiddenAdminCopy = [
      '（UV）',
      '（DAU）',
      '（WAU）',
      'Go Runtime',
      'LAN-{peer',
      'Windows 10/11',
      '最低 API',
      'JSON 语法',
      'APK 文件',
      'Redmi K80',
      'Xiaomi 15',
      'Shadcn',
      'HMAC-SHA256',
      '5GHz Wi-Fi'
    ];

    for (const file of adminFiles) {
      const src = fs.readFileSync(file, 'utf8');
      for (const bad of forbiddenAdminCopy) {
        expect(src, `${path.basename(file)} should not contain ${bad}`).not.toContain(bad);
      }
    }

    const crashesSrc = fs.readFileSync(path.join(adminDir, 'CrashesPanel.tsx'), 'utf8');
    expect(crashesSrc).toContain('AUDIT_ACTION_LABELS');
    expect(crashesSrc).toContain('analytics.clear');
    expect(crashesSrc).toContain('release.create');

    const cloudSrc = fs.readFileSync(path.join(adminDir, 'CloudConfigPanel.tsx'), 'utf8');
    expect(cloudSrc).toContain('全部品牌');
    expect(cloudSrc).toContain('全部机型');
    expect(cloudSrc).toContain('describeCloudConfigTags');

    // Guard against AI-slop decorative card stripes, floating corner dots, and left sidebar indicator bars
    const layoutCss = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/layout.css'), 'utf8');
    const componentsCss = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/components.css'), 'utf8');
    expect(componentsCss).not.toContain('.admin-kpi-card::before');
    expect(componentsCss).not.toContain('.admin-kpi-dot');
    expect(layoutCss).not.toContain('.admin-nav-btn[aria-current="page"]::before');
    expect(layoutCss).toContain('max-inline-size: none');
    // Guard against electric Tailwind blue (#2563eb) and right-edge province clipping regressions
    expect(layoutCss).not.toContain('#2563eb');
    expect(componentsCss).not.toContain('#2563eb');
    expect(componentsCss).toContain('.admin-prov-btn');
    expect(componentsCss).toContain('grid-template-columns: minmax(0, 1fr)');
    for (const file of adminFiles) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, `${path.basename(file)} should not render decorative admin-kpi-dot`).not.toContain('admin-kpi-dot');
      expect(src, `${path.basename(file)} should not use electric AI blue #2563eb`).not.toContain('#2563eb');
    }
  });
});
