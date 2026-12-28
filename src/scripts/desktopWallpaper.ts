/**
 * Draws the desktop wallpaper (utils/ridge.ts) into the server-rendered
 * canvas: once on load, then again only when the desktop changes size or
 * moves to a screen with another pixel density. Without JavaScript the
 * desktop is plain paper.
 */
import { paintRidge } from '@/utils/ridge';

/**
 * CSS px per art pixel. The CRT overlay draws a scanline every 3px, so at
 * this size every cell gets exactly one; other sizes band against it.
 */
const CELL = 3;

function draw(canvas: HTMLCanvasElement, width: number, height: number) {
  const context = canvas.getContext('2d');
  if (!context || width === 0 || height === 0) return;
  // Cover whole device pixels, or fractional scaling makes cells uneven.
  const cell =
    Math.max(1, Math.round(CELL * devicePixelRatio)) / devicePixelRatio;
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  canvas.width = cols;
  canvas.height = rows;
  canvas.style.width = `${cols * cell}px`;
  canvas.style.height = `${rows * cell}px`;

  const months: number[] = JSON.parse(canvas.dataset.months ?? '[]');
  const image = context.createImageData(cols, rows);
  paintRidge(new Uint32Array(image.data.buffer), cols, rows, months);
  context.putImageData(image, 0, 0);
  canvas.classList.add('retro-terminal-wallpaper--drawn');
}

const canvas = document.querySelector<HTMLCanvasElement>(
  '.retro-terminal-wallpaper',
);
const desktop = canvas?.closest('.retro-terminal-desktop');

// Reader mode hides the desktop, and switching modes reloads the page.
if (canvas && desktop && document.documentElement.dataset.reader !== 'true') {
  const redraw = () => draw(canvas, desktop.clientWidth, desktop.clientHeight);
  new ResizeObserver(redraw).observe(desktop);

  // Another screen can have another density at the same CSS size, which the
  // observer doesn't report. The query only matches the current density, so
  // it's replaced after every change.
  const watchDensity = () => {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
      'change',
      () => {
        redraw();
        watchDensity();
      },
      { once: true },
    );
  };
  watchDensity();
}
