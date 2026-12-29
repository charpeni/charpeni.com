/**
 * The terminal window manager — a framework-free port of RetroTerminal.tsx's
 * behavior layer onto the SERVER-RENDERED desktop (DesktopShell.astro).
 *
 * Structure: a single `state` object (windows, focus, cursor) is the source of
 * truth; `render()` is the only place that reconciles state → DOM (geometry,
 * z-index, active/minimized classes, launcher). Event handlers mutate
 * `state` and call `render()`; continuous gestures (drag/resize) apply one
 * window's geometry directly for smoothness. This kills the manual
 * multi-place sync the old imperative version needed.
 *
 * Invariants (proven in the POC, see MIGRATION_REVIEW.md):
 * - Windows keep STABLE DOM order; stacking is z-index only (reordering
 *   reloads iframes). Content is ADOPTED, never re-rendered or reparented.
 * - Client-opened windows get a DOM-built frame structurally identical to
 *   Window.astro (see FRAME_* below — keep the two in sync).
 * - Every post/legal window URL is a real prerendered page; pushState fires on
 *   focus CHANGES only; in-flight dedup; pointercancel-safe drags.
 */
import {
  AGENT_INTRO_SEEN_KEY,
  branchOf,
  clampCursor,
  clampMove,
  clampResize,
  fitToViewport,
  formatIsoDate,
  GITHUB_ID,
  githubGeom,
  hidesAll,
  legalGeom,
  notFoundGeom,
  PHONE_MEDIA_QUERY,
  projectGeom,
  projectWinId,
  prsGeom,
  showGeom,
  STORAGE_KEY,
  TERM_INSET_GAP,
  termGeom,
  WINDOW_EDGE_MARGIN,
  windowTitle,
} from '@/utils/retro';
import {
  applyPackageManager,
  choosePackageManager,
  showCommand,
} from '@/scripts/packageManagerPicker';
import { savePlace } from '@/scripts/readingPlace';
import { idFromHash, parsePostLink } from '@/utils/postLinks';

import type {
  LegalWindowVariant,
  TermInsets,
  TermPost,
  WinGeom,
} from '@/utils/retro';

type Kind =
  | 'term'
  | 'show'
  | 'legal'
  | 'prs'
  | 'gh'
  | 'project'
  | 'not-found';

type GeometryMotion = {
  animations: Animation[];
  finish: () => void;
};

type StoredDesktopState = {
  cursor?: number;
  maximized?: boolean;
};

type Win = {
  id: string;
  kind: Kind;
  el: HTMLElement;
  url: string | null;
  geom: WinGeom;
  z: number;
  /** What the user set by dragging: the position, or all of it with the
   * resize handle. The rest follows the viewport. */
  chosenGeom: Partial<WinGeom>;
  minimized: boolean;
  /** Geometry to restore after leaving the maximized state. */
  restoreGeom: WinGeom | null;
  geometryMotion: GeometryMotion | null;
  /** Element focused when this window opened, to restore focus on close. */
  opener: HTMLElement | null;
  /** `#heading` to scroll to once the content is in ('' for none). */
  hash: string;
};

// --- Window frame chrome (client twin of Window.astro — keep in sync). The
// content and status nodes are inserted between the titlebar and the resize
// handle, matching Window.astro's [titlebar, <slot/>, <slot name=status/>,
// resize] child order exactly, so no wrapper element is needed. ---
function winTitleId(id: string): string {
  return `wintitle-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}
/** A window is a stop on the Tab key, announced by its title bar. The term is
 * always there, and the others come and go. */
function setWindowRole(el: HTMLElement, id: string) {
  el.tabIndex = 0;
  el.setAttribute('role', id === 'term' ? 'region' : 'dialog');
  el.setAttribute('aria-roledescription', 'Window');
  el.setAttribute('aria-labelledby', winTitleId(id));
}
function frameTitlebar(id: string, title: string): string {
  const t = escapeHtml(title);
  return `
    <div class="retro-terminal-titlebar">
      <span class="retro-terminal-dots" aria-hidden="true"><span class="retro-terminal-dot"></span><span class="retro-terminal-dot"></span><span class="retro-terminal-dot"></span></span>
      <span class="retro-terminal-title-text" id="${winTitleId(id)}">${t}</span>
      <button class="retro-terminal-close" aria-label="Close ${t}">×</button>
    </div>`;
}
const FRAME_RESIZE =
  '<div class="retro-terminal-resize" aria-hidden="true">◢</div>';

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c] ?? c,
  );
}

const desktop = document.querySelector<HTMLElement>('.retro-terminal-desktop');
const shell = document.querySelector<HTMLElement>('.retro-terminal-shell');

const vw = () => window.innerWidth;
const vh = () => window.innerHeight;
const phoneQuery = matchMedia(PHONE_MEDIA_QUERY);
const isPhone = () => phoneQuery.matches;
/** Phones at least this tall start with the About panel expanded — the
 * expanded card costs ~250px of top inset and the term window below it still
 * keeps a comfortable height. Shorter screens keep the collapsed toggle. */
const PROFILE_AUTO_EXPAND_MIN_VH = 700;

const WINDOW_GEOMETRY_ANIMATION_ID = 'retro-terminal-window-geometry';

/** The element that scrolls inside each kind of window (see retro.css). */
const SCROLLER_SELECTOR = [
  '.retro-terminal-show-scroll',
  '.retro-terminal-legal-window',
  '.retro-terminal-gh-scroll',
  '.retro-terminal-prs-list',
  '.retro-terminal-content',
].join(', ');

/** Keys whose default action scrolls the focused element's scroller. */
const SCROLL_KEYS = new Set([
  ' ',
  'PageDown',
  'PageUp',
  'Home',
  'End',
  'ArrowDown',
  'ArrowUp',
]);

function maximizedGeom(): WinGeom {
  const inset = Math.round(
    Math.min(16, Math.max(12, Math.min(vw(), vh()) * 0.018)),
  );
  return {
    x: inset,
    y: inset,
    w: vw() - inset * 2,
    h: vh() - inset * 2,
  };
}

function finishGeometryMotion(win: Win) {
  const motion = win.geometryMotion;
  if (!motion) return;
  for (const animation of motion.animations) animation.finish();
  // `finish` events are queued, so commit synchronous state before the next
  // interaction decides whether it is maximizing or restoring.
  motion.finish();
}

function kindOf(id: string): Kind {
  if (id === 'term') return 'term';
  if (id === 'latest-prs') return 'prs';
  if (id === GITHUB_ID) return 'gh';
  if (id === 'not-found') return 'not-found';
  if (id.startsWith('legal:')) return 'legal';
  if (id.startsWith('project:')) return 'project';
  return 'show';
}

/**
 * A plain primary-button click. Ctrl/Cmd, Shift and Alt ask the browser for a
 * new tab, a new window or a download; every link on the desktop is a real
 * URL, so those clicks are left to the browser instead of being turned into
 * an in-place window.
 */
function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/** Whether windows hide all of an element, other than the one it is in. */
function isCovered(el: Element): boolean {
  // Focus scrolls to an element that is out of view, so look there instead.
  let scroller = el.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement;
  }
  const view = scroller?.getBoundingClientRect();
  const rects = [...el.getClientRects()];
  return (
    rects.length > 0 &&
    rects.every(({ left, top, width, height }) =>
      [0.05, 0.5, 0.95].every((at) => {
        const y = top + height * at;
        const win = document
          .elementFromPoint(
            left + width * at,
            view ? Math.min(Math.max(y, view.top + 2), view.bottom - 2) : y,
          )
          ?.closest('.retro-terminal-window');
        return win && !win.contains(el);
      }),
    )
  );
}

const HOME_TITLE =
  'Nicolas Charpentier — Frontend Infrastructure & Developer Tooling';

/** Drag session with pointercancel-safe teardown. */
function trackDrag(
  event: PointerEvent,
  onMove: (dx: number, dy: number) => void,
  onStop: () => void,
) {
  const startX = event.clientX;
  const startY = event.clientY;
  const pointerId = event.pointerId;
  function move(ev: PointerEvent) {
    if (ev.pointerId !== pointerId) return;
    onMove(ev.clientX - startX, ev.clientY - startY);
  }
  function stop() {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
    onStop();
  }
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
}

/** Pending returns to an idle label, by the element that shows it. */
const labelResets = new WeakMap<Element, number>();

/** Set a label, for two seconds when there is an idle one to return to. */
function setLabel(
  el: Element | null | undefined,
  text: string,
  idleText?: string,
) {
  if (!el) return;
  clearTimeout(labelResets.get(el));
  el.textContent = text;
  if (idleText === undefined) return;
  labelResets.set(
    el,
    window.setTimeout(() => {
      el.textContent = idleText;
    }, 2000),
  );
}

function copyMarkdown(
  slug: string,
  hint: Element | null,
  button?: HTMLButtonElement,
) {
  const idleHint = 'c copy markdown · esc close';
  setLabel(hint, 'copying…');
  setLabel(button, 'Copying');
  if (button) button.disabled = true;
  fetch(`/blog/${slug}.md`)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error('bad'))))
    .then((text) => navigator.clipboard.writeText(text))
    .then(() => {
      setLabel(hint, 'copied to clipboard ✓', idleHint);
      setLabel(button, 'Copied', 'Copy');
    })
    .catch(() => {
      setLabel(hint, 'copy failed — try again', idleHint);
      setLabel(button, 'Retry', 'Copy');
    })
    .finally(() => {
      if (button) button.disabled = false;
    });
}

function readStoredState(): StoredDesktopState {
  try {
    return JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? '{}',
    ) as StoredDesktopState;
  } catch {
    return {};
  }
}

function readPostsIndex(): TermPost[] {
  const el = document.querySelector('[data-posts-index]');
  if (!el?.textContent) return [];
  try {
    return JSON.parse(el.textContent) as TermPost[];
  } catch {
    return [];
  }
}

const SKELETON = `
  <div class="retro-terminal-show-scroll"><div class="retro-terminal-loading-post" aria-busy="true">
    <div class="retro-terminal-show-meta">loading object from remote archive...</div>
    <div class="retro-terminal-skeleton-line retro-terminal-skeleton-line--wide"></div>
    <div class="retro-terminal-skeleton-line"></div>
    <div class="retro-terminal-skeleton-line retro-terminal-skeleton-line--short"></div>
    <div class="retro-terminal-skeleton-image"></div>
    <div class="retro-terminal-skeleton-line"></div>
    <div class="retro-terminal-skeleton-line retro-terminal-skeleton-line--wide"></div>
  </div></div>`;

/** Replace a window's body (everything between titlebar and resize handle). */
function setBody(el: HTMLElement, ...nodes: Array<Node | string>) {
  const titlebar = el.querySelector('.retro-terminal-titlebar');
  const resize = el.querySelector('.retro-terminal-resize');
  // Snapshot first — el.children is live and we remove while iterating.
  for (const child of Array.from(el.children)) {
    if (child !== titlebar && child !== resize) child.remove();
  }
  for (const node of nodes) {
    if (typeof node === 'string') {
      resize?.insertAdjacentHTML('beforebegin', node);
    } else {
      resize?.before(node);
    }
  }
}

function init(desktopEl: HTMLElement, shellEl: HTMLElement) {
  const storedState = readStoredState();
  const state = {
    windows: [] as Win[],
    focusedId: null as string | null,
    cursor: 0,
    maximized: storedState.maximized === true,
  };
  let zCounter = 0;
  /** The last archive row that opened at the first press, and where. */
  const DOUBLE_TAP_MS = 400;
  let rowOpened = { at: -Infinity, x: 0, y: 0 };

  /** Where this document loaded, before any window changed the address. */
  const landing = {
    url: location.href,
    path: location.pathname,
    title: document.title,
  };
  /** The archive window as a page. The homepage and tag pages load on it, so
   * there it keeps their address and title. Elsewhere it is the homepage. */
  const archive = desktopEl.querySelector(
    '[data-retro-window-id="term"].retro-terminal-window--active',
  )
    ? landing
    : { url: '/', path: '/', title: HOME_TITLE };
  const landedOnNotFound =
    desktopEl.querySelector('[data-retro-window-id="not-found"]') !== null;

  function urlOf(id: string): string {
    if (id === GITHUB_ID) return '/contributions';
    if (id.startsWith('show:')) return `/blog/${id.slice(5)}`;
    if (id.startsWith('legal:')) return `/${id.slice(6)}`;
    // Only ever comes with the page, for the address that wasn't found.
    if (id === 'not-found') return landing.url;
    return archive.url;
  }

  const posts = readPostsIndex();
  const rowEls = [
    ...desktopEl.querySelectorAll<HTMLElement>('[data-log-index]'),
  ];
  /** The posts in the archive window, row by row. */
  const logPosts = rowEls.flatMap(
    (row) => posts.find((p) => p.slug === row.dataset.logSlug) ?? [],
  );
  /** A tag page lists only its own posts. The stored cursor is a row of the
   * whole archive, so a tag page neither uses nor changes it. */
  const isTagPage = desktopEl.querySelector('[data-log-tag]') !== null;

  const winById = (id: string) => state.windows.find((w) => w.id === id);
  const nextZ = () => ++zCounter;

  function persistState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          // Read again, because another tab can have changed it.
          cursor: isTagPage ? readStoredState().cursor : state.cursor,
          maximized: state.maximized,
        }),
      );
    } catch {
      /* private mode */
    }
  }

  function persistMaximized(maximized: boolean) {
    state.maximized = maximized;
    persistState();
  }

  /** Top-most VISIBLE window (minimized windows are ignored for URL/focus). */
  function topWindow(among = state.windows): Win | null {
    let top: Win | null = null;
    for (const win of among) {
      if (win.minimized) continue;
      if (!top || win.z > top.z) top = win;
    }
    return top;
  }

  /** The window that the address and the tab title belong to. The PRs and the
   * projects have no page of their own, so what is behind them keeps both. */
  function pageWindow(): Win | null {
    return topWindow(
      state.windows.filter((w) => w.kind !== 'prs' && w.kind !== 'project'),
    );
  }

  /** Whether the top-most window is maximized. False when there is none. */
  function isTopMaximized(): boolean {
    return Boolean(topWindow()?.restoreGeom);
  }

  /**
   * The bands the home window stays out of: down to the bottom of the profile
   * card, up from the top of the footer, and right to the edge of the card,
   * which has the project icons on its left. Measured rather than assumed,
   * because the card grows when its links wrap (viewports up to 900px wide).
   * Layout offsets are used instead of getBoundingClientRect() so the card's
   * enter animation, a transform, doesn't skew the result.
   */
  function termInsets(): TermInsets {
    const card = desktopEl.querySelector<HTMLElement>(
      '.retro-terminal-profile',
    );
    const footer = desktopEl.querySelector<HTMLElement>(
      '.retro-terminal-footer',
    );
    return {
      top: card?.offsetParent
        ? card.offsetTop + card.offsetHeight + TERM_INSET_GAP
        : WINDOW_EDGE_MARGIN,
      bottom: footer?.offsetParent
        ? desktopEl.clientHeight - footer.offsetTop + TERM_INSET_GAP
        : WINDOW_EDGE_MARGIN,
      left: card?.offsetParent ? card.offsetLeft : WINDOW_EDGE_MARGIN,
    };
  }

  function defaultGeom(id: string): WinGeom {
    const kind = kindOf(id);
    if (kind === 'term') return termGeom(vw(), vh(), posts, termInsets());
    if (kind === 'show') return showGeom(vw(), vh());
    if (kind === 'prs') return prsGeom(vw(), vh());
    if (kind === 'gh') return githubGeom(vw(), vh());
    if (kind === 'project') return projectGeom(vw(), vh());
    if (kind === 'not-found') return notFoundGeom(vw(), vh());
    return legalGeom(vw(), vh());
  }

  /** Apply a single window's geometry + z to the DOM (used during drag). */
  function applyGeom(win: Win) {
    win.el.style.zIndex = String(100 + win.z);
    if (isPhone()) {
      win.el.style.left = '';
      win.el.style.top = '';
      win.el.style.width = '';
      win.el.style.height = '';
      return;
    }
    win.el.style.left = `${win.geom.x}px`;
    win.el.style.top = `${win.geom.y}px`;
    win.el.style.width = `${win.geom.w}px`;
    win.el.style.height = `${win.geom.h}px`;
  }

  function startGeometryMotion(
    win: Win,
    animations: Animation[],
    onFinish?: () => void,
  ) {
    const motion: GeometryMotion = {
      animations,
      finish: () => {
        if (win.geometryMotion !== motion) return;
        win.geometryMotion = null;
        onFinish?.();
      },
    };
    animations[0].id = WINDOW_GEOMETRY_ANIMATION_ID;
    animations[0].addEventListener('finish', motion.finish, { once: true });
    animations[0].addEventListener(
      'cancel',
      () => {
        if (win.geometryMotion === motion) win.geometryMotion = null;
      },
      { once: true },
    );
    win.geometryMotion = motion;
  }

  function animateGeometryFade(win: Win) {
    startGeometryMotion(
      win,
      [
        win.el.animate([{ opacity: 0.85 }, { opacity: 1 }], {
          duration: 160,
          easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
        }),
      ],
    );
  }

  function animateGeometryChange(
    win: Win,
    from: DOMRect,
    to: DOMRect,
    expanding: boolean,
    onFinish?: () => void,
  ) {
    const outer = expanding ? to : from;
    const inner = expanding ? from : to;
    const top = Math.max(0, inner.top - outer.top);
    const right = Math.max(0, outer.right - inner.right);
    const bottom = Math.max(0, outer.bottom - inner.bottom);
    const left = Math.max(0, inner.left - outer.left);
    const widthDelta = left + right;
    const inset = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
    const frames = (collapsed: Keyframe, expanded: Keyframe) =>
      expanding ? [collapsed, expanded] : [expanded, collapsed];
    const options: KeyframeAnimationOptions = {
      duration: 240,
      easing: 'cubic-bezier(0.77, 0, 0.175, 1)',
    };
    const animations = [
      win.el.animate(
        frames({ clipPath: inset }, { clipPath: 'inset(0px)' }),
        options,
      ),
    ];

    const titlebar = win.el.querySelector('.retro-terminal-titlebar');
    if (titlebar) {
      animations.push(
        titlebar.animate(
          frames(
            { transform: `translate(${left}px, ${top}px)` },
            { transform: 'none' },
          ),
          options,
        ),
      );
    }
    const closeControl = win.el.querySelector('.retro-terminal-close');
    if (closeControl) {
      animations.push(
        closeControl.animate(
          frames(
            { transform: `translateX(${-widthDelta}px)` },
            { transform: 'none' },
          ),
          options,
        ),
      );
    }
    const status = win.el.querySelector('.retro-terminal-status');
    if (status) {
      animations.push(
        status.animate(
          frames(
            { transform: `translate(${left}px, ${-bottom}px)` },
            { transform: 'none' },
          ),
          options,
        ),
      );
    }
    const statusHint = win.el.querySelector('.retro-terminal-status-hint');
    if (statusHint) {
      animations.push(
        statusHint.animate(
          frames(
            { transform: `translateX(${-widthDelta}px)` },
            { transform: 'none' },
          ),
          options,
        ),
      );
    }

    startGeometryMotion(win, animations, onFinish);
  }

  /** The single reconcile point: state → DOM. Idempotent. */
  function render() {
    const phone = isPhone();
    const coveringZ = phone
      ? null
      : (state.windows
          .filter((win) => !win.minimized && win.restoreGeom !== null)
          .reduce<number | null>(
            (highest, win) => Math.max(highest ?? win.z, win.z),
            null,
          ) ?? null);
    const coveringWindow =
      coveringZ === null
        ? null
        : (state.windows.find((win) => win.z === coveringZ) ?? null);
    const activeWindow =
      document.activeElement instanceof Element
        ? windowFromEvent(document.activeElement)
        : null;
    if (
      coveringWindow &&
      (!activeWindow || activeWindow.z < coveringWindow.z)
    ) {
      focusWindow(coveringWindow);
    }
    for (const win of state.windows) {
      const maximized = !phone && win.restoreGeom !== null;
      win.el.classList.remove('retro-terminal-window--ssr');
      win.el.classList.toggle(
        'retro-terminal-window--minimized',
        win.minimized,
      );
      win.el.classList.toggle(
        'retro-terminal-window--maximized',
        maximized,
      );
      win.el.setAttribute('aria-hidden', win.minimized ? 'true' : 'false');
      win.el.setAttribute(
        'aria-roledescription',
        maximized ? 'Maximized window' : 'Window',
      );
      // Out of reach of the keyboard, like behind a maximized window.
      const isHidden =
        !phone &&
        state.windows.some(
          (other) =>
            !other.minimized &&
            other.z > win.z &&
            hidesAll(other.geom, win.geom),
        );
      win.el.toggleAttribute(
        'inert',
        isHidden || (coveringZ !== null && win.z < coveringZ),
      );
      if (phone) win.el.removeAttribute('aria-keyshortcuts');
      else win.el.setAttribute('aria-keyshortcuts', 'Alt+Enter');
      applyGeom(win);
      const active = win.id === state.focusedId && !win.minimized;
      win.el.classList.toggle('retro-terminal-window--active', active);
      const titlebar = win.el.querySelector('.retro-terminal-titlebar');
      titlebar?.classList.toggle('retro-terminal-titlebar--active', active);
      if (phone) titlebar?.removeAttribute('title');
      else {
        titlebar?.setAttribute(
          'title',
          `Double-click to ${maximized ? 'restore' : 'maximize'} (Alt+Enter)`,
        );
      }
    }
    desktopEl.classList.toggle(
      'retro-terminal-desktop--empty',
      !state.windows.some((w) => !w.minimized),
    );    // Mobile CSS hides the reader-mode pill while a post window is the
    // displayed (focused) window — see .retro-terminal-desktop--show-active
    // in retro.css.
    const focusedWin = state.focusedId ? winById(state.focusedId) : null;
    desktopEl.classList.toggle(
      'retro-terminal-desktop--show-active',
      focusedWin?.kind === 'show' && !focusedWin.minimized,
    );

    const hasMaximizedWindow = coveringZ !== null;
    desktopEl.classList.toggle(
      'retro-terminal-desktop--window-maximized',
      hasMaximizedWindow,
    );
    ensureLauncher();
    for (const el of desktopEl.querySelectorAll<HTMLElement>(
      '.retro-terminal-profile, .retro-terminal-profile-toggle, .retro-terminal-profile-icon, .retro-terminal-projects, .retro-terminal-footer, .retro-terminal-launcher, [data-reader-mode]',
    )) {
      el.toggleAttribute('inert', hasMaximizedWindow);
    }
    syncTitle();
    syncHeadings();
  }

  function toggleMaximize(win: Win, options?: { animate?: boolean }) {
    if (isPhone() || win.minimized) return;

    finishGeometryMotion(win);
    const shouldAnimate = options?.animate !== false;
    const reduceMotion = matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;

    if (!shouldAnimate || reduceMotion) {
      if (win.restoreGeom) {
        win.geom = win.restoreGeom;
        win.restoreGeom = null;
      } else {
        win.restoreGeom = { ...win.geom };
        win.geom = maximizedGeom();
      }
      render();
      persistMaximized(win.restoreGeom !== null);
      if (shouldAnimate) animateGeometryFade(win);
      return;
    }

    if (win.restoreGeom) {
      const target = { ...win.restoreGeom };
      const from = win.el.getBoundingClientRect();
      const to = new DOMRect(target.x, target.y, target.w, target.h);
      animateGeometryChange(win, from, to, false, () => {
        win.geom = target;
        win.restoreGeom = null;
        render();
        persistMaximized(false);
      });
    } else {
      const from = win.el.getBoundingClientRect();
      win.restoreGeom = { ...win.geom };
      win.geom = maximizedGeom();
      render();
      persistMaximized(true);
      animateGeometryChange(
        win,
        from,
        win.el.getBoundingClientRect(),
        true,
      );
    }
  }

  /** The visible scroll container of a window, if it has one. */
  function scrollerOf(win: Win): HTMLElement | null {
    for (const el of win.el.querySelectorAll<HTMLElement>(SCROLLER_SELECTOR)) {
      if (el.getClientRects().length > 0) return el;
    }
    return null;
  }

  /**
   * Move DOM focus into a window. Focus goes to the scroll container rather
   * than the frame: a browser scrolls from the focused element up through its
   * ancestors, and the scroller is a descendant of the frame. With the frame
   * focused, Space, Page Up/Down, Home/End and the arrow keys had nothing to
   * scroll. `tabindex="-1"` keeps the scroller out of the Tab order while
   * letting scripts and clicks inside the content focus it.
   */
  function focusWindow(win: Win) {
    const scroller = scrollerOf(win);
    if (scroller && !scroller.hasAttribute('tabindex')) scroller.tabIndex = -1;
    (scroller ?? win.el).focus({ preventScroll: true });
  }

  /** Replacing a window's body removes the scroller that held focus, which
   * drops focus to <body>. Put it back if the window is still the focused one. */
  function restoreWindowFocus(win: Win) {
    if (state.focusedId !== win.id) return;
    const active = document.activeElement;
    if (!active || active === document.body || active === win.el) {
      focusWindow(win);
    }
  }

  /**
   * Tab title tracks the window in the address (RetroTerminal.tsx parity). The
   * home window has no title of its own: it is the homepage's content, but also
   * what a tag page shows in terminal mode. While the URL is still the one the page
   * loaded with, it keeps the title the server sent.
   */
  function syncTitle() {
    const top = pageWindow();
    let title =
      location.pathname === archive.path ? archive.title : HOME_TITLE;
    if (top?.id === 'not-found') title = '404 — Page Not Found';
    else if (top?.id === 'legal:disclaimer') {
      title = 'Disclaimer | Nicolas Charpentier';
    } else if (top?.id === 'legal:privacy-policy') {
      title = 'Privacy Policy | Nicolas Charpentier';
    } else if (top?.id === 'legal:contact') {
      title = 'Contact | Nicolas Charpentier';
    } else if (top?.id === GITHUB_ID) {
      title = 'Contributions | Nicolas Charpentier';
    } else if (top?.id.startsWith('show:')) {
      const post = posts.find((p) => p.slug === top.id.slice(5));
      if (post) title = `${post.title} | Nicolas Charpentier`;
    }
    if (document.title !== title) document.title = title;
  }

  /** The page's H1 is the title of the window in front. */
  function syncHeadings() {
    const top = topWindow();
    for (const win of state.windows) {
      win.el
        .querySelector('h1, h2')
        ?.setAttribute('aria-level', win === top ? '1' : '2');
    }
  }

  function syncUrl(mode: 'push' | 'replace') {
    const top = pageWindow();
    const url = new URL(top ? urlOf(top.id) : archive.url, location.origin);
    if (url.pathname === location.pathname) return;
    history[mode === 'push' ? 'pushState' : 'replaceState']({}, '', url);
    // render() ran before the URL changed, and the title depends on both.
    syncTitle();
  }

  /**
   * The desktop's links stay out of the Tab order while a window hides them,
   * so keyboard focus never disappears. Done on the Tab key, because windows
   * move in many ways. Not `inert`: that would last until the next Tab, and a
   * mouse can uncover a link before that.
   */
  function skipCoveredLinks() {
    for (const link of desktopEl.querySelectorAll<HTMLElement>(
      '.retro-terminal-profile a, .retro-terminal-projects a, .retro-terminal-footer a',
    )) {
      if (isCovered(link)) link.tabIndex = -1;
      else link.removeAttribute('tabindex');
    }
  }

  /** When no window can take focus, park it on the launcher or reader-mode
   * button so keyboard focus never falls back to <body>. */
  function focusFallback() {
    const launcher = desktopEl.querySelector<HTMLElement>(
      '.retro-terminal-launcher',
    );
    const readerBtn = desktopEl.querySelector<HTMLElement>('[data-reader-mode]');
    (launcher ?? readerBtn)?.focus({ preventScroll: true });
  }

  /**
   * Take a window to the heading its link named: scroll to it and continue
   * from there on the keyboard. Unlike the browser's own jump, it only looks
   * inside the window (two open posts can share a heading id) and only moves
   * the window's scroller (scrollIntoView() also scrolls the desktop when the
   * window hangs off its edge). The hash stays pending until the heading can
   * be scrolled to: openPartialWindow calls this again once the content is in,
   * and enterWindow() once a window that loaded in the background is visible
   * (the phone layout hides every window but the focused one).
   *
   * A window that is visible behind another one scrolls right away. Waiting
   * for focus would scroll it under the pointer on the click that focuses it.
   */
  function revealHash(win: Win) {
    const id = idFromHash(win.hash);
    const heading = id
      ? win.el.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
      : null;
    const scroller = scrollerOf(win);
    if (!heading || !scroller) return;
    const { hash } = win;
    win.hash = '';
    // Layout offsets, not getBoundingClientRect(): the window may still be
    // scaling in (spawn animation), which would skew a measured distance.
    let top = -scroller.offsetTop;
    let el: Element | null = heading;
    while (el instanceof HTMLElement && el !== scroller.offsetParent) {
      top += el.offsetTop;
      el = el.offsetParent;
    }
    scroller.scrollTop = top;
    if (state.focusedId !== win.id) return;
    if (location.hash !== hash) history.replaceState({}, '', hash);
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  /** Move into a window that has just come to the front. Call it after
   * syncUrl(), which would drop the hash of a heading revealed here. */
  function enterWindow(win: Win) {
    focusWindow(win);
    revealHash(win);
  }

  /** Focus a window, restoring it if minimized. */
  function focus(win: Win, options?: { silentUrl?: boolean }) {
    const changed = state.focusedId !== win.id || win.minimized;
    win.minimized = false;
    state.focusedId = win.id;
    win.z = nextZ();
    render();
    persistMaximized(win.restoreGeom !== null);
    if (changed && !options?.silentUrl) syncUrl('replace');
    enterWindow(win);
  }

  function minimize(win: Win) {
    win.minimized = true;
    const wasFocused = state.focusedId === win.id;
    if (wasFocused) state.focusedId = topWindow()?.id ?? null;
    render();
    persistMaximized(isTopMaximized());
    syncUrl('replace');
    if (wasFocused) {
      const top = state.focusedId ? winById(state.focusedId) : null;
      if (top) enterWindow(top);
      else focusFallback();
    }
  }

  function close(win: Win) {
    // The term window is home — closing it soft-minimizes (shows the
    // launcher) rather than destroying it, so it restores without a reload.
    if (win.kind === 'term') {
      minimize(win);
      return;
    }
    state.windows = state.windows.filter((w) => w !== win);
    win.el.remove();
    // Astro islands that left the page wait for this event of Astro's router to
    // unmount, and stay in memory until then. There is no router here.
    document.dispatchEvent(new Event('astro:after-swap'));
    if (state.focusedId === win.id) state.focusedId = null;
    const top = topWindow();
    if (top) {
      state.focusedId = top.id;
      top.z = nextZ();
    }
    render();
    persistMaximized(isTopMaximized());
    syncUrl('replace');
    // Restore focus to whatever opened this window (e.g. the term-log row),
    // falling back to the new top window — important for keyboard users.
    let restoredOpenerFocus = false;
    if (
      win.opener?.isConnected &&
      win.opener.offsetParent !== null &&
      !win.opener.closest('[inert]') &&
      !isCovered(win.opener)
    ) {
      // Within its own scroller: the desktop itself doesn't scroll.
      win.opener.scrollIntoView({ block: 'nearest' });
      win.opener.focus({ preventScroll: true });
      restoredOpenerFocus = document.activeElement === win.opener;
    }
    if (!restoredOpenerFocus && top) {
      enterWindow(top);
    } else if (!restoredOpenerFocus) {
      focusFallback();
    }
  }

  /** Cycle focus across VISIBLE windows in stable creation order (F6);
   * minimized windows are skipped rather than popped back open. */
  function cycleWindows(dir: 1 | -1) {
    const visible = state.windows.filter((w) => !w.minimized);
    if (visible.length < 2) return;
    const idx = visible.findIndex((w) => w.id === state.focusedId);
    // If focus isn't on a visible window, start from the first.
    const from = idx < 0 ? 0 : idx;
    const next = visible[(from + dir + visible.length) % visible.length];
    focus(next);
  }

  function registerServerWindow(el: HTMLElement): Win {
    const id = el.dataset.retroWindowId ?? '';
    const kind = kindOf(id);
    // The active one is served as the page itself: see Window.astro.
    setWindowRole(el, id);
    const initialGeom = defaultGeom(id);
    // The term window is home: it must never load maximized, or it would
    // cover the About panel on first paint. Post windows still restore the
    // stored maximized state (a maximized post covering About is fine).
    const maximized = state.maximized && kind !== 'term';
    const win: Win = {
      id,
      kind,
      el,
      url: urlOf(id),
      geom: maximized ? maximizedGeom() : initialGeom,
      z: nextZ(),
      chosenGeom: {},
      minimized: false,
      restoreGeom: maximized ? initialGeom : null,
      geometryMotion: null,
      opener: null,
      hash: '',
    };
    state.windows.push(win);
    return win;
  }

  // --- Client-opened window frames (twin of Window.astro) ---
  function buildFrame(id: string, title: string): Win {
    const initialGeom = defaultGeom(id);
    const inheritMaximized = isTopMaximized();
    const el = document.createElement('div');
    el.className = 'retro-terminal-window';
    el.dataset.retroWindowId = id;
    setWindowRole(el, id);
    el.innerHTML = frameTitlebar(id, title) + FRAME_RESIZE;
    const readerBtn = desktopEl.querySelector('[data-reader-mode]');
    desktopEl.insertBefore(el, readerBtn);
    const win: Win = {
      id,
      kind: kindOf(id),
      el,
      url: urlOf(id),
      geom: inheritMaximized ? maximizedGeom() : initialGeom,
      z: nextZ(),
      chosenGeom: {},
      minimized: false,
      restoreGeom: inheritMaximized ? initialGeom : null,
      geometryMotion: null,
      opener:
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
      hash: '',
    };
    state.windows.push(win);
    return win;
  }

  async function openPartialWindow(
    id: string,
    partialPath: string,
    statusHtml: string,
    hash = '',
  ) {
    const existing = winById(id);
    if (existing) {
      // A window left in an error state (a prior fetch failed) is discarded so
      // this open re-attempts the fetch instead of just re-focusing the error.
      if (existing.el.dataset.error) {
        state.windows = state.windows.filter((w) => w !== existing);
        existing.el.remove();
        if (state.focusedId === id) state.focusedId = null;
      } else {
        existing.hash = hash;
        focus(existing);
        if (hash) history.replaceState({}, '', hash);
        return;
      }
    }
    const title = windowTitle(id, posts);
    const win = buildFrame(id, title);
    win.hash = hash;
    // The window's heading until its content, which has its own, is there.
    const heading = document.createElement('h1');
    heading.className = 'sr-only';
    heading.textContent = title;
    setBody(win.el, heading, SKELETON);
    focus(win, { silentUrl: true });
    syncUrl('push');
    if (hash) history.replaceState({}, '', hash);
    // Closed while loading, and maybe reopened as another window since.
    const isStale = () => winById(id) !== win;
    try {
      const response = await fetch(partialPath);
      if (!response.ok) throw new Error(String(response.status));
      // Unlike with DOMParser, scripts in here run once they are in the page.
      // The interactive examples (Astro islands) of a post start with them.
      const content = document
        .createRange()
        .createContextualFragment(await response.text());
      if (isStale()) return;
      const root = content.querySelector('[data-window-content]');
      if (!root) throw new Error('malformed partial');
      setBody(win.el, root, statusHtml);
      syncHeadings();
      restoreWindowFocus(win);
      // Let the page-level enhancers decorate the adopted content (copy
      // buttons, Giscus) — they ran for the page before it was there.
      document.dispatchEvent(
        new CustomEvent('os:window-opened', { detail: { root: win.el } }),
      );
      revealHash(win);
    } catch {
      if (isStale()) return;
      win.el.dataset.error = '1';
      setBody(
        win.el,
        heading,
        '<div class="retro-terminal-show-scroll"><div class="retro-terminal-show-meta">error: could not load — reopen to retry</div></div>',
      );
      syncHeadings();
      restoreWindowFocus(win);
    }
  }

  function openShow(slug: string, hash = '') {
    const post = posts.find((p) => p.slug === slug);
    const branch = post ? branchOf(post) : undefined;
    void openPartialWindow(
      `show:${slug}`,
      `/blog/${slug}/content`,
      `<div class="retro-terminal-status"><span>branch <b>${branch ? `refs/heads/${branch}` : 'main'}</b></span><span class="retro-terminal-status-hint" data-show-status-hint aria-live="polite">c copy markdown · esc close</span></div>`,
      hash,
    );
  }

  function openLegal(variant: LegalWindowVariant) {
    void openPartialWindow(
      `legal:${variant}`,
      `/partials/legal-${variant}`,
      `<div class="retro-terminal-status"><span><b>${variant}</b></span><span class="retro-terminal-status-hint">esc close · drag ◢ to resize</span></div>`,
    );
  }

  function openPrs() {
    const existing = winById('latest-prs');
    if (existing) {
      focus(existing);
      return;
    }
    const win = buildFrame('latest-prs', windowTitle('latest-prs', posts));
    const body = document.createElement('div');
    body.className = 'retro-terminal-prs-window';
    body.innerHTML = `
      <div class="retro-terminal-prs-toolbar">
        <h1>latest open source contributions</h1>
        <a href="https://prs.charpeni.com" target="_blank" rel="noopener noreferrer">Open latest PRs ↗</a>
      </div>
      <div class="retro-terminal-prs-list"><div class="retro-terminal-prs-message">Fetching recent pull requests...</div></div>`;
    setBody(win.el, body);
    focus(win, { silentUrl: true });
    const list = body.querySelector('.retro-terminal-prs-list');
    fetch('/api/latestPrs')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('bad'))))
      .then((data: { prs: Array<Record<string, string | number>> }) => {
        if (!list) return;
        list.innerHTML = '';
        for (const pr of data.prs) {
          const row = document.createElement('a');
          row.className = 'retro-terminal-prs-row';
          row.href = String(pr.url);
          row.target = '_blank';
          row.rel = 'noopener noreferrer';
          const number = document.createElement('span');
          number.className = 'retro-terminal-prs-number';
          number.textContent = String(pr.number);
          const copy = document.createElement('span');
          copy.className = 'retro-terminal-prs-copy';
          const title = document.createElement('span');
          title.className = 'retro-terminal-prs-title';
          title.textContent = String(pr.title);
          const repo = document.createElement('span');
          repo.className = 'retro-terminal-prs-repo';
          repo.textContent = `${pr.repo} · ${formatIsoDate(String(pr.publishedAt))}`;
          copy.append(title, repo);
          row.append(number, copy);
          list.appendChild(row);
        }
      })
      .catch(() => {
        if (list) {
          list.innerHTML =
            '<div class="retro-terminal-prs-message">Could not load the feed. Use the external link above.</div>';
        }
      });
  }

  /** The content comes with the page, in a template (ProjectIcons.astro). */
  function openProject(id: string) {
    const winId = projectWinId(id);
    const existing = winById(winId);
    if (existing) {
      focus(existing);
      return;
    }
    const template = desktopEl.querySelector<HTMLTemplateElement>(
      `[data-project-window="${CSS.escape(id)}"]`,
    );
    if (!template) return;
    const win = buildFrame(winId, windowTitle(winId, posts));
    setBody(
      win.el,
      document.importNode(template.content, true).firstElementChild!,
      `<div class="retro-terminal-status"><span><b>${escapeHtml(id)}</b></span><span class="retro-terminal-status-hint">esc close · drag ◢ to resize</span></div>`,
    );
    applyPackageManager(win.el);
    focus(win, { silentUrl: true });
  }

  function openGithub() {
    void openPartialWindow(
      GITHUB_ID,
      '/partials/github-profile',
      '<div class="retro-terminal-status"><span><b>contributions</b> · by year</span><span class="retro-terminal-status-hint">esc close · drag ◢ to resize</span></div>',
    );
  }

  function ensureLauncher() {
    const termVisible = state.windows.some(
      (w) => w.kind === 'term' && !w.minimized,
    );
    const existing = desktopEl.querySelector('.retro-terminal-launcher');
    if (termVisible) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'retro-terminal-launcher';
    launcher.setAttribute('aria-label', 'Open blog archive terminal');
    launcher.innerHTML = `
      <span class="retro-terminal-launcher-glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="m6 9 3 3-3 3"/><path d="M13 15h4"/></svg>
      </span>
      <span class="retro-terminal-launcher-label">archive agent</span>`;
    launcher.addEventListener('click', () => {
      const term = winById('term');
      if (term) focus(term); // restore the minimized term — no reload
      else location.assign('/');
    });
    desktopEl.appendChild(launcher);
  }

  /** Mobile About panel open/close — one place owns the class/aria/label
   * sync so the default-open path and the tap toggle can't drift. */
  function setProfileOpen(open: boolean) {
    desktopEl.classList.toggle('retro-terminal-desktop--profile-open', open);
    desktopEl
      .querySelector('#retro-mobile-profile')
      ?.classList.toggle('retro-terminal-profile--mobile-open', open);
    const toggle = desktopEl.querySelector('[data-profile-toggle]');
    toggle?.setAttribute('aria-expanded', String(open));
    const label = toggle?.querySelector('[data-profile-label]');
    if (label) label.textContent = open ? 'Close [-]' : 'About [+]';
  }

  // --- Term cursor ---
  // `moveFocus` moves DOM focus onto the selected row (roving focus for
  // keyboard nav), so screen readers announce it naturally and focus stays in
  // sync with the visual cursor. Not used on the initial seed or mouse-select.
  function setCursor(
    next: number,
    options?: { scroll?: boolean; moveFocus?: boolean },
  ) {
    state.cursor = clampCursor(next, logPosts.length);
    for (const row of rowEls) {
      const selected = Number(row.dataset.logIndex) === state.cursor;
      row.classList.toggle('retro-terminal-row--selected', selected);
      if (selected) {
        row.setAttribute('aria-current', 'true');
        if (options?.moveFocus) row.focus();
        else if (options?.scroll !== false) {
          row.scrollIntoView({ block: 'nearest' });
        }
      } else {
        row.removeAttribute('aria-current');
      }
    }
    const display = desktopEl.querySelector('[data-cursor-display]');
    if (display) {
      display.textContent = String(state.cursor + 1).padStart(2, '0');
    }
    const branchDisplay = desktopEl.querySelector('[data-status-branch]');
    if (branchDisplay) {
      const post = logPosts[state.cursor];
      branchDisplay.textContent = (post && branchOf(post)) || 'main';
    }
    const selectedDisplay = desktopEl.querySelector('[data-status-selected]');
    if (selectedDisplay) {
      selectedDisplay.textContent = String(state.cursor + 1);
    }
    if (!isTagPage) persistState();
  }

  // The page can be older than the end of a badge.
  for (const badge of desktopEl.querySelectorAll<HTMLElement>(
    '[data-new-until]',
  )) {
    if (Date.now() >= Date.parse(badge.dataset.newUntil!)) badge.remove();
  }

  // --- Adopt server-rendered windows ---
  for (const el of desktopEl.querySelectorAll<HTMLElement>(
    '.retro-terminal-window',
  )) {
    registerServerWindow(el);
  }
  {
    const activeEl = desktopEl.querySelector<HTMLElement>(
      '.retro-terminal-window--active',
    );
    const active = activeEl?.dataset.retroWindowId
      ? winById(activeEl.dataset.retroWindowId)
      : null;
    if (active) {
      state.focusedId = active.id;
      active.z = nextZ();
    }
  }

  // Initial cursor: a deep-linked post wins over the stored cursor.
  {
    const match = location.pathname.match(/^\/blog\/([^/.]+)$/);
    let initial = match ? logPosts.findIndex((p) => p.slug === match[1]) : -1;
    if (
      initial < 0 &&
      !isTagPage &&
      typeof storedState.cursor === 'number' &&
      storedState.cursor >= 0 &&
      storedState.cursor < logPosts.length
    ) {
      initial = storedState.cursor;
    }
    setCursor(Math.max(0, initial), { scroll: false });
  }

  render();

  // The browser has already jumped to the heading of a deep link, but not
  // after a reload, and it left keyboard focus behind.
  {
    const win = state.focusedId ? winById(state.focusedId) : null;
    if (win && location.hash) {
      win.hash = location.hash;
      revealHash(win);
    }
  }

  // On phones with enough vertical room, start with the About panel
  // expanded instead of hiding the bio behind a tap.
  if (isPhone() && vh() >= PROFILE_AUTO_EXPAND_MIN_VH) {
    setProfileOpen(true);
  }

  // --- Events ---
  function windowFromEvent(target: Element): Win | null {
    const el = target.closest<HTMLElement>('[data-retro-window-id]');
    return el?.dataset.retroWindowId
      ? (winById(el.dataset.retroWindowId) ?? null)
      : null;
  }

  /** What pressed last, for browsers whose click events don't say. */
  let pressedWith = '';

  // A row that opens at the first tap still gets the second one of a double tap,
  // which would follow a link in the new window, or bring the archive back in
  // front of it. Capturing on the shell keeps all of its events from the
  // desktop's handlers, and from moving the focus. The press decides for the
  // whole tap, however late it is released.
  let isSecondTap = false;
  for (const type of [
    'pointerdown',
    'mousedown',
    'click',
    'dblclick',
  ] as const) {
    shellEl.addEventListener(
      type,
      (event) => {
        if (type === 'pointerdown') {
          const { at, x, y } = rowOpened;
          isSecondTap =
            event.timeStamp - at <= DOUBLE_TAP_MS &&
            // Farther away it is a tap of its own, such as one on Close.
            Math.hypot(event.clientX - x, event.clientY - y) <= 48;
        }
        // Clicks from the keyboard have no press, and a detail of 0.
        if (!isSecondTap || (type === 'click' && event.detail === 0)) return;
        // Cancelling pointerdown would skip mousedown, but not its focus change.
        if (type !== 'pointerdown') event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  }

  desktopEl.addEventListener('pointerdown', (event) => {
    pressedWith = event.pointerType;
    const target = event.target as Element;
    const win = windowFromEvent(target);
    if (!win) return;
    if (state.focusedId !== win.id) {
      focus(win);
    } else {
      win.z = nextZ();
      applyGeom(win);
    }

    if (target.closest('.retro-terminal-close')) {
      return;
    }

    if (
      target.closest('.retro-terminal-titlebar') &&
      !isPhone() &&
      !win.restoreGeom
    ) {
      finishGeometryMotion(win);
      const origin = { ...win.geom };
      trackDrag(event, (dx, dy) => {
        const position = clampMove(origin, dx, dy, vw(), vh());
        Object.assign(win.geom, position);
        Object.assign(win.chosenGeom, position);
        applyGeom(win);
      }, render);
    } else if (
      target.closest('.retro-terminal-resize') &&
      !isPhone() &&
      !win.restoreGeom
    ) {
      finishGeometryMotion(win);
      const origin = { ...win.geom };
      event.preventDefault();
      trackDrag(event, (dx, dy) => {
        Object.assign(win.geom, clampResize(origin, dx, dy, vw(), vh(), win.id));
        win.chosenGeom = { ...win.geom };
        applyGeom(win);
      }, render);
    }
  });

  desktopEl.addEventListener('click', (event) => {
    const target = event.target as Element;

    const closeButton = target.closest('.retro-terminal-close');
    if (closeButton) {
      const win = windowFromEvent(closeButton);
      if (win) close(win);
      return;
    }

    // Archive rows and the legal / PRs / contributions links are anchors:
    // let a modified click open them the way the browser normally would.
    if (!isPlainClick(event) && target.closest('a[href]')) return;

    const legalLink = target.closest<HTMLElement>('[data-open-legal]');
    if (legalLink) {
      event.preventDefault();
      openLegal(legalLink.dataset.openLegal as LegalWindowVariant);
      return;
    }

    if (target.closest('[data-open-prs]')) {
      event.preventDefault();
      openPrs();
      return;
    }

    const projectLink = target.closest<HTMLElement>('[data-open-project]');
    if (projectLink) {
      event.preventDefault();
      openProject(projectLink.dataset.openProject ?? '');
      return;
    }

    if (target.closest('[data-open-github]')) {
      event.preventDefault();
      openGithub();
      return;
    }

    if (target.closest('[form="reader-mode"]')) {
      event.preventDefault();
      // The page that comes next is the one in the address.
      const win = state.windows.find((w) => w.url === location.pathname);
      const scroller = win && scrollerOf(win);
      if (scroller) savePlace(scroller);
      document.cookie = 'retro-os=0; path=/; max-age=31536000; samesite=lax';
      location.reload();
      return;
    }

    const profileToggle = target.closest('[data-profile-toggle]');
    if (profileToggle) {
      setProfileOpen(
        !desktopEl.classList.contains('retro-terminal-desktop--profile-open'),
      );
      return;
    }

    const copyMobile = target.closest<HTMLButtonElement>(
      '[data-copy-markdown]',
    );
    if (copyMobile) {
      const win = windowFromEvent(copyMobile);
      copyMarkdown(
        copyMobile.dataset.copyMarkdown ?? '',
        win?.el.querySelector('[data-show-status-hint]') ?? null,
        copyMobile,
      );
      return;
    }

    const row = target.closest<HTMLElement>('[data-log-index]');
    if (row) {
      event.preventDefault();
      const index = Number(row.dataset.logIndex);
      setCursor(index);
      // Selecting first and opening on a double click is a mouse convention. A
      // tap opens the post, whatever the screen size.
      const pointer = (event as PointerEvent).pointerType || pressedWith;
      if (isPhone() || pointer === 'touch' || pointer === 'pen') {
        rowOpened = { at: event.timeStamp, x: event.clientX, y: event.clientY };
        openShow(row.dataset.logSlug ?? '');
      }
      return;
    }
  });

  desktopEl.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    if (input.closest('[data-package-manager]')) {
      choosePackageManager(input.value, desktopEl);
    } else if (input.closest('[data-command-picker]')) {
      showCommand(input);
    }
  });

  // The arrow keys move on from the selected row, so the selection follows
  // keyboard focus: a row reached with Tab becomes the selected one. The mouse
  // focuses rows too, but its clicks decide for themselves (a modified click
  // must not select).
  desktopEl.addEventListener('focusin', (event) => {
    const row = (event.target as Element).closest<HTMLElement>(
      '[data-log-index]',
    );
    if (!row?.matches(':focus-visible')) return;
    const index = Number(row.dataset.logIndex);
    if (index !== state.cursor) setCursor(index, { scroll: false });
  });

  desktopEl.addEventListener('dblclick', (event) => {
    const target = event.target as Element;
    const row = target.closest<HTMLElement>('[data-log-index]');
    if (row) {
      if (!isPlainClick(event)) return;
      event.preventDefault();
      openShow(row.dataset.logSlug ?? '');
      return;
    }
    if (
      target.closest('.retro-terminal-titlebar') &&
      !target.closest('.retro-terminal-close')
    ) {
      const win = windowFromEvent(target);
      if (win) {
        event.preventDefault();
        toggleMaximize(win);
      }
    }
  });

  // Intercept internal post links anywhere in the shell (incl. adopted
  // article content) — open windows instead of navigating.
  shellEl.addEventListener(
    'click',
    (event) => {
      if (event.defaultPrevented || !isPlainClick(event)) return;
      const anchor = (event.target as Element).closest<HTMLAnchorElement>(
        'a[href]',
      );
      if (!anchor || anchor.closest('[data-log-index]')) return;
      const href = anchor.getAttribute('href') ?? '';
      // Legal cross-links (e.g. the privacy body linking the disclaimer)
      // open the sibling window in place (LegalWindow.tsx parity).
      const legal = href.match(/^\/(disclaimer|privacy-policy|contact)$/);
      if (legal) {
        event.preventDefault();
        openLegal(legal[1] as LegalWindowVariant);
        return;
      }
      if (href === '/contributions') {
        event.preventDefault();
        openGithub();
        return;
      }
      const post = parsePostLink(href);
      if (!post) return;
      event.preventDefault();
      openShow(post.slug, post.hash);
    },
    true,
  );

  document.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;

    if (event.key === 'Tab') skipCoveredLinks();

    if (event.altKey && event.key === 'Enter') {
      const targetWin =
        target instanceof Element ? windowFromEvent(target) : null;
      if (targetWin && !isPhone()) {
        event.preventDefault();
        if (state.focusedId !== targetWin.id) focus(targetWin);
        toggleMaximize(targetWin, { animate: false });
        return;
      }
    }

    // The package manager picker only needs the arrow keys.
    if (
      (target.matches('input, textarea') &&
        !target.closest('[data-command-picker]')) ||
      target.isContentEditable
    ) {
      return;
    }

    // F6 / Shift+F6 cycles focus across open windows (standard pane-cycle
    // key) — keyboard users can reach any window regardless of DOM order.
    if (event.key === 'F6') {
      event.preventDefault();
      cycleWindows(event.shiftKey ? -1 : 1);
      return;
    }

    if (event.key === 'Escape') {
      const win = state.focusedId ? winById(state.focusedId) : null;
      // Escape closes the focused window (production parity: the term
      // included — close() soft-minimizes it, revealing the launcher).
      if (win) {
        event.preventDefault();
        close(win);
      }
      return;
    }

    const focused = state.focusedId ? winById(state.focusedId) : null;
    const active = document.activeElement;
    const nothingFocused = !active || active === document.body;

    // A freshly loaded post or legal page has its window on top but focus
    // still on <body>, so Tab would walk every link behind the window before
    // reaching it. Enter the window instead, where focus lands when the same
    // window is opened client-side.
    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      nothingFocused &&
      focused &&
      focused.kind !== 'term'
    ) {
      event.preventDefault();
      focusWindow(focused);
      return;
    }

    if (focused?.kind === 'term') {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setCursor(state.cursor + (event.key === 'ArrowDown' ? 1 : -1), {
          moveFocus: true,
        });
      } else if (event.key === 'Enter') {
        // Enter belongs to whatever has focus. It opens the focused row, or
        // the selected one from the archive itself (the log, the window frame)
        // or with nothing focused. Buttons and other links keep their own
        // action, and a modified Enter stays the browser's, like a modified
        // click (see isPlainClick).
        const row = target.closest<HTMLElement>('[data-log-index]');
        const onArchive =
          nothingFocused ||
          row !== null ||
          (focused.el.contains(target) &&
            target.closest('a[href], button') === null);
        const modified =
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
        if (!onArchive || modified) return;
        event.preventDefault();
        const post =
          logPosts[row ? Number(row.dataset.logIndex) : state.cursor];
        if (post) openShow(post.slug);
      }
    } else if (
      focused?.kind === 'show' &&
      event.key === 'c' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();
      copyMarkdown(
        focused.id.slice(5),
        focused.el.querySelector('[data-show-status-hint]'),
      );
    }

    // Scroll keys only reach a window's scroller when focus is inside it.
    // Focus can also sit on the frame (a click on the title bar, a Tab onto
    // the window) or nowhere at all (a fresh page load). Move it into the
    // scroller and leave the key alone, so its default scrolling runs there.
    if (
      focused &&
      !event.defaultPrevented &&
      SCROLL_KEYS.has(event.key) &&
      (nothingFocused || active === focused.el)
    ) {
      focusWindow(focused);
    }
  });

  window.addEventListener('popstate', () => {
    const path = location.pathname;
    // Before the posts: the address that wasn't found can look like one.
    if (landedOnNotFound && path === landing.path) {
      const win = winById('not-found');
      if (win) focus(win, { silentUrl: true });
      else location.reload();
      return;
    }
    const showMatch = path.match(/^\/blog\/([^/.]+)$/);
    if (showMatch) {
      const win = winById(`show:${showMatch[1]}`);
      if (win) focus(win, { silentUrl: true });
      else openShow(showMatch[1], location.hash);
      return;
    }
    if (path === '/disclaimer' || path === '/privacy-policy') {
      openLegal(path.slice(1) as 'disclaimer' | 'privacy-policy');
      return;
    }
    if (path === '/contributions') {
      openGithub();
      return;
    }
    if (path === archive.path) {
      const term = winById('term');
      if (term) focus(term, { silentUrl: true });
      else location.reload();
      return;
    }
    location.reload();
  });

  let resizePending = false;
  const refitWindows = () => {
    if (resizePending) return;
    resizePending = true;
    requestAnimationFrame(() => {
      resizePending = false;
      for (const win of state.windows) {
        finishGeometryMotion(win);
        const geom = fitToViewport(
          defaultGeom(win.id),
          win.chosenGeom,
          vw(),
          vh(),
        );
        if (win.restoreGeom) {
          win.restoreGeom = geom;
          win.geom = maximizedGeom();
        } else {
          win.geom = geom;
        }
      }
      render();
    });
  };
  window.addEventListener('resize', refitWindows);
  // The layout can also switch at the same size, when a mouse is plugged in or
  // a tablet leaves its keyboard.
  phoneQuery.addEventListener('change', refitWindows);

  (window as unknown as { __osReady: boolean }).__osReady = true;

  playAgentIntro(desktopEl);
}

/**
 * The "archive agent" intro — a vanilla port of GraphLog.tsx's three-phase
 * sequence (thinking 500ms → indexing 850ms → tool 1200ms → done). The
 * server renders the DONE state (crawlers and no-JS visitors always see the
 * finished log); this rewinds and replays it once per browser. Skipped when
 * another window is in front, on mobile (<900px), for prefers-reduced-motion,
 * and after first view (AGENT_INTRO_SEEN_KEY). Click or any key skips.
 *
 * Keep it short: the list of posts, the largest text on the homepage, only
 * shows at the end. The first step is longer, because the window fades in
 * during its first 330ms.
 */
function playAgentIntro(desktopEl: HTMLElement) {
  const seen = (() => {
    try {
      return localStorage.getItem(AGENT_INTRO_SEEN_KEY) === '1';
    } catch {
      return false;
    }
  })();
  if (
    seen ||
    window.innerWidth < 900 ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }

  const term = desktopEl.querySelector<HTMLElement>(
    '[data-retro-window-id="term"].retro-terminal-window--active',
  );
  const agent = term?.querySelector<HTMLElement>('.retro-terminal-agent');
  const step = agent?.querySelector<HTMLElement>(
    '.retro-terminal-agent-step span:last-child',
  );
  const tool = agent?.querySelector<HTMLElement>('.retro-terminal-agent-tool');
  const cmd = tool?.querySelector<HTMLElement>('.retro-terminal-prompt-cmd');
  const meta = term?.querySelector<HTMLElement>('.retro-terminal-prompt-meta');
  const content = term?.querySelector<HTMLElement>('.retro-terminal-content');
  if (!term || !agent || !step || !tool || !cmd || !meta || !content) return;

  const DOTS = '<span class="retro-terminal-agent-dots" aria-hidden="true"></span>';
  const DONE_STEP = step.textContent ?? 'Archive mapped to commit log';
  const DONE_CMD = cmd.innerHTML.trim();

  const loading = document.createElement('div');
  loading.className = 'retro-terminal-content retro-terminal-content--loading';
  loading.tabIndex = 0;
  loading.setAttribute('role', 'button');
  loading.setAttribute('aria-label', 'Skip intro');
  loading.innerHTML =
    `<span class="retro-terminal-loading-line"></span>` +
    `<span class="retro-terminal-loading-skip" aria-hidden="true">click or press any key to skip</span>`;
  const loadingLine = loading.querySelector<HTMLElement>(
    '.retro-terminal-loading-line',
  );

  const timers: ReturnType<typeof setTimeout>[] = [];
  let done = false;

  function setPhase(phase: 'thinking' | 'indexing' | 'tool') {
    const pending = phase !== 'tool';
    step!.innerHTML =
      (phase === 'thinking'
        ? 'Reading archive intent and route context'
        : phase === 'indexing'
          ? 'Indexing posts, dates, and branch tags'
          : DONE_STEP) + (pending ? DOTS : '');
    tool!.classList.toggle('retro-terminal-agent-tool--pending', pending);
    cmd!.innerHTML = pending ? 'queued' : DONE_CMD + DOTS;
    if (loadingLine) {
      loadingLine.innerHTML =
        (phase === 'thinking'
          ? 'Planning archive query'
          : phase === 'indexing'
            ? 'Preparing graph lanes'
            : 'Running archive.list_posts') + DOTS;
    }
  }

  function finish() {
    if (done) return;
    done = true;
    for (const t of timers) clearTimeout(t);
    try {
      localStorage.setItem(AGENT_INTRO_SEEN_KEY, '1');
    } catch {
      /* private mode */
    }
    step!.textContent = DONE_STEP;
    tool!.classList.remove('retro-terminal-agent-tool--pending');
    cmd!.innerHTML = DONE_CMD;
    loading.remove();
    meta!.style.removeProperty('display');
    content!.style.removeProperty('display');
    window.removeEventListener('keydown', onKeyDown, true);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return;
    // The skip keypress must not also activate the term (production's Enter
    // handler lived on the log element, so during the intro Enter could
    // never open a post — our document-level handler needs the stop).
    if (event.key === 'Enter') event.stopPropagation();
    finish();
  }

  meta.style.display = 'none';
  content.style.display = 'none';
  content.before(loading);
  setPhase('thinking');
  agent.addEventListener('click', finish);
  loading.addEventListener('click', finish);
  window.addEventListener('keydown', onKeyDown, true);
  timers.push(
    setTimeout(() => setPhase('indexing'), 500),
    setTimeout(() => setPhase('tool'), 850),
    setTimeout(finish, 1200),
  );
}

if (desktop && shell) {
  init(desktop, shell);
}
