import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import App from './App';

describe('App', () => {
  it('renders LiuXia title', () => {
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain('流匣');
  });
});
