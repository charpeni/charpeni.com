/**
 * Small pixel drawings, written as text: one character per cell, `.` for an
 * empty one. Rendered as SVG paths, so they stay sharp at any density and need
 * no request. Pure, so it runs in tests.
 */
export type PixelArt = {
  /** Rows of equal length. */
  rows: string[];
  /** The color of each character used in `rows`. */
  colors: Record<string, string>;
};

/** One path per color, made of the horizontal runs of that color. */
export function pixelPaths({
  rows,
  colors,
}: PixelArt): Array<{ fill: string; d: string }> {
  return Object.entries(colors).map(([char, fill]) => {
    let d = '';
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] !== char) continue;
        const start = x;
        while (row[x + 1] === char) x++;
        d += `M${start} ${y}h${x + 1 - start}v1h-${x + 1 - start}z`;
      }
    });
    return { fill, d };
  });
}
