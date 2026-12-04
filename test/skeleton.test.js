import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Skeleton, { SkeletonRows } from '../web/src/components/Skeleton.jsx';

describe('shared data skeletons', () => {
  test('renders an aria-hidden placeholder with the requested dimensions', () => {
    const html = renderToStaticMarkup(
      React.createElement(Skeleton, { width: 48, height: 22 }),
    );

    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('width:48px');
    expect(html).toContain('height:22px');
  });

  test('renders the requested number of placeholder table rows and cells', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkeletonRows, { columns: 4, rows: 3 }),
    );

    expect((html.match(/<tr/g) || []).length).toBe(3);
    expect((html.match(/<td/g) || []).length).toBe(12);
  });
});
