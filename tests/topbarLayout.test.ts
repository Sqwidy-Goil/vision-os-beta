/**
 * The top bar must fit on the narrowest phone the app targets (390 px, iPhone 16e in landscape
 * is wider, but the bar is also what you look at in portrait before rotating).
 *
 * The bar used to hold nine controls: three status pills, six icon buttons and a pill-shaped VR
 * button, which ran past the right edge on a phone. These assertions pin the arrangement that
 * replaced it: two primary actions in the bar, everything else behind the "more" popover, and
 * every control still reachable.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
const css = readFileSync(join(process.cwd(), 'src/styles.css'), 'utf8');

const bar = html.slice(html.indexOf('<div class="topbar-actions">'), html.indexOf('<div id="topbar-more"'));
const popover = html.slice(html.indexOf('<div id="topbar-more"'), html.indexOf('</header>'));

const TOOLS = ['motion-button', 'camera-button', 'hands-button', 'hand-model-button', 'device-button', 'guide-button'];

describe('top bar', () => {
  it('keeps only the primary actions in the bar', () => {
    const inBar = [...bar.matchAll(/<button id="([a-z-]+)"/g)].map((match) => match[1]);
    expect(inBar).toEqual(['more-button', 'settings-button', 'vr-button']);
  });

  it('hides every secondary tool in the popover', () => {
    for (const id of TOOLS) expect(popover).toContain(`id="${id}"`);
    for (const id of TOOLS) expect(bar).not.toContain(`id="${id}"`);
  });

  it('declares each tool once, so no id is duplicated', () => {
    for (const id of [...TOOLS, 'more-button', 'settings-button', 'vr-button']) {
      expect(html.split(`id="${id}"`).length - 1).toBe(1);
    }
  });

  it('wires the popover to the more button for accessibility', () => {
    expect(bar).toContain('aria-controls="topbar-more"');
    expect(bar).toContain('aria-expanded="false"');
    expect(popover).toContain('aria-hidden="true"');
    expect(popover).toContain('inert');
  });

  it('anchors the popover to the viewport, not to the bar', () => {
    const rule = css.match(/\.topbar-more \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('position: fixed');
    expect(rule).toContain('right: calc(16px + var(--safe-right))');
    expect(rule).toContain('width: min(250px, calc(100vw - 32px))');
    expect(rule).toContain('max-height: calc(100dvh - 90px - var(--safe-top) - var(--safe-bottom))');
  });

  it('caps the bar at the viewport width so the last button cannot run off', () => {
    const rule = css.match(/\.topbar \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('max-width: calc(100vw - 32px - var(--safe-left) - var(--safe-right))');
    expect(rule).toContain('box-sizing: border-box');
  });

  it('lets the status pills drop out before the buttons do', () => {
    expect(css).toMatch(/@media \(max-width: 1180px\) \{ #spatial-status \{ display: none; \} \}/);
    expect(css).toMatch(/@media \(max-width: 980px\) \{ #motion-status \{ display: none; \} \}/);
    expect(css).toMatch(/@media \(max-width: 860px\) \{ #camera-status \{ display: none; \} \}/);
  });

  it('gives the popover items a comfortable touch target', () => {
    const rule = css.match(/\.more-item \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/min-height: 4[0-9]px/);
  });

  it('shrinks the bar on a phone instead of letting it overflow', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 760px)'));
    expect(phone).toContain('.topbar-more { top: calc(66px + var(--safe-top))');
    expect(phone).toContain('.icon-button { width: 34px; height: 34px; }');
  });
});
