import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  DEFAULT_TERM_INSETS,
  MIN_H,
  MIN_W,
  PHONE_MEDIA_QUERY,
  TERM_MAX_H,
  TERM_MIN_H,
  WINDOW_EDGE_MARGIN,
} from '../src/utils/windowGeometry.ts';

/**
 * Regression guard for the first-load window jump. The pre-hydration
 * `.retro-terminal-window--ssr` geometry once lived in DesktopShell.astro's
 * scoped <style>; Astro scoped it to the shell's data-astro-cid attribute,
 * which the Window.astro element never carries, so the rules never matched
 * and every window painted at 0,0 content-sized until the manager ran.
 * The rules must stay in the global sheet (retro.css).
 */
const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('pre-hydration --ssr geometry is defined in the global retro.css', () => {
  const css = read('src/styles/retro.css');
  assert.match(css, /\.retro-terminal-window--ssr\s*\{/);
  // Centring must not rely on `transform`: the spawn animation owns it.
  const rule = css.match(/\.retro-terminal-window--ssr\s*\{([^}]*)\}/)[1];
  assert.doesNotMatch(rule, /transform/);
});

test('the pre-hydration home window uses the same bands as termVerticalGeom', () => {
  // The manager replaces the CSS placeholder with px geometry on hydration.
  // If the two disagree, the window visibly jumps on first load.
  const css = read('src/styles/retro.css');
  const rule = css.match(
    /\.retro-terminal-window--ssr:where\(\[data-retro-window-id='term'\]\)\s*\{([^}]*)\}/,
  )[1];
  const { top, bottom, left } = DEFAULT_TERM_INSETS;
  assert.ok(rule.includes(`--retro-term-top: ${top}px;`), 'card band');
  assert.ok(rule.includes(`--retro-term-bottom: ${bottom}px;`), 'footer band');
  assert.ok(rule.includes(`--retro-term-left: ${left}px;`), 'icon band');
  assert.ok(
    rule.includes(
      `calc(100vw - var(--retro-term-left) - ${WINDOW_EDGE_MARGIN}px)`,
    ),
    'no wider than the room beside the icons',
  );
  assert.ok(rule.includes(`${TERM_MAX_H}px`), 'same maximum height');
  assert.match(
    rule,
    new RegExp(`clamp\\(\\s*${MIN_H}px,`),
    'same smallest height',
  );
  assert.match(
    css.match(/\n\.retro-terminal-window \{([^}]*)\}/)[1],
    new RegExp(`min-width: ${MIN_W}px;\\s+min-height: ${MIN_H}px;`),
    'which is the min-height every window has, and the same smallest width',
  );
  assert.ok(
    rule.includes(
      `min(${TERM_MIN_H}px, calc(100vh - var(--retro-term-top) - ${WINDOW_EDGE_MARGIN}px))`,
    ),
    'same minimum height and edge margin',
  );
  assert.match(
    rule,
    /max\(var\(--retro-term-top\), calc\(\(100vh - var\(--retro-term-h\)\) \/ 2\)\)/,
    'below the card, centred when there is room',
  );
  assert.ok(
    rule.includes(
      `calc(100vh - var(--retro-term-h) - ${WINDOW_EDGE_MARGIN}px)`,
    ),
    'moves up over the card rather than past the bottom edge',
  );
});

test('the manager and the phone layout switch on the same media query', () => {
  // The manager clears its px geometry on phones and leaves the windows to
  // retro.css. A viewport only one of them calls a phone gets neither.
  const css = read('src/styles/retro.css');
  const phoneLayout = css
    .split('@media ')
    .find((block) =>
      /\.retro-terminal-window \{\s*position: fixed;/.test(block),
    );
  assert.ok(phoneLayout, 'phone layout found');
  assert.equal(
    phoneLayout.slice(0, phoneLayout.indexOf(' {')),
    PHONE_MEDIA_QUERY,
  );
});

test('the archive drops its transcript when it cannot be 400px tall', () => {
  const { top } = DEFAULT_TERM_INSETS;
  const tooShort = top + TERM_MIN_H + WINDOW_EDGE_MARGIN - 1;
  assert.match(
    read('src/styles/retro.css'),
    new RegExp(
      `@media \\(max-height: ${tooShort}px\\) \\{[^}]*\\.retro-terminal-agent`,
    ),
  );
});

test('no component-scoped <style> targets --ssr windows', () => {
  for (const path of [
    'src/components/desktop/DesktopShell.astro',
    'src/components/desktop/Window.astro',
  ]) {
    const source = read(path);
    const scoped =
      source.match(/<style(?![^>]*is:global)[^>]*>([\s\S]*?)<\/style>/g) ?? [];
    for (const block of scoped) {
      assert.doesNotMatch(
        block,
        /--ssr/,
        `${path}: --ssr rules in a scoped <style> never match the window`,
      );
    }
  }
});
