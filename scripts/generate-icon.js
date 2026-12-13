// Generates build/icon.png (512x512) with no dependencies, so the app icon
// does not need to be committed as a binary. Draws a lime clock ring with
// hands on the app's dark background.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 512;
const BG = [16, 21, 28, 255];
const RING = [214, 251, 117, 255];
const HAND = [181, 229, 206, 255];

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function blend(dst, src, alpha) {
  for (let i = 0; i < 3; i++) dst[i] = Math.round(src[i] * alpha + dst[i] * (1 - alpha));
}

function coverage(distance, edge) {
  return Math.min(1, Math.max(0, edge - distance + 0.5));
}

function segmentDistance(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.min(1, Math.max(0, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function render() {
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  const c = SIZE / 2;
  const ringRadius = SIZE * 0.34;
  const ringWidth = SIZE * 0.045;
  const corner = SIZE * 0.18;
  for (let y = 0; y < SIZE; y++) {
    const rowStart = y * (SIZE * 4 + 1);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < SIZE; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const pixel = [0, 0, 0, 0];
      // Rounded-square background.
      const qx = Math.max(Math.abs(px - c) - (c - corner), 0);
      const qy = Math.max(Math.abs(py - c) - (c - corner), 0);
      const bgAlpha = coverage(Math.hypot(qx, qy), corner);
      if (bgAlpha > 0) {
        pixel[0] = BG[0]; pixel[1] = BG[1]; pixel[2] = BG[2];
        pixel[3] = Math.round(255 * bgAlpha);
      }
      // Clock ring.
      const ringDist = Math.abs(Math.hypot(px - c, py - c) - ringRadius);
      blend(pixel, RING, coverage(ringDist, ringWidth / 2));
      // Hands pointing to roughly 8:00 (wake) — hour hand up-left, minute up.
      const hourDist = segmentDistance(px, py, c, c, c - ringRadius * 0.55, c - ringRadius * 0.35);
      const minuteDist = segmentDistance(px, py, c, c, c, c - ringRadius * 0.78);
      blend(pixel, HAND, coverage(Math.min(hourDist, minuteDist), SIZE * 0.022));
      blend(pixel, HAND, coverage(Math.hypot(px - c, py - c), SIZE * 0.035));
      raw.set(pixel, rowStart + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'icon.png');
fs.writeFileSync(outFile, render());
console.log(`Wrote ${outFile}`);
