import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const WEB_ROOT = path.resolve(__dirname, '../../..');

describe('Dialog exit transition & static web hardening regression guards', () => {
  it('keeps flex-direction: column on base dialog and 100% inline-size on native-modal-shell so closing never flashes half-width white gap', () => {
    const tokensCss = readFileSync(path.join(WEB_ROOT, 'src/styles/tokens.css'), 'utf8');
    const componentsCss = readFileSync(path.join(WEB_ROOT, 'src/styles/components.css'), 'utf8');

    // Base `dialog { ... }` rule must declare flex-direction: column so allow-discrete exit doesn't snap to row
    const baseDialogMatch = tokensCss.match(/\ndialog\s*\{([^}]+)\}/);
    expect(baseDialogMatch).toBeTruthy();
    expect(baseDialogMatch![1]).toContain('flex-direction: column');
    expect(baseDialogMatch![1]).not.toContain('display: flex');

    // `dialog.native-modal-dialog { ... }` must NOT hardcode `opacity: 1` (breaks exit fade)
    const nativeModalMatch = componentsCss.match(/dialog\.native-modal-dialog\s*\{([^}]+)\}/);
    expect(nativeModalMatch).toBeTruthy();
    expect(nativeModalMatch![1]).not.toMatch(/opacity\s*:\s*1/);

    // `.native-modal-shell` must span full inline-size
    const shellMatch = componentsCss.match(/\.native-modal-shell\s*\{([^}]+)\}/);
    expect(shellMatch).toBeTruthy();
    expect(shellMatch![1]).toContain('inline-size: 100%');
  });

  it('ships a real robots.txt disallowing admin, API, and APK download endpoints from crawler indexing', () => {
    const robotsPath = path.join(WEB_ROOT, 'public/robots.txt');
    expect(existsSync(robotsPath)).toBe(true);
    const content = readFileSync(robotsPath, 'utf8');
    expect(content).toContain('Disallow: /admin');
    expect(content).toContain('Disallow: /api/');
    expect(content).toContain('Disallow: /dl/');
  });
});
