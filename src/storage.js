// Almacenamiento de fotografías: Supabase Storage (producción) o disco local (desarrollo y pruebas).
const fs = require('fs');
const path = require('path');

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' };
const mimeOf = (name) => MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';

function createStorage(dataDir) {
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const bucket = process.env.SUPABASE_BUCKET || 'inspecciones';

  if (url && key) {
    const h = { Authorization: `Bearer ${key}`, apikey: key };
    const obj = (name) => `${url}/storage/v1/object/${bucket}/${encodeURIComponent(name)}`;
    let ensured;
    const ensureBucket = () => ensured || (ensured = (async () => {
      const r = await fetch(`${url}/storage/v1/bucket`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: bucket, name: bucket, public: false }) });
      if (!r.ok && r.status !== 409) {
        const t = await r.text();
        if (!/already exists|Duplicate/i.test(t)) { ensured = null; throw new Error(`No se pudo preparar el almacenamiento de Supabase: ${t}`); }
      }
    })());
    return {
      kind: 'supabase',
      async put(name, buf) {
        await ensureBucket();
        const r = await fetch(obj(name), { method: 'POST', headers: { ...h, 'Content-Type': mimeOf(name), 'x-upsert': 'false' }, body: buf });
        if (!r.ok) throw new Error(`No se pudo guardar la imagen (${r.status}): ${await r.text()}`);
      },
      async get(name) {
        const r = await fetch(obj(name), { headers: h });
        if (r.status === 404 || r.status === 400) return null;
        if (!r.ok) throw new Error(`No se pudo leer la imagen (${r.status}).`);
        return { buf: Buffer.from(await r.arrayBuffer()), type: mimeOf(name) };
      },
      async remove(name) { await fetch(obj(name), { method: 'DELETE', headers: h }).catch(() => {}); },
    };
  }

  const dir = path.join(dataDir, 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return {
    kind: 'disk',
    async put(name, buf) { fs.writeFileSync(path.join(dir, name), buf); },
    async get(name) {
      const f = path.join(dir, path.basename(name));
      return fs.existsSync(f) ? { buf: fs.readFileSync(f), type: mimeOf(name) } : null;
    },
    async remove(name) { fs.rmSync(path.join(dir, path.basename(name)), { force: true }); },
  };
}
module.exports = { createStorage, mimeOf };
