// Writes public/icon-192.png, icon-512.png and icon-maskable-512.png (no dependencies: tiny PNG encoder).
// Run: node scripts/gen-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = ~0; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };

function png(size, pad) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const s = size * (1 - pad * 2); // art box
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const u = (x - size / 2) / (s / 2), v = (y - size / 2) / (s / 2); // -1..1 inside the art box
      let c = [5, 5, 5];
      const r = Math.hypot(u, v);
      const glow = Math.max(0, 1 - Math.abs(r - 0.78) * 7);
      if (Math.abs(r - 0.78) < 0.06) c = [0, 255, 255];
      else if (glow > 0) c = [0, Math.round(255 * glow * 0.45), Math.round(255 * glow * 0.45)];
      // tank: body square + barrel, orange
      if (Math.abs(u + 0.08) < 0.34 && Math.abs(v) < 0.3) c = [255, 136, 0];
      if (u > 0.2 && u < 0.72 && Math.abs(v) < 0.085) c = [255, 190, 90];
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
writeFileSync('public/icon-192.png', png(192, 0.04));
writeFileSync('public/icon-512.png', png(512, 0.04));
writeFileSync('public/icon-maskable-512.png', png(512, 0.2)); // art inside the 80% safe zone
