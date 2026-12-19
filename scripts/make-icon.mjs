// Draws media/icon.png (the Marketplace icon) without dependencies: shapes are rasterised with
// signed distances and 4x4 supersampling, then written as a PNG with zlib.
//   node scripts/make-icon.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const SIZE = 256;
const SS = 4; // samples per pixel side

const hex = (h, a = 1) => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
  a,
];
const BG = hex('#1c1e24');
const BORDER = hex('#2e323c');
const EDGE = hex('#596276');
const NODE = hex('#3b4252');
const NODE_RING = hex('#8a93a6');
const ORANGE = hex('#f2a33a');

const A = [70, 82];
const B = [186, 82];
const C = [128, 178];

const segment = (p, a, b) => {
  const [px, py] = [p[0] - a[0], p[1] - a[1]];
  const [bx, by] = [b[0] - a[0], b[1] - a[1]];
  const h = Math.max(0, Math.min(1, (px * bx + py * by) / (bx * bx + by * by)));
  return Math.hypot(px - bx * h, py - by * h);
};
const circle = (p, c, r) => Math.hypot(p[0] - c[0], p[1] - c[1]) - r;
const roundRect = (p, x0, y0, x1, y1, r) => {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const qx = Math.abs(p[0] - cx) - ((x1 - x0) / 2 - r);
  const qy = Math.abs(p[1] - cy) - ((y1 - y0) / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};

/** Colour of one sample point, back to front. */
function sample(p) {
  let out = [0, 0, 0, 0];
  const over = (c, coverage) => {
    const a = c[3] * coverage;
    if (a <= 0) return;
    const oa = out[3] * (1 - a);
    const na = a + oa;
    out = [0, 1, 2].map((i) => (c[i] * a + out[i] * oa) / na).concat(na);
  };
  const fill = (d) => (d <= 0 ? 1 : 0);
  const bg = roundRect(p, 8, 8, SIZE - 8, SIZE - 8, 52);
  over(BORDER, fill(bg));
  over(BG, fill(bg + 4));
  // Static calls.
  over(EDGE, fill(segment(p, A, B) - 5));
  over(EDGE, fill(segment(p, B, C) - 5));
  // The running path A -> C, and the glow of the running function C.
  const glow = Math.max(0, 1 - Math.max(0, circle(p, C, 28)) / 46);
  over(ORANGE, glow * glow * 0.55 * fill(bg + 4));
  over(ORANGE, fill(segment(p, A, C) - 6));
  // Nodes: B idle, A on the stack (ring), C running (filled).
  over(NODE_RING, fill(circle(p, B, 24)));
  over(NODE, fill(circle(p, B, 18)));
  over(ORANGE, fill(circle(p, A, 24)));
  over(NODE, fill(circle(p, A, 17)));
  over(ORANGE, fill(circle(p, C, 28)));
  over(hex('#ffd9a0'), fill(circle(p, C, 10)));
  return out;
}

const pixels = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  pixels[y * (SIZE * 4 + 1)] = 0; // filter: none
  for (let x = 0; x < SIZE; x++) {
    const acc = [0, 0, 0, 0];
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const c = sample([x + (sx + 0.5) / SS, y + (sy + 0.5) / SS]);
        for (let i = 0; i < 3; i++) acc[i] += c[i] * c[3]; // premultiplied
        acc[3] += c[3];
      }
    }
    const n = SS * SS;
    const a = acc[3] / n;
    const at = y * (SIZE * 4 + 1) + 1 + x * 4;
    for (let i = 0; i < 3; i++) pixels[at + i] = Math.round(a > 0 ? (acc[i] / n / a) * 255 : 0);
    pixels[at + 3] = Math.round(a * 255);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8; // bit depth
header[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(pixels, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync('media', { recursive: true });
writeFileSync('media/icon.png', png);
console.log(`media/icon.png: ${SIZE}x${SIZE}, ${png.length} bytes`);
