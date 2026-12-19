// Genera los íconos PWA (PNG) sin dependencias: node scripts/make-icons.js
const zlib = require('zlib'), fs = require('fs'), path = require('path');
const crc = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return (b) => { let c = ~0; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; }; })();
const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4); data.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
function png(size, maskable) {
  const px = Buffer.alloc(size * size * 4), set = (x, y, c) => { const i = (y * size + x) * 4; px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255; };
  const navy = [20, 33, 61], yellow = [252, 163, 17], white = [255, 255, 255];
  const s = maskable ? 0.6 : 0.78, o = (1 - s) / 2; // zona segura
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const rr = size * 0.18, dx = Math.max(rr - x, 0, x - (size - 1 - rr)), dy = Math.max(rr - y, 0, y - (size - 1 - rr));
    if (!maskable && dx * dx + dy * dy > rr * rr) { const i = (y * size + x) * 4; px[i + 3] = 0; continue; }
    set(x, y, navy);
  }
  const R = (x0, y0, x1, y1, c) => { for (let y = Math.round((o + y0 * s) * size); y < Math.round((o + y1 * s) * size); y++) for (let x = Math.round((o + x0 * s) * size); x < Math.round((o + x1 * s) * size); x++) set(x, y, c); };
  const C = (cx, cy, r, c) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const X = (o + cx * s) * size, Y = (o + cy * s) * size; if ((x - X) ** 2 + (y - Y) ** 2 <= (r * s * size) ** 2) set(x, y, c); } };
  R(0.08, 0.06, 0.16, 0.8, yellow);     // mástil
  R(0.16, 0.7, 0.45, 0.78, yellow);     // horquilla
  R(0.4, 0.3, 0.95, 0.72, yellow);      // cuerpo
  R(0.5, 0.12, 0.62, 0.3, yellow);      // protector
  R(0.62, 0.34, 0.86, 0.5, navy);       // ventana
  C(0.55, 0.78, 0.11, white); C(0.85, 0.78, 0.11, white); C(0.55, 0.78, 0.05, navy); C(0.85, 0.78, 0.05, navy);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const out = path.join(__dirname, '..', 'public');
fs.writeFileSync(path.join(out, 'icon-192.png'), png(192, false));
fs.writeFileSync(path.join(out, 'icon-512.png'), png(512, false));
fs.writeFileSync(path.join(out, 'icon-maskable-512.png'), png(512, true));
console.log('Íconos generados en public/');
