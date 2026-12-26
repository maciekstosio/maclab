// Draws the app icon: the menu bar's Mac mini, in white on a dark tile, with a green status light.
//   bun scripts/app-icon.ts   → icon.icns (needs macOS's iconutil) and docs/icon.png for the README
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { png, roundRect } from './png';

const root = join(import.meta.dir, '..');
type Rgb = [number, number, number];

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as Rgb;

/** Colour at a point of the 1024×1024 canvas, or null outside the tile. */
function colour(x: number, y: number): Rgb | null {
  // Apple's grid: an 824 px tile centred on a 1024 px canvas.
  if (roundRect(x, y, 512, 512, 412, 412, 186) > 0) return null;
  // The menu bar icon's 16×16 design, scaled up and centred on the tile.
  const u = (x - 512) / 40 + 8;
  const v = (y - 512) / 40 + 9.05;
  if (Math.hypot(u - 11.25, v - 8) <= 0.95) return [61, 220, 104];
  if (Math.abs(roundRect(u, v, 8, 8, 6.75, 3.25, 1.75)) <= 0.5) return [255, 255, 255];
  if (roundRect(u, v, 8, 13.3, 3, 0.5, 0.5) <= 0) return [255, 255, 255];
  return mix([84, 96, 128], [36, 41, 60], (y - 100) / 824);
}

function render(size: number): Uint8Array {
  const s = 1024 / size;
  const ss = 4;
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let j = 0; j < ss; j++)
        for (let i = 0; i < ss; i++) {
          const c = colour((x + (i + 0.5) / ss) * s, (y + (j + 0.5) / ss) * s);
          if (!c) continue;
          n++;
          for (let k = 0; k < 3; k++) sum[k]! += c[k]!;
        }
      if (!n) continue;
      const at = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) px[at + k] = Math.round(sum[k]! / n);
      px[at + 3] = Math.round((n / (ss * ss)) * 255);
    }
  return px;
}

const work = mkdtempSync(join(tmpdir(), 'maclab-icon-'));
const set = join(work, 'icon.iconset');
mkdirSync(set);
for (const pt of [16, 32, 128, 256, 512]) {
  writeFileSync(join(set, `icon_${pt}x${pt}.png`), png(pt, render(pt)));
  writeFileSync(join(set, `icon_${pt}x${pt}@2x.png`), png(pt * 2, render(pt * 2)));
}
execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', join(root, 'icon.icns')]);
writeFileSync(join(root, '../../docs/icon.png'), png(256, render(256)));
rmSync(work, { recursive: true });
console.log('wrote', join(root, 'icon.icns'));
