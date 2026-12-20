// Generates resources/icon.png (512×512) and resources/icon.ico (256×256 PNG-in-ICO)
// with no image libraries: pixels are rasterised here and encoded with zlib.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x / size, y / size);
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
      raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Supersampled shape: rounded square (graphite) + electric-blue chevron/radar arcs.
function sample(u, v) {
  const inRounded = (px, py, r) => {
    const dx = Math.max(Math.abs(px - 0.5) - (0.5 - r), 0);
    const dy = Math.max(Math.abs(py - 0.5) - (0.5 - r), 0);
    return dx * dx + dy * dy <= r * r;
  };
  if (!inRounded(u, v, 0.2)) return null;
  const t = v;
  let col = [Math.round(22 - 8 * t), Math.round(26 - 9 * t), Math.round(33 - 10 * t)];
  // two radar arcs centred low
  const cx = 0.5;
  const cy = 0.66;
  const d = Math.hypot(u - cx, v - cy);
  const ang = Math.atan2(v - cy, u - cx);
  const inArcSector = ang < -0.55 && ang > -2.6;
  for (const r of [0.21, 0.33]) if (inArcSector && Math.abs(d - r) < 0.028) col = [59, 140, 255];
  // centre dot (the rover)
  if (d < 0.07) col = [235, 240, 248];
  return col;
}

function pixel(x, y, size) {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  const N = 4;
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const c = sample(x + (i + 0.5) / (N * size), y + (j + 0.5) / (N * size));
      if (c) {
        r += c[0];
        g += c[1];
        b += c[2];
        a += 255;
      }
    }
  const n = N * N;
  const cov = a / 255;
  return cov ? [Math.round(r / cov), Math.round(g / cov), Math.round(b / cov), Math.round(a / n)] : [0, 0, 0, 0];
}

const out = path.resolve('resources');
fs.mkdirSync(out, { recursive: true });
const big = png(512, (x, y) => pixel(x, y, 512));
const ico256 = png(256, (x, y) => pixel(x, y, 256));
fs.writeFileSync(path.join(out, 'icon.png'), big);

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry[0] = 0; // 256
entry[1] = 0;
entry[2] = 0;
entry[3] = 0;
entry.writeUInt16LE(1, 4);
entry.writeUInt16LE(32, 6);
entry.writeUInt32LE(ico256.length, 8);
entry.writeUInt32LE(22, 12);
fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([header, entry, ico256]));
console.log('Wrote resources/icon.png and resources/icon.ico');
