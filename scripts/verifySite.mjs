/**
 * Headless-browser verification of the Astro rewrite: server-rendered
 * terminal desktop (default), window adoption, partial-fetch windows,
 * keyboard nav, reader mode, legacy params, and the AI-indexing surface.
 * Reader mode needs the worker: `pnpm preview` or a deployment, not `astro dev`.
 *
 * Usage: node scripts/verifySite.mjs [baseUrl] [section…] [--shard=1/4]
 * (default: astro dev on :4321, every section)
 * On hosts without Chromium's system libraries/fonts, point
 * LD_LIBRARY_PATH / FONTCONFIG_FILE at locally extracted copies.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';

import axe from 'axe-core';
import { imageSize } from 'image-size';
import { chromium } from 'playwright';

import { isAnimatedImage } from '../src/lib/isAnimatedImage.ts';

const {
  values: { shard },
  positionals: [BASE = 'http://localhost:4321', ...only],
} = parseArgs({
  allowPositionals: true,
  options: { shard: { type: 'string' } },
});
// Derived, not hardcoded — every new post used to silently break the three
// exact-count checks below.
const POST_COUNT = readdirSync(new URL('../posts', import.meta.url)).filter(
  (f) => f.endsWith('.mdx'),
).length;
const slugs = readdirSync(new URL('../posts', import.meta.url)).flatMap(
  (file) => (file.endsWith('.mdx') ? [file.slice(0, -'.mdx'.length)] : []),
);
// Only on the pages of reader mode.
const READER_FOOTER = 'class="site links"';
const READER_COOKIE = { name: 'retro-os', value: '0', url: BASE };
/** Runs in the page. */
const isReaderPage = () => document.querySelector('footer.site') !== null;
const results = [];

function check(name, condition, detail = '') {
  results.push({ name, pass: Boolean(condition) });
  console.log(
    `${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`,
  );
}

// Most of the time goes to waiting for animations and timers, so the sections
// run side by side. Each one gets its own browser, because all the pages of one
// share its clipboard: a section can't rely on another one, nor disturb it. And
// one that failed or hangs is really over once its browser is closed, as long
// as it makes its requests through that browser too, not with `fetch`.
// The live site gets one section at a time: many requests at once can fail.
const isLocal = ['localhost', '127.0.0.1'].includes(new URL(BASE).hostname);
// Locally a section keeps about one core busy, and the server needs one too.
// With less, double taps and animations get too slow for the checks.
const CONCURRENCY = Number(
  process.env.VERIFY_CONCURRENCY ??
    (isLocal ? Math.min(Math.max(availableParallelism() - 1, 1), 8) : 1),
);
const SECTION_LIMIT = isLocal ? 60 : 300;
const sections = [];
const section = (name, run) => sections.push({ name, run });

// Only the site itself may decide the result. Comments or analytics that hang
// would hold every `networkidle` below, so other hosts don't resolve at all.
const LAUNCH = {
  args: [
    `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${new URL(BASE).hostname}`,
  ],
};

async function runSection({ name, run }) {
  const start = performance.now();
  const browser = await chromium.launch(LAUNCH);
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // The archive-agent intro plays once per browser; pre-seed the seen key so
  // the flow checks below exercise the settled terminal. The intro itself has
  // dedicated fresh-context checks.
  await context.addInitScript(() => {
    localStorage.setItem('retro-terminal-agent-intro-seen:v1', '1');
  });
  let timer;
  // Some browser commands never answer when the page goes away under them.
  const tooLong = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`still running after ${SECTION_LIMIT} s`)),
      SECTION_LIMIT * 1000,
    );
  });
  try {
    await Promise.race([run({ browser, context }), tooLong]);
  } catch (error) {
    check(`${name}: every check ran`, false, error.stack);
  }
  clearTimeout(timer);
  await browser.close();
  return { name, seconds: (performance.now() - start) / 1000 };
}

// --- Crawler parity: raw HTML is the full terminal desktop + article ---
section('raw HTML', async ({ context }) => {
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  const raw = await (
    await page.request.get(`${BASE}/blog/graphql-enums-are-unsafe`)
  ).text();
  check(
    'raw post HTML: terminal desktop + show window + article server-rendered',
    raw.includes('retro-terminal-shell') &&
      raw.includes('retro-terminal-show-title') &&
      raw.includes('retro-terminal-row') &&
      !raw.includes(READER_FOOTER),
  );
  check(
    'raw post HTML: 4 JSON-LD blocks, canonical, markdown alternate',
    (raw.match(/application\/ld\+json/g) ?? []).length === 4 &&
      raw.includes(
        '<link rel="canonical" href="https://charpeni.com/blog/graphql-enums-are-unsafe">',
      ) &&
      raw.includes('type="text/markdown"'),
  );
  // Social sites reserve the space from the declared size before they load the
  // image, whatever its format. One request at a time: many at once can fail
  // against the live site.

  const wrongSizes = [];
  // Oxfmt can break a caption, a link or a table cell over several lines, and MDX
  // turns the pieces into paragraphs with margins.
  const splitText = [];
  for (const slug of slugs) {
    const post = await page.request.get(`${BASE}/blog/${slug}`);
    if (!post.ok()) {
      wrongSizes.push(`${slug}: ${post.status()}`);
      continue;
    }
    const html = await post.text();
    const meta = (property) =>
      html.match(`<meta property="og:${property}" content="([^"]*)"`)?.[1];
    const { pathname } = new URL(meta('image'));
    const { width, height } = imageSize(
      readFileSync(new URL(`../public${pathname}`, import.meta.url)),
    );
    const declared = `${meta('image:width')}x${meta('image:height')}`;
    const real = `${width}x${height}`;
    if (declared !== real) {
      wrongSizes.push(`${pathname}: ${declared}, is ${real}`);
    }
    const paragraphs = await page.evaluate(
      (source) =>
        Array.from(
          new DOMParser()
            .parseFromString(source, 'text/html')
            .querySelectorAll('.prose :not(blockquote, div, li) > p'),
          ({ parentElement, textContent }) =>
            `<${parentElement.localName}> ${textContent.trim()}`,
        ),
      html,
    );
    if (paragraphs.length > 0) {
      splitText.push(`${slug}: ${paragraphs.join(' ')}`);
    }
  }
  check(
    'every post declares the real size of its social image',
    wrongSizes.length === 0,
    wrongSizes.join(', '),
  );
  check(
    'no caption, link or table cell in a post is split into paragraphs',
    splitText.length === 0,
    splitText.length > 0 &&
      `keep it on one line, below {/* prettier-ignore */}: ${splitText.join(', ')}`,
  );
  const rawHome = await (await page.request.get(`${BASE}/`)).text();
  check(
    'raw homepage HTML: the first heading is an H1',
    rawHome.match(/<h[1-6]/)?.[0] === '<h1',
  );
});

// --- Desktop home: term window, adoption, keyboard ---
section('desktop home', async ({ context }) => {
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__osReady === true);
  check(
    'window manager ready; term window adopted with px geometry',
    await page.evaluate(() => {
      const term = document.querySelector('[data-retro-window-id="term"]');
      return (
        term !== null &&
        !term.classList.contains('retro-terminal-window--ssr') &&
        term.style.left.endsWith('px') &&
        term.classList.contains('retro-terminal-window--active')
      );
    }),
  );
  check(
    // The card and the footer sit on the desktop behind every window, so the
    // home window has to open in the band between them.
    'term window opens clear of the profile card and the footer',
    await page.evaluate(() => {
      const [term, card, footer] = [
        '[data-retro-window-id="term"]',
        '.retro-terminal-profile',
        '.retro-terminal-footer',
      ].map((selector) => document.querySelector(selector));
      return (
        term.offsetTop >= card.offsetTop + card.offsetHeight &&
        term.offsetTop + term.offsetHeight <= footer.offsetTop
      );
    }),
  );
  check(
    `term log lists all ${POST_COUNT} posts with graph svg + hashes`,
    (await page.locator('[data-log-index]').count()) === POST_COUNT &&
      (await page.locator('.retro-terminal-graph').count()) === POST_COUNT &&
      (await page.locator('.retro-terminal-hash').count()) === POST_COUNT,
  );

  // Adoption probe: a JS property on the adopted node survives interactions.
  await page.evaluate(() => {
    document.querySelector('[data-retro-window-id="term"]').__adopted = 'yes';
  });

  // Drag the term window by its titlebar.
  const before = await page.evaluate(() => {
    const el = document.querySelector('[data-retro-window-id="term"]');
    return { x: parseInt(el.style.left), y: parseInt(el.style.top) };
  });
  const bar = await page
    .locator('[data-retro-window-id="term"] .retro-terminal-titlebar')
    .boundingBox();
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    bar.x + bar.width / 2 + 80,
    bar.y + bar.height / 2 + 50,
    {
      steps: 4,
    },
  );
  await page.mouse.up();
  check(
    'term window drags via adopted-node style writes',
    await page.evaluate(({ x, y }) => {
      const el = document.querySelector('[data-retro-window-id="term"]');
      return (
        parseInt(el.style.left) === x + 80 &&
        parseInt(el.style.top) === y + 50 &&
        el.__adopted === 'yes'
      );
    }, before),
  );

  // A modified click on an archive row is the browser's: it opens the post in
  // a new tab and neither selects the row nor opens a window in place.
  {
    const cursorBefore = await page.evaluate(
      () =>
        document.querySelector('.retro-terminal-row--selected')?.dataset
          .logIndex,
    );
    const [tab] = await Promise.all([
      context.waitForEvent('page', { timeout: 5000 }).catch(() => null),
      page.click('[data-log-index="3"] .retro-terminal-msg', {
        modifiers: ['ControlOrMeta'],
      }),
    ]);
    const slug = await page.getAttribute(
      '[data-log-index="3"]',
      'data-log-slug',
    );
    check(
      'Ctrl/Cmd+click on an archive row opens the post in a new tab',
      tab !== null &&
        new URL(tab.url()).pathname === `/blog/${slug}` &&
        (await page.evaluate(
          (expectedCursor) =>
            location.pathname === '/' &&
            !document.querySelector('[data-retro-window-id^="show:"]') &&
            document.querySelector('.retro-terminal-row--selected')?.dataset
              .logIndex === expectedCursor,
          cursorBefore,
        )),
    );
    await tab?.close();
  }

  // Keyboard: ArrowDown then Enter opens the second post. It can be any post,
  // even one that opens with a page load, so only its window and URL count here.
  const secondPost = await page.getAttribute(
    '[data-log-index="1"]',
    'data-log-slug',
  );
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    (id) =>
      window.__osReady === true &&
      document.querySelector(`[data-retro-window-id="${id}"] .prose`),
    `show:${secondPost}`,
  );
  check(
    'ArrowDown and Enter open the second post',
    await page.evaluate(
      (slug) =>
        location.pathname === `/blog/${slug}` &&
        document.querySelector('.retro-terminal-window--active').dataset
          .retroWindowId === `show:${slug}`,
      secondPost,
    ),
  );
  await page.keyboard.press('Escape');

  // The next checks need a long post with code, opened without a page load.
  await page.evaluate(() => {
    document.querySelector('[data-retro-window-id="term"]').__adopted = 'yes';
  });
  await page
    .locator('[data-log-slug="graphql-enums-are-unsafe"]')
    .dispatchEvent('dblclick');
  await page.waitForSelector(
    '[data-retro-window-id="show:graphql-enums-are-unsafe"] .prose',
  );
  check(
    'opening a post adopts its partial content and pushes its URL',
    await page.evaluate(() => {
      const win = document.querySelector('[data-retro-window-id^="show:"]');
      const slug = win.dataset.retroWindowId.slice(5);
      return (
        location.pathname === `/blog/${slug}` &&
        win.querySelector('.retro-terminal-show-title') !== null &&
        document.querySelector('[data-retro-window-id="term"]').__adopted ===
          'yes'
      );
    }),
  );
  check(
    'show window stacked above term via z-index (stable DOM order)',
    await page.evaluate(() => {
      const term = document.querySelector('[data-retro-window-id="term"]');
      const show = document.querySelector('[data-retro-window-id^="show:"]');
      return (
        Number(show.style.zIndex) > Number(term.style.zIndex) &&
        term.compareDocumentPosition(show) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    }),
  );
  check(
    'client-opened post window is scrollable (not stuck until refresh)',
    await page.evaluate(async () => {
      const scroll = document.querySelector(
        '[data-retro-window-id^="show:"] .retro-terminal-show-scroll',
      );
      if (!scroll || scroll.scrollHeight <= scroll.clientHeight) return false;
      scroll.scrollTop = 250;
      await new Promise((r) => requestAnimationFrame(r));
      return scroll.scrollTop === 250;
    }),
  );
  check(
    'client-opened post window scrolls from the keyboard (Space, PageDown)',
    await (async () => {
      const scrollTop = () =>
        page.evaluate(
          () =>
            document.querySelector(
              '[data-retro-window-id^="show:"] .retro-terminal-show-scroll',
            ).scrollTop,
        );
      await page.evaluate(() => {
        document.querySelector(
          '[data-retro-window-id^="show:"] .retro-terminal-show-scroll',
        ).scrollTop = 0;
      });
      await page.keyboard.press('Space');
      await page.waitForTimeout(400);
      const afterSpace = await scrollTop();
      await page.keyboard.press('PageDown');
      await page.waitForTimeout(400);
      return afterSpace > 0 && (await scrollTop()) > afterSpace;
    })(),
  );
  check(
    'terminal-opened window: copy buttons injected + Giscus embed added',
    await page.evaluate(() => {
      const win = document.querySelector('[data-retro-window-id^="show:"]');
      return (
        win.querySelectorAll('.copy-code-button').length > 0 &&
        win.querySelector('.giscus-host[data-giscus-init]') !== null
      );
    }),
  );
  await page.screenshot({ path: 'docs/desktop-post-window.png' });

  // --- Accessibility: dialog semantics + F6 window cycling ---
  check(
    'windows expose a labelled role (term=region, others=dialog)',
    await page.evaluate(() => {
      const wins = [...document.querySelectorAll('.retro-terminal-window')];
      if (wins.length < 2) return false;
      const term = document.querySelector('[data-retro-window-id="term"]');
      const show = document.querySelector('[data-retro-window-id^="show:"]');
      return (
        term.getAttribute('role') === 'region' &&
        show.getAttribute('role') === 'dialog' &&
        wins.every((w) => {
          const id = w.getAttribute('aria-labelledby');
          return Boolean(id && document.getElementById(id)?.textContent);
        })
      );
    }),
  );
  check(
    'F6 cycles focus to another window; Shift+F6 returns',
    await (async () => {
      // Focus lands on the window's scroller, so resolve the window from it.
      const focusedWindow = () =>
        page.evaluate(
          () =>
            document.activeElement?.closest('[data-retro-window-id]')?.dataset
              .retroWindowId,
        );
      const first = await focusedWindow();
      await page.keyboard.press('F6');
      const second = await focusedWindow();
      await page.keyboard.press('Shift+F6');
      const third = await focusedWindow();
      return first && second && first !== second && third === first;
    })(),
  );
  // After Shift+F6 focus is back on the show window (third === first).

  // Escape closes the show window; term refocuses; URL returns to '/'.
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => !document.querySelector('[data-retro-window-id^="show:"]'),
  );
  check(
    'Escape closed the window; term refocused; URL back to /',
    await page.evaluate(
      () =>
        location.pathname === '/' &&
        document
          .querySelector('[data-retro-window-id="term"]')
          .classList.contains('retro-terminal-window--active'),
    ),
  );
  await page.screenshot({ path: 'docs/desktop-home.png' });

  // --- Tier 4: soft term-close (minimize + launcher, no reload) ---
  await page.evaluate(() => {
    window.__probe = 'alive';
  });
  await page.click('[data-retro-window-id="term"] .retro-terminal-close');
  check(
    'closing the term minimizes it (no reload) and shows the launcher',
    await page.evaluate(() => {
      const term = document.querySelector('[data-retro-window-id="term"]');
      return (
        window.__probe === 'alive' &&
        term !== null &&
        term.classList.contains('retro-terminal-window--minimized') &&
        document.querySelector('.retro-terminal-launcher') !== null
      );
    }),
  );
  await page.click('.retro-terminal-launcher');
  check(
    'the launcher restores the term without a reload',
    await page.evaluate(() => {
      const term = document.querySelector('[data-retro-window-id="term"]');
      return (
        window.__probe === 'alive' &&
        !term.classList.contains('retro-terminal-window--minimized') &&
        document.querySelector('.retro-terminal-launcher') === null
      );
    }),
  );
});

// --- Touch screens with room for the desktop: one tap opens a post ---
const openTablet = async (browser, viewport) => {
  const touchContext = await browser.newContext({ viewport, hasTouch: true });
  await touchContext.addInitScript(() => {
    localStorage.setItem('retro-terminal-agent-intro-seen:v1', '1');
  });
  const tablet = await touchContext.newPage();
  const row = tablet.locator(
    '[data-log-slug="the-bun-lockfile-gap-when-ci-passes-with-the-old-version"]',
  );
  const openPosts = async () => {
    await tablet.waitForTimeout(600);
    return tablet.locator('[data-retro-window-id^="show:"]').count();
  };
  const finger = await touchContext.newCDPSession(tablet);
  // The page gets these times with the events, so a slow machine can't turn a
  // double tap into two taps that are too far apart.
  const touch = (type, time, ...touchPoints) =>
    finger.send('Input.dispatchTouchEvent', {
      type,
      touchPoints,
      timestamp: time / 1000,
    });
  /** Presses again after 250 ms, and `look` can look at the page before that. */
  const doubleTap = async (point, look, held = 0) => {
    const start = Date.now();
    await touch('touchStart', start, point);
    await touch('touchEnd', start);
    const [seen] = await Promise.all([look(), tablet.waitForTimeout(250)]);
    await touch('touchStart', start + 250, point);
    await tablet.waitForTimeout(held);
    await touch('touchEnd', start + 250 + held);
    return seen;
  };
  return { touchContext, tablet, row, openPosts, doubleTap };
};
section('tap', async ({ browser }) => {
  const { touchContext, tablet, row, openPosts } = await openTablet(browser, {
    width: 1024,
    height: 768,
  });
  await tablet.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await tablet.waitForFunction(() => window.__osReady === true);
  const hint = await tablet.evaluate(
    () =>
      getComputedStyle(
        document.querySelector(
          '[data-retro-window-id="term"] .retro-terminal-status-hint',
        ),
        '::after',
      ).content,
  );
  await row.click();
  const afterClick = await openPosts();
  const selected = await tablet.evaluate(
    () =>
      document.querySelector('.retro-terminal-row--selected').dataset.logIndex,
  );
  await row.tap();
  const afterTap = await openPosts();
  check(
    'one tap opens a post on a tablet, and one mouse click still selects it',
    afterClick === 0 &&
      selected === (await row.getAttribute('data-log-index')) &&
      afterTap === 1 &&
      hint.includes('tap a commit'),
    JSON.stringify({ afterClick, selected, afterTap, hint }),
  );
  // Close is somewhere else, so it works right away: here once the window has
  // finished scaling in, which is still within the time of a double tap.
  await tablet.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await tablet.waitForFunction(() => window.__osReady === true);
  await row.tap();
  await tablet.waitForTimeout(200);
  const close = await tablet
    .locator('[data-retro-window-id^="show:"] .retro-terminal-close')
    .boundingBox({ timeout: 2_000 })
    .catch(() => null);
  if (close) {
    await tablet.touchscreen.tap(
      close.x + close.width / 2,
      close.y + close.height / 2,
    );
  }
  const afterClose = await openPosts();
  check(
    'a tap elsewhere works right away',
    close !== null && afterClose === 0,
    JSON.stringify({ afterClose }),
  );
  await touchContext.close();
});

// A second quick tap, out of habit, must not reach the window that opened
// under it, even when the finger leaves the screen after the time of a double
// tap. Cover that window with a link to another post.
section('double tap', async ({ browser }) => {
  const { touchContext, tablet, row, openPosts, doubleTap } = await openTablet(
    browser,
    { width: 1024, height: 768 },
  );
  for (const [name, held] of [
    ['the second tap of a double tap', 0],
    ['a second tap released late', 230],
  ]) {
    await tablet.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await tablet.waitForFunction(() => window.__osReady === true);
    await tablet.evaluate(() => {
      new MutationObserver(() => {
        const post = document.querySelector('[data-retro-window-id^="show:"]');
        if (!post || post.querySelector('[data-cover]')) return;
        const link = document.createElement('a');
        link.dataset.cover = '';
        link.href = '/blog/graphql-enums-are-unsafe';
        link.style.cssText = 'position:absolute;inset:0;z-index:9';
        post.append(link);
      }).observe(document.body, { childList: true, subtree: true });
    });
    await row.scrollIntoViewIfNeeded();
    const box = await row.locator('.retro-terminal-msg').boundingBox();
    const point = { x: box.x + 20, y: box.y + 5 };
    await doubleTap(
      point,
      () =>
        tablet
          .waitForSelector('[data-cover]', {
            state: 'attached',
            timeout: 5_000,
          })
          .catch(() => {}),
      held,
    );
    const afterDoubleTap = await openPosts();
    await tablet.touchscreen.tap(point.x, point.y);
    const afterThirdTap = await openPosts();
    check(
      `${name} does not click inside the opened post`,
      afterDoubleTap === 1 && afterThirdTap === 2,
      JSON.stringify({ afterDoubleTap, afterThirdTap }),
    );
  }
  await touchContext.close();
});

// On a wide screen the post opens beside the row, and the second tap lands on
// the archive again. That must not bring the archive back to the front.
section('double tap on a wide screen', async ({ browser }) => {
  const { touchContext, tablet, openPosts, doubleTap } = await openTablet(
    browser,
    { width: 1440, height: 768 },
  );
  for (const slug of [
    'the-bun-lockfile-gap-when-ci-passes-with-the-old-version',
    'dont-blindly-use-usetransition-everywhere',
  ]) {
    await tablet.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await tablet.waitForFunction(() => window.__osReady === true);
    const wideRow = tablet.locator(`[data-log-slug="${slug}"]`);
    await wideRow.scrollIntoViewIfNeeded();
    // Every window that comes to the front, even for a moment.
    await tablet.evaluate(() => {
      window.__inFront = [];
      new MutationObserver(() => {
        const id = document.querySelector('.retro-terminal-window--active')
          ?.dataset.retroWindowId;
        if (id !== window.__inFront.at(-1)) window.__inFront.push(id);
      }).observe(document.body, { attributeFilter: ['class'], subtree: true });
    });
    const box = await wideRow.boundingBox();
    const point = { x: box.x + 8, y: box.y + box.height / 2 };
    const under = await doubleTap(point, async () => {
      await tablet.waitForTimeout(200);
      return tablet.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y).closest('[data-log-slug]')?.dataset
            .logSlug,
        point,
      );
    });
    await openPosts();
    // Missing if the page has loaded again.
    const after = await tablet.evaluate(() => [
      window.__inFront?.join(' → '),
      location.pathname,
    ]);
    check(
      `a double tap on a row that stays visible opens ${slug}`,
      under === slug && after.join() === `show:${slug},/blog/${slug}`,
      JSON.stringify({ under, after }),
    );
  }
  await touchContext.close();
});

// --- A post is a window in the terminal, and the page itself elsewhere ---
section('roles of a post', async ({ browser, context }) => {
  const page = await context.newPage();
  const roles = {};
  let isTabStop = false;
  /** Pages whose HTML doesn't have one main content, with a heading. */
  const withoutMain = [];
  for (const path of [
    '/',
    '/tags/react',
    '/contributions',
    '/contact',
    '/nope',
  ]) {
    const html = await (await page.request.get(`${BASE}${path}`)).text();
    const isMain = await page.evaluate((source) => {
      const doc = new DOMParser().parseFromString(source, 'text/html');
      const [main, other] = doc.querySelectorAll('main, [role="main"]');
      return (
        !other &&
        main?.matches('.retro-terminal-window--active') &&
        main.querySelector('h1') !== null
      );
    }, html);
    if (!isMain) withoutMain.push(path);
  }
  check(
    'the active window is the main content of the page in the HTML',
    withoutMain.length === 0,
    withoutMain.join(),
  );
  for (const [mode, options] of [
    ['terminal', {}],
    ['reader', {}],
    ['no JavaScript', { javaScriptEnabled: false }],
  ]) {
    const roleContext = await browser.newContext(options);
    if (mode === 'reader') {
      await roleContext.addCookies([READER_COOKIE]);
    }
    const rolePage = await roleContext.newPage();
    await rolePage.goto(`${BASE}/blog/graphql-enums-are-unsafe`);
    if (mode === 'terminal') {
      await rolePage.waitForFunction(() => window.__osReady === true);
      // The Close button is the first stop inside the window.
      await rolePage.focus('[role="dialog"] .retro-terminal-close');
      await rolePage.keyboard.press('Shift+Tab');
      isTabStop = await rolePage.evaluate(
        () => document.activeElement.role === 'dialog',
      );
    }
    const devtools = await roleContext.newCDPSession(rolePage);
    const { nodes } = await devtools.send('Accessibility.getFullAXTree');
    roles[mode] = nodes
      .filter(
        ({ ignored, role }) =>
          !ignored && ['main', 'dialog'].includes(role?.value),
      )
      .map(({ role, properties }) =>
        properties?.some(
          ({ name, value }) => name === 'focusable' && value.value,
        )
          ? `${role.value}, focusable`
          : role.value,
      )
      .join(' + ');
    await roleContext.close();
  }
  check(
    'a post is a dialog in the terminal, and the main content without windows',
    roles.terminal === 'dialog, focusable' &&
      isTabStop &&
      roles.reader === 'main' &&
      roles['no JavaScript'] === 'main',
    JSON.stringify({ ...roles, isTabStop }),
  );
});

// --- Without JavaScript, the parts of the desktop don't cover any text ---
section('without JavaScript', async ({ browser }) => {
  const covered = [];
  for (const width of [360, 700, 901, 1280]) {
    const plainContext = await browser.newContext({
      viewport: { width, height: 900 },
      javaScriptEnabled: false,
    });
    const plain = await plainContext.newPage();
    for (const [path, scroll] of [
      ['/', 0],
      ['/blog/graphql-enums-are-unsafe', 0],
      ['/blog/graphql-enums-are-unsafe', 1500],
      ['/contact', 0],
    ]) {
      await plain.goto(`${BASE}${path}`);
      await plain.mouse.move(width / 2, 450);
      await plain.mouse.wheel(0, scroll);
      await plain.waitForTimeout(200);
      const covers = await plain.evaluate(() => {
        const parts = [
          ...document.querySelectorAll(
            '.retro-terminal-profile, .retro-terminal-profile-toggle, .retro-terminal-profile-icon, .retro-terminal-footer, .retro-terminal-exit',
          ),
        ].filter((part) => part.checkVisibility());
        const texts = document.createTreeWalker(
          document.querySelector('.retro-terminal-shell'),
          NodeFilter.SHOW_TEXT,
        );
        const found = new Set();
        let visible = 0;
        while (texts.nextNode()) {
          const { data, parentElement } = texts.currentNode;
          if (!data.trim() || !parentElement.checkVisibility()) continue;
          const range = document.createRange();
          range.selectNode(texts.currentNode);
          const text = range.getBoundingClientRect();
          if (parentElement.closest('.retro-terminal-window--active')) {
            visible += data.trim().length;
          }
          for (const part of parts) {
            const box = part.getBoundingClientRect();
            if (part.contains(texts.currentNode) && text.right > innerWidth) {
              found.add(`${part.className} past the edge`);
            }
            const overlaps =
              text.left < box.right &&
              text.right > box.left &&
              text.top < box.bottom &&
              text.bottom > box.top;
            // Not its own text, nor the text around it.
            if (
              overlaps &&
              !part.contains(texts.currentNode) &&
              !parentElement.contains(part)
            ) {
              found.add(part.className);
            }
          }
        }
        if (visible < 200) found.add('the active window has no text');
        return [...found];
      });
      if (covers.length > 0)
        covered.push(`${path} at ${width}px, scrolled ${scroll}px: ${covers}`);
    }
    await plainContext.close();
  }
  check(
    'without JavaScript, nothing on the desktop covers text',
    covered.length === 0,
    covered.join('; '),
  );
});

// --- The icons of the projects ---
const PROJECT_ICONS = '[data-open-project]';
const POST_WITHOUT_EDITORS = '/blog/graphql-enums-are-unsafe';

async function openDesk(context) {
  const desk = await context.newPage();
  return {
    desk,
    open: async (path, width, height) => {
      await desk.setViewportSize({ width, height });
      await desk.goto(`${BASE}${path}`);
      await desk.waitForFunction(() => window.__osReady === true);
    },
    address: async () =>
      `${await desk.evaluate(() => location.pathname)} ${await desk.title()}`,
    settle: () => desk.waitForTimeout(400),
  };
}

section('project icons', async ({ context }) => {
  const { desk, open, address, settle } = await openDesk(context);

  await open('/', 1280, 720);
  const home = await address();
  const wrong = [];
  for (const icon of await desk.locator(PROJECT_ICONS).all()) {
    const id = await icon.getAttribute('data-open-project');
    await icon.focus();
    await desk.keyboard.press('Enter');
    const front = desk.locator('.retro-terminal-window--active');
    const heading = await front.locator('h1').textContent();
    const links = await front.locator('a[href^="https://"]').count();
    const stays = (await address()) === home;
    await desk.keyboard.press('Escape');
    const isBack = await icon.evaluate((el) => el === document.activeElement);
    if (heading !== id || links === 0 || !stays || !isBack) {
      wrong.push(`${id}: ${JSON.stringify({ heading, links, stays, isBack })}`);
    }
  }
  check(
    'every project icon opens its window, and gets the focus back',
    wrong.length === 0 && (await desk.locator(PROJECT_ICONS).count()) > 0,
    wrong.join(', '),
  );

  // The choice applies to the windows that are open, to the next ones, and to
  // the next visit.
  const install = async (id) => {
    const front = `[data-retro-window-id="project:${id}"]`;
    if ((await desk.locator(front).count()) === 0) {
      await desk.click(`[data-open-project="${id}"]`);
    }
    return desk.locator(`${front} [data-package-command]`).textContent();
  };
  const commands = [await install('bundlewatch')];
  const copy = desk.locator('.retro-terminal-window--active .copy-code-button');
  await copy.click();
  await settle();
  const copied = await desk.evaluate(() => navigator.clipboard.readText());
  await desk.focus('[data-retro-window-id="project:bundlewatch"] :checked');
  await desk.keyboard.press('ArrowRight');
  commands.push(await install('bundlewatch'), await install('bilan'));
  await desk.locator('.retro-terminal-window--active :checked').focus();
  await desk.keyboard.press('Escape');
  const closes = await desk
    .locator('[data-retro-window-id="project:bilan"]')
    .count();
  await desk.reload();
  await desk.waitForFunction(() => window.__osReady === true);
  commands.push(await install('react-native-url-polyfill'));
  check(
    'the copy button of an install command copies only the command',
    copied === commands[0],
    copied,
  );
  check(
    'the package manager picker changes every install command, and is remembered',
    closes === 0 &&
      commands.join() ===
        [
          'npm install --save-dev bundlewatch',
          'pnpm add --save-dev bundlewatch',
          'pnpm dlx github-bilan owner/name --open',
          'pnpm add react-native-url-polyfill',
        ].join(),
    commands.join(', '),
  );

  await desk.click('[data-open-project="bb-plugins"]');
  const list = desk.locator('.retro-terminal-window--active fieldset');
  const wrongPlugins = [];
  for (const plugin of await list.locator('label').all()) {
    await plugin.click();
    const id = await plugin.locator('input').inputValue();
    const command = await list.locator('[data-package-command]').textContent();
    if (command !== `bb plugin install ${id}`) wrongPlugins.push(command);
  }
  check(
    'picking a bb plugin shows the command that installs it',
    wrongPlugins.length === 0 && (await list.locator('label').count()) > 1,
    wrongPlugins.join(', '),
  );
});

section('windows without a page', async ({ context }) => {
  const { desk, open, address, settle } = await openDesk(context);

  await open('/', 1440, 900);
  const row = desk.locator('[data-log-index]').nth(3);
  await row.focus();
  await desk.keyboard.press('Enter');
  await settle();
  await desk.keyboard.press('Escape');
  check(
    'closing a post gives the focus back to its row in the archive',
    await row.evaluate((el) => el === document.activeElement),
  );

  // Neither the projects nor the latest PRs have a page of their own.
  await open(POST_WITHOUT_EDITORS, 1440, 900);
  const postAddress = await address();
  const seen = [];
  const press = async (selector) => {
    // The post covers some links of the profile card.
    await desk.locator(selector).first().dispatchEvent('click');
    await settle();
    seen.push(await address());
  };
  await press(PROJECT_ICONS);
  await press(`${PROJECT_ICONS}:last-of-type`);
  await press('[data-open-prs]');
  await press(PROJECT_ICONS);
  for (let i = 0; i < 3; i++) {
    await desk.keyboard.press('Escape');
    await settle();
    seen.push(await address());
  }
  check(
    'windows without a page keep the address and title of the post behind them',
    seen.every((now) => now === postAddress),
    seen.find((now) => now !== postAddress),
  );
});

section('project icons beside windows', async ({ context }) => {
  const { desk, open, settle } = await openDesk(context);

  const covered = [];
  for (const [width, height] of [
    [640, 900],
    [820, 1180],
    [901, 700],
    [1024, 768],
    [1280, 720],
    [1440, 900],
  ]) {
    await open('/', width, height);
    await settle();
    const room = await desk.evaluate(
      () =>
        document
          .querySelector('[data-retro-window-id="term"]')
          .getBoundingClientRect().left -
        document
          .querySelector('.retro-terminal-projects')
          .getBoundingClientRect().right,
    );
    if (!(room > 0)) covered.push(`${width}px: ${room}`);
  }
  check(
    'the archive opens beside the project icons',
    covered.length === 0,
    covered.join(', '),
  );

  // The column of icons scrolls in a short browser window.
  await open('/', 1280, 720);
  await desk.click('[data-open-project="bilan"]');
  await desk.setViewportSize({ width: 1280, height: 400 });
  await settle();
  await desk.keyboard.press('Escape');
  const back = await desk.evaluate(() => {
    const icon = document.activeElement;
    const { bottom } = icon.getBoundingClientRect();
    const column = icon.parentElement.getBoundingClientRect();
    return [icon.dataset.openProject, bottom <= column.bottom + 1].join();
  });
  check(
    'an icon that gets the focus back is scrolled into view',
    back === 'bilan,true',
    back,
  );

  // Whether or not the page still comes with a badge.
  await desk.clock.setFixedTime(new Date('2100-01-01'));
  await open('/', 1280, 720);
  check(
    'the badge of a new project goes away on its date, without a new build',
    (await desk.locator('[data-new-until]').count()) === 0,
  );
});

section('links behind windows', async ({ context }) => {
  const { desk, open, settle } = await openDesk(context);

  // A post covers part of the desktop on tablets, and all of it on phones.
  const hidden = [];
  for (const [width, height] of [
    [820, 1180],
    [390, 844],
  ]) {
    await open(POST_WITHOUT_EDITORS, width, height);
    await settle();
    let stops = 0;
    // From the end of the page backwards, over the whole desktop.
    await desk.locator('.retro-terminal-footer').evaluate((footer) => {
      const last = document.createElement('button');
      footer.after(last);
      last.focus();
    });
    for (; stops < 40; stops++) {
      await desk.keyboard.press('Shift+Tab');
      const link = await desk.evaluate(() => {
        const el = document.activeElement;
        if (
          !el.matches(
            '.retro-terminal-desktop > :not(.retro-terminal-window) a',
          )
        ) {
          return el === document.body ? 'end' : '';
        }
        const isVisible = [...el.getClientRects()].some(
          ({ left, top, width: w, height: h }) =>
            [0.05, 0.5, 0.95].some((at) =>
              el.contains(
                document.elementFromPoint(left + w * at, top + h * at),
              ),
            ),
        );
        return isVisible ? '' : `${el.textContent.trim()} is hidden`;
      });
      if (link === 'end') break;
      if (link) hidden.push(`${width}px: ${link}`);
    }
    if (stops === 0) hidden.push(`${width}px: nothing to focus`);
  }
  check(
    'the Tab key skips the links that a window hides',
    hidden.length === 0,
    hidden.join(', '),
  );

  // Windows of the same kind open in the same place, on top of each other.
  await open('/', 1440, 900);
  const inert = () =>
    desk.$$eval('.retro-terminal-window[inert]', (wins) =>
      wins.map((win) => win.dataset.retroWindowId).join(),
    );
  await desk.click('[data-open-project="bundlewatch"]');
  await desk.click('[data-open-project="bilan"]');
  const stacked = await inert();
  // `hover` waits for the end of the opening motion, so that the press lands on
  // the title bar.
  const titlebar = desk.locator(
    '[data-retro-window-id="project:bilan"] .retro-terminal-titlebar',
  );
  await titlebar.hover({ position: { x: 200, y: 10 } });
  const handle = await titlebar.boundingBox();
  await desk.mouse.down();
  await desk.mouse.move(handle.x + 240, handle.y + 50, { steps: 4 });
  await desk.mouse.up();
  const apart = await inert();
  check(
    'a window that is hidden behind another one is out of reach, until it shows',
    stacked === 'project:bundlewatch' && apart === '',
    JSON.stringify({ stacked, apart }),
  );
});

section('project icons on phones', async ({ browser }) => {
  // On phones, the windows cover the desktop, and the icons with it.
  const phoneProblems = [];
  for (const [width, height] of [
    [390, 844],
    [360, 640],
    [375, 553],
    [844, 390],
    [667, 320],
  ]) {
    const phoneContext = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
    });
    const phone = await phoneContext.newPage();
    const report = (problem) =>
      phoneProblems.push(`${width}x${height}: ${problem}`);
    await phone.goto(BASE);
    await phone.waitForFunction(() => window.__osReady === true);
    if (await phone.locator(PROJECT_ICONS).first().isVisible()) {
      report('icons beside an open window');
    }
    await phone.tap('.retro-terminal-window--active .retro-terminal-close');
    await phone.locator(PROJECT_ICONS).first().waitFor();
    const overlaps = await phone.locator(PROJECT_ICONS).evaluateAll((all) => {
      const others = document.querySelectorAll(
        '.retro-terminal-launcher-glyph, .retro-terminal-launcher-label, .retro-terminal-footer, .retro-terminal-profile, .retro-terminal-profile-toggle, .retro-terminal-exit',
      );
      return all.flatMap((icon) => {
        const box = icon.getBoundingClientRect();
        const found = [...others]
          .filter((other) => {
            const rect = other.getBoundingClientRect();
            return (
              rect.width > 0 &&
              rect.left < box.right &&
              rect.right > box.left &&
              rect.top < box.bottom &&
              rect.bottom > box.top
            );
          })
          .map((other) => `overlaps ${other.className}`);
        if (box.width < 44 || box.height < 44) found.push('is small');
        if (box.left < 0 || box.right > innerWidth) found.push('is cut off');
        return found.map((problem) => `${icon.dataset.openProject} ${problem}`);
      });
    });
    overlaps.forEach(report);
    await phone.tap('[data-open-project="bilan"]');
    await phone.tap(
      '[data-retro-window-id="project:bilan"] .retro-terminal-close',
    );
    const focused = await phone.evaluate(
      () => document.activeElement.dataset.openProject,
    );
    if (focused !== 'bilan') report(`the focus went to ${focused}`);
    await phoneContext.close();
  }
  check(
    'on phones, the project icons are on the desktop, behind the windows',
    phoneProblems.length === 0,
    phoneProblems.join(', '),
  );
});

section('project icons without JavaScript', async ({ browser }) => {
  const missing = [];
  for (const width of [320, 390, 1280]) {
    const plainContext = await browser.newContext({
      viewport: { width, height: 844 },
      javaScriptEnabled: false,
    });
    const plain = await plainContext.newPage();
    await plain.goto(BASE);
    for (const icon of await plain.locator(PROJECT_ICONS).all()) {
      const box = await icon.boundingBox();
      const href = await icon.getAttribute('href');
      if (!box || box.x + box.width > width || !href.startsWith('https://')) {
        missing.push(`${width}px: ${href}`);
      }
    }
    await plainContext.close();
  }
  check(
    'without JavaScript, the project icons are links on every screen',
    missing.length === 0,
    missing.join(', '),
  );
});

// --- Maximized is a choice: an empty desktop must not turn it on ---
section('maximized', async ({ context }) => {
  const tab = await context.newPage();
  await tab.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await tab.waitForFunction(() => window.__osReady === true);
  const state = () =>
    tab.evaluate(() => ({
      visible: [
        ...document.querySelectorAll(
          '.retro-terminal-window:not(.retro-terminal-window--minimized)',
        ),
      ]
        .map(
          (win) =>
            win.dataset.retroWindowId +
            (win.classList.contains('retro-terminal-window--maximized')
              ? ' maximized'
              : ''),
        )
        .join(),
      stored: JSON.parse(
        localStorage.getItem('retro-terminal-state:v1') ?? '{}',
      ).maximized,
    }));
  // Minimizes the archive, which empties the desktop.
  await tab.keyboard.press('Escape');
  const minimized = await state();
  await tab.click('[data-open-legal="disclaimer"]');
  await tab.waitForTimeout(600);
  const opened = await state();
  // Closes the last window, which empties it again.
  await tab.keyboard.press('Escape');
  const closed = await state();
  check(
    'a window opened after the last one is gone is not maximized',
    minimized.visible === '' &&
      opened.visible === 'legal:disclaimer' &&
      closed.visible === '' &&
      ![minimized, opened, closed].some(({ stored }) => stored),
    JSON.stringify({ minimized, opened, closed }),
  );
  await tab.close();
});

// --- The page's H1 is the title of the window in front ---
// Runs in the page. Not getByRole(): it ignores aria-level on an h1 or h2.
const h1s = () =>
  [...document.querySelectorAll('h1, h2')]
    .filter(
      (heading) =>
        (heading.ariaLevel ?? heading.localName.slice(1)) === '1' &&
        heading.checkVisibility() &&
        !heading.closest('[inert]'),
    )
    .map((heading) => heading.textContent.trim())
    .join(', ');
section('H1', async ({ browser }) => {
  const h1Context = await browser.newContext();
  await h1Context.addInitScript(() => {
    localStorage.setItem('retro-terminal-agent-intro-seen:v1', '1');
  });
  const h1Page = await h1Context.newPage();
  const wrong = [];
  const expectH1 = async (state, title) => {
    await h1Page
      .waitForFunction(`(${h1s})() === ${JSON.stringify(title)}`, null, {
        timeout: 5000,
      })
      .catch(async () => {
        wrong.push(`${state}: ${(await h1Page.evaluate(h1s)) || 'none'}`);
      });
  };
  const load = async (path) => {
    await h1Page.goto(`${BASE}${path}`);
    await h1Page.waitForFunction(() => window.__osReady === true);
  };
  const archive = "Nicolas Charpentier's blog posts";
  const post = 'GraphQL Enums Are Unsafe';
  const postPath = '/blog/graphql-enums-are-unsafe';

  const openPost = () =>
    h1Page.locator(`[href="${postPath}"]`).first().dispatchEvent('dblclick');

  await load('/');
  await expectH1('homepage', archive);
  let fail;
  const held = new Promise((resolve) => {
    fail = resolve;
  });
  await h1Page.route(
    `**${postPath}/content`,
    async (route) => {
      await held;
      await route.fulfill({ status: 503 });
    },
    { times: 1 },
  );
  await openPost();
  const windowTitle = await h1Page.textContent(
    '.retro-terminal-window--active .retro-terminal-title-text',
  );
  await expectH1('post loading', windowTitle);
  fail();
  await h1Page.waitForSelector('text=error: could not load');
  await expectH1('post that failed to load', windowTitle);
  await openPost();
  await expectH1('post opened from the archive', post);
  await h1Page.goBack();
  await expectH1('Back to the homepage', archive);
  await h1Page.keyboard.press('Alt+Enter');
  await h1Page.waitForSelector(
    '[data-retro-window-id="term"].retro-terminal-window--maximized',
  );
  await expectH1('archive maximized', archive);
  await load(postPath);
  await expectH1('post', post);
  await h1Page.click('.retro-terminal-window--active .retro-terminal-close');
  await expectH1('post closed', archive);
  await load('/contact');
  await expectH1('contact page', 'CONTACT');
  await h1Page.setViewportSize({ width: 390, height: 667 });
  await load('/');
  await expectH1('homepage on a short phone', archive);
  check(
    'the H1 is the title of the window in front',
    wrong.length === 0,
    wrong.join(' / '),
  );
  await h1Context.close();
});

// --- Analytics: the page's own scripts don't wait for them ---
section('analytics', async ({ context }) => {
  // The request stays open, as with a server that takes too long to answer. The
  // tag is only in a production build, so a page that never asks fails as well.
  const analyticsPage = await context.newPage();
  let analyticsRequests = 0;
  await analyticsPage.route('https://insightflare.charpeni.com/**', () => {
    analyticsRequests += 1;
  });
  await analyticsPage.goto(`${BASE}/`, { waitUntil: 'commit' });
  const startedWithoutAnalytics = await analyticsPage
    .waitForFunction(() => window.__osReady === true, null, { timeout: 10_000 })
    .then(
      () => true,
      () => false,
    );
  check(
    'the desktop starts while the analytics script is still loading',
    startedWithoutAnalytics && analyticsRequests === 1,
    `started: ${startedWithoutAnalytics}, requests: ${analyticsRequests}`,
  );
  await analyticsPage.close();
});

// --- Enter acts on what has focus, not always on the selected post ---
section('Enter', async ({ context }) => {
  const tab = await context.newPage();
  const openHome = async () => {
    await tab.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await tab.waitForFunction(() => window.__osReady === true);
  };
  const pathAfterEnter = async () => {
    await tab.keyboard.press('Enter');
    await tab.waitForTimeout(600);
    return tab.evaluate(() => location.pathname);
  };

  await openHome();
  await tab.locator('[data-open-legal="disclaimer"]').focus();
  check(
    'Enter on a desktop link follows that link',
    (await pathAfterEnter()) === '/disclaimer',
  );

  await openHome();
  await tab.locator('[data-log-index="0"]').focus();
  await tab.keyboard.press('Tab');
  await tab.keyboard.press('Tab');
  const row = await tab.evaluate(() => {
    const el = document.activeElement;
    return {
      path: el?.getAttribute('href'),
      index: el?.dataset.logIndex,
      selected: el?.getAttribute('aria-current') === 'true',
    };
  });
  check(
    'Tab moves the selection along with the focus',
    row.index === '2' && row.selected,
    JSON.stringify(row),
  );
  const [newTab] = await Promise.all([
    context.waitForEvent('page', { timeout: 5000 }).catch(() => null),
    tab.keyboard.press('ControlOrMeta+Enter'),
  ]);
  check(
    'Ctrl/Cmd+Enter on a row opens the post in a new tab only',
    newTab !== null &&
      new URL(newTab.url()).pathname === row.path &&
      (await tab.evaluate(() => location.pathname)) === '/' &&
      (await tab.locator('[data-retro-window-id^="show:"]').count()) === 0,
  );
  await newTab?.close();
  await tab.bringToFront();
  check(
    'Enter on a row reached with Tab opens that row',
    (await pathAfterEnter()) === row.path,
  );
  await tab.close();
});

// --- Deep link: server-rendered show window ---
section('deep link', async ({ context }) => {
  const page2 = await context.newPage();
  page2.setDefaultTimeout(90_000);
  await page2.goto(
    `${BASE}/blog/be-careful-with-javascript-default-parameters`,
    {
      waitUntil: 'networkidle',
    },
  );
  await page2.waitForFunction(() => window.__osReady === true);
  check(
    'deep link: show window server-rendered, active, with twoslash content',
    await page2.evaluate(() => {
      const win = document.querySelector(
        '[data-retro-window-id="show:be-careful-with-javascript-default-parameters"]',
      );
      return (
        win !== null &&
        win.classList.contains('retro-terminal-window--active') &&
        win.querySelector('.shiki') !== null
      );
    }),
  );
  check(
    'copy buttons injected into article code blocks',
    (await page2.locator('.code-block .copy-code-button').count()) > 0,
  );
  // A deep link starts with focus on <body>: the first scroll key has to reach
  // the post, and the first Tab has to enter its window (not the links behind).
  check(
    'deep link: the post scrolls from the keyboard with nothing focused',
    await (async () => {
      await page2.keyboard.press('PageDown');
      await page2.waitForTimeout(400);
      return page2.evaluate(
        () =>
          document.querySelector(
            '[data-retro-window-id^="show:"] .retro-terminal-show-scroll',
          ).scrollTop > 0,
      );
    })(),
  );
  await page2.reload({ waitUntil: 'networkidle' });
  await page2.waitForFunction(() => window.__osReady === true);
  await page2.keyboard.press('Tab');
  check(
    'deep link: the first Tab enters the post window',
    await page2.evaluate(
      () =>
        document.activeElement?.closest('[data-retro-window-id]')?.dataset
          .retroWindowId ===
        'show:be-careful-with-javascript-default-parameters',
    ),
  );
  // The manager keeps the tab title in sync with the focused window. On load
  // that must not change the title the server sent, whatever the page.
  const servedTitles = {};
  for (const path of [
    '/',
    '/tags/react',
    '/contributions',
    '/contact',
    '/disclaimer',
    '/privacy-policy',
    '/blog/graphql-enums-are-unsafe',
  ]) {
    const served = await page2.evaluate(async (url) => {
      const html = await (await fetch(url)).text();
      return new DOMParser().parseFromString(html, 'text/html').title;
    }, `${BASE}${path}`);
    await page2.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
    await page2.waitForFunction(() => window.__osReady === true);
    const title = await page2.title();
    check(`${path} keeps its own tab title`, title === served, title);
    servedTitles[path] = served;
  }
  // The latest-PRs window opens without changing the URL, so the title stays.
  // Closing it focuses the window behind it, whose URL and title come back.
  for (const path of ['/contributions', '/tags/react']) {
    await page2.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
    await page2.waitForFunction(() => window.__osReady === true);
    const seen = async () => [
      await page2.evaluate(() => location.pathname),
      await page2.title(),
    ];
    await page2.evaluate(() =>
      document.querySelector('[data-open-prs]').click(),
    );
    await page2.waitForSelector(
      '.retro-terminal-window--active[data-retro-window-id="latest-prs"]',
    );
    const opened = await seen();
    await page2.keyboard.press('Escape');
    const closed = await seen();
    check(
      `opening and closing latest PRs on ${path} keeps the title on the URL`,
      JSON.stringify([opened, closed]) ===
        JSON.stringify([
          [path, servedTitles[path]],
          [path, servedTitles[path]],
        ]),
      JSON.stringify([opened, closed]),
    );
  }

  await page2.close();
});

// Tag pages and the 404 are windows like the homepage's archive: closing a
// post opened from one, or going Back, returns to that page's own URL. One 404
// looks like a post, another like a different origin.
for (const path of [
  '/',
  '/tags/react?ref=feed#top',
  '/nope?ref=feed',
  '/blog/nope',
  '//nope/nope',
]) {
  section(`back to ${path}`, async ({ context }) => {
    const page2 = await context.newPage();
    page2.setDefaultTimeout(90_000);
    const opener = path.includes('nope') ? 'not-found' : 'term';
    const seen = async () => {
      await page2.waitForTimeout(400);
      return page2.evaluate(() => [
        location.pathname + location.search + location.hash,
        document.title,
        document.querySelector('.retro-terminal-window--active')?.dataset
          .retroWindowId,
      ]);
    };
    const openPost = async () => {
      // Off the window under test, so that opening the post is the only change.
      await page2.evaluate(() => {
        const link = document.createElement('a');
        link.href = '/blog/graphql-enums-are-unsafe';
        document.querySelector('.retro-terminal-window--active').append(link);
        link.click();
        link.remove();
      });
      await page2.waitForSelector(
        '.retro-terminal-window--active [data-window-content]',
      );
    };
    await page2.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
    await page2.waitForFunction(() => window.__osReady === true);
    await page2.evaluate(() => (window.__sameDocument = true));
    const landed = await seen();
    await openPost();
    await page2.keyboard.press('Escape');
    const closed = await seen();
    await openPost();
    await page2.goBack();
    const back = await seen();
    check(
      `${path} gets its URL and title back when a post opened from it closes`,
      landed[0] === path &&
        landed[2] === opener &&
        JSON.stringify(landed) === JSON.stringify(closed) &&
        JSON.stringify(landed) === JSON.stringify(back) &&
        (await page2.evaluate(() => window.__sameDocument === true)),
      JSON.stringify({ landed, closed, back }),
    );
  });
}

// Closing the 404 window leaves the homepage. Back is the missing page again.
section('back to a missing address', async ({ context }) => {
  const page2 = await context.newPage();
  page2.setDefaultTimeout(90_000);
  await page2.goto(`${BASE}/blog/nope`, { waitUntil: 'networkidle' });
  await page2.waitForFunction(() => window.__osReady === true);
  await page2.evaluate(() =>
    document.querySelector('[data-open-legal="disclaimer"]').click(),
  );
  await page2.waitForSelector('[data-retro-window-id="legal:disclaimer"]');
  await page2.keyboard.press('Escape');
  await page2.keyboard.press('Escape');
  const afterNotFound = await page2.evaluate(() => location.pathname);
  await page2.goBack({ waitUntil: 'commit' });
  const backToNotFound = await page2
    .waitForFunction(
      () =>
        window.__osReady === true &&
        document.querySelector(
          '.retro-terminal-window--active[data-retro-window-id="not-found"]',
        ) &&
        location.pathname,
      null,
      { timeout: 5_000 },
    )
    .then(
      (path) => path.jsonValue(),
      () => 'no 404 window',
    );
  check(
    'Back to a missing address shows the 404 again after its window was closed',
    afterNotFound === '/' && backToNotFound === '/blog/nope',
    JSON.stringify({ afterNotFound, backToNotFound }),
  );
  await page2.close();
});

section('legal pages in the history', async ({ context }) => {
  const { desk, open } = await openDesk(context);
  /** Waits until the window at this address is in front, and shows its content.
   * Or until the page reloads, which is what this looks for. */
  const front = (path, id, content, title) =>
    desk.waitForFunction(
      ([pathname, windowId, selector, heading]) => {
        if (!window.isFirstDocument) return true;
        const win = document.querySelector('.retro-terminal-window--active');
        const shown = win?.querySelector(selector);
        return (
          location.pathname === pathname &&
          win?.dataset.retroWindowId === windowId &&
          win.querySelector('h1, h2')?.textContent.trim().startsWith(heading) &&
          shown?.checkVisibility() &&
          shown.innerText.trim() !== ''
        );
      },
      [path, id, content, title],
      { timeout: 10_000 },
    );
  const wrong = [];
  for (const [page, title] of [
    ['disclaimer', 'DISCLAIMER'],
    ['privacy-policy', 'PRIVACY POLICY'],
    ['contact', 'CONTACT'],
  ]) {
    const id = `legal:${page}`;
    const win = desk.locator(`[data-retro-window-id="${id}"]`);
    const archive = () => front('/', 'term', '[data-log-index]', '');
    const legal = async () => {
      await front(`/${page}`, id, '.retro-terminal-legal-content', title);
      const stays = await desk.evaluate(() => window.isFirstDocument);
      if (!stays) throw new Error('the page reloaded');
    };
    let step = 'open';
    try {
      await open('/', 1440, 900);
      await desk.evaluate(() => (window.isFirstDocument = true));
      await desk.click(`.retro-terminal-footer a[href="/${page}"]`);
      await legal();
      step = 'Forward with its window still open';
      await desk.goBack();
      await archive();
      if ((await win.count()) !== 1) throw new Error('Back closed its window');
      await desk.goForward();
      await legal();
      step = 'Forward after its window was closed';
      await desk.goBack();
      await archive();
      await win.locator('.retro-terminal-close').click();
      await win.waitFor({ state: 'detached', timeout: 10_000 });
      await desk.goForward();
      await legal();
    } catch (error) {
      wrong.push(`${page}, ${step}: ${error.message.split('\n')[0]}`);
    }
  }
  check(
    'Forward to a legal page brings its window back without a reload',
    wrong.length === 0,
    wrong.join('; '),
  );
});

// --- Tag pages list their own posts in the terminal, like in reader mode ---
section('tag pages', async ({ browser }) => {
  const tagContext = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  const tagPage = await tagContext.newPage();
  const wrong = [];
  const expect = (state, condition) => condition || wrong.push(state);
  const load = async (path) => {
    await tagPage.goto(`${BASE}${path}`);
    await tagPage.waitForFunction(() => window.__osReady === true);
  };
  const rows = () =>
    tagPage.$$eval('[data-log-index]', (links) =>
      links.map(({ href }) => href),
    );
  const selected = () =>
    tagPage.getAttribute('.retro-terminal-row--selected', 'data-log-index');

  // The first visit, with the intro, which writes the command again.
  await load('/tags/react');
  await tagPage.keyboard.press('Shift+Tab');
  const command = await tagPage.textContent('.retro-terminal-prompt-cmd');
  expect(`command: ${command.trim()}`, command.includes("--grep='#react'"));

  const inReader = await browser.newContext();
  await inReader.addCookies([READER_COOKIE]);
  const readerTag = await inReader.newPage();
  await readerTag.goto(`${BASE}/tags/react`);
  const posts = await readerTag.$$eval('.posts a', (links) =>
    links.map(({ href }) => href),
  );
  await inReader.close();
  expect(
    `${(await rows()).length} rows for ${posts.length} posts`,
    // Reader mode has the parts of a series from the same day in reading order.
    posts.length > 1 &&
      (await rows()).toSorted().join() === posts.toSorted().join(),
  );

  // Rows are counted per page, so the archive keeps the one selected there,
  // also when that happens in another tab while a tag page is open.
  await load('/tags/react');
  const homepage = await tagContext.newPage();
  await homepage.goto(`${BASE}/`);
  await homepage.waitForFunction(() => window.__osReady === true);
  for (let row = 0; row < posts.length + 3; row += 1) {
    await homepage.keyboard.press('ArrowDown');
  }
  const selectedBefore = String(posts.length + 3);
  await homepage.close();
  await tagPage.keyboard.press('ArrowDown');
  await tagPage.keyboard.press('Alt+Enter');
  await load('/tags/react');
  expect('starts at the first post', (await selected()) === '0');
  for (const _ of posts) await tagPage.keyboard.press('ArrowDown');
  expect(
    'the arrow keys stop at the last post',
    (await selected()) === String(posts.length - 1),
  );

  // The last two leave out the lines above the list.
  for (const [width, height] of [
    [1400, 900],
    [1000, 600],
    [390, 667],
  ]) {
    await tagPage.setViewportSize({ width, height });
    await load('/tags/react');
    const line = tagPage.locator('[data-window-host] :has(> a[href="/"])');
    expect(
      `${width}x${height}: no visible tag and link to all posts`,
      (await line.isVisible().catch(() => false)) &&
        (await line.innerText()).includes('react'),
    );
  }
  if (wrong.length === 0) {
    await tagPage.click('[data-window-host] a[href="/"]');
    await tagPage.waitForURL(`${BASE}/`);
    await tagPage.waitForFunction(() => window.__osReady === true);
    expect('all posts are back', (await rows()).length === POST_COUNT);
    expect('the selected row is back', (await selected()) === selectedBefore);
  }
  check(
    'a tag page lists its own posts in the terminal, and links to all of them',
    wrong.length === 0,
    wrong.join(' / '),
  );
  await tagContext.close();
});

// A link to a heading of another post opens that post at the heading, in a
// window next to the current one.
section('heading links', async ({ context }) => {
  const from = '/blog/stop-using-yarn-classic';
  const post =
    '/blog/protecting-against-compromised-packages-with-minimum-release-age';
  const tab = await context.newPage();
  const openSource = async () => {
    await tab.goto(`${BASE}${from}`, { waitUntil: 'networkidle' });
    await tab.waitForFunction(() => window.__osReady === true);
  };
  const clickLink = (id) =>
    tab.click(`.retro-terminal-window--active a[href="${post}#${id}"]`);
  /** Hold a post's content back until the returned function is called. */
  const holdContent = async () => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await tab.route(
      `**${post}/content`,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    return release;
  };
  const contentLoaded = (id) =>
    tab
      .locator(`[data-window-content] #${id}`)
      .waitFor({ state: 'attached', timeout: 10_000 })
      .catch(() => {});
  const isAtHeading = async (id) => {
    // The reveal is synchronous once the content is in; leave room for a frame.
    await tab.waitForTimeout(300);
    return tab.evaluate((heading) => {
      const win = document.querySelector('.retro-terminal-window--active');
      const target = win.querySelector(heading);
      const scroller = win.querySelector('.retro-terminal-show-scroll');
      return (
        target !== null &&
        scroller.scrollTop > 0 &&
        Math.abs(
          target.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top,
        ) < 40
      );
    }, `[data-window-content] #${id}`);
  };
  const currentUrl = () =>
    tab.evaluate(() => location.pathname + location.hash);
  const sourceWindow = tab.locator(
    `[data-retro-window-id="show:${from.slice('/blog/'.length)}"]`,
  );

  await openSource();
  await clickLink('yarn-berry');
  await contentLoaded('yarn-berry');
  check(
    'a post link with a #heading opens the post scrolled to that heading',
    (await isAtHeading('yarn-berry')) &&
      (await currentUrl()) === `${post}#yarn-berry` &&
      (await sourceWindow.count()) === 1,
  );

  await openSource();
  let release = await holdContent();
  await clickLink('yarn-berry');
  await tab.keyboard.press('Escape');
  await clickLink('pnpm');
  release();
  await contentLoaded('pnpm');
  check(
    'a post closed while loading opens again, at the heading asked for last',
    (await isAtHeading('pnpm')) && (await currentUrl()) === `${post}#pnpm`,
  );

  // Behind another window on the desktop, it scrolls without waiting for focus.
  await openSource();
  release = await holdContent();
  await clickLink('yarn-berry');
  await tab.goBack();
  release();
  await contentLoaded('yarn-berry');
  const scrollBehind = await tab
    .locator(
      `[data-retro-window-id="show:${post.slice('/blog/'.length)}"] .retro-terminal-show-scroll`,
    )
    .evaluate((el) => el.scrollTop, null, { timeout: 5_000 })
    .catch(() => 0);
  await tab.keyboard.press('Escape');
  check(
    'a post that loads behind another window is already at its #heading',
    scrollBehind > 0 && (await isAtHeading('yarn-berry')),
  );

  // On phones only the focused window is displayed, so a post that finishes
  // loading behind another one can't be scrolled until it comes to the front.
  await tab.setViewportSize({ width: 390, height: 844 });
  for (const [how, bringToFront] of [
    ['Forward', () => tab.goForward()],
    ['closing the other post', () => tab.keyboard.press('Escape')],
  ]) {
    await openSource();
    release = await holdContent();
    await clickLink('yarn-berry');
    await tab.goBack();
    release();
    await contentLoaded('yarn-berry');
    await bringToFront();
    check(
      `a post that loaded in the background is at its #heading after ${how}`,
      (await isAtHeading('yarn-berry')) &&
        (await currentUrl()) === `${post}#yarn-berry`,
    );
  }

  // A post with Sandpack editors is no exception. No post links to a heading of
  // one yet, so point an existing link at it.
  const sandpackPost = '/blog/dont-blindly-use-usetransition-everywhere';
  await openSource();
  await tab.evaluate(
    ([href, to]) =>
      document
        .querySelector(`.prose a[href="${href}"]`)
        .setAttribute('href', to),
    [`${post}#yarn-berry`, `${sandpackPost}#better-solutions`],
  );
  await tab.click(`.prose a[href^="${sandpackPost}"]`);
  await contentLoaded('better-solutions');
  check(
    'a Sandpack post opens next to the current window, at its #heading too',
    (await isAtHeading('better-solutions')) &&
      (await currentUrl()) === `${sandpackPost}#better-solutions` &&
      (await sourceWindow.count()) === 1,
  );
  await tab.close();
});

/**
 * Scroll to each editor of a post and wait there until it is ready. They only
 * watch for the viewport once React runs, so scrolling past them could be too
 * early. Returns how many got ready.
 */
const mountEditors = async (tab) => {
  let ready = 0;
  const embeds = tab.locator('.sandpackContainer:has(> astro-island)');
  for (const embed of await embeds.all()) {
    await embed.evaluate((el) => el.scrollIntoView());
    ready += await embed
      .locator('.cm-editor')
      .first()
      .waitFor({ timeout: 15_000 })
      .then(
        () => 1,
        () => 0,
      );
  }
  return ready;
};

// --- Sandpack: mounts on deep-link AND in a terminal-opened window ---
section('Sandpack', async ({ context }) => {
  const sp = await context.newPage();
  sp.setDefaultTimeout(90_000);
  await sp.goto(`${BASE}/blog/dont-blindly-use-usetransition-everywhere`, {
    waitUntil: 'networkidle',
  });

  // The editors are lazy by design: SandpackReact gates the ~270KB CodeMirror
  // import on an IntersectionObserver so it stays out of the critical path.
  // All four sit below the fold, so none should have mounted on arrival.
  check(
    'deep link: Sandpack defers the below-fold editors',
    (await sp.locator('.sp-wrapper').count()) === 0,
  );
  check(
    'deep link: every Sandpack editor mounts once scrolled to (React root)',
    (await mountEditors(sp)) === 4,
  );
  // Sandpack adds its styles when it starts, after the ones of the site.
  const editorLayouts = {};
  for (const width of [700, 1400]) {
    await sp.setViewportSize({ width, height: 900 });
    editorLayouts[width] = await sp.evaluate(() => {
      const [editor, preview] = ['.sp-editor', '.sp-preview'].map((selector) =>
        document.querySelector(selector).getBoundingClientRect(),
      );
      return editor.top === preview.top && editor.right <= preview.left + 1;
    });
  }
  check(
    'a Sandpack editor and its preview are side by side from 700 px',
    Object.values(editorLayouts).every(Boolean),
    JSON.stringify(editorLayouts),
  );
  await sp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await sp.waitForFunction(() => window.__osReady === true);
  const spDevTools = await context.newCDPSession(sp);
  // Opening it must not load the page again, which would close every other window
  // and flicker. A second time, the scripts that start the editors already ran.
  for (const time of ['first', 'second']) {
    await sp.evaluate(() => {
      window.__samePage = true;
      document
        .querySelector(
          '[data-log-slug="dont-blindly-use-usetransition-everywhere"]',
        )
        .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    await sp
      .locator('[data-retro-window-id^="show:"] astro-island')
      .first()
      .waitFor({ state: 'attached' });
    // Same lazy contract inside a terminal-opened window, where the scroll
    // container is the window body rather than the document.
    const ready = await mountEditors(sp);
    const samePage = await sp.evaluate(() => window.__samePage === true);
    check(
      `terminal-opened window: Sandpack editors mount without a page load, the ${time} time`,
      ready === 4 && samePage,
      JSON.stringify({ ready, samePage }),
    );
    const editorsLeft = await sp.evaluate(() => {
      const win = document.querySelector('[data-retro-window-id^="show:"]');
      window.__closed = new WeakRef(win);
      win.querySelector('.retro-terminal-close').click();
      return win.querySelectorAll('.cm-editor').length;
    });
    // Without the event that close() sends, the islands keep the window in memory.
    let inMemory = true;
    for (let i = 0; i < 20 && inMemory; i++) {
      await sp.waitForTimeout(250);
      await spDevTools.send('HeapProfiler.collectGarbage');
      inMemory = await sp.evaluate(() => window.__closed.deref() !== undefined);
    }
    check(
      `closing that window unmounts its editors and frees it, the ${time} time`,
      ready === 4 && editorsLeft === 0 && !inMemory,
      JSON.stringify({ editorsLeft, inMemory }),
    );
  }
  await sp.close();
});

// --- Comments: every open post has its own ---
section('comments', async ({ browser }) => {
  const commentsContext = await browser.newContext({
    viewport: { width: 1600, height: 960 },
  });
  await commentsContext.addInitScript(() => {
    localStorage.setItem('retro-terminal-agent-intro-seen:v1', '1');
  });
  // Stands in for Giscus, with what matters when several posts are open: its
  // client uses the first .giscus on the page, and takes the height of any
  // comments for its own.
  await commentsContext.route('https://giscus.app/**', (route) => {
    const url = new URL(route.request().url());
    const isClient = url.pathname === '/client.js';
    return route.fulfill({
      contentType: isClient ? 'text/javascript' : 'text/html',
      headers: { 'access-control-allow-origin': '*' },
      body: isClient
        ? `{
          const script = document.currentScript;
          const frame = document.createElement('iframe');
          frame.className = 'giscus-frame';
          const { term } = script.dataset;
          frame.src = 'https://giscus.app/widget?' + new URLSearchParams({ term });
          let box = document.querySelector('.giscus');
          if (box) box.replaceChildren(frame);
          else {
            box = document.createElement('div');
            box.className = 'giscus';
            box.append(frame);
            script.after(box);
          }
          addEventListener('message', ({ data }) => {
            const height = data.giscus?.resizeHeight;
            if (height) frame.style.height = height + 'px';
          });
        }`
        : `<script>
          const { length } = new URLSearchParams(location.search).get('term');
          parent.postMessage({ giscus: { resizeHeight: 300 + length } }, '*');
        </script>`,
    });
  });
  const tab = await commentsContext.newPage();
  await tab.goto(`${BASE}/blog/stop-using-yarn-classic`, {
    waitUntil: 'networkidle',
  });
  await tab.waitForFunction(() => window.__osReady === true);
  /** The posts whose window doesn't show their comments at their height. */
  const wrongComments = () =>
    tab.evaluate(() =>
      [...document.querySelectorAll('.giscus-host')].flatMap((host) => {
        const { giscusTerm } = host.dataset;
        const frames = [...host.querySelectorAll('iframe')].map((frame) => [
          new URL(frame.src).searchParams.get('term'),
          frame.style.height,
        ]);
        const expected = [[giscusTerm, `${300 + giscusTerm.length}px`]];
        return JSON.stringify(frames) === JSON.stringify(expected)
          ? []
          : [{ giscusTerm, frames }];
      }),
    );
  for (const [i, slug] of [
    'graphql-enums-are-unsafe',
    'dont-blindly-use-usetransition-everywhere',
  ].entries()) {
    await tab.evaluate(
      (name) =>
        document
          .querySelector(`[data-log-slug="${name}"]`)
          .dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
      slug,
    );
    let open;
    let wrong;
    const deadline = Date.now() + 15_000;
    do {
      await tab.waitForTimeout(200);
      open = await tab.locator('.giscus-host').count();
      wrong = await wrongComments();
    } while ((open < i + 2 || wrong.length > 0) && Date.now() < deadline);
    check(
      `${slug} opens with its own comments, and the open posts keep theirs`,
      open === i + 2 && wrong.length === 0,
      JSON.stringify({ open, wrong }),
    );
  }
  await commentsContext.close();
});

// --- Reader mode: its own small pages, which the worker serves ---
section('reader mode', async ({ browser }) => {
  const readerContext = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  await readerContext.addCookies([READER_COOKIE]);
  await readerContext.grantPermissions(['clipboard-read', 'clipboard-write']);
  const reader = await readerContext.newPage();
  const requests = [];
  reader.on('request', (request) => requests.push(request));
  await reader.goto(`${BASE}/`, { waitUntil: 'load' });
  const home = await reader.evaluate(() => ({
    title: document.querySelector('h1')?.textContent,
    posts: document.querySelectorAll('.posts a').length,
    // The introduction comes before the posts.
    isIntroFirst:
      document
        .querySelector('main p')
        ?.compareDocumentPosition(document.querySelector('.posts')) ===
      Node.DOCUMENT_POSITION_FOLLOWING,
  }));
  check(
    `reader homepage: the introduction, then all ${POST_COUNT} posts`,
    home.title === 'Nicolas Charpentier' &&
      home.isIntroFirst &&
      home.posts === POST_COUNT,
    JSON.stringify(home),
  );
  await reader.click('.posts a[href="/blog/graphql-enums-are-unsafe"]');
  await reader.waitForURL('**/blog/graphql-enums-are-unsafe');
  await reader.screenshot({ path: 'docs/reader-post.png' });
  const types = new Set(requests.map((request) => request.resourceType()));
  check(
    'reader mode: a post has no trace of the terminal, web fonts or images',
    (await reader.evaluate(
      () =>
        document.querySelector('article h1') !== null &&
        document.querySelector('[class*="retro-terminal"]') === null,
    )) &&
      !types.has('font') &&
      !types.has('image'),
    [...types].join(', '),
  );

  const code = reader.locator('.copyable', { hasText: 'enum' }).first();
  await code.hover();
  await code.getByRole('button', { name: 'Copy' }).click();
  await code.getByRole('button', { name: 'Copied' }).waitFor();
  const copied = await reader.evaluate(() => navigator.clipboard.readText());
  check(
    'reader mode: Copy copies the code',
    copied.trim() === (await code.locator('pre').textContent()).trim(),
    `${copied.length} characters`,
  );

  await reader.click('.meta summary');
  const lastSection = reader.locator('.meta li a').last();
  const id = (await lastSection.getAttribute('href')).slice(1);
  await lastSection.click();
  await reader.waitForTimeout(300);
  check(
    'reader mode: Contents goes to the section',
    await reader.locator(`[id="${id}"]`).evaluate((el) => {
      const { top } = el.getBoundingClientRect();
      return scrollY > 0 && top >= 0 && top < innerHeight;
    }),
    id,
  );

  const giscus = [];
  await reader.route('https://giscus.app/**', (route) => {
    giscus.push(route.request().url());
    return route.fulfill({ contentType: 'text/javascript', body: '' });
  });
  const counts = [];
  for (const action of ['arrive', 'open', 'close', 'open again']) {
    if (action !== 'arrive') await reader.click('.comments summary');
    await reader.waitForTimeout(200);
    counts.push(giscus.length);
  }
  check(
    'reader mode: comments load once, and only when they are opened',
    counts.join() === '0,1,1,1' &&
      (await reader
        .locator('script[src*="giscus"]')
        .getAttribute('data-term')) ===
        (await reader.locator('h1').textContent()),
    counts.join(),
  );

  // Blocks without a language have no highlighting, but the same button. The
  // widest one is an error message.
  await reader.goto(`${BASE}/blog/wrapping-gatsbys-link-with-typescript`);
  await reader.setViewportSize({ width: 320, height: 800 });
  const post = await reader.evaluate(() => ({
    blocks: document.querySelectorAll('.prose pre').length,
    copyButtons: document.querySelectorAll('.copyable button').length,
    // Shiki gives its blocks a tabindex, to scroll them with the keyboard.
    unreachable: Array.from(document.querySelectorAll('.prose pre')).filter(
      (pre) => pre.scrollWidth > pre.clientWidth && pre.tabIndex !== 0,
    ).length,
    headings: Array.from(
      document.querySelectorAll('.prose :is(h2, h3, h4)'),
      ({ id: anchor, textContent, firstElementChild: link }) =>
        link.getAttribute('href') === `#${anchor}` &&
        link.textContent === textContent &&
        link.tabIndex === 0 &&
        !link.ariaHidden,
    ),
  }));
  check(
    'reader mode: every code block can be copied and reached with the keyboard',
    post.blocks > 0 &&
      post.copyButtons === post.blocks &&
      post.unreachable === 0,
    JSON.stringify(post),
  );
  check(
    'reader mode: every heading is a link to itself',
    post.headings.length > 0 && post.headings.every(Boolean),
    `${post.headings.length} headings`,
  );

  // With larger text, a table is wider than the page for longer.
  await reader.goto(
    `${BASE}/blog/adopting-fragment-masking-one-component-at-a-time`,
  );
  await reader.addStyleTag({ content: 'html { font-size: 200% }' });
  const tables = [];
  for (const width of [320, 600]) {
    await reader.setViewportSize({ width, height: 800 });
    tables.push(
      ...(await reader.evaluate(() => {
        const root = document.scrollingElement;
        return Array.from(
          document.querySelectorAll('.prose table'),
          ({ parentElement: scroller }) =>
            root.scrollWidth === root.clientWidth &&
            scroller.scrollWidth > scroller.clientWidth &&
            scroller.tabIndex === 0,
        );
      })),
    );
  }
  check(
    'reader mode: a wide table scrolls, not the page, and with the keyboard too',
    tables.length > 0 && tables.every(Boolean),
    tables.join(),
  );
  await reader.close();
  await readerContext.close();
});

// --- Every page has a version in reader mode, at the same address ---
const titleOf = (html) => html.match(/<title>[^<]+/)?.[0];
section('every page in reader mode', async ({ browser, context }) => {
  const readerContext = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  await readerContext.addCookies([READER_COOKIE]);
  const sitemap = await (
    await context.request.get(`${BASE}/sitemap-0.xml`)
  ).text();
  const paths = [
    // Not in the sitemap, because search engines don't index them.
    '/disclaimer',
    '/privacy-policy',
    ...Array.from(
      sitemap.matchAll(/<loc>([^<]+)<\/loc>/g),
      ([, loc]) => new URL(loc).pathname,
    ),
  ];
  const wrong = [];
  for (const path of paths) {
    const canonical = `<link rel="canonical" href="https://charpeni.com${path}">`;
    const html = [];
    for (const { request } of [context, readerContext]) {
      const response = await request.get(`${BASE}${path}`, { maxRedirects: 0 });
      html.push(response.status() === 200 ? await response.text() : '');
    }
    const [terminal, reader] = html;
    if (
      terminal.includes(READER_FOOTER) ||
      !reader.includes(READER_FOOTER) ||
      !terminal.includes(canonical) ||
      !reader.includes(canonical) ||
      !titleOf(reader) ||
      titleOf(reader) !== titleOf(terminal)
    ) {
      wrong.push(path);
    }
  }
  check(
    'every page has a version in reader mode, with the same title and address',
    paths.length > POST_COUNT && wrong.length === 0,
    `${paths.length} pages; ${wrong.join('; ')}`,
  );
  check(
    'the sitemap has no page twice, nor the files of reader mode',
    new Set(paths).size === paths.length &&
      !paths.some((path) => path.startsWith('/reader')),
  );
  await readerContext.close();
});

// --- The switch between the modes works without JavaScript, both ways ---
section('switch without JavaScript', async ({ browser }) => {
  const path = '/blog/graphql-enums-are-unsafe?from=feed';
  const plainContext = await browser.newContext({ javaScriptEnabled: false });
  const plain = await plainContext.newPage();
  const seen = [];
  const look = async () =>
    seen.push(
      `${(await plain.locator('footer.site').count()) ? 'reader' : 'terminal'}${
        plain.url() === `${BASE}${path}` ? '' : ` at ${plain.url()}`
      }`,
    );
  await plain.goto(`${BASE}${path}`);
  await look();
  await plain.click('[data-reader-mode]');
  await look();
  await plain.reload();
  await look();
  await plain.click('footer.site button');
  await look();
  check(
    'without JavaScript, the switch goes to reader mode and back',
    seen.join() === 'terminal,reader,reader,terminal',
    seen.join(' → '),
  );
  // The asset layer answers a form at an address like this one.
  const from404 = [];
  for (const button of ['[data-reader-mode]', 'footer.site button']) {
    await plain.goto(`${BASE}/missing.html`);
    await plain.click(button);
    const isReader = (await plain.locator('footer.site').count()) === 1;
    from404.push(`${isReader ? 'reader' : 'terminal'} at ${plain.url()}`);
  }
  check(
    'without JavaScript, the switch of a 404 goes to the home page',
    from404.join() === `reader at ${BASE}/,terminal at ${BASE}/`,
    from404.join(' → '),
  );
  await plainContext.close();
});

// --- Going back after a switch: a page from memory is not in the old mode ---
section('back after a switch', async ({ browser }) => {
  const seen = {};
  for (const start of ['terminal', 'reader']) {
    const backContext = await browser.newContext();
    const tab = await backContext.newPage();
    const setMode = (mode) =>
      backContext.addCookies([
        { ...READER_COOKIE, value: mode === 'reader' ? '0' : '1' },
      ]);
    // The headless shell keeps no page in memory, so this is only its event.
    const comeBack = async (settled) => {
      await Promise.all([
        settled,
        tab.evaluate(() => {
          window.__sameDocument = true;
          dispatchEvent(
            new PageTransitionEvent('pageshow', { persisted: true }),
          );
        }),
      ]);
      return tab.evaluate(
        () =>
          `${document.querySelector('footer.site') ? 'reader' : 'terminal'}${window.__sameDocument ? '' : ', loaded again'}`,
      );
    };
    await setMode(start);
    await tab.goto(`${BASE}/contact`);
    const same = await comeBack(tab.waitForTimeout(1_000));
    await setMode(start === 'reader' ? 'terminal' : 'reader');
    seen[start] = [
      same,
      await comeBack(tab.waitForEvent('load').catch(() => {})),
    ];
    await backContext.close();
  }
  check(
    'a page from memory loads again only if the mode has changed since',
    JSON.stringify(seen) ===
      JSON.stringify({
        terminal: ['terminal', 'reader, loaded again'],
        reader: ['reader', 'terminal, loaded again'],
      }),
    JSON.stringify(seen),
  );
});

// --- Switching to reader mode keeps the place in a post ---
// Runs in the page.
const scrollState = () => [Math.round(scrollY), history.scrollRestoration];
section('place in reader mode', async ({ browser }) => {
  const slug =
    'protecting-against-compromised-packages-with-minimum-release-age';
  const distances = {};
  const tabStops = {};
  let keepsHash;
  for (const [state, path, share] of [
    ['post', `/blog/${slug}`, 0.6],
    ['post at a heading', `/blog/${slug}#npm`, 0.2],
    ['post opened from the archive', '/', 0.4],
    ['start of a post', `/blog/${slug}`, 0],
    ['start of a post at a heading', `/blog/${slug}#npm`, 0],
  ]) {
    const placeContext = await browser.newContext({
      viewport: { width: 1400, height: 900 },
    });
    await placeContext.addInitScript(() => {
      localStorage.setItem('retro-terminal-agent-intro-seen:v1', '1');
    });
    const tab = await placeContext.newPage();
    await tab.goto(`${BASE}${path}`);
    await tab.waitForFunction(() => window.__osReady === true);
    if (path === '/') {
      await tab.locator(`[data-log-slug="${slug}"]`).dispatchEvent('dblclick');
    }
    const scroller = tab.locator(
      `[data-retro-window-id="show:${slug}"] .retro-terminal-show-scroll`,
    );
    await scroller.locator('.retro-terminal-prose').waitFor();
    // The block at the top of the view, and how far down that block it is.
    const place = await scroller.evaluate((el, part) => {
      el.scrollTop = part * (el.scrollHeight - el.clientHeight);
      const { top } = el.getBoundingClientRect();
      const blocks = [...el.querySelectorAll('.retro-terminal-prose > *')];
      const index = blocks.findLastIndex(
        (block) => block.getBoundingClientRect().top <= top,
      );
      if (index === -1) return null;
      const rect = blocks[index].getBoundingClientRect();
      return { index, progress: Math.min(1, (top - rect.top) / rect.height) };
    }, share);
    const seen = [];
    tab.on('load', () => seen.push('load event'));
    tab.on('response', (response) => {
      if (response.request().isNavigationRequest()) {
        seen.push(`HTTP ${response.status()}`);
      }
    });
    tab.on('requestfailed', (request) => {
      if (request.isNavigationRequest()) seen.push(request.failure().errorText);
    });
    await tab.click('[data-reader-mode]');
    // Not just any load event: one of them came on CI without the reader page.
    await tab
      .waitForFunction(
        () =>
          document.readyState === 'complete' &&
          document.querySelector('footer.site'),
        null,
        { timeout: 10_000 },
      )
      .catch(async (error) => {
        const cookies = await placeContext.cookies(BASE);
        const mode = cookies.find(({ name }) => name === READER_COOKIE.name);
        seen.push(`cookie ${mode?.value}`);
        throw new Error(`${state}: no reader page (${seen.join(', ')})`, {
          cause: error,
        });
      });
    // The browser scrolls to its own idea of the place after the load event.
    await tab.waitForTimeout(800);
    if (path.includes('#')) keepsHash = tab.url() === `${BASE}${path}`;
    distances[state] = await tab.evaluate((at) => {
      if (!document.querySelector('footer.site')) return null;
      if (!at) return Math.round(scrollY);
      const block = document.querySelectorAll('.prose > *')[at.index];
      const { top, height } = block.getBoundingClientRect();
      return Math.round(top + height * at.progress);
    }, place);
    distances[state] ??= `left the reader page (${seen.join(', ')})`;
    if (state === 'post' || state === 'post at a heading') {
      const from = await tab.evaluate(() => Math.round(scrollY));
      await tab.keyboard.press('Tab');
      await tab.waitForTimeout(600);
      const to = await tab.evaluate(() => Math.round(scrollY));
      tabStops[state] = { from, to };
    }
    await placeContext.close();
  }
  check(
    'switching to reader mode keeps the place in a post',
    Object.values(distances).every(
      (distance) => Number.isInteger(distance) && Math.abs(distance) <= 10,
    ) && keepsHash,
    `px from the same spot: ${JSON.stringify({ ...distances, keepsHash })}`,
  );
  check(
    'after that switch, the Tab key continues from there',
    // Within a screen, and not from the first button of the page, nor from the
    // heading. It can go up a bit, to a link at the start of the paragraph.
    Object.values(tabStops).every(
      ({ from, to }) => from > 900 && Math.abs(to - from) < 900,
    ),
    JSON.stringify(tabStops),
  );
});

const longPost =
  '/blog/protecting-against-compromised-packages-with-minimum-release-age';
const openHalfway = async (browser, hash = '') => {
  const leaveContext = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  const tab = await leaveContext.newPage();
  await tab.goto(`${BASE}${longPost}${hash}`);
  await tab.waitForFunction(() => window.__osReady === true);
  await tab.$eval('.retro-terminal-show-scroll', (el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  return tab;
};
// Before the page has loaded: following a link to a heading, leaving for
// another page, and scrolling.
section('leaving the place while it loads', async ({ browser }) => {
  const early = {};
  for (const next of ['heading', 'page', 'wheel']) {
    const tab = await openHalfway(browser);
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    // The load event waits for the analytics.
    await tab.route('https://insightflare.charpeni.com/**', async (route) => {
      await held;
      await route.abort().catch(() => {});
    });
    await tab.click('[data-reader-mode]');
    // At the place, which also has the focus, but still loading.
    await tab
      .waitForFunction(
        () =>
          document.querySelector('footer.site') &&
          document.activeElement !== document.body,
        null,
        { timeout: 5_000 },
      )
      .catch(() => {});
    await tab.waitForTimeout(100);
    if (next === 'heading') {
      await tab.dispatchEvent('#bun a', 'click');
      release();
      await tab.waitForLoadState('load');
      await tab.waitForTimeout(1000);
      early.pxToHeading = await tab.evaluate(() =>
        Math.round(document.querySelector('#bun').getBoundingClientRect().top),
      );
      await tab.evaluate(() => history.back());
    } else if (next === 'wheel') {
      await tab.mouse.move(700, 450);
      await tab.mouse.wheel(0, 900);
      await tab.waitForTimeout(500);
      [early.scrolledTo] = await tab.evaluate(scrollState);
      release();
      await tab.waitForLoadState('load');
    } else {
      await tab.evaluate(() => scrollBy({ top: 900, behavior: 'instant' }));
      [early.left] = await tab.evaluate(scrollState);
      await tab.goto(`${BASE}/contact`, { waitUntil: 'commit' });
      release();
      // Chromium refuses to go back while it still switches to the new page.
      await tab.waitForLoadState('load');
      await tab.goBack();
    }
    await tab.waitForTimeout(1000);
    const [position, restoration] = await tab.evaluate(scrollState);
    if (next === 'page') early.back = position;
    if (next === 'wheel') early.stayedAt = position;
    early[next] = restoration;
    await tab.context().close();
  }
  check(
    'reader mode lets go of the place when the reader moves on while it loads',
    Math.abs(early.pxToHeading) <= 100 &&
      Math.abs(early.back - early.left) <= 200 &&
      Math.abs(early.stayedAt - early.scrolledTo) <= 100 &&
      early.heading === 'auto' &&
      early.page === 'auto' &&
      early.wheel === 'auto',
    JSON.stringify(early),
  );
});

// The same before the script that goes to the place has arrived.
section('leaving the place before the script', async ({ browser }) => {
  const moved = {};
  for (const next of ['wheel', 'contents']) {
    const tab = await openHalfway(browser);
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await tab.route('**/_astro/*.js', async (route) => {
      await held;
      await route.continue().catch(() => {});
    });
    await tab.click('[data-reader-mode]', { noWaitAfter: true });
    await tab.waitForFunction(isReaderPage);
    if (next === 'wheel') {
      await tab.mouse.move(700, 450);
      await tab.mouse.wheel(0, 900);
    } else {
      await tab.click('.meta summary');
      await tab.click('.meta a[href="#npm"]');
    }
    await tab.waitForTimeout(500);
    const [to] = await tab.evaluate(scrollState);
    release();
    await tab.waitForLoadState('load');
    await tab.waitForTimeout(800);
    const [position, restoration] = await tab.evaluate(scrollState);
    const hasScript = (await tab.locator('.copyable').count()) > 0;
    moved[next] = { to, position, restoration, hasScript };
    await tab.context().close();
  }
  check(
    'a reader who moves on before the script arrives stays there',
    Object.values(moved).every(
      ({ to, position, restoration, hasScript }) =>
        to > 0 &&
        Math.abs(position - to) <= 100 &&
        restoration === 'auto' &&
        hasScript,
    ),
    JSON.stringify(moved),
  );
});

// An empty response cancels the switch, like the Stop button. The place it
// stored is no longer the right one.
section('cancelled switch to reader mode', async ({ browser }) => {
  const landings = {};
  for (const next of ['a later visit', 'a switch from the title']) {
    const cancelled = await openHalfway(browser, '#npm');
    await cancelled.route(
      `**${longPost}`,
      (route) => route.fulfill({ status: 204 }),
      { times: 1 },
    );
    await cancelled.click('[data-reader-mode]');
    await cancelled.waitForTimeout(300);
    const isCancelled = await cancelled.evaluate(
      () => !document.querySelector('footer.site') && location.hash === '#npm',
    );
    if (next === 'a later visit') {
      await cancelled.goto(`${BASE}${longPost}?from=bookmark`);
    } else {
      await cancelled.$eval('.retro-terminal-show-scroll', (el) => {
        el.scrollTop = 0;
      });
      await cancelled.click('[data-reader-mode]');
      await cancelled.waitForFunction(isReaderPage);
    }
    await cancelled.waitForTimeout(800);
    landings[next] = isCancelled && (await cancelled.evaluate(scrollState));
    await cancelled.context().close();
  }
  check(
    'a cancelled switch to reader mode leaves no place behind',
    Object.values(landings).every((state) => String(state) === '0,auto'),
    JSON.stringify(landings),
  );
});

// --- Reader mode: text has a contrast of 4.5:1 or more (WCAG AA) ---
// axe doesn't judge gradient text, nor the colors of links on hover.
for (const colorScheme of ['light', 'dark']) {
  section(`contrast in ${colorScheme} mode`, async ({ browser }) => {
    const contrastIssues = [];
    const contrastContext = await browser.newContext({ colorScheme });
    await contrastContext.addCookies([READER_COOKIE]);
    const contrastPage = await contrastContext.newPage();
    // Each page, with the content it is here for.
    for (const [path, ...contents] of [
      ['/', 'main h2', 'main time'],
      ['/tags/react', 'main h1', 'main time'],
      ['/contributions', 'main h2'],
      ['/contact', 'main h1'],
      ['/definitely-not-a-page', 'main h1'],
      [
        '/blog/protecting-against-compromised-packages-with-minimum-release-age',
        '.callout a',
        '.callout code',
      ],
      [
        '/blog/apollo-client-hidden-gems-interface-based-type-policies',
        '.callout a',
        'a code',
      ],
      [
        '/blog/adopting-fragment-masking-one-component-at-a-time',
        'th',
        '.twoslash-error-line',
      ],
      ['/blog/bun-code-coverage-gap', 'pre:not(.shiki)'],
      [
        '/blog/ai-turned-every-engineer-into-a-tech-lead-most-dont-know-it-yet',
        'figcaption',
      ],
      [
        '/blog/the-bun-lockfile-gap-when-ci-passes-with-the-old-version',
        '.lockfile-vis',
      ],
    ]) {
      await contrastPage.goto(`${BASE}${path}`);
      for (const content of ['footer.site', ...contents]) {
        const shown = contrastPage.locator(content).filter({ visible: true });
        if ((await shown.count()) === 0) {
          contrastIssues.push(`${path}: no ${content} in reader mode`);
        }
      }
      await contrastPage.evaluate(axe.source);
      const texts = await contrastPage.evaluate(async () => {
        const { violations } = await window.axe.run({
          runOnly: ['color-contrast'],
        });
        return violations.flatMap(({ nodes }) =>
          nodes.map(({ any: [{ data }], html }) => {
            const colors = `${data.fgColor} on ${data.bgColor}`;
            return `${data.contrastRatio} ${colors} ${html.slice(0, 60)}`;
          }),
        );
      });
      contrastIssues.push(...texts.map((text) => `${path}: ${text}`));
    }
    await contrastContext.close();
    check(
      `reader mode: text is readable on its background, in ${colorScheme} mode`,
      contrastIssues.length === 0,
      [`${contrastIssues.length} issues`, ...contrastIssues.slice(0, 5)].join(
        '\n        ',
      ),
    );
  });
}

// --- Diagrams: each branch has its color, in both modes ---
section('diagrams', async ({ browser, context }) => {
  const readerContext = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  await readerContext.addCookies([READER_COOKIE]);
  const colors = {};
  for (const [mode, from] of Object.entries({
    terminal: context,
    reader: readerContext,
  })) {
    const diagram = await from.newPage();
    await diagram.goto(
      `${BASE}/blog/graphite-the-end-of-mammoth-pull-requests-my-experience`,
    );
    colors[mode] = await diagram.evaluate(() => [
      ...new Set(
        Array.from(
          document.querySelectorAll('.mermaid-diagram .arrow'),
          (arrow) => getComputedStyle(arrow).stroke,
        ),
      ),
    ]);
    await diagram.close();
  }
  check(
    'every branch of a diagram has its own color, in both modes',
    Object.values(colors).every(
      (strokes) => strokes.length === 4 && !strokes.includes('none'),
    ),
    JSON.stringify(colors),
  );
  await readerContext.close();
});

// --- Images in posts: the space they get has the shape of the file ---
section('images', async ({ context }) => {
  // They load when the reader gets near them. In any other shape, the text below
  // jumps at that moment, or the terminal mode squashes the image. The requests
  // stay open, because a failed image shows its alt text instead.
  const imagePage = await context.newPage();
  await imagePage.route(/\/(?:static\/images|_opt)\//, () => {});
  const wrongShapes = [];
  for (const slug of slugs) {
    const source = readFileSync(
      new URL(`../posts/${slug}.mdx`, import.meta.url),
      'utf8',
    );
    if (!source.includes('<Image')) continue;
    for (const mode of ['terminal', 'reader']) {
      await context.addCookies([
        { ...READER_COOKIE, value: mode === 'reader' ? '0' : '1' },
      ]);
      await imagePage.goto(`${BASE}/blog/${slug}`, {
        waitUntil: 'domcontentloaded',
      });
      const boxes = await imagePage.evaluate(() =>
        Array.from(
          document.querySelectorAll('.prose img[src^="/static/"]'),
          (img) => {
            // Not getBoundingClientRect(): the window is still scaling up.
            const { width, height } = getComputedStyle(img);
            return {
              src: img.getAttribute('src'),
              width: Number.parseFloat(width),
              height: Number.parseFloat(height),
            };
          },
        ),
      );
      if (boxes.length === 0) wrongShapes.push(`${slug}: no images`);
      for (const { src, width, height } of boxes) {
        const file = imageSize(
          readFileSync(new URL(`../public${src}`, import.meta.url)),
        );
        const expected = (width * file.height) / file.width;
        if (width === 0 || Math.abs(height - expected) >= 1) {
          wrongShapes.push(
            `${src} in ${mode} mode: ${Math.round(width)}x${Math.round(height)}, file is ${file.width}x${file.height}`,
          );
        }
      }
    }
  }
  check(
    'every image in a post gets a space with the shape of its file',
    wrongShapes.length === 0,
    wrongShapes.join('; '),
  );
  await imagePage.close();
});

// --- The figure of "The Bun Dependabot Gap" stays in view when its tab changes ---
// Its toggle is two visually hidden radios inside the terminal window's
// scroller. Clicking a tab focuses its radio, and the browser scrolls that radio
// into view: if the radio's containing block is the window instead of the tab,
// that scrolls the overflow-hidden window itself and the figure jumps out of
// sight, so the click seems to do nothing.
section('lockfile figure', async ({ context }) => {
  const tab = await context.newPage();
  await tab.setViewportSize({ width: 1440, height: 1000 });
  await tab.goto(
    `${BASE}/blog/the-bun-dependabot-gap-dependabot-alerts-dont-see-bun-lock`,
    { waitUntil: 'networkidle' },
  );
  const figure = tab.locator('.lockfile-vis');
  await figure.scrollIntoViewIfNeeded();
  const before = await figure.boundingBox();
  await figure.getByText('what Bun installs').click();
  const isPicked = await figure.locator('input[value="bun-lock"]').isChecked();
  const after = await figure.boundingBox();
  const showsRows = await figure
    .locator('.lv-row[data-kind="transitive"] .lv-name', { hasText: 'uuid' })
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(
      () => true,
      () => false,
    );
  check(
    'picking bun.lock reveals the transitive rows and keeps the figure in view',
    isPicked && showsRows && Math.round(after.y) === Math.round(before.y),
    JSON.stringify({ isPicked, showsRows, before: before.y, after: after.y }),
  );
});

// --- Animated images in posts: every file the browser can pick is animated ---
// A resized copy with only the first frame turns a recording into a picture.
// Banners count too, and so does the page that fills a window of the terminal.
section('animated images', async ({ context: { request } }) => {
  const animatedImages = new Set();
  const lostAnimations = [];
  const tooLarge = [];
  for (const slug of slugs) {
    const source = readFileSync(
      new URL(`../posts/${slug}.mdx`, import.meta.url),
      'utf8',
    );
    // The banner, `src` attributes and Markdown images, but not links to a file.
    const shown = source.matchAll(
      /(?:^image:|\bsrc=|!\[[^\]]*\]\()[\s{'"`]*(\/static\/images\/[^\s'"`)}>?]+\.(?:png|gif|webp))/gm,
    );
    for (const image of new Set(Array.from(shown, (match) => match[1]))) {
      const file = readFileSync(new URL(`../public${image}`, import.meta.url));
      if (!(await isAnimatedImage(file))) continue;
      animatedImages.add(image);
      if (file.length > 3_000_000) {
        tooLarge.push(`${image}: ${(file.length / 1e6).toFixed(1)} MB`);
      }
      for (const path of [`/blog/${slug}`, `/blog/${slug}/content`]) {
        const html = await (await request.get(`${BASE}${path}`)).text();
        const tags = (html.match(/<img[^>]*>/g) ?? []).filter(
          (tag) => tag.match(/ src="([^"?]*)/)?.[1] === image,
        );
        if (tags.length === 0)
          lostAnimations.push(`${image} is not on ${path}`);
        const offered = tags.flatMap((tag) =>
          (tag.match(/ srcset="([^"]*)"/)?.[1] ?? '')
            .split(',')
            .map((candidate) => candidate.trim().split(' ')[0])
            .filter(Boolean),
        );
        for (const url of new Set([image, ...offered])) {
          const served = await request.get(`${BASE}${url}`);
          if (!served.ok() || !(await isAnimatedImage(await served.body()))) {
            lostAnimations.push(`${url} on ${path}`);
          }
        }
      }
    }
  }
  check(
    'animated images in posts stay animated',
    animatedImages.size > 0 && lostAnimations.length === 0,
    [`${animatedImages.size} animated`, ...lostAnimations].join('; '),
  );
  // They have no smaller copies: every reader downloads the whole file.
  check(
    'animated images in posts are at most 3 MB',
    tooLarge.length === 0,
    tooLarge.join('; '),
  );
});

// --- Printing: the focused window as a document, not a picture of the desktop ---
section('printing', async ({ context }) => {
  const print = await context.newPage();
  const pagesOf = async (options) => {
    const pdf = (await print.pdf(options)).toString('latin1');
    return (pdf.match(/\/Type\s*\/Page\b/g) ?? []).length;
  };
  // A post with a series box, callouts and long code lines.
  await print.goto(
    `${BASE}/blog/minimizing-risk-properly-and-safely-resolving-cves-in-your-dependencies`,
    { waitUntil: 'networkidle' },
  );
  await print.waitForFunction(() => window.__osReady === true);
  for (const [paper, options] of [
    ['A4', { format: 'A4' }],
    // Narrow enough for the phone layout's media query.
    ['narrow', { width: 400, height: 1056 }],
  ]) {
    const pages = await pagesOf(options);
    check(`printing a post uses several ${paper} pages`, pages > 2, `${pages}`);
  }
  await print.emulateMedia({ media: 'print' });
  for (const width of [718, 400]) {
    await print.setViewportSize({ width, height: 1000 });
    const { chrome, clipped, labels } = await print.evaluate(() => {
      return {
        chrome: [
          ...document.querySelectorAll(
            '.retro-terminal-wallpaper, .retro-terminal-profile, .retro-terminal-footer, .retro-terminal-titlebar, .retro-terminal-status, .retro-terminal-show-actions, .copy-code-button',
          ),
        ]
          .filter((el) => el.checkVisibility())
          .map((el) => el.className),
        clipped: [
          ...document.querySelectorAll(
            '.retro-terminal-window--active :is(pre, .retro-terminal-show-scroll)',
          ),
        ]
          .filter(
            (el) => el.checkVisibility() && el.scrollWidth > el.clientWidth + 1,
          )
          .map((el) => el.className),
        // A label above its box ends up on the page before it.
        labels: [
          ...document.querySelectorAll('.callout-title, .series-stack-stamp'),
        ].filter(
          (el) =>
            el.checkVisibility() &&
            el.getBoundingClientRect().top <
              el.offsetParent.getBoundingClientRect().top - 1,
        ).length,
      };
    });
    check(
      `${width}px wide paper has no desktop chrome, clipped code or loose label`,
      chrome.length === 0 && clipped.length === 0 && labels === 0,
      [...chrome, ...clipped, `${labels} labels`].join(', '),
    );
  }
  await print.close();
});

// --- Live code editors in the phone layout: the preview is below the code ---
section('phone editors', async ({ browser }) => {
  const wrong = [];
  for (const [width, height] of [
    [390, 844],
    [667, 375],
  ]) {
    const phoneContext = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
    });
    const phone = await phoneContext.newPage();
    await phone.goto(`${BASE}/blog/dont-blindly-use-usetransition-everywhere`);
    const editors = phone.locator(
      '.sandpackContainer:not(.sandpackContainer *)',
    );
    for (const [index, editor] of (await editors.all()).entries()) {
      await editor.scrollIntoViewIfNeeded();
      const frame = editor.locator('.sp-preview iframe');
      await frame.waitFor({ state: 'attached' });
      const code = await editor.locator('.sp-code-editor').boundingBox();
      // The frame is never 0 px high, the box that cuts it off can be.
      const preview = await editor.locator('.sp-preview').boundingBox();
      const shown = preview && (await frame.isVisible()) ? preview.height : 0;
      const gap = preview ? preview.y - code.y - code.height : 0;
      // On a short screen, some of the page stays in reach to scroll it.
      if (shown < 200 || shown > height * 0.75 || gap < -1) {
        wrong.push(
          `${width}px, editor ${index + 1}: ${Math.round(shown)}px high, ${Math.round(gap)}px below the code`,
        );
      }
    }
    if ((await editors.count()) === 0) wrong.push(`${width}px: no editors`);
    await phoneContext.close();
  }
  check(
    'on phones, the previews of the live code editors are visible below the code',
    wrong.length === 0,
    wrong.join(', '),
  );
});

// --- The footer of the phone layout, which shows when no window is open ---
section('phone footer', async ({ browser }) => {
  const uneven = [];
  for (const [width, height, rows] of [
    [360, 740, 2],
    [390, 844, 2],
    [844, 390, 1],
  ]) {
    const phoneContext = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
    });
    const phone = await phoneContext.newPage();
    await phone.goto(`${BASE}/`);
    await phone.waitForFunction(() => window.__osReady === true);
    await phone.click('.retro-terminal-window--active .retro-terminal-close');
    await phone.locator('.retro-terminal-footer').waitFor();
    const links = await phone.$$eval('.retro-terminal-footer-links a', (all) =>
      all.map((link) => {
        const box = link.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(link);
        return {
          top: Math.round(box.top),
          width: Math.round(box.width),
          space: Math.round(
            (box.width - text.getBoundingClientRect().width) / 2,
          ),
        };
      }),
    );
    if (
      links.length !== 4 ||
      new Set(links.map((link) => link.top)).size !== rows ||
      new Set(links.map((link) => link.width)).size !== 1 ||
      links.some((link) => link.space < 8)
    ) {
      uneven.push(`${width}px: ${JSON.stringify(links)}`);
    }
    await phoneContext.close();
  }
  check(
    'on phones, the links of the footer have the same width, with room for the text',
    uneven.length === 0,
    uneven.join(', '),
  );
});

// --- The Copy button of the phone layout ---
section('phone copy', async ({ context }) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(`${BASE}/blog/graphql-enums-are-unsafe`, {
    waitUntil: 'networkidle',
  });
  await phone.waitForFunction(() => window.__osReady === true);
  const copy = phone.locator('[data-copy-markdown]');
  // The button, and the hint in the status bar.
  const labels = () =>
    phone.evaluate(() =>
      ['[data-copy-markdown]', '[data-show-status-hint]']
        .map((selector) => document.querySelector(selector).textContent.trim())
        .join(' / '),
    );
  const labelsAfterCopy = async () => {
    await copy.click();
    await phone
      .waitForFunction(
        () =>
          document.querySelector('[data-copy-markdown]').textContent ===
          'Copied',
        null,
        { timeout: 5_000 },
      )
      .catch(() => {});
    return labels();
  };
  const seen = [await labels(), await labelsAfterCopy()];
  // Copying again starts the two seconds again.
  await phone.waitForTimeout(1_200);
  seen.push(await labelsAfterCopy());
  await phone.waitForTimeout(1_200);
  seen.push(await labels());
  await phone.waitForTimeout(1_200);
  seen.push(await labels());
  const idle = 'Copy / c copy markdown · esc close';
  const copied = 'Copied / copied to clipboard ✓';
  check(
    'the Copy button and its hint reset two seconds after the last copy',
    seen.join() === [idle, copied, copied, copied, idle].join(),
    seen.join(' → '),
  );
  await phone.close();
});

// --- The Reader button of the phone layout ---
section('phone reader button', async ({ browser, context }) => {
  const slug = 'graphql-enums-are-unsafe';
  const toReader = {};
  let cutOff;
  for (const javaScriptEnabled of [true, false]) {
    const phoneContext = await browser.newContext({
      viewport: { width: 320, height: 700 },
      reducedMotion: 'reduce',
      javaScriptEnabled,
    });
    const phone = await phoneContext.newPage();
    // With JavaScript, from a post opened in the page: its header is not the
    // one that comes with the document.
    await phone.goto(`${BASE}/${javaScriptEnabled ? '' : `blog/${slug}`}`);
    if (javaScriptEnabled) {
      await phone.waitForFunction(() => window.__osReady === true);
      await phone.click(`[data-log-index][href="/blog/${slug}"]`);
    }
    const button = phone.locator(
      '.retro-terminal-show-actions [value="reader"]',
    );
    await button.waitFor();
    const { x, width, height } = await button.boundingBox();
    const floating = await phone.locator('.retro-terminal-exit').isVisible();
    await Promise.all([phone.waitForEvent('load'), button.click()]);
    toReader[javaScriptEnabled ? 'with' : 'without'] =
      !floating &&
      x + width <= 320 &&
      width >= 44 &&
      height >= 44 &&
      new URL(phone.url()).pathname === `/blog/${slug}` &&
      (await phone.locator('footer.site').count()) === 1;
    if (!javaScriptEnabled) {
      // With an address that is longer than the screen is wide.
      await phoneContext.clearCookies();
      await phone.goto(`${BASE}/blog/testing-typescript-types-part-2`);
      cutOff = await phone.$$eval(
        '.retro-terminal-prose :is(p, li)',
        (blocks) =>
          blocks
            .filter((block) => {
              // The box of a block ends at the screen, its text may not.
              const text = document.createRange();
              text.selectNodeContents(block);
              return [...text.getClientRects()].some(
                ({ right }) => right > innerWidth,
              );
            })
            .map((block) => block.textContent.trim().slice(0, 60)),
      );
    }
    await phoneContext.close();
  }
  const wide = await context.newPage();
  await wide.goto(`${BASE}/blog/${slug}`);
  const onDesktop = await wide
    .locator('.retro-terminal-show-actions')
    .isVisible();
  await wide.close();
  check(
    'a post on a phone has one button to reader mode, with and without JavaScript',
    toReader.with && toReader.without && !onDesktop,
    JSON.stringify({ ...toReader, onDesktop }),
  );
  check(
    'without JavaScript, a post fits the narrowest phones',
    cutOff.length === 0,
    cutOff.join(', '),
  );
});

// --- Legacy ?retro=1 clears reader cookie ---
section('legacy URL', async ({ browser }) => {
  const legacyContext = await browser.newContext();
  await legacyContext.addCookies([READER_COOKIE]);
  const legacy = await legacyContext.newPage();
  await legacy.goto(`${BASE}/tags/react?retro=1&from=feed`);
  check(
    'legacy ?retro=1 restores terminal mode and strips the param',
    !(await legacy.evaluate(isReaderPage)) &&
      legacy.url() === `${BASE}/tags/react?from=feed` &&
      (await legacyContext.cookies()).some(
        (c) => c.name === 'retro-os' && c.value === '1',
      ),
    legacy.url(),
  );
  await legacyContext.close();
});

// --- Spaces before links: the build removes a line break before a tag ---
section('spaces before links', async ({ context: { request } }) => {
  const glued = [];
  for (const path of [
    '/',
    '/contact',
    '/contributions',
    '/disclaimer',
    '/privacy-policy',
    '/nope',
  ]) {
    for (const cookie of ['retro-os=1', 'retro-os=0']) {
      const response = await request.get(`${BASE}${path}`, {
        headers: { cookie },
      });
      const html = await response.text();
      for (const [match] of html.matchAll(
        /[\p{L}\p{N}.,:!?]+<a\b[^>]*>[^\s<][^<]*/gu,
      )) {
        glued.push(`${path}: ${match.replace(/<[^>]*>/, '|')}`);
      }
    }
  }
  check(
    'text has a space before a link, in both modes',
    glued.length === 0,
    glued.join(', '),
  );
});

// --- Root favicon: clients that never read the HTML ask for /favicon.ico ---
section('HTTP', async ({ context }) => {
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  const favicon = await page.request.get(`${BASE}/favicon.ico`);
  check(
    '/favicon.ico resolves to the icon (not the 404 page)',
    favicon.status() === 200 &&
      (favicon.headers()['content-type'] ?? '').startsWith('image/'),
  );

  // --- AI-indexing surface ---
  const mdPost = '/blog/graphql-enums-are-unsafe';
  const md = await page.request.get(`${BASE}${mdPost}.md`);
  const mdLegacy = await page.request.get(`${BASE}/api${mdPost}.md`);
  check(
    'markdown endpoints live at both namespaces with identical bytes',
    md.status() === 200 &&
      mdLegacy.status() === 200 &&
      (await md.text()) === (await mdLegacy.text()),
  );
  // llms.txt follows the llmstxt.org shape: every post is reachable through
  // Markdown links (its canonical page and its .md source), not bare URLs.
  {
    const text = await (await page.request.get(`${BASE}/llms.txt`)).text();
    const count = (pattern) => (text.match(pattern) ?? []).length;
    const posts = count(/^### /gm);
    check(
      'llms.txt links every post as Markdown: canonical page and .md source',
      posts > 0 &&
        count(
          /^- \[.+\]\(https?:[^)\s]+\/blog\/[^)\s.]+\): canonical URL$/gm,
        ) === posts &&
        count(
          /^- \[.+\]\(https?:[^)\s]+\/blog\/[^)\s]+\.md\): Markdown URL$/gm,
        ) === posts,
    );
  }
  // The sitemap dates a page as the page itself does. Never with the time of the
  // build: search engines ignore a date that changes without the page.
  {
    const get = async (path) =>
      (await page.request.get(`${BASE}${path}`)).text();
    const actual = Object.fromEntries(
      [
        ...(await get('/sitemap-0.xml')).matchAll(
          /<loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?/g,
        ),
      ].map(([, loc, date]) => [decodeURI(new URL(loc).pathname), date]),
    );
    const posts = [];
    for (const path of Object.keys(actual)) {
      if (!path.startsWith('/blog/')) continue;
      const html = await get(path);
      posts.push({
        path,
        date: html.match(/"dateModified":"([^"]+)"/)?.[1],
        tags: Array.from(
          html.matchAll(/<meta property="article:tag" content="([^"]+)"/g),
          ([, tag]) => tag,
        ),
      });
    }
    const refreshed = (await get('/contributions')).match(
      /refreshed (\d{4}-\d{2}-\d{2})/i,
    )?.[1];
    const expected = { '/contributions': `${refreshed}T00:00:00.000Z` };
    // Oldest first, so that the newest post sets the date of the lists it is in.
    posts.sort((a, b) => (a.date < b.date ? -1 : 1));
    for (const { path, date, tags } of posts) {
      for (const dated of [path, '/', ...tags.map((tag) => `/tags/${tag}`)]) {
        expected[dated] = date;
      }
    }
    const wrong = Object.keys({ ...actual, ...expected }).filter(
      (path) => actual[path] !== expected[path],
    );
    check(
      'the sitemap dates every page from its content',
      posts.length === POST_COUNT && '/contact' in actual && wrong.length === 0,
      wrong
        .map((path) => `${path}: ${actual[path]}, not ${expected[path]}`)
        .join('; '),
    );
  }
  const llms = await page.request.get(`${BASE}/llms.txt`);
  const llmsFull = await page.request.get(`${BASE}/llms-full.txt`);
  const rss = await page.request.get(`${BASE}/blog/rss.xml`);
  check(
    `llms.txt (${POST_COUNT} posts), llms-full.txt, and RSS served`,
    llms.status() === 200 &&
      ((await llms.text()).match(/^### /gm) ?? []).length === POST_COUNT &&
      llmsFull.status() === 200 &&
      rss.status() === 200 &&
      (await rss.text()).includes('<rss version="2.0"'),
  );
  // The format keeps H2 sections for lists of links, so guidance comes before.
  const [llmsGuidance] = (await llms.text()).split(/^## /m);
  check(
    'llms.txt tells agents when and how to use the site, before its sections',
    ['When to use this site', 'How to fetch', 'Citing', 'License'].every(
      (topic) =>
        new RegExp(`^- \\*\\*${topic}\\*\\*: \\S`, 'm').test(llmsGuidance),
    ),
  );
  const indexMd = await page.request.get(`${BASE}/index.md`);
  const indexMdSlugs = Array.from(
    (await indexMd.text()).matchAll(
      /^- \[.+\]\(https?:\/\/[^/]+\/blog\/([^)\s.]+)\)/gm,
    ),
    ([, slug]) => slug,
  );
  check(
    '/index.md lists every post once',
    indexMd.status() === 200 &&
      indexMdSlugs.toSorted().join() === slugs.toSorted().join(),
    `${indexMdSlugs.length} of ${POST_COUNT}`,
  );
  const contact = await page.request.get(`${BASE}/contact`);
  const contactPage = await page.evaluate(
    (html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const main = doc.querySelector('[role="main"]');
      return {
        textLength: main?.textContent.replaceAll(/\s+/g, ' ').trim().length,
        email: main?.querySelector(
          'a[href="mailto:blog@nicolascharpentier.com"]',
        )?.textContent,
        types: Array.from(
          doc.querySelectorAll('script[type="application/ld+json"]'),
          (script) => JSON.parse(script.textContent)['@type'],
        ),
      };
    },
    await contact.text(),
  );
  check(
    '/contact is served with its text, its email link and ContactPage JSON-LD',
    contact.status() === 200 &&
      contactPage.textLength > 500 &&
      contactPage.email === 'blog@nicolascharpentier.com' &&
      contactPage.types.includes('ContactPage'),
    JSON.stringify(contactPage),
  );

  // --- Accept: text/markdown content negotiation (src/worker.ts) ---
  // Needs the worker in front of the pages: `pnpm preview` or a deployment, not
  // `astro dev`. Never skipped, or losing the worker would go unnoticed.
  const negotiate = async (
    path,
    accept,
    { method = 'GET', headers, form } = {},
  ) => {
    const response = await page.request.fetch(`${BASE}${path}`, {
      method,
      form,
      headers: { accept, ...headers },
      maxRedirects: 0,
    });
    const header = (name) => response.headers()[name] ?? '';
    const type = header('content-type').split(';')[0];
    // A cache could give one client the format of another without it.
    const variesBy = (name) =>
      header('vary')
        .split(',')
        .some((varied) => varied.trim().toLowerCase() === name);
    const varies = variesBy('accept');
    return {
      result: `${response.status()} ${type}`,
      negotiated: `${response.status()} ${type}${varies ? '' : ', no Vary: Accept'}`,
      varies,
      variesByCookie: variesBy('cookie'),
      cacheControl: header('cache-control'),
      cookie: header('set-cookie').split(';')[0],
      redirect:
        header('location') && new URL(header('location'), response.url()).href,
      // The site's headers, from public/_headers.
      secure: header('content-security-policy').includes("default-src 'self'"),
      etag: header('etag'),
      body: await response.text(),
    };
  };
  const homeMd = await negotiate('/', 'text/markdown');
  check(
    'the homepage serves /index.md to a client that prefers Markdown',
    homeMd.negotiated === '200 text/markdown' &&
      homeMd.body === (await indexMd.text()),
    homeMd.negotiated,
  );
  const browserAccept =
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';
  const postMd = await negotiate(mdPost, 'text/markdown');
  check(
    'a post serves its .md file to a client that prefers Markdown',
    postMd.negotiated === '200 text/markdown' &&
      postMd.body === (await md.text()),
    postMd.negotiated,
  );
  const postHtml = await negotiate(mdPost, browserAccept);
  check(
    'a browser gets HTML, with its security headers',
    postHtml.negotiated === '200 text/html' && postHtml.secure,
    postHtml.negotiated,
  );
  // With */*, because Cloudflare adds its analytics to what a browser asks for,
  // and then the page has no ETag.
  const firstVisit = await negotiate(mdPost, '*/*');
  const revisit = await negotiate(mdPost, '*/*', {
    headers: { 'if-none-match': firstVisit.etag },
  });
  check(
    'a client that has the page already gets a 304',
    firstVisit.negotiated === '200 text/html' &&
      revisit.result.startsWith('304 ') &&
      revisit.varies &&
      revisit.body === '',
    revisit.negotiated,
  );
  const weightedMd = await negotiate(
    mdPost,
    'text/html;q=0.2, text/markdown;q=0.9',
  );
  const weightedHtml = await negotiate(
    mdPost,
    'text/markdown;q=0.1, text/html',
  );
  check(
    'q-values decide in both directions',
    weightedMd.negotiated === '200 text/markdown' &&
      weightedHtml.negotiated === '200 text/html',
    `${weightedMd.negotiated}; ${weightedHtml.negotiated}`,
  );
  const notAcceptable = await negotiate(mdPost, 'application/json');
  check(
    'a client that accepts neither format gets a 406',
    notAcceptable.negotiated === '406 text/plain' && notAcceptable.secure,
    notAcceptable.negotiated,
  );
  const missingMd = await negotiate('/definitely-not-a-page', 'text/markdown');
  check(
    'an unknown path answers in Markdown, with links to recover',
    missingMd.negotiated === '404 text/markdown' &&
      missingMd.secure &&
      /\]\(https?:[^)\s]+\/llms\.txt\)/.test(missingMd.body),
    missingMd.negotiated,
  );
  const missingHtml = [];
  for (const path of [
    '/nope',
    '/blog/nope',
    '/blog/nope.md',
    '/blog/nope/content',
  ]) {
    const { negotiated, secure, body } = await negotiate(path, browserAccept);
    if (
      negotiated !== '404 text/html' ||
      !secure ||
      !body.includes('data-retro-window-id="not-found"') ||
      // Where to look next, also for AI agents.
      !['/llms.txt', '/sitemap-index.xml'].every((link) =>
        body.includes(`href="${link}"`),
      )
    ) {
      missingHtml.push(`${path}: ${negotiated}, ${body.length} bytes`);
    }
  }
  check(
    'a browser gets the 404 page at every unknown path',
    missingHtml.length === 0,
    missingHtml.join('; '),
  );
  const directMd = await negotiate(`${mdPost}.md`, 'text/html');
  check(
    'a .md URL is Markdown whatever the client accepts',
    directMd.result === '200 text/markdown' &&
      directMd.body === (await md.text()),
    directMd.result,
  );
  // Going through the worker must not hide the redirects of the asset layer.
  const wrongRedirects = [];
  for (const [path, status, target] of [
    [`${mdPost}/`, 307, mdPost],
    [`${mdPost}.html`, 307, mdPost],
    [
      '/blog/enforce-best-practices-incrementally',
      301,
      '/blog/enforce-best-practices-incrementally-with-betterer',
    ],
  ]) {
    for (const accept of [browserAccept, 'text/markdown', 'application/json']) {
      const { result, redirect } = await negotiate(path, accept);
      if (
        !result.startsWith(`${status} `) ||
        redirect !== new URL(target, BASE).href
      ) {
        wrongRedirects.push(`${path} (${accept}): ${result} ${redirect}`);
      }
    }
  }
  check(
    'renamed posts and other forms of a post URL redirect, whatever is accepted',
    wrongRedirects.length === 0,
    wrongRedirects.join('; '),
  );
  const headMd = await negotiate(mdPost, 'text/markdown', {
    method: 'HEAD',
  });
  check(
    'HEAD answers like GET, without a body',
    headMd.negotiated === '200 text/markdown' && headMd.body === '',
    headMd.negotiated,
  );
  const writes = [];
  for (const [path, status] of [
    [mdPost, 405],
    ['/blog/enforce-best-practices-incrementally', 301],
    ['/blog/nope', 404],
  ]) {
    for (const accept of [browserAccept, 'text/markdown']) {
      const { result } = await negotiate(path, accept, { method: 'POST' });
      if (!result.startsWith(`${status} `)) writes.push(`${path}: ${result}`);
    }
  }
  check(
    'a POST gets the answer of the asset layer, whatever is accepted',
    writes.length === 0,
    writes.join('; '),
  );
  // Reader mode has the same address as the terminal, but its own page there.
  {
    const ask = (path, accept = browserAccept, headers = {}) =>
      negotiate(path, accept, {
        headers: { cookie: 'theme=dark; retro-os=0', ...headers },
      });
    const wrong = [];
    for (const [path, accept, result, isReader] of [
      [mdPost, browserAccept, '200 text/html', true],
      ['/', '*/*', '200 text/html', true],
      ['/definitely-not-a-page', browserAccept, '404 text/html', true],
      // The page behind that one.
      ['/not-found', browserAccept, '404 text/html', true],
      ['/not-foundindex-html', browserAccept, '404 text/html', true],
      ['/missing.html', browserAccept, '404 text/html', true],
      [mdPost, 'text/markdown', '200 text/markdown', false],
      [`${mdPost}.md`, browserAccept, '200 text/markdown', false],
      [`${mdPost}/content`, browserAccept, '200 text/html', false],
      ['/partials/legal-contact', browserAccept, '200 text/html', false],
      ['/blog/rss.xml', browserAccept, '200 application/xml', false],
    ]) {
      const got = await ask(path, accept);
      if (
        got.result !== result ||
        got.body.includes(READER_FOOTER) !== isReader
      ) {
        wrong.push(`${path} (${accept}): ${got.result}`);
      }
    }
    check(
      'the reader cookie changes the pages, and nothing else',
      wrong.length === 0,
      wrong.join('; '),
    );

    const readerPost = await ask(mdPost, '*/*');
    const readerRevisit = await ask(mdPost, '*/*', {
      'if-none-match': readerPost.etag,
    });
    const toReader = await ask(mdPost, '*/*', {
      'if-none-match': firstVisit.etag,
    });
    const toTerminal = await negotiate(mdPost, '*/*', {
      headers: { 'if-none-match': readerPost.etag },
    });
    check(
      'a cache never gives a visitor the page of the other mode',
      [firstVisit, revisit, readerPost, readerRevisit].every(
        ({ variesByCookie }) => variesByCookie,
      ) &&
        readerPost.cacheControl.startsWith('private') &&
        readerPost.secure &&
        readerRevisit.result.startsWith('304 ') &&
        toReader.body === readerPost.body &&
        toTerminal.body === firstVisit.body,
      `${readerPost.cacheControl}; ${readerRevisit.result}; ${toReader.result}; ${toTerminal.result}`,
    );

    const switches = [];
    for (const [path, options, expected] of [
      [mdPost, { form: { mode: 'reader' } }, '303 retro-os=0'],
      ['/contact', { form: { mode: 'terminal' } }, '303 retro-os=1'],
      ['/?retro=1', {}, '303 retro-os=1'],
      // Not a mode, or not a page.
      [mdPost, { form: { mode: 'other' } }, '405'],
      ['/blog/rss.xml', { form: { mode: 'reader' } }, '405'],
      [`${mdPost}/content`, { form: { mode: 'reader' } }, '405'],
      ['/blog/rss.xml?retro=1', {}, '200'],
      ['/blog/rss%2exml?retro=1', {}, '307'],
      [`${mdPost}/content/?retro=1`, {}, '307'],
      [`${mdPost}//content?retro=1`, {}, '307'],
      [`${mdPost}?retro=1`, { form: { other: '' } }, '405'],
    ]) {
      const { result, cookie } = await negotiate(path, browserAccept, {
        method: options.form ? 'POST' : 'GET',
        ...options,
      });
      const actual = `${result.split(' ')[0]} ${cookie}`.trim();
      if (actual !== expected) switches.push(`${path}: ${actual}`);
    }
    check(
      'only the pages can switch the mode',
      switches.length === 0,
      switches.join('; '),
    );

    const inner = [];
    for (const [path, target] of [
      ['/reader', '/'],
      ['/reader/', '/'],
      [`/reader${mdPost}?from=feed`, `${mdPost}?from=feed`],
      ['/reader//example.com', '//example.com'],
    ]) {
      for (const { result, redirect } of [
        await negotiate(path, browserAccept),
        await ask(path),
      ]) {
        if (!result.startsWith('308 ') || redirect !== `${BASE}${target}`) {
          inner.push(`${path}: ${result} ${redirect}`);
        }
      }
    }
    check(
      'the files of reader mode redirect to the address of the page',
      inner.length === 0,
      inner.join('; '),
    );
  }
  const prs = await negotiate('/api/latestPrs', 'text/markdown');
  check(
    // 502 is its documented answer when the feed is down.
    '/api/latestPrs is always JSON',
    /^(200|502) application\/json$/.test(prs.result),
    prs.result,
  );
});

/** The desktop layout, with the whole archive reachable by scrolling. */
const isUsableDesktop = ({ position, placedByScript, inside, rows, lastRow }) =>
  position === 'absolute' && placedByScript && inside && rows >= 4 && lastRow;

// --- Short desktop viewport (devtools docked at the bottom, small window) ---
// The manager and the CSS must agree on which layout applies: windows on the
// desktop, the phone layout only for a coarse pointer.
section('short viewport', async ({ context }) => {
  const short = await context.newPage();
  await short.setViewportSize({ width: 1280, height: 420 });
  const layout = () =>
    short.evaluate(async () => {
      const win = document.querySelector('[data-retro-window-id="term"]');
      // Longer than the opening animation, which scales the window.
      await new Promise((resolve) => setTimeout(resolve, 600));
      const { top, bottom } = win.getBoundingClientRect();
      const scroller = win.querySelector('.retro-terminal-content');
      scroller.scrollTop = 1e6;
      const all = [...win.querySelectorAll('[data-log-index]')];
      const visible = all.filter((row) => {
        const { y, height } = row.getBoundingClientRect();
        const clip = scroller.getBoundingClientRect();
        return y >= clip.top - 1 && y + height <= clip.bottom + 1;
      });
      return {
        position: getComputedStyle(win).position,
        placedByScript: win.style.height !== '',
        inside: top >= 0 && bottom <= innerHeight,
        rows: visible.length,
        lastRow: visible.includes(all.at(-1)),
      };
    });
  await short.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await short.waitForFunction(() => window.__osReady === true);
  const desktop = await layout();
  check(
    'a short desktop viewport keeps the archive inside it and scrollable',
    isUsableDesktop(desktop),
    JSON.stringify(desktop),
  );

  // Same size, other pointer: no resize event tells the manager.
  const cdp = await context.newCDPSession(short);
  const setTouch = (enabled) =>
    cdp.send('Emulation.setTouchEmulationEnabled', { enabled });
  await setTouch(true);
  const phone = await layout();
  await setTouch(false);
  const back = await layout();
  check(
    'switching between touch and mouse switches the whole layout',
    phone.position === 'fixed' &&
      !phone.placedByScript &&
      isUsableDesktop(back),
    JSON.stringify([phone, back]),
  );
  await short.close();
});

// --- Windows give up space when the browser shrinks, and get it back ---
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
section('browser resize', async ({ context }) => {
  const tab = await context.newPage();
  /** Geometry of every window, by kind: term, show, legal. */
  const frames = () =>
    tab.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('[data-retro-window-id]')].map((win) => [
          win.dataset.retroWindowId.split(':')[0],
          {
            x: win.offsetLeft,
            y: win.offsetTop,
            w: win.offsetWidth,
            h: win.offsetHeight,
          },
        ]),
      ),
    );
  const resizeTo = async (width, height) => {
    await tab.setViewportSize({ width, height });
    await tab.waitForTimeout(200);
    const result = await frames();
    const fits = Object.values(result).every(
      ({ x, y, w, h }) => x >= 0 && y >= 0 && x + w <= width && y + h <= height,
    );
    return { fits, frames: result };
  };
  const drag = async (selector, dx, dy) => {
    const box = await tab.locator(selector).boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await tab.mouse.move(x, y);
    await tab.mouse.down();
    await tab.mouse.move(x + dx, y + dy, { steps: 4 });
    await tab.mouse.up();
    await tab.waitForTimeout(200);
  };
  await tab.setViewportSize({ width: 1400, height: 900 });
  await tab.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await tab.waitForFunction(() => window.__osReady === true);
  await tab
    .locator('[data-log-slug="graphql-enums-are-unsafe"]')
    .dispatchEvent('dblclick');
  await tab.waitForSelector(
    '[data-retro-window-id^="show:"] .retro-terminal-show-title',
  );
  await tab
    .locator('[data-open-legal="disclaimer"]')
    .first()
    .dispatchEvent('click');
  await tab.waitForSelector('[data-retro-window-id="legal:disclaimer"]');
  await tab.waitForTimeout(600);
  const opened = await frames();
  const small = await resizeTo(1000, 620);
  const grown = await resizeTo(1400, 900);
  check(
    'windows keep the width that fits a smaller browser, and get their size back',
    small.fits &&
      small.frames.show.w === opened.show.w &&
      small.frames.show.h < opened.show.h &&
      small.frames.legal.w === opened.legal.w &&
      small.frames.legal.h < opened.legal.h &&
      same(grown.frames, opened),
    JSON.stringify({ opened, small, grown }),
  );

  const toggleMaximize = async () => {
    await tab
      .locator('[data-retro-window-id^="show:"] .retro-terminal-titlebar')
      .dispatchEvent('dblclick');
    await tab.waitForTimeout(600);
    return frames();
  };
  const maximized = await toggleMaximize();
  await resizeTo(1000, 620);
  await resizeTo(1400, 900);
  const restored = await toggleMaximize();
  check(
    'a maximized window restores to its size after the browser shrinks and grows',
    maximized.show.w > opened.show.w && same(restored, opened),
    JSON.stringify({ opened, maximized, restored }),
  );
  await tab.keyboard.press('Escape');

  // A post as narrow as it gets, at the right edge, and an archive moved away.
  await drag('[data-retro-window-id^="show:"] .retro-terminal-resize', -900, 0);
  await drag('[data-retro-window-id^="show:"] .retro-terminal-dots', 890, 0);
  await drag('[data-retro-window-id="term"] .retro-terminal-dots', -60, -90);
  const dragged = await frames();
  const nudged = await resizeTo(1399, 900);
  const squeezed = await resizeTo(1000, 620);
  const back = await resizeTo(1400, 900);
  check(
    'windows the reader moved or resized stay so when the browser changes size',
    dragged.show.w < 300 &&
      dragged.show.x === opened.show.x + 890 &&
      dragged.term.x === opened.term.x - 60 &&
      dragged.term.y === opened.term.y - 90 &&
      same(nudged.frames, dragged) &&
      squeezed.fits &&
      squeezed.frames.show.w === dragged.show.w &&
      squeezed.frames.term.x === dragged.term.x &&
      same(back.frames, dragged),
    JSON.stringify({ dragged, nudged, squeezed, back }),
  );
  await tab.close();
});

// --- Archive-agent intro (fresh context: no seen key) ---
section('intro', async ({ browser }) => {
  const introContext = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  const intro = await introContext.newPage();
  intro.setDefaultTimeout(90_000);
  await intro.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await intro.waitForFunction(() => window.__osReady === true);
  const introPlaying = await intro.evaluate(
    () => !!document.querySelector('.retro-terminal-content--loading'),
  );
  await intro.keyboard.press('Enter');
  await intro.waitForTimeout(400);
  check(
    'archive-agent intro plays in a fresh browser; Enter skips without opening',
    introPlaying &&
      (await intro.evaluate(
        (expectedRows) =>
          !document.querySelector('.retro-terminal-content--loading') &&
          !document.querySelector('[data-retro-window-id^="show:"]') &&
          document.querySelectorAll('.retro-terminal-row').length ===
            expectedRows &&
          localStorage.getItem('retro-terminal-agent-intro-seen:v1') === '1',
        POST_COUNT,
      )),
  );
  await introContext.close();
});

// It holds back the list of posts, so it has to be short. Behind another window
// nobody sees it, so there it waits for the first visit to the archive.
section('intro length', async ({ browser }) => {
  const played = {};
  for (const path of ['/', '/blog/graphql-enums-are-unsafe', '/contact']) {
    const freshContext = await browser.newContext({
      viewport: { width: 1400, height: 900 },
    });
    const fresh = await freshContext.newPage();
    await fresh.addInitScript(() => {
      new MutationObserver(() => {
        const isPlaying =
          document.querySelector('.retro-terminal-content--loading') !== null;
        if (isPlaying) window.__introStart ??= performance.now();
        else if (window.__introStart) window.__introEnd ??= performance.now();
      }).observe(document, { childList: true, subtree: true });
    });
    await fresh.goto(`${BASE}${path}`);
    await fresh.waitForFunction(() => window.__osReady === true);
    played[path] = await fresh.evaluate(
      () =>
        window.__introStart !== undefined ||
        localStorage.getItem('retro-terminal-agent-intro-seen:v1') !== null,
    );
    if (path === '/') {
      await fresh.waitForFunction(() => window.__introEnd);
      played[path] = await fresh.evaluate(() =>
        Math.round(window.__introEnd - window.__introStart),
      );
    }
    await freshContext.close();
  }
  check(
    'the intro takes under 2 s, and only plays when the archive is in front',
    played['/'] < 2000 &&
      played['/blog/graphql-enums-are-unsafe'] === false &&
      played['/contact'] === false,
    JSON.stringify(played),
  );
});

// --- Desktop wallpaper: paints and geometry across size + density ---
section('wallpaper', async ({ browser }) => {
  // `viewport: null` leaves the density alone, and the override is cleared
  // between steps: Chromium only reports the first density override.
  const wallpaperContext = await browser.newContext({ viewport: null });
  await wallpaperContext.addInitScript(() => {
    window.__paints = [];
    const { putImageData } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
      window.__paints.push(`${this.canvas.width}x${this.canvas.height}`);
      return putImageData.apply(this, args);
    };
  });
  const wallpaper = await wallpaperContext.newPage();
  wallpaper.setDefaultTimeout(90_000);
  const cdp = await wallpaperContext.newCDPSession(wallpaper);
  const wallpaperState = async () => {
    await wallpaper.waitForTimeout(400);
    return wallpaper.evaluate(() => {
      const canvas = document.querySelector('.retro-terminal-wallpaper');
      const box = canvas.getBoundingClientRect();
      const desktop = canvas.parentElement.getBoundingClientRect();
      const cells = [box.width / canvas.width, box.height / canvas.height];
      const paints = window.__paints;
      window.__paints = [];
      return {
        paints,
        fits:
          box.width >= desktop.width &&
          box.height >= desktop.height &&
          cells.every((cell) => {
            const devicePx = cell * devicePixelRatio;
            return Math.abs(devicePx - Math.round(devicePx)) < 0.05;
          }),
      };
    });
  };
  await wallpaper.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const wallpaperRuns = [['load', await wallpaperState()]];
  check(
    // The sun is on the right, so any ink in the left half is mountains.
    'wallpaper: visible, with mountains',
    await wallpaper.evaluate(() => {
      const canvas = document.querySelector('.retro-terminal-wallpaper');
      const { data } = canvas
        .getContext('2d')
        .getImageData(0, 0, canvas.width / 2, canvas.height);
      return (
        canvas.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }) && data.some((value) => value > 0)
      );
    }),
  );
  for (const [name, width, height, deviceScaleFactor] of [
    ['resize + density', 1024, 640, 1.25],
    ['density only', 0, 0, 1.5],
  ]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
    wallpaperRuns.push([name, await wallpaperState()]);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    wallpaperRuns.push([`${name}, back`, await wallpaperState()]);
  }
  check(
    // A size + density change can go through an in-between grid, which is a
    // picture of its own. Painting the same grid twice in a row is the waste.
    'wallpaper: repaints on size and density changes, without consecutive duplicates',
    wallpaperRuns.every(
      ([, { paints, fits }]) =>
        fits &&
        paints.length > 0 &&
        paints.every((grid, i) => grid !== paints[i - 1]),
    ),
    wallpaperRuns
      .map(
        ([name, { paints, fits }]) =>
          `${name}: ${paints}${fits ? '' : ' (misfit)'}`,
      )
      .join('; '),
  );
  // 600.4px rounds down to exactly 200 cells, which would miss the edge.
  await wallpaper.evaluate(() => {
    document.querySelector('.retro-terminal-shell').style.width = '600.4px';
  });
  check(
    'wallpaper: reaches the edge of a fractional-width desktop',
    (await wallpaperState()).fits,
  );
  await wallpaper.emulateMedia({ media: 'print' });
  check(
    'wallpaper: not repainted at the height of a printed page',
    (await wallpaperState()).paints.length === 0,
  );
  await wallpaper.emulateMedia({ media: null });
  // 418px isn't a whole number of cells, so the canvas is taller than that.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 418,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await wallpaper.goto(
    `${BASE}/blog/protecting-against-compromised-packages-with-minimum-release-age#yarn-berry`,
    { waitUntil: 'networkidle' },
  );
  check(
    'wallpaper: a #heading link does not scroll the desktop to its overhang',
    await wallpaper.evaluate(() => {
      const shell = document.querySelector('.retro-terminal-shell');
      const canvas = document.querySelector('.retro-terminal-wallpaper');
      const { scrollTop } = document.querySelector(
        '.retro-terminal-window--active .retro-terminal-show-scroll',
      );
      return (
        canvas.offsetHeight > shell.clientHeight &&
        scrollTop > 0 &&
        shell.scrollTop === 0 &&
        canvas.parentElement.scrollTop === 0
      );
    }),
  );
  await wallpaperContext.close();
});

const unknown = only.filter((name) => !sections.some((s) => s.name === name));
if (unknown.length > 0) {
  console.error(
    `No section ${unknown.join(', ')}. Sections: ${sections.map(({ name }) => name).join(', ')}`,
  );
  process.exit(1);
}
// The longest first, so that none of them starts last. This only balances the
// shards: a section that is missing here runs after these.
const LONGEST = [
  'place in reader mode',
  'deep link',
  'leaving the place while it loads',
  'heading links',
  'every page in reader mode',
  'browser resize',
  'without JavaScript',
  'double tap',
  'images',
  'phone copy',
  'Sandpack',
  'wallpaper',
  'HTTP',
  'leaving the place before the script',
  'tap',
  'contrast in dark mode',
  'contrast in light mode',
  'cancelled switch to reader mode',
  'double tap on a wide screen',
  'Enter',
  'phone editors',
  'desktop home',
];
const rank = ({ name }) => LONGEST.indexOf(name) + 1 || Infinity;
const [index, count] = shard?.split('/').map(Number) ?? [1, 1];
if (![index, count].every(Number.isInteger) || index < 1 || index > count) {
  throw new Error(`Bad --shard=${shard}`);
}
const queue = sections
  .filter(({ name }) => only.length === 0 || only.includes(name))
  .toSorted((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)))
  // Deal them out like cards, turning around after each round.
  .filter((_, i) => {
    const turn = i % (2 * count);
    return Math.min(turn, 2 * count - 1 - turn) === index - 1;
  });
const planned = queue.length;
const timings = [];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length > 0) timings.push(await runSection(queue.shift()));
  }),
);

console.log(
  `\nSlowest sections: ${timings
    .toSorted((a, b) => b.seconds - a.seconds)
    .slice(0, 5)
    .map(({ name, seconds }) => `${name} ${seconds.toFixed(1)}s`)
    .join(', ')}`,
);
// Running nothing is not a success.
check(
  `all ${planned} sections ran`,
  planned > 0 && timings.length === planned,
  `${timings.length}`,
);
const failed = results.filter((r) => !r.pass);
console.log(
  `${results.length - failed.length}/${results.length} checks passed`,
);
process.exit(failed.length > 0 ? 1 : 0);
