/**
 * The boot overlay must never eat a tap.
 *
 * On iOS Safari a `.boot-screen.done` element kept `pointer-events: auto` for the length of its
 * fade (and forever if the transition was interrupted), so the first tap after "Your space is
 * ready" landed on the overlay instead of the UI. These assertions pin the three guards: the
 * CSS rule, the CSS retirement animation and the runtime fallback.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/styles.css'), 'utf8');
const main = readFileSync(join(process.cwd(), 'src/main.ts'), 'utf8');

describe('boot overlay', () => {
  it('disables pointer events as soon as the boot is done', () => {
    const rule = css.match(/\.boot-screen\.done \{[^}]*\}/g)?.join('\n') ?? '';
    expect(rule).toContain('pointer-events: none');
  });

  it('retires the overlay from the layout after the fade', () => {
    expect(css).toMatch(/@keyframes boot-retire/);
    expect(css).toMatch(/animation: boot-retire 0s linear 520ms forwards/);
  });

  it('retires itself on a timer too, not only on a frame', () => {
    // The render loop can be busy (camera start, model load); the overlay must not wait for it.
    expect(main).toContain('window.setTimeout(finishBootOnce, 2600)');
    expect(main).toMatch(/function finishBootOnce\(\): void \{\s*if \(bootFinished\) return;/);
  });

  it('also hides it from script, so a stuck transition cannot block the UI', () => {
    expect(main).toMatch(/boot\.style\.pointerEvents = 'none'/);
    expect(main).toMatch(/boot\.style\.display = 'none'/);
    expect(main).toMatch(/boot\.setAttribute\('aria-hidden', 'true'\)/);
  });
});
