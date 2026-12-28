/**
 * The desktop wallpaper: a dithered landscape whose mountains are the monthly
 * contribution counts from the contributions window. Pure pixel painting, no
 * DOM, so it runs in tests; scripts/desktopWallpaper.ts owns the canvas.
 */

const INK = '#d4c9a8';
const SUN = '#e6b98d';

/** Months per mountain range: four years each, the latest range in front. */
export const RANGE_MONTHS = 48;

/**
 * Narrow screens show only the latest months of each range. Squeezed any
 * tighter than this, neighbouring peaks stop reading as mountains.
 */
const MIN_CELLS_PER_MONTH = 8;

/** Back to front. Heights are fractions of the scene, tones are ink density. */
const RANGES = [
  { base: 0.34, amp: 0.3, tone: 0.3, fade: 0.2 },
  { base: 0.2, amp: 0.3, tone: 0.5, fade: 0.22 },
  { base: 0.05, amp: 0.32, tone: 0.8, fade: 0.3 },
];

/** 8x8 Bayer matrix as ink-density thresholds in 0..1, row-major. */
const BAYER = Float32Array.from({ length: 64 }, (_, i) => {
  let rank = 0;
  for (let bit = 0; bit < 3; bit++) {
    const right = (i >> bit) & 1;
    const down = (i >> (bit + 3)) & 1;
    rank = rank * 4 + ((down * 3) ^ (right * 2));
  }
  return (rank + 0.5) / 64;
});

const isInked = (density: number, x: number, y: number): boolean =>
  density > BAYER[(y & 7) * 8 + (x & 7)];

/** `#rrggbb` as an opaque pixel of a Uint32Array over ImageData (ABGR). */
function pixel(hex: string): number {
  const rgb = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [rgb >> 16, (rgb >> 8) & 0xff, rgb & 0xff];
  return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/**
 * Splits oldest-first months into ranges, back to front, counting from the
 * latest month so new data always lands on the front range. Months older than
 * the back range fall off the horizon.
 */
export function splitRanges(months: number[], cols: number): number[][] {
  const visible = Math.min(
    RANGE_MONTHS,
    Math.max(2, Math.floor(cols / MIN_CELLS_PER_MONTH)),
  );
  return RANGES.map((_, i) => {
    const end = months.length - (RANGES.length - 1 - i) * RANGE_MONTHS;
    const start = Math.max(0, end - RANGE_MONTHS);
    return months.slice(start, Math.max(start, end)).slice(-visible);
  });
}

/**
 * Paints the landscape into `px`, one entry per cell. Cells without ink stay
 * transparent, so the paper color belongs to the stylesheet.
 */
export function paintRidge(
  px: Uint32Array,
  cols: number,
  rows: number,
  months: number[],
): void {
  px.fill(0);
  // On tall, narrow screens a full-height scene would stretch into spikes.
  const scene = Math.min(rows, cols * 1.4);
  paintSun(px, cols, rows, scene);

  const max = Math.max(...months, 1);
  const ink = pixel(INK);
  splitRanges(months, cols).forEach((values, layer) => {
    if (values.length === 0) return;
    const { base, amp, tone, fade } = RANGES[layer];
    // sqrt lifts the quiet months, which would otherwise be flat ground.
    const heights = values.map((value) => Math.sqrt(value / max));
    const crest = new Float32Array(cols);
    const slope = new Float32Array(cols);
    for (let x = 0; x < cols; x++) {
      const at = (x / cols) * (heights.length - 1);
      const month = Math.floor(at);
      const from = heights[month];
      slope[x] = (heights[month + 1] ?? from) - from;
      const height = from + slope[x] * (at - month);
      const grit =
        Math.sin(x * 0.9 + layer * 7) * 0.7 + Math.sin(x * 0.37) * 0.98;
      crest[x] = Math.round(rows - scene * (base + amp * height) + grit);
    }

    // The mountains' faces fan out sideways as they go down. Without that
    // lean the shading hangs in straight vertical curtains.
    const lean = Float32Array.from(
      { length: rows },
      (_, depth) => depth * (0.55 + 0.35 * Math.sin(depth * 0.11)),
    );
    for (let x = 0; x < cols; x++) {
      const top = Math.max(0, crest[x]);
      for (let y = top; y < rows; y++) {
        const depth = y - top;
        // The sun is on the right, so faces that climb towards it are shaded.
        const face = slope[Math.max(0, Math.round(x - lean[depth]))];
        const shade = Math.min(1, Math.max(0, 0.45 + face * 2.4));
        const haze = Math.max(0, 1 - depth / (scene * fade));
        const density = tone * (0.35 + 0.65 * shade) * haze + 0.04;
        // Blank cells are written too: they hide the range behind.
        px[y * cols + x] = depth === 0 || isInked(density, x, y) ? ink : 0;
      }
    }
  });
}

/** A disc that dissolves towards the horizon. */
function paintSun(
  px: Uint32Array,
  cols: number,
  rows: number,
  scene: number,
): void {
  const sun = pixel(SUN);
  const radius = Math.round(Math.min(cols, rows) * 0.11);
  const centerX = Math.round(Math.min(cols * 0.89, cols - radius - 4));
  const centerY = Math.round(rows - scene * 0.58);
  for (let dy = -radius; dy <= radius; dy++) {
    const density = 0.8 - (0.75 * (dy + radius)) / (2 * radius || 1);
    for (let dx = -radius; dx <= radius; dx++) {
      const x = centerX + dx;
      const y = centerY + dy;
      if (dx * dx + dy * dy > radius * radius) continue;
      if (x < 0 || x >= cols || y < 0 || y >= rows) continue;
      if (isInked(density, x, y)) px[y * cols + x] = sun;
    }
  }
}
