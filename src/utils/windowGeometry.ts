/**
 * Pure window geometry — sizing, positioning, and clamps for the terminal
 * window manager. Deliberately dependency-free (no graph, no date-fns, no DOM)
 * so it is unit-testable under `node --test` (see tests/retroGeometry.test.mjs)
 * and reusable. Terminal-domain logic that needs the git-graph or dates
 * (termGeom, windowTitle, …) lives in retro.ts, which re-exports this module.
 */

export type WinGeom = { x: number; y: number; w: number; h: number };

/**
 * When the phone layout applies: windows are placed by CSS alone and the
 * manager writes no geometry. retro.css switches on the same query, so the
 * two must stay identical. If only one of them says "phone", windows end up
 * with no geometry at all (tests/ssrWindowGeometry.test.mjs checks).
 */
export const PHONE_MEDIA_QUERY =
  '(max-width: 639px), (max-height: 500px) and (pointer: coarse)';

/** Same as the windows' `min-width` and `min-height` in retro.css, which win
 * over anything smaller the manager sets. */
export const MIN_W = 260;
export const MIN_H = 160;
export const MAX_WINDOW_VH = 0.8;
export const PRS_WINDOW_MAX_H = 720;
export const PRS_WINDOW_ID = 'latest-prs';
export const GRAPH_MAIN_X = 7;
export const GRAPH_LANE_GAP = 18;
export const GRAPH_ROW_H = 22;

export function graphWidth(laneCount: number): number {
  return GRAPH_MAIN_X * 2 + laneCount * GRAPH_LANE_GAP;
}

export function maxWindowHeight(vh: number): number {
  return Math.max(1, Math.floor(vh * MAX_WINDOW_VH));
}

export function clampWindowHeight(vh: number, h: number): number {
  return Math.min(Math.max(MIN_H, h), maxWindowHeight(vh));
}

/**
 * Bands the home (archive) window stays out of, measured from the edges of
 * the viewport. The profile card sits in the top band, the footer in the
 * bottom one, and the project icons in the left one. They all live on the
 * desktop, behind every window, so a window placed over them hides them.
 */
export type TermInsets = { top: number; bottom: number; left: number };

/** Breathing room between the home window and the card / footer. */
export const TERM_INSET_GAP = 16;

/**
 * Bands for the desktop layout (viewports wider than 900px), where the card
 * and the footer have a fixed size: the card starts 56px from the top and is
 * 129px tall, the footer is 58px tall and sits 32px from the bottom, plus the
 * gap on each side. The icons end where the card starts, 164px from the left.
 * The pre-hydration CSS (retro.css, `--ssr`) hard-codes the same numbers. The window manager measures the real elements instead,
 * which yields these values on desktop and the right ones on narrower
 * viewports, where the card's links wrap and make it taller (the CSS
 * approximates those with a second pair under its 900px media query).
 */
export const DEFAULT_TERM_INSETS: TermInsets = {
  top: 201,
  bottom: 106,
  left: 164,
};

export const TERM_MAX_H = 620;
/** Below this the archive shows too few rows to browse (about eight at
 * 400px), so on short viewports the window keeps this height and extends
 * over the footer instead. The profile card stays clear as long as MIN_H
 * fits below it. */
export const TERM_MIN_H = 400;
/** Smallest gap left between a window and the viewport edge. */
export const WINDOW_EDGE_MARGIN = 20;

/**
 * Vertical placement of the home window: as tall as the band between the
 * profile card and the footer allows (between TERM_MIN_H and TERM_MAX_H),
 * centred in the viewport when that keeps it clear of the card, otherwise
 * tucked right under the card. On viewports too short for even MIN_H below the
 * card it moves up over the card, rather than hang off the bottom edge.
 * Pure — unit-tested.
 */
export function termVerticalGeom(
  vh: number,
  insets: TermInsets = DEFAULT_TERM_INSETS,
): Pick<WinGeom, 'y' | 'h'> {
  const room = vh - insets.top - insets.bottom;
  const floor = Math.min(TERM_MIN_H, vh - insets.top - WINDOW_EDGE_MARGIN);
  const h = clampWindowHeight(
    vh,
    Math.min(Math.max(room, floor), TERM_MAX_H),
  );
  const y = Math.max(insets.top, Math.round((vh - h) / 2));
  const lowest = vh - h - WINDOW_EDGE_MARGIN;
  return { y: Math.max(WINDOW_EDGE_MARGIN, Math.min(y, lowest)), h };
}

export function showGeom(vw: number, vh: number): WinGeom {
  const TERMINAL_ARTICLE_W = 840;
  const SHOW_CHROME_W = 74;
  const maxW = TERMINAL_ARTICLE_W + SHOW_CHROME_W;
  const w = Math.max(MIN_W, Math.min(maxW, vw - 48));
  const h = clampWindowHeight(vh, vh - 40);
  return {
    x: Math.max(20, Math.round((vw - w) / 2)),
    y: Math.max(20, Math.round((vh - h) / 2)),
    w,
    h,
  };
}

export function prsGeom(vw: number, vh: number): WinGeom {
  const w = Math.max(MIN_W, Math.min(920, vw - 48));
  const h = clampWindowHeight(vh, Math.min(PRS_WINDOW_MAX_H, vh - 64));
  return {
    x: Math.max(20, Math.round((vw - w) / 2)),
    y: Math.max(20, Math.round((vh - h) / 2)),
    w,
    h,
  };
}

export function githubGeom(vw: number, vh: number): WinGeom {
  const w = Math.max(MIN_W, Math.min(860, vw - 48));
  const h = clampWindowHeight(vh, vh - 40);
  return {
    x: Math.max(20, Math.round((vw - w) / 2)),
    y: Math.max(20, Math.round((vh - h) / 2)),
    w,
    h,
  };
}

export function projectGeom(vw: number, vh: number): WinGeom {
  const w = Math.max(MIN_W, Math.min(560, vw - 48));
  const h = clampWindowHeight(vh, Math.min(470, vh - 48));
  return {
    x: Math.max(20, Math.round((vw - w) / 2)),
    y: Math.max(20, Math.round((vh - h) / 2)),
    w,
    h,
  };
}

export function legalGeom(vw: number, vh: number): WinGeom {
  const w = Math.max(MIN_W, Math.min(740, vw - 48));
  const h = clampWindowHeight(
    vh,
    Math.min(620, Math.round(vh * 0.78), vh - 64),
  );
  return {
    x: Math.max(20, Math.round((vw - w) / 2)),
    y: Math.max(20, Math.round((vh - h) / 2)),
    w,
    h,
  };
}

export function notFoundGeom(vw: number, vh: number): WinGeom {
  const w = Math.max(MIN_W, Math.min(620, vw - 40));
  const h = clampWindowHeight(vh, Math.min(330, vh - 48));
  return {
    x: Math.max(16, Math.round((vw - w) / 2)),
    y: Math.max(16, Math.round((vh - h) / 2)),
    w,
    h,
  };
}

/**
 * Horizontal placement of the home window: centred, unless that would cover
 * the icons on its left. Then it starts right beside them, in line with the
 * profile card. Pure — unit-tested.
 */
export function termHorizontalGeom(
  vw: number,
  fitW: number,
  left: number = DEFAULT_TERM_INSETS.left,
): Pick<WinGeom, 'x' | 'w'> {
  const w = Math.max(
    MIN_W,
    Math.min(Math.round(vw * 0.8), fitW, vw - left - WINDOW_EDGE_MARGIN),
  );
  return { x: Math.max(left, Math.round((vw - w) / 2)), w };
}

/** New top-left after a titlebar drag, clamped so the window can't leave the
 * viewport entirely. Pure — unit-tested. */
export function clampMove(
  origin: WinGeom,
  dx: number,
  dy: number,
  vw: number,
  vh: number,
): Pick<WinGeom, 'x' | 'y'> {
  return {
    x: Math.max(0, Math.min(origin.x + dx, vw - 40)),
    y: Math.max(0, Math.min(origin.y + dy, vh - 24)),
  };
}

/** New size after a resize-handle drag, clamped to min sizes and the viewport
 * (the PRS window keeps its own max height). Pure — unit-tested. */
export function clampResize(
  origin: WinGeom,
  dx: number,
  dy: number,
  vw: number,
  vh: number,
  id: string,
): Pick<WinGeom, 'w' | 'h'> {
  const maxH = Math.min(
    maxWindowHeight(vh),
    id === PRS_WINDOW_ID ? PRS_WINDOW_MAX_H : vh,
    vh - origin.y,
  );
  return {
    w: Math.max(MIN_W, Math.min(origin.w + dx, vw - origin.x)),
    h: Math.min(Math.max(MIN_H, origin.h + dy), maxH),
  };
}

/** Whether `front` hides all of `back`. Pure — unit-tested. */
export function hidesAll(front: WinGeom, back: WinGeom): boolean {
  return (
    front.x <= back.x &&
    front.y <= back.y &&
    front.x + front.w >= back.x + back.w &&
    front.y + front.h >= back.y + back.h
  );
}

/** Clamp a cursor index into [0, length-1] (empty list → 0). Pure. */
export function clampCursor(next: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(next, length - 1));
}

/**
 * Fit a window into the viewport after a browser resize: the default geometry
 * for that viewport, except for what the user chose by dragging the window. It
 * moves back into view first, and shrinks only when it doesn't fit.
 *
 * Pass the geometry the user chose, not the one from the last call: a window
 * squeezed into a small viewport has to come back when the viewport grows.
 * Pure — unit-tested.
 */
export function fitToViewport(
  defaults: WinGeom,
  chosen: Partial<WinGeom>,
  vw: number,
  vh: number,
): WinGeom {
  const wanted = { ...defaults, ...chosen };
  const w = Math.max(MIN_W, Math.min(wanted.w, vw));
  const h = Math.max(MIN_H, Math.min(wanted.h, maxWindowHeight(vh)));
  return {
    x: Math.max(0, Math.min(wanted.x, vw - w)),
    y: Math.max(0, Math.min(wanted.y, vh - h)),
    w,
    h,
  };
}
