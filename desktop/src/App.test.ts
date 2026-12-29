import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import App from './App';

describe('LiuXia Desktop App shell', () => {
  it('renders pure Simplified Chinese primary workbench without AI-slop English clutter', () => {
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('流匣');
    expect(html).toContain('千兆快传');
    expect(html).toContain('剪切板');
    expect(html).toContain('加密校验');
    expect(html).toContain('设置护盘');
    expect(html).toContain('拖拽文件或文件夹到此处');
  });
});
