/**
 * Draws the desktop wallpaper (utils/ridge.ts) into the server-rendered
 * canvas: once on load, then again only when the desktop changes size or
 * moves to a screen with another pixel density. Without JavaScript the
 * desktop is plain paper.
 */
import { paintRidge } from '@/utils/ridge';

/**
 * Target size of an art pixel in CSS px: one per scanline of the CRT
 * overlay, which repeats every 3px. Other sizes band against it more.
 */
const CELL = 3;

const canvas = document.querySelector<HTMLCanvasElement>(
  '.retro-terminal-wallpaper',
);
const desktop = canvas?.closest('.retro-terminal-desktop');

// Reader mode hides the wallpaper, and switching modes reloads the page.
if (canvas && desktop && document.documentElement.dataset.reader !== 'true') {
  const months: number[] = JSON.parse(canvas.dataset.months ?? '[]');
  let painted = '';

  const draw = () => {
    // Printing hides the canvas and stretches the desktop over every page.
    if (canvas.offsetParent === null) return;
    // Not clientWidth: at some zoom levels the desktop is a fraction of a
    // pixel wider than that, and the canvas would fall short of the edge.
    const { width, height } = desktop.getBoundingClientRect();
    const context = canvas.getContext('2d');
    if (!context || width === 0 || height === 0) return;
    // Cover whole device pixels, or fractional scaling makes cells uneven.
    const cell =
      Math.max(1, Math.round(CELL * devicePixelRatio)) / devicePixelRatio;
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    canvas.style.width = `${cols * cell}px`;
    canvas.style.height = `${rows * cell}px`;

    // The grid alone decides the picture. Zooming changes both the size and
    // the density, so it gets here twice.
    if (painted === `${cols}x${rows}`) return;
    painted = `${cols}x${rows}`;
    canvas.width = cols;
    canvas.height = rows;
    const image = context.createImageData(cols, rows);
    paintRidge(new Uint32Array(image.data.buffer), cols, rows, months);
    context.putImageData(image, 0, 0);
    canvas.classList.add('retro-terminal-wallpaper--drawn');
  };
  new ResizeObserver(draw).observe(desktop);

  // Another screen can have another density at the same CSS size, which the
  // observer doesn't report. The query only matches the current density, so
  // it's replaced after every change.
  const watchDensity = () => {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
      'change',
      () => {
        draw();
        watchDensity();
      },
      { once: true },
    );
  };
  watchDensity();
}
