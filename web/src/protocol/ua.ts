export type InAppBrowserKind = 'wechat' | 'qq' | 'none';

export function detectInAppBrowser(userAgent: string): InAppBrowserKind {
  const ua = userAgent || '';
  if (/MicroMessenger/i.test(ua)) {
    return 'wechat';
  }
  if (/\bQQ\//i.test(ua) || /MQQBrowser.*QQ/i.test(ua)) {
    return 'qq';
  }
  return 'none';
}

export function detectCurrentInAppBrowser(): InAppBrowserKind {
  if (typeof navigator === 'undefined') return 'none';
  return detectInAppBrowser(navigator.userAgent);
}
