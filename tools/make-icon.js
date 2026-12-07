// Generates extension/icons/icon{16,48,128}.png: gold rounded square with a dark "$".
// Node built-ins only. Run: node tools/make-icon.js
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GOLD = [0xff, 0xc2, 0x3d];
const DARK = [0x2b, 0x0e, 0x20];
const GLYPH = ['.###.', '#.#.#', '#.#..', '.###.', '..#.#', '#.#.#', '.###.'];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function render(size) {
  const radius = size * 0.22;
  const gh = size * 0.62, gw = gh * 5 / 7;
  const gx = (size - gw) / 2, gy = (size - gh) / 2;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      // rounded-square coverage
      const cx = Math.min(Math.max(px, radius), size - radius);
      const cy = Math.min(Math.max(py, radius), size - radius);
      const inside = Math.hypot(px - cx, py - cy) <= radius;
      let color = GOLD;
      const gc = Math.floor(((px - gx) / gw) * 5), gr = Math.floor(((py - gy) / gh) * 7);
      if (gc >= 0 && gc < 5 && gr >= 0 && gr < 7 && GLYPH[gr][gc] === '#') color = DARK;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = color[0]; raw[o + 1] = color[1]; raw[o + 2] = color[2]; raw[o + 3] = inside ? 255 : 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'icons');
mkdirSync(dir, { recursive: true });
for (const s of [16, 48, 128]) writeFileSync(join(dir, `icon${s}.png`), render(s));
console.log('wrote icons to', dir);
