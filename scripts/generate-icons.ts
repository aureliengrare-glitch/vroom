/**
 * Zero-dependency PNG icon generator for PWA icons (180, 192, 512, maskable 192/512).
 * Renders a 4x supersampled dark badge with a simple gauge mark (no third-party logo).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC_TABLE[(c ^ (buf[i] as number)) & 0xff] as number) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const combined = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crc]);
}

function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOff + 1);
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))]);
}

type Rgba = readonly [number, number, number, number];
const BG: Rgba = [11, 13, 16, 255]; // #0b0d10
const SURFACE: Rgba = [21, 24, 29, 255]; // #15181d
const BORDER: Rgba = [38, 43, 51, 255]; // #262b33
const TEAL: Rgba = [46, 196, 182, 255]; // #2ec4b6
const WHITE: Rgba = [232, 234, 237, 255]; // #e8eaed

function inRoundedRect(x: number, y: number, min: number, max: number, r: number): boolean {
  if (x < min || x > max || y < min || y > max) return false;
  const cx = Math.max(min + r, Math.min(x, max - r));
  const cy = Math.max(min + r, Math.min(y, max - r));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/** Sample normalized coordinate (u, v) in [-1, 1] x [-1, 1]. */
function sample(u: number, v: number, maskable: boolean): Rgba {
  // Scale mark inward for maskable icons so content stays inside the central 80% safe zone.
  const scale = maskable ? 0.72 : 0.92;
  const x = u / scale;
  const y = v / scale;

  // Gauge arc (teal)
  {
    const cx = 0;
    const cy = 0.18;
    const r = 0.55;
    const dist = Math.hypot(x - cx, y - cy);
    const ang = Math.atan2(cy - y, x - cx); // 0 = right, pi = left
    const inArc = dist >= r - 0.09 && dist <= r + 0.09 && ang >= -Math.PI + 0.35 && ang <= -0.35;
    if (inArc) {
      return TEAL;
    }
  }

  // Needle (white) from hub toward upper-right
  {
    const x0 = 0;
    const y0 = 0.18;
    const x1 = 0.32;
    const y1 = -0.22;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    const t = ((x - x0) * dx + (y - y0) * dy) / (len * len);
    if (t >= 0 && t <= 1) {
      const px = x0 + t * dx;
      const py = y0 + t * dy;
      const dist = Math.hypot(x - px, y - py);
      const half = 0.045 * (1 - 0.4 * t);
      if (dist <= half) return WHITE;
    }
  }

  // Hub
  if (Math.hypot(x, y - 0.18) <= 0.08) {
    return WHITE;
  }

  if (maskable) {
    return BG;
  }

  // Subtle framed card on dark background for standard icons
  const px = (u + 1) * 0.5;
  const py = (v + 1) * 0.5;
  if (inRoundedRect(px, py, 0.04, 0.96, 0.19)) {
    if (!inRoundedRect(px, py, 0.048, 0.952, 0.184)) {
      return BORDER;
    }
    return SURFACE;
  }
  return BG;
}

function renderIcon(size: number, maskable: boolean): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  const ss = 4; // 4x4 supersampling
  const invSs2 = 1 / (ss * ss);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = ((px + (sx + 0.5) / ss) / size) * 2 - 1;
          const v = ((py + (sy + 0.5) / ss) / size) * 2 - 1;
          const c = sample(u, v, maskable);
          r += c[0];
          g += c[1];
          b += c[2];
          a += c[3];
        }
      }
      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(r * invSs2);
      rgba[idx + 1] = Math.round(g * invSs2);
      rgba[idx + 2] = Math.round(b * invSs2);
      rgba[idx + 3] = Math.round(a * invSs2);
    }
  }
  return encodePng(size, size, rgba);
}

const outDir = join(process.cwd(), 'src', 'web', 'public', 'icons');
mkdirSync(outDir, { recursive: true });

const targets = [
  { file: 'apple-touch-icon.png', size: 180, maskable: true },
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-maskable-192.png', size: 192, maskable: true },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
] as const;

for (const t of targets) {
  const buf = renderIcon(t.size, t.maskable);
  writeFileSync(join(outDir, t.file), buf);
  process.stdout.write(`generated ${t.file} (${t.size}x${t.size}, ${buf.length} bytes)\n`);
}
