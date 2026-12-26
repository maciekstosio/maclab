// Draws the menu bar icon: a Mac mini seen from the front, with its status light.
// Template images (black + alpha) so macOS tints them for light/dark menu bars.
//   bun scripts/tray-icon.ts   → assets/trayTemplate.png (16 px) and trayTemplate@2x.png (32 px)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { png, roundRect } from './png';

const out = join(import.meta.dir, '..', 'assets');

/** Ink at a point, in a 16×16 design grid. */
function inked(x: number, y: number): boolean {
  const body = Math.abs(roundRect(x, y, 8, 8, 6.75, 3.25, 1.75)) <= 0.7; // outline
  const light = Math.hypot(x - 11.25, y - 8) <= 0.95; // status light
  const foot = y >= 13 && y <= 13.9 && x >= 5 && x <= 11; // the base it stands on
  return body || light || foot;
}

function render(size: number): Uint8Array {
  const s = 16 / size;
  const ss = 4; // supersampling per axis, for anti-aliased edges
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let n = 0;
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) if (inked((x + (i + 0.5) / ss) * s, (y + (j + 0.5) / ss) * s)) n++;
      px[(y * size + x) * 4 + 3] = Math.round((n / (ss * ss)) * 255); // black, alpha = coverage
    }
  return px;
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'trayTemplate.png'), png(16, render(16)));
writeFileSync(join(out, 'trayTemplate@2x.png'), png(32, render(32)));
console.log('wrote', out);
