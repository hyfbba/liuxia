import { describe, expect, it } from 'vitest';
import { detectInAppBrowser } from '../ua';

describe('in-app browser detection', () => {
  it('detects WeChat and QQ embedded browsers and ignores normal browsers', () => {
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile MicroMessenger/8.0.50'
      )
    ).toBe('wechat');
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile MQQBrowser/12.0 QQ/9.0.1'
      )
    ).toBe('qq');
    expect(
      detectInAppBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
      )
    ).toBe('none');
  });
});
