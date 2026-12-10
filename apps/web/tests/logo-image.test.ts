import { describe, expect, it } from 'vitest';

import { clearPaper } from '@/lib/logo-image';

/** One character per pixel: W white, g off-white, K black, Y yellow. */
const COLOURS: Record<string, number[]> = { W: [255, 255, 255], g: [247, 247, 247], K: [0, 0, 0], Y: [255, 242, 0] };
const picture = (rows: string[]) => new Uint8ClampedArray(rows.join('').split('').flatMap((pixel) => [...COLOURS[pixel]!, 255]));

describe('clearing the paper around a logo', () => {
  it('clears white and off-white from the edges, keeps white inside, and crops', () => {
    const pixels = picture(['gWWWWW', 'WKKKWW', 'WKWKWg', 'WKKKWW']);
    expect(clearPaper(pixels, 6, 4)).toEqual({ x: 1, y: 1, width: 3, height: 3 });
    expect(pixels[3]).toBe(0);
    // The white in the middle of the black ring.
    expect(pixels[(2 * 6 + 2) * 4 + 3]).toBe(255);
  });

  it('leaves a logo that fills its picture, and a blank one, uncropped', () => {
    const full = picture(['YK', 'KY']);
    expect(clearPaper(full, 2, 2)).toEqual({ x: 0, y: 0, width: 2, height: 2 });
    expect(full[3]).toBe(255);
    expect(clearPaper(picture(['WW', 'WW']), 2, 2)).toEqual({ x: 0, y: 0, width: 2, height: 2 });
  });
});
