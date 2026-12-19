// Almacenamiento local (IndexedDB): caché de equipos, borradores autoguardados y cola de envío sin conexión.
let _db;
const open = () => (_db ||= new Promise((res, rej) => {
  const r = indexedDB.open('insp-offline', 1);
  r.onupgradeneeded = () => ['kv', 'outbox', 'drafts'].forEach((n) => r.result.createObjectStore(n));
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
async function tx(store, mode, fn) {
  try {
    const d = await open();
    return await new Promise((res, rej) => {
      const t = d.transaction(store, mode); const out = fn(t.objectStore(store));
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined); t.onerror = t.onabort = () => rej(t.error);
    });
  } catch (e) { console.warn('IndexedDB no disponible', e); return undefined; }
}
export const get = (s, k) => tx(s, 'readonly', (st) => st.get(k));
export const set = (s, k, v) => tx(s, 'readwrite', (st) => { st.put(v, k); });
export const del = (s, k) => tx(s, 'readwrite', (st) => { st.delete(k); });
export const all = async (s) => (await tx(s, 'readonly', (st) => st.getAll())) || [];
