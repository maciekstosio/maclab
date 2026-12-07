// Draws the menu bar icon: a Mac mini seen from the front, with its status light.
// Template images (black + alpha) so macOS tints them for light/dark menu bars.
//   bun scripts/tray-icon.ts   → assets/trayTemplate.png (16 px) and trayTemplate@2x.png (32 px)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const out = join(import.meta.dir, '..', 'assets');

/** Signed distance to a rounded rectangle centred at (cx, cy). */
function roundRect(x: number, y: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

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

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A minimal RGBA PNG: IHDR, one IDAT, IEND. */
function png(size: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.subarray(y * size * 4, (y + 1) * size * 4)).copy(raw, y * (size * 4 + 1) + 1);
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'trayTemplate.png'), png(16, render(16)));
writeFileSync(join(out, 'trayTemplate@2x.png'), png(32, render(32)));
console.log('wrote', out);
