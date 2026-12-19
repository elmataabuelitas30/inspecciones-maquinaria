import * as store from '/store.js';
// SPA sin dependencias de build. Operador: /i/<token>. Administración: #/ruta
const $app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const local = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const photoUrl = (n) => `/api/photos/${encodeURIComponent(n)}`;
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
let me = null;

function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = msg;
  document.getElementById('toasts').append(t); setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3000);
}
async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(url, opt); } catch { const er = new Error('Sin conexión con el servidor.'); er.network = true; throw er; }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && me && !url.includes('/auth/')) { me = null; route(); throw new Error('Su sesión expiró. Inicie sesión.'); }
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}
const get = (u) => api('GET', u), post = (u, b) => api('POST', u, b || {}), put = (u, b) => api('PUT', u, b);
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, 'err'); } };

const MST = { disponible: ['b-ok', 'Disponible'], con_novedad: ['b-warn', 'Con novedad'], no_apto: ['b-bad', 'NO APTO PARA OPERAR'] };
const IST = { reportado: ['b-bad', 'Reportado'], pendiente_revision: ['b-warn', 'Pendiente de revisión'], en_mantenimiento: ['b-blue', 'En mantenimiento'], solucionado: ['b-ok', 'Solucionado'] };
const mBadge = (s) => `<span class="badge ${MST[s][0]}">${MST[s][1]}</span>`;
const iBadge = (s) => `<span class="badge ${IST[s][0]}">${IST[s][1]}</span>`;
const ROLES = { admin: 'Administrador', mantenimiento: 'Responsable de mantenimiento', operador: 'Operador' };

function modal(html, { wide } = {}) {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => bg.remove();
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  document.body.append(bg);
  $$('[data-close]', bg).forEach((b) => b.addEventListener('click', close));
  bg.close = close; return bg;
}
document.addEventListener('click', (e) => {
  const img = e.target.closest('img[data-zoom]');
  if (img) { const lb = document.createElement('div'); lb.className = 'lightbox'; lb.innerHTML = `<img src="${img.src}" alt="">`; lb.onclick = () => lb.remove(); document.body.append(lb); }
});
const thumbs = (arr) => (arr?.length ? `<div class="mphoto">${arr.map((n) => `<img data-zoom src="${photoUrl(n)}" alt="Evidencia" loading="lazy">`).join('')}</div>` : '');

// ---------------- Router ----------------
async function route() {
  if (!me) {
    try { me = await get('/api/auth/me'); localStorage.setItem('me', JSON.stringify(me)); }
    catch (e) { me = e.network ? JSON.parse(localStorage.getItem('me') || 'null') : null; }
  }
  netBar();
  const m = location.pathname.match(/^\/i\/([a-f0-9]+)\/?$/);
  if (!me) return viewLogin();
  if (m) return viewInspect(m[1]);
  if (me.role === 'operador') return viewOperatorHome();
  return viewAdmin();
}
window.addEventListener('hashchange', () => { if (me && me.role !== 'operador' && !location.pathname.startsWith('/i/')) viewAdmin(); });

async function viewLogin() {
  let cfg = JSON.parse(localStorage.getItem('cfg') || 'null');
  try { cfg = await get('/api/config'); localStorage.setItem('cfg', JSON.stringify(cfg)); } catch { /* sin conexión: usa lo guardado */ }
  cfg ||= { company: 'Gestión de Maquinaria Industrial', support: 'su supervisor o el área de mantenimiento', version: '' };
  $app.innerHTML = `<main class="login"><form class="card" id="f" autocomplete="on" novalidate aria-labelledby="ttl">
    <div class="brand" style="color:var(--navy);margin-bottom:1.2rem"><div class="logo" aria-hidden="true">🏭</div><div><div id="ttl">Inspección preoperacional</div><div class="muted small" style="font-weight:500">${esc(cfg.company)}</div></div></div>
    <p class="small muted" style="margin-top:0">Ingrese con el número de identificación o de empleado que le asignó la empresa y su contraseña.</p>
    <div class="field"><label for="u">Número de identificación o de empleado</label><input id="u" name="username" autocomplete="username" inputmode="text" autocapitalize="off" spellcheck="false" required aria-describedby="uh"><div id="uh" class="small muted">Use solo uno: el número que figura en su carnet o el que le dio su supervisor.</div></div>
    <div class="field"><label for="p">Contraseña</label><div class="pw"><input id="p" name="password" type="password" autocomplete="current-password" required><button type="button" class="btn sm ghost" id="show" aria-pressed="false">Mostrar</button></div></div>
    <div id="err" role="alert" aria-live="assertive"></div>
    <button class="btn y lg" type="submit">Ingresar</button>
    <details class="help"><summary>¿No puede ingresar o olvidó su contraseña?</summary>
     <p>Por seguridad las contraseñas no se recuperan por correo. Pida a quien administra el sistema (<b>${esc(cfg.support)}</b>) que le cree la cuenta o restablezca su contraseña y le entregue una nueva.</p>
     <p class="small muted">Si está escaneando el código QR de una máquina, al ingresar volverá directamente a su formulario.</p></details>
    <div class="small muted" style="text-align:center;margin-top:1rem">${esc(cfg.company)}${cfg.version ? ' · v' + esc(cfg.version) : ''}</div></form></main>`;
  $('#u').focus();
  $('#show').onclick = (e) => { const p = $('#p'), on = p.type === 'password'; p.type = on ? 'text' : 'password'; e.target.textContent = on ? 'Ocultar' : 'Mostrar'; e.target.setAttribute('aria-pressed', on); };
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const btn = $('button[type=submit]', e.target), err = $('#err'); err.innerHTML = '';
    if (!$('#u').value.trim() || !$('#p').value) { err.innerHTML = '<div class="alert bad">Escriba su identificación y su contraseña.</div>'; return ($('#u').value.trim() ? $('#p') : $('#u')).focus(); }
    btn.disabled = true; btn.textContent = 'Ingresando…';
    try { me = await post('/api/auth/login', { employee_id: $('#u').value, password: $('#p').value }); localStorage.setItem('me', JSON.stringify(me)); route(); }
    catch (er) {
      err.innerHTML = `<div class="alert bad">${esc(er.network ? 'No hay conexión con el servidor. Revise su internet e intente de nuevo.' : er.message)}<br><span class="small">Revise que escribió bien su número y la contraseña. Si no puede ingresar, pida ayuda a: <b>${esc(cfg.support)}</b>.</span></div>`;
      btn.disabled = false; btn.textContent = 'Ingresar'; $('#p').select();
    }
  };
}
async function logout() { await post('/api/auth/logout').catch(() => {}); localStorage.removeItem('me'); me = null; history.pushState({}, '', '/'); route(); }

// ---------------- Sincronización y utilidades sin conexión ----------------
const isOnline = () => navigator.onLine !== false;
let view = '', syncing = false;
const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtTs = (ms) => new Date(ms).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' });

function netBar() {
  let b = document.getElementById('netbar');
  if (!b) { b = document.createElement('div'); b.id = 'netbar'; document.body.append(b); }
  b.hidden = isOnline();
  b.textContent = '📴 Sin conexión — puede seguir: sus inspecciones se guardan en el teléfono y se envían solas al volver la señal.';
}
window.addEventListener('offline', netBar);
window.addEventListener('online', () => { netBar(); syncOutbox(); });

async function compress(file) {      // fotos ligeras: máx. 1280 px, JPEG 75 %
  try {
    const bmp = await createImageBitmap(file); const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.75)); return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}

async function sendEntry(e) {
  const fd = new FormData(); fd.append('payload', JSON.stringify(e.payload));
  e.files.forEach((f) => fd.append(f.key, f.blob, f.name));
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 60000);
  let r;
  try { r = await fetch('/api/inspections', { method: 'POST', body: fd, signal: ctl.signal }); } catch { return { net: true }; } finally { clearTimeout(timer); }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return { ok: true, data };
  if ([401, 408, 429].includes(r.status) || r.status >= 500) return { retry: true, status: r.status };
  return { rejected: true, error: data.error || `Error ${r.status}` };
}
const outboxFor = async () => (await store.all('outbox')).filter((e) => e.userId === me?.id).sort((a, b) => a.createdAt - b.createdAt);

async function syncOutbox() {
  if (syncing || !me || !isOnline()) return;
  syncing = true; let changed = false;
  try {
    for (const e of (await outboxFor()).filter((x) => x.status !== 'rejected')) {
      const r = await sendEntry(e);
      if (r.ok) { await store.del('outbox', e.uuid); changed = true; toast(`Inspección de ${e.code} enviada ✔`, 'ok'); }
      else if (r.rejected) { e.status = 'rejected'; e.error = r.error; await store.set('outbox', e.uuid, e); changed = true; }
      else break;   // sin señal o sesión vencida: se reintenta luego
    }
  } finally { syncing = false; if (changed) window.dispatchEvent(new Event('outbox')); }
}
window.addEventListener('outbox', () => { if (view === 'home') viewOperatorHome(); });
setInterval(() => syncOutbox(), 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncOutbox(); });

async function prefetchMachines(force) {
  if (!isOnline()) return 0;
  const last = await store.get('kv', 'prefetchAt');
  if (!force && last && Date.now() - last < 12 * 3600e3) return 0;
  const list = await get('/api/operator/prefetch');
  for (const x of list) await store.set('kv', 'info:' + x.token, x.data);
  await store.set('kv', 'machinelist', list.map((x) => ({ token: x.token, ...x.data.machine })));
  await store.set('kv', 'prefetchAt', Date.now());
  return list.length;
}

// ---------------- Operador ----------------
async function viewOperatorHome() {
  view = 'home';
  let list;
  try { list = await get('/api/inspections?limit=50'); await store.set('kv', 'mylist:' + me.id, list); }
  catch { list = (await store.get('kv', 'mylist:' + me.id)) || []; }
  if (isOnline()) await prefetchMachines(true).catch(() => {});
  const out = await outboxFor(), pf = await store.get('kv', 'prefetchAt'), ml = (await store.get('kv', 'machinelist')) || [];
  $app.innerHTML = opShell(`<h1>Hola, ${esc(me.name.split(' ')[0])} 👋</h1>
   <div class="card"><b>Para iniciar una inspección:</b><ol style="margin:.5rem 0 0;padding-left:1.2rem"><li>Escanee el código QR pegado en la máquina con la cámara de su celular.</li><li>Revise cada punto, tome fotos si hay fallas y firme.</li></ol>
   <p class="small muted" style="margin:.6rem 0 0">Funciona sin internet: se guarda en el teléfono y se envía sola al volver la señal.</p></div>
   <div class="section-t">Elegir equipo manualmente</div><div class="card"><label for="pick">Tipo y modelo de equipo</label><select id="pick"><option value="">Seleccione el equipo a inspeccionar…</option>${ml.map((x) => `<option value="${esc(x.token)}">${esc(x.code)} · ${esc(x.type_name)} · ${esc([x.brand, x.model].filter(Boolean).join(' ') || x.name)}${x.status === 'no_apto' ? ' (NO APTO)' : ''}</option>`).join('')}</select><button class="btn y lg mt" id="openpick" disabled>Abrir formulario</button><p class="small muted" style="margin:.5rem 0 0">Úselo si no puede escanear el QR. La lista de verificación depende del tipo de equipo.</p></div>
   ${out.length ? `<div class="section-t">Pendientes de envío (${out.length})</div>${out.map((e) => `<div class="card mt"><div class="flex"><b class="grow">${esc(e.code)}</b>${e.status === 'rejected' ? '<span class="badge b-bad">Rechazada</span>' : '<span class="badge b-warn">Esperando conexión</span>'}</div><div class="muted small">Realizada ${fmtTs(e.createdAt)}</div>${e.status === 'rejected' ? `<div class="alert bad mt">No se pudo enviar: ${esc(e.error)}</div><button class="btn sm ghost" data-disc="${esc(e.uuid)}">Descartar</button>` : ''}</div>`).join('')}${out.some((e) => e.status !== 'rejected') ? '<button class="btn y lg mt" id="syncnow">Enviar ahora</button>' : ''}` : ''}
   <div class="section-t">Uso sin conexión</div>
   <div class="card"><div class="small muted">${pf ? `Equipos guardados en el teléfono: ${fmtTs(pf)}` : 'Aún no se han guardado los equipos en el teléfono.'}</div><button class="btn ghost mt" id="pre">⬇ Guardar equipos para usar sin internet</button></div>
   <div class="section-t">Mis inspecciones</div>
   ${list.length ? list.map((i) => `<div class="card mt" data-id="${i.id}" style="cursor:pointer"><div class="flex"><b class="grow">${esc(i.machine_code)} · ${esc(i.machine_name)}</b>${i.has_critical ? '<span class="badge b-bad">Falla de seguridad</span>' : i.has_issues ? '<span class="badge b-warn">Con novedades</span>' : '<span class="badge b-ok">Sin novedades</span>'}</div><div class="muted small">${local(i.created_at)} · Turno ${esc(i.shift)}</div></div>`).join('') : '<p class="muted">Aún no tiene inspecciones registradas.</p>'}`);
  bindOpShell();
  $$('[data-id]').forEach((c) => (c.onclick = () => showInspection(+c.dataset.id)));
  $('#pick').onchange = (e) => ($('#openpick').disabled = !e.target.value);
  $('#openpick').onclick = () => { history.pushState({}, '', '/i/' + $('#pick').value); route(); };
  $$('[data-disc]').forEach((b) => (b.onclick = async () => { if (confirm('¿Descartar esta inspección? Se perderá.')) { await store.del('outbox', b.dataset.disc); viewOperatorHome(); } }));
  if ($('#syncnow')) $('#syncnow').onclick = async () => { if (!isOnline()) return toast('Aún no hay conexión.', 'err'); await syncOutbox(); viewOperatorHome(); };
  $('#pre').onclick = guard(async () => { if (!isOnline()) throw new Error('Necesita conexión para guardar los equipos.'); const n = await prefetchMachines(true); toast(`${n} equipos guardados para uso sin internet.`, 'ok'); viewOperatorHome(); });
  syncOutbox(); prefetchMachines(false).catch(() => {});
}

async function viewInspect(token) {
  view = 'inspect';
  let info, fromCache = false;
  try { info = await get(`/api/by-token/${token}`); store.set('kv', 'info:' + token, info); }
  catch (e) {
    if (!e.network) { $app.innerHTML = opShell(`<div class="alert bad mt">${esc(e.message)}</div>`); return bindOpShell(); }
    info = await store.get('kv', 'info:' + token); fromCache = true;
    if (!info) { $app.innerHTML = opShell('<div class="alert warn mt">Sin conexión y este equipo aún no está guardado en el teléfono. Conéctese una vez a internet y pulse “Guardar equipos para usar sin internet” en Mis registros.</div>'); return bindOpShell(); }
  }
  if (!fromCache) api('POST', '/api/drafts/start', { token }).catch(() => {});
  const { machine: m, items, shifts } = info;
  const S = { uuid: crypto.randomUUID(), ans: {}, general: [], shift: '', meter: '', obs: '', accepted: false, sending: false };
  items.forEach((i) => (S.ans[i.id] = { result: '', comment: '', files: [] }));
  const pad = { drawn: 0 }, dkey = `${me.id}:${token}`;
  const unit = m.meter_unit === 'km' ? 'Kilometraje' : 'Horómetro';

  $app.innerHTML = opShell(`
   <div id="restored"></div>
   ${fromCache ? '<div class="alert warn">Sin conexión: usando los datos guardados del equipo. La inspección se enviará al volver la señal.</div>' : ''}
   <div class="machine-head">${m.photo && !fromCache ? `<img src="${photoUrl(m.photo)}" alt="" onerror="this.remove()">` : ''}<div class="grow"><div class="code">${esc(m.code)}</div><div>${esc(m.name)}</div><div class="small" style="opacity:.8">${esc([m.brand, m.model].filter(Boolean).join(' '))} · ${esc(m.type_name)}</div></div></div>
   ${m.status === 'no_apto' ? '<div class="alert bad mt">⛔ <b>EQUIPO NO APTO PARA OPERAR.</b> No lo utilice hasta que mantenimiento lo habilite. Puede registrar esta inspección para reportar novedades.</div>' : ''}
   ${info.open_issues.length ? `<div class="alert warn mt">Novedades abiertas en este equipo: ${info.open_issues.map((i) => esc(i.title)).join(', ')}.</div>` : ''}
   <div class="section-t">1 · Datos de la inspección</div>
   <div class="card"><div class="row">
     <div class="field"><label>Operador</label><input value="${esc(me.name)}" disabled></div>
     <div class="field"><label>Identificación</label><input value="${esc(me.employee_id)}" disabled></div>
     <div class="field"><label>Fecha y hora</label><input id="clock" disabled></div>
     <div class="field"><label>Equipo</label><input value="${esc(m.code)} — ${esc(m.name)}" disabled></div>
     <div class="field"><label for="meter">${unit} actual (${esc(m.meter_unit)}) · último: ${m.meter}</label><input id="meter" type="number" inputmode="decimal" min="0" step="0.1" placeholder="Ej. ${m.meter}"></div>
     <div class="field"><label for="shift">Turno de trabajo</label><select id="shift"><option value="">Seleccione…</option>${shifts.map((s) => `<option>${esc(s)}</option>`).join('')}</select></div>
   </div><div id="dupwarn"></div></div>
   <div class="section-t">2 · Lista de inspección <span id="prog" style="float:right"></span></div>
   <div class="progress"><i id="bar" style="width:0"></i></div><div style="height:.7rem"></div>
   <div id="items">${items.map((i) => `<div class="chk" id="it${i.id}"><div class="chk-t"><span>${esc(i.label)}</span>${i.critical ? '<span class="badge b-gray" title="Una falla aquí bloquea el equipo">Seguridad</span>' : ''}</div>
     <div class="seg" data-item="${i.id}"><button type="button" data-r="bueno">✓ Bueno</button><button type="button" data-r="malo">✗ Malo</button><button type="button" data-r="na">N/A</button></div>
     <div class="bad-box" hidden><label>Explique el problema (obligatorio)</label><textarea data-c="${i.id}" placeholder="Qué falla observa, dónde, desde cuándo…"></textarea>
       <div class="photo-btns mt"><label class="btn ghost">📷 Tomar foto<input type="file" accept="image/*" capture="environment" data-p="${i.id}"></label><label class="btn ghost">🖼 Galería<input type="file" accept="image/*" multiple data-p="${i.id}"></label></div>
       <div class="thumbs" id="th${i.id}"></div></div></div>`).join('')}</div>
   <div class="section-t">3 · Subir imágenes y observaciones</div>
   <div class="card"><div class="field"><label for="obs">Observaciones generales (opcional)</label><textarea id="obs"></textarea></div>
    <label>Imágenes del equipo (opcional)</label><div class="dropzone"><div class="dz-i">📷</div><div><b>Suba fotos del equipo</b><div class="small muted">Tome una foto o elíjala de la galería. Máx. 6, se comprimen solas.</div></div><div class="photo-btns" style="width:100%"><label class="btn y">📷 Tomar foto<input type="file" accept="image/*" capture="environment" data-p="general"></label><label class="btn ghost">🖼 Subir de galería<input type="file" accept="image/*" multiple data-p="general"></label></div></div><div class="thumbs" id="thgeneral"></div></div>
   <div class="section-t">4 · Declaración y firma</div>
   <div class="card"><div class="decl">${esc(info.declaration)}</div>
    <label class="consent"><input type="checkbox" id="acc"> <span>Acepto la declaración anterior</span></label>
    <div class="field mt"><label>Firma (dibuje con el dedo)</label><canvas class="sig" id="sig"></canvas><button type="button" class="btn sm ghost mt" id="clr">Borrar firma</button></div></div>
   <div id="err" class="mt"></div>
   <div class="sticky-bar"><div class="in"><div class="small muted" id="saved" style="text-align:center;margin-bottom:.3rem">Se guarda automáticamente en su teléfono</div><button class="btn y lg" id="send">Enviar inspección</button></div></div>`);
  bindOpShell();
  const tick = () => { const c = $('#clock'); if (c) c.value = new Date().toLocaleString('es-CO'); }; tick(); const clk = setInterval(() => (document.body.contains($('#clock')) ? tick() : clearInterval(clk)), 1000);
  const cv = $('#sig'), ctx = cv.getContext('2d');

  // ---- autoguardado: sobrevive a bloqueo de pantalla, cierre del navegador o corte de internet ----
  let pt;
  const saveNow = async () => {
    if (S.sending) return;
    await store.set('drafts', dkey, { uuid: S.uuid, shift: S.shift, meter: S.meter, obs: S.obs, accepted: S.accepted, ans: S.ans, general: S.general, sig: pad.drawn >= 8 ? cv.toDataURL('image/png') : null, savedAt: Date.now() });
    const el = $('#saved'); if (el) el.textContent = `Guardado en el teléfono ${new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}`;
  };
  const persist = () => { clearTimeout(pt); pt = setTimeout(saveNow, 400); };
  if (window.__vis) document.removeEventListener('visibilitychange', window.__vis);
  window.__vis = () => { if (document.visibilityState === 'hidden' && document.body.contains($('#send'))) saveNow(); };
  document.addEventListener('visibilitychange', window.__vis);

  const refresh = () => {
    const done = items.filter((i) => S.ans[i.id].result).length;
    $('#prog').textContent = `${done}/${items.length}`; $('#bar').style.width = `${(done / items.length) * 100}%`;
  };
  const setResult = (id, r) => {
    S.ans[id].result = r; const seg = $(`.seg[data-item="${id}"]`);
    $$('button', seg).forEach((x) => (x.className = x.dataset.r === r ? `on ${r}` : ''));
    const box = $(`#it${id}`); box.classList.toggle('is-malo', r === 'malo'); box.classList.remove('err'); $('.bad-box', box).hidden = r !== 'malo'; refresh();
  };
  $$('.seg button').forEach((b) => (b.onclick = () => { setResult(+b.parentElement.dataset.item, b.dataset.r); persist(); }));
  $$('[data-c]').forEach((t) => (t.oninput = () => { S.ans[t.dataset.c].comment = t.value; persist(); }));
  const renderThumbs = (key) => {
    const files = key === 'general' ? S.general : S.ans[key].files, box = $(`#th${key}`); box.innerHTML = '';
    files.forEach((f, k) => { const d = document.createElement('div'); d.className = 'thumb'; const im = new Image(); im.src = URL.createObjectURL(f); const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', 'Quitar foto'); x.onclick = () => { files.splice(k, 1); renderThumbs(key); persist(); }; d.append(im, x); box.append(d); });
  };
  $$('[data-p]').forEach((inp) => (inp.onchange = async () => {
    const key = inp.dataset.p, files = key === 'general' ? S.general : S.ans[key].files;
    for (const f of inp.files) { if (files.length >= 6) { toast('Máximo 6 fotos por punto.', 'err'); break; } files.push(await compress(f)); }
    inp.value = ''; renderThumbs(key); if (key !== 'general') $(`#it${key}`).classList.remove('err'); persist();
  }));
  const shiftChanged = () => { $('#dupwarn').innerHTML = info.already_today.includes(S.shift) ? `<div class="alert warn">Ya registró una inspección de este equipo en el turno ${esc(S.shift)} hoy.</div>` : ''; };
  $('#shift').onchange = (e) => { S.shift = e.target.value; shiftChanged(); persist(); };
  $('#meter').oninput = (e) => { S.meter = e.target.value; persist(); };
  $('#obs').oninput = (e) => { S.obs = e.target.value; persist(); };
  $('#acc').onchange = (e) => { S.accepted = e.target.checked; persist(); };

  let drawing = false;
  const fit = () => { const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1; cv.width = r.width * d; cv.height = r.height * d; ctx.scale(d, d); ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.strokeStyle = '#111'; }; fit();
  const pt2 = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  cv.onpointerdown = (e) => { drawing = true; cv.setPointerCapture(e.pointerId); const [x, y] = pt2(e); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + .1, y + .1); ctx.stroke(); pad.drawn++; };
  cv.onpointermove = (e) => { if (!drawing) return; const [x, y] = pt2(e); ctx.lineTo(x, y); ctx.stroke(); pad.drawn++; };
  cv.onpointerup = cv.onpointercancel = () => { drawing = false; persist(); };
  $('#clr').onclick = () => { ctx.clearRect(0, 0, cv.width, cv.height); pad.drawn = 0; persist(); };

  // ---- recuperar avance guardado ----
  const saved = await store.get('drafts', dkey);
  if (saved && Date.now() - saved.savedAt < 36 * 3600e3) {
    S.uuid = saved.uuid; S.shift = saved.shift || ''; S.meter = saved.meter || ''; S.obs = saved.obs || ''; S.accepted = !!saved.accepted;
    $('#shift').value = S.shift; $('#meter').value = S.meter; $('#obs').value = S.obs; $('#acc').checked = S.accepted; shiftChanged();
    items.forEach((i) => { const a = saved.ans?.[i.id]; if (!a) return; S.ans[i.id].comment = a.comment || ''; S.ans[i.id].files = a.files || []; if (a.result) setResult(i.id, a.result); $(`[data-c="${i.id}"]`).value = S.ans[i.id].comment; renderThumbs(i.id); });
    S.general = saved.general || []; renderThumbs('general');
    if (saved.sig) { const im = new Image(); im.onload = () => { ctx.drawImage(im, 0, 0, cv.getBoundingClientRect().width, cv.getBoundingClientRect().height); pad.drawn = 20; }; im.src = saved.sig; }
    $('#restored').innerHTML = '<div class="alert ok">💾 Recuperamos su avance guardado. <button class="btn sm ghost" id="fresh" type="button">Empezar de nuevo</button></div>';
    $('#fresh').onclick = async () => { await store.del('drafts', dkey); viewInspect(token); };
  }

  $('#send').onclick = async () => {
    if (S.sending) return;
    const fail = (msg, el) => { $('#err').innerHTML = `<div class="alert bad">${esc(msg)}</div>`; (el || $('#err')).scrollIntoView({ behavior: 'smooth', block: 'center' }); el?.classList.add('err'); };
    $$('.err').forEach((x) => x.classList.remove('err')); $('#err').innerHTML = '';
    if (S.meter === '' || +S.meter < 0 || isNaN(+S.meter)) return fail(`Ingrese el ${unit.toLowerCase()}.`, $('#meter'));
    if (!fromCache && isOnline() && +S.meter < m.meter) return fail(`El ${unit.toLowerCase()} no puede ser menor al último registrado (${m.meter}).`, $('#meter'));
    if (!S.shift) return fail('Seleccione el turno de trabajo.', $('#shift'));
    for (const i of items) {
      const a = S.ans[i.id], box = $(`#it${i.id}`);
      if (!a.result) return fail(`Falta responder: ${i.label}`, box);
      if (a.result === 'malo' && a.comment.trim().length < 5) return fail(`Explique el problema en: ${i.label}`, box);
      if (a.result === 'malo' && !a.files.length) return fail(`Adjunte una fotografía del problema en: ${i.label}`, box);
    }
    if (!S.accepted) return fail('Debe aceptar la declaración del operador.', $('#acc'));
    if (pad.drawn < 8) return fail('Debe firmar en el recuadro.', cv);
    S.sending = true; clearTimeout(pt); const btn = $('#send'); btn.disabled = true; btn.textContent = 'Enviando… no cierre esta pantalla';
    const entry = {
      uuid: S.uuid, userId: me.id, token, code: m.code, createdAt: Date.now(), status: 'pending',
      payload: { token, client_uuid: S.uuid, shift: S.shift, meter: S.meter, observations: S.obs, accepted: true, signature: cv.toDataURL('image/png'), captured_at: new Date().toISOString(), local_date: localDate(), offline: false, answers: items.map((i) => ({ item_id: i.id, result: S.ans[i.id].result, comment: S.ans[i.id].comment })) },
      files: [...items.flatMap((i) => S.ans[i.id].files.map((f, k) => ({ key: `photo_${i.id}`, blob: f, name: `f${k}.jpg` }))), ...S.general.map((f, k) => ({ key: 'general', blob: f, name: `g${k}.jpg` }))],
    };
    await store.set('outbox', entry.uuid, entry);        // primero se guarda en el teléfono: nunca se pierde
    const r = await sendEntry(entry);
    const hasCrit = items.some((i) => i.critical && S.ans[i.id].result === 'malo'), nBad = items.filter((i) => S.ans[i.id].result === 'malo').length;
    if (r.rejected) { await store.del('outbox', entry.uuid); S.sending = false; btn.disabled = false; btn.textContent = 'Enviar inspección'; return fail(r.error); }
    if (!r.ok) {
      if (!(await store.get('outbox', entry.uuid))) { S.sending = false; btn.disabled = false; btn.textContent = 'Enviar inspección'; return fail('No hay conexión y no se pudo guardar en el teléfono. Intente de nuevo cuando tenga señal.'); }
      entry.payload.offline = true; await store.set('outbox', entry.uuid, entry); await store.del('drafts', dkey);
      $app.innerHTML = opShell(`<div class="done card"><div class="big">💾</div><h1>Guardada en el teléfono</h1><p>${esc(m.code)} · ${esc(m.name)}</p>
        <div class="alert warn">No hay conexión estable. <b>Se enviará automáticamente</b> cuando vuelva la señal; no necesita hacer nada más.</div>
        ${hasCrit ? '<div class="alert bad"><b>Reportó una falla de seguridad: NO opere este equipo</b> y avise a su supervisor.</div>' : nBad ? '<div class="alert warn">Reportó novedades. Avise a su supervisor.</div>' : ''}
        <button class="btn y lg" id="again">Ir a mis registros</button></div>`);
      bindOpShell(); $('#again').onclick = () => { history.pushState({}, '', '/'); route(); }; return;
    }
    await store.del('outbox', entry.uuid); await store.del('drafts', dkey);
    const d = r.data;
    $app.innerHTML = opShell(`<div class="done card"><div class="big">${d.status === 'no_apto' ? '⛔' : d.issues ? '⚠️' : '✅'}</div><h1>Inspección enviada</h1>
     <p>${esc(m.code)} · ${esc(m.name)}</p>${d.status === 'no_apto' ? '<div class="alert bad"><b>EQUIPO NO APTO PARA OPERAR.</b> Se notificó a mantenimiento. No use esta máquina.</div>' : d.issues ? `<div class="alert warn">Se registraron ${d.issues} novedad(es) para mantenimiento.</div>` : '<div class="alert ok">Sin novedades. Puede operar el equipo con seguridad.</div>'}
     <button class="btn y lg" id="again">Ver mis inspecciones</button></div>`);
    bindOpShell(); $('#again').onclick = () => { history.pushState({}, '', '/'); route(); };
  };
}

function opShell(inner) {
  return `<div class="op-top"><div class="logo" style="width:34px;height:34px;font-size:1.1rem">🏭</div><div class="grow"><b>${esc(me.name)}</b><div class="small" style="opacity:.75">${esc(me.employee_id)}</div></div>
   <a class="btn sm y" href="/" id="home">Mis registros</a><button class="btn sm ghost" id="out">Salir</button></div><div class="hazard"></div><div class="op-wrap">${inner}</div>`;
}
function bindOpShell() {
  $('#out').onclick = logout; $('#home').onclick = (e) => { e.preventDefault(); history.pushState({}, '', '/'); route(); };
}

async function showInspection(id) {
  const i = await get(`/api/inspections/${id}`).catch((e) => { toast(e.message, 'err'); return null; }); if (!i) return;
  const bg = modal(`<div class="flex"><h2 class="grow">Inspección #${i.id} · ${esc(i.machine_code)}</h2><button class="btn sm ghost" data-close>Cerrar</button></div>
   <p class="muted small">${esc(i.operator_name)} (${esc(i.employee_id)}) · Turno ${esc(i.shift)} · ${i.meter_unit === 'km' ? 'Km' : 'Horómetro'} ${i.meter} · Registrada ${local(i.created_at)}</p>
   ${i.has_critical ? '<div class="alert bad">Esta inspección reportó fallas que comprometen la seguridad.</div>' : ''}
   <div class="tbl"><table><thead><tr><th>Elemento</th><th>Resultado</th><th>Detalle</th></tr></thead><tbody>${i.answers.map((a) => `<tr><td>${esc(a.label)}${a.critical ? ' <span class="badge b-gray">Seguridad</span>' : ''}</td><td><span class="badge ${a.result === 'bueno' ? 'b-ok' : a.result === 'malo' ? 'b-bad' : 'b-gray'}">${a.result === 'na' ? 'No aplica' : a.result === 'bueno' ? 'Bueno' : 'Malo'}</span></td><td>${esc(a.comment || '')}${thumbs(a.photos)}</td></tr>`).join('')}</tbody></table></div>
   ${i.observations ? `<h3 class="mt">Observaciones</h3><p>${esc(i.observations)}</p>` : ''}${i.general_photos.length ? `<h3>Fotos generales</h3>${thumbs(i.general_photos)}` : ''}
   ${i.corrections.length ? `<h3 class="mt">Correcciones administrativas</h3>${i.corrections.map((c) => `<div class="alert warn small">${local(c.created_at)} · ${esc(c.user_name)}: <b>${esc(c.field)}</b> "${esc(c.old_value ?? '')}" → "${esc(c.new_value)}" — ${esc(c.reason)}</div>`).join('')}` : ''}
   <h3 class="mt">Declaración y firma</h3><p class="small muted">${esc(i.declaration)}<br>Aceptada: ${local(i.accepted_at)}</p><img src="${photoUrl(i.signature)}" alt="Firma" style="max-width:260px;background:#fff;border:1px solid #ddd;border-radius:8px">
   <div class="flex mt"><a class="btn" href="/api/inspections/${i.id}/pdf">⬇ PDF</a>${me.role === 'admin' ? '<button class="btn ghost" id="corr">Registrar corrección</button>' : ''}</div>`, { wide: true });
  const c = $('#corr', bg);
  if (c) c.onclick = () => {
    const m2 = modal(`<h2>Corrección administrativa</h2><p class="muted small">El registro original no se modifica: la corrección queda anexa y auditada.</p>
     <div class="field"><label>Campo</label><select id="cf"><option value="observations">Observaciones</option><option value="meter">Horómetro/Km</option><option value="shift">Turno</option></select></div>
     <div class="field"><label>Nuevo valor</label><input id="cv"></div><div class="field"><label>Motivo (obligatorio)</label><textarea id="cr"></textarea></div>
     <div class="flex"><button class="btn y" id="cs">Guardar corrección</button><button class="btn ghost" data-close>Cancelar</button></div>`);
    $('#cs', m2).onclick = guard(async () => { await post(`/api/inspections/${i.id}/corrections`, { field: $('#cf', m2).value, new_value: $('#cv', m2).value, reason: $('#cr', m2).value }); m2.close(); bg.close(); toast('Corrección registrada.', 'ok'); showInspection(i.id); });
  };
}

// ---------------- Administración ----------------
const NAV = [['dashboard', '📊', 'Panel'], ['supervision', '👁', 'Supervisión'], ['workers', '🧑‍🏭', 'Trabajadores'], ['machines', '🚜', 'Equipos'], ['issues', '🛠', 'Novedades'], ['inspections', '📋', 'Inspecciones'], ['users', '👥', 'Usuarios', 'admin'], ['types', '☑️', 'Listas de inspección', 'admin'], ['audit', '🔎', 'Auditoría', 'admin']];
let charts = [];
async function viewAdmin() {
  const [page = 'dashboard', arg] = (location.hash.replace(/^#\/?/, '') || 'dashboard').split('/');
  if (!$('.shell')) {
    $app.innerHTML = `<div class="topbar-m"><button class="btn sm y" id="burger" aria-label="Menú">☰</button><b class="grow">Inspecciones</b><button class="btn sm y bell" id="bell2" aria-label="Alertas">🔔<b class="nb" hidden></b></button></div><div class="shell"><nav class="side" id="side"><div class="brand"><div class="logo">🏭</div><span class="grow">Mantenimiento</span><button class="btn sm y bell" id="bell" aria-label="Alertas">🔔<b class="nb" hidden></b></button></div>
     ${NAV.filter((n) => !n[3] || n[3] === me.role).map(([k, ic, l]) => `<a href="#/${k}" data-k="${k}">${ic} ${l}</a>`).join('')}
     <div class="foot"><b>${esc(me.name)}</b><br><span style="opacity:.7">${ROLES[me.role]}</span><div class="flex mt"><button class="btn sm ghost" id="pw">Contraseña</button><button class="btn sm ghost" id="out">Salir</button></div></div></nav><main class="main" id="main"></main></div>`;
    $('#bell').onclick = guard(openBell); $('#bell2').onclick = guard(openBell); pollNotifs(); clearInterval(bellTimer); bellTimer = setInterval(pollNotifs, 30000);
    $('#out').onclick = logout; $('#burger').onclick = () => $('#side').classList.toggle('open');
    $('#side').onclick = (e) => { if (e.target.closest('a')) $('#side').classList.remove('open'); };
    $('#pw').onclick = () => {
      const m = modal(`<h2>Cambiar contraseña</h2><div class="field"><label>Actual</label><input id="a" type="password"></div><div class="field"><label>Nueva (mín. 8)</label><input id="b" type="password"></div><div class="flex"><button class="btn y" id="s">Guardar</button><button class="btn ghost" data-close>Cancelar</button></div>`);
      $('#s', m).onclick = guard(async () => { await post('/api/auth/password', { current: $('#a', m).value, next: $('#b', m).value }); m.close(); toast('Contraseña actualizada.', 'ok'); });
    };
  }
  $$('.side a').forEach((a) => a.classList.toggle('on', a.dataset.k === page));
  view = 'admin'; clearInterval(window.__sup); charts.forEach((c) => c.destroy()); charts = [];
  const main = $('#main'); main.innerHTML = '<p class="muted">Cargando…</p>';
  const views = { supervision: vSupervision, workers: vWorkers, worker: vWorker, dashboard: vDashboard, machines: vMachines, machine: vMachine, issues: vIssues, inspections: vInspections, users: vUsers, types: vTypes, audit: vAudit };
  try { await (views[page] || vDashboard)(main, arg); } catch (e) { main.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; }
}

async function vDashboard(el) {
  const [d] = await Promise.all([get('/api/dashboard'), loadChart()]);
  const k = (n, l, c) => `<div class="kpi ${c}"><div class="n">${n}</div><div class="l">${l}</div></div>`;
  el.innerHTML = `<h1>Panel de control</h1><div class="kpis">${k(d.total, 'Equipos registrados', '')}${k(d.disponibles, 'Disponibles', 'ok')}${k(d.con_novedad, 'Con novedades', 'warn')}${k(d.no_apto, 'NO APTOS', 'bad')}${k(d.inspections_today, 'Inspecciones hoy', 'blue')}${k(d.pending_today, 'Pendientes hoy', 'warn')}${k(d.open_issues, 'Reportes de falla abiertos', 'bad')}</div>
  ${d.no_apto ? `<div class="alert bad">⛔ ${d.no_apto} equipo(s) NO APTO(S) para operar: ${d.needs_maintenance.filter((m) => m.status === 'no_apto').map((m) => `<a href="#/machine/${m.id}">${esc(m.code)}</a>`).join(', ')}</div>` : ''}
  <div class="grid2"><div class="card"><h3>Inspecciones — últimos 14 días</h3><div class="chart-box"><canvas id="c1"></canvas></div></div>
   <div class="card"><h3>Estado de la flota</h3><div class="chart-box"><canvas id="c2"></canvas></div></div>
   <div class="card"><h3>Fallas más frecuentes</h3><div class="chart-box"><canvas id="c3"></canvas></div></div>
   <div class="card"><h3>Novedades por estado</h3><div class="chart-box"><canvas id="c4"></canvas></div></div></div>
  <div class="grid2"><div class="card"><h3>Inspecciones pendientes hoy (${d.pending_today})</h3>${d.pending.length ? `<div class="flex">${d.pending.map((m) => `<a class="badge b-warn" href="#/machine/${m.id}">${esc(m.code)}</a>`).join('')}</div>` : '<p class="muted">Todos los equipos fueron inspeccionados hoy ✅</p>'}
    <h3 class="mt">Operadores que inspeccionaron hoy</h3>${d.operators_today.length ? `<table><tbody>${d.operators_today.map((o) => `<tr><td>${esc(o.operator_name)} <span class="muted">(${esc(o.employee_id)})</span></td><td class="right">${o.n} insp.</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Aún sin inspecciones hoy.</p>'}</div>
   <div class="card"><h3>Equipos que requieren mantenimiento</h3>${d.needs_maintenance.length ? `<div class="tbl"><table><tbody>${d.needs_maintenance.map((m) => `<tr class="click" onclick="location.hash='#/machine/${m.id}'"><td><b>${esc(m.code)}</b> ${esc(m.name)}</td><td>${mBadge(m.status)}${m.service_due ? ' <span class="badge b-blue">Servicio programado vencido</span>' : ''}</td><td>${m.open_issues} nov.</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Ningún equipo requiere mantenimiento.</p>'}</div></div>
  <div class="card"><h3>Novedades abiertas recientes</h3>${issueTable(d.recent_issues)}</div>`;
  const base = { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } };
  charts.push(new Chart($('#c1'), { type: 'bar', data: { labels: d.series.map((s) => s.date.slice(5)), datasets: [{ label: 'Inspecciones', data: d.series.map((s) => s.n), backgroundColor: '#14213d' }, { label: 'Con novedades', data: d.series.map((s) => s.bad), backgroundColor: '#fca311' }] }, options: { ...base, plugins: { legend: { display: true } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } }));
  charts.push(new Chart($('#c2'), { type: 'doughnut', data: { labels: ['Disponibles', 'Con novedad', 'No aptos'], datasets: [{ data: [d.disponibles, d.con_novedad, d.no_apto], backgroundColor: ['#1b7a3a', '#fca311', '#c0152f'] }] }, options: { ...base, plugins: { legend: { display: true, position: 'bottom' } } } }));
  charts.push(new Chart($('#c3'), { type: 'bar', data: { labels: d.top_failures.map((f) => f.label), datasets: [{ data: d.top_failures.map((f) => f.n), backgroundColor: '#c0152f' }] }, options: { ...base, indexAxis: 'y', scales: { x: { beginAtZero: true, ticks: { precision: 0 } } } } }));
  charts.push(new Chart($('#c4'), { type: 'bar', data: { labels: d.issues_by_status.map((s) => s.label), datasets: [{ data: d.issues_by_status.map((s) => s.n), backgroundColor: ['#c0152f', '#fca311', '#2a4cb3', '#1b7a3a'] }] }, options: { ...base, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } }));
}

function issueTable(rows) {
  if (!rows.length) return '<p class="muted">Sin novedades.</p>';
  return `<div class="tbl"><table><thead><tr><th>#</th><th>Equipo</th><th>Falla</th><th>Estado</th><th>Responsable</th><th>Fecha</th></tr></thead><tbody>${rows.map((r) => `<tr class="click" data-issue="${r.id}"><td>${r.id}</td><td><b>${esc(r.machine_code)}</b></td><td>${r.critical ? '<span class="crit">⚠ </span>' : ''}${esc(r.title)}<div class="muted small">${esc((r.description || '').slice(0, 80))}</div></td><td>${iBadge(r.status)}</td><td>${esc(r.assigned_name || '—')}</td><td>${local(r.created_at)}</td></tr>`).join('')}</tbody></table></div>`;
}
document.addEventListener('click', (e) => { const r = e.target.closest('[data-issue]'); if (r) showIssue(+r.dataset.issue); });

async function vMachines(el) {
  const [list, types] = await Promise.all([get('/api/machines'), me.role === 'admin' ? get('/api/types') : []]);
  el.innerHTML = `<div class="flex"><h1 class="grow">Equipos (${list.length})</h1>${me.role === 'admin' ? '<button class="btn y" id="add">+ Nuevo equipo</button>' : ''}</div>
   <div class="filters"><div><label>Buscar</label><input id="q" placeholder="Código, nombre, serie…"></div><div><label>Estado</label><select id="st"><option value="">Todos</option><option value="disponible">Disponible</option><option value="con_novedad">Con novedad</option><option value="no_apto">No apto</option></select></div></div>
   <div class="cards" id="cards"></div>`;
  const draw = () => {
    const q = $('#q').value.toLowerCase(), st = $('#st').value;
    $('#cards').innerHTML = list.filter((m) => (!st || m.status === st) && `${m.code} ${m.name} ${m.serial} ${m.brand} ${m.model}`.toLowerCase().includes(q)).map((m) => `<div class="card mcard" data-m="${m.id}" style="${!m.active ? 'opacity:.55' : ''}"><div class="flex"><b style="font-size:1.25rem" class="grow">${esc(m.code)}</b>${mBadge(m.status)}</div><div>${esc(m.name)}</div><div class="muted small">${esc([m.brand, m.model].filter(Boolean).join(' '))} · ${m.meter} ${m.meter_unit}</div><div class="small">${m.inspected_today ? '✅ Inspeccionado hoy' : '⏳ Sin inspección hoy'}${m.open_issues ? ` · <b>${m.open_issues} novedad(es)</b>` : ''}${m.needs_service ? ' · 🔧 Servicio vencido' : ''}${!m.active ? ' · Dado de baja' : ''}</div></div>`).join('') || '<p class="muted">Sin resultados.</p>';
    $$('[data-m]').forEach((c) => (c.onclick = () => (location.hash = `#/machine/${c.dataset.m}`)));
  };
  $('#q').oninput = draw; $('#st').onchange = draw; draw();
  if ($('#add')) $('#add').onclick = () => machineForm(null, types, () => viewAdmin());
}
function machineForm(m, types, done) {
  const v = (k) => esc(m?.[k] ?? '');
  const bg = modal(`<h2>${m ? 'Editar equipo' : 'Nuevo equipo'}</h2><div class="row">
   <div class="field"><label>Código interno *</label><input id="code" value="${v('code')}"></div><div class="field"><label>Nombre *</label><input id="name" value="${v('name')}"></div>
   <div class="field"><label>Tipo de equipo *</label><select id="type">${types.map((t) => `<option value="${t.id}" ${m?.type_id === t.id ? 'selected' : ''}>${esc(t.name)} (${t.meter_unit})</option>`).join('')}</select></div>
   <div class="field"><label>Marca</label><input id="brand" value="${v('brand')}"></div><div class="field"><label>Modelo</label><input id="model" value="${v('model')}"></div><div class="field"><label>Número de serie</label><input id="serial" value="${v('serial')}"></div>
   <div class="field"><label>Horómetro / km actual</label><input id="meter" type="number" min="0" step="0.1" value="${m?.meter ?? 0}"></div>
   <div class="field"><label>Mantenimiento cada (horas/km)</label><input id="si" type="number" min="0" value="${m?.service_interval ?? ''}" placeholder="Ej. 250"></div>
   <div class="field"><label>Lectura del último servicio</label><input id="lsm" type="number" min="0" value="${m?.last_service_meter ?? 0}"></div></div>
   ${m ? `<label class="consent"><input type="checkbox" id="act" ${m.active ? 'checked' : ''}> <span>Equipo activo (desmarcar = dar de baja)</span></label>` : ''}
   <div class="flex mt"><button class="btn y" id="save">Guardar</button><button class="btn ghost" data-close>Cancelar</button></div>`);
  $('#save', bg).onclick = guard(async () => {
    const body = { code: $('#code', bg).value, name: $('#name', bg).value, type_id: +$('#type', bg).value, brand: $('#brand', bg).value, model: $('#model', bg).value, serial: $('#serial', bg).value, meter: $('#meter', bg).value, service_interval: $('#si', bg).value, last_service_meter: $('#lsm', bg).value };
    if (m) { body.active = $('#act', bg).checked; await put(`/api/machines/${m.id}`, body); } else await post('/api/machines', body);
    bg.close(); toast('Equipo guardado.', 'ok'); done();
  });
}
async function vMachine(el, id) {
  const m = await get(`/api/machines/${id}`), types = me.role === 'admin' ? await get('/api/types') : [];
  const tl = m.timeline.map((t) => {
    if (t.type === 'inspeccion') return `<div class="tl"><b>Inspección #${t.id}</b> ${t.has_critical ? '<span class="badge b-bad">Falla de seguridad</span>' : t.has_issues ? '<span class="badge b-warn">Con novedades</span>' : '<span class="badge b-ok">Sin novedades</span>'}<div class="small muted">${local(t.at)} · ${esc(t.operator_name)} (${esc(t.employee_id)}) · Turno ${esc(t.shift)} · <a href="#" data-insp="${t.id}">ver detalle</a></div>${t.bads.map((b) => `<div class="small">✗ ${esc(b.label)}: ${esc(b.comment)}</div>`).join('')}${thumbs(t.photos.filter((p) => !p.endsWith('.png') || true).slice(0, 8))}</div>`;
    if (t.type === 'novedad') return `<div class="tl novedad"><b>Novedad #${t.id}: ${esc(t.title)}</b> ${t.critical ? '<span class="crit">⚠ seguridad</span>' : ''} ${iBadge(t.status)}<div class="small muted">${local(t.at)}${t.resolved_at ? ` · solucionada ${local(t.resolved_at)}` : ''} · <a href="#" data-issue="${t.id}">gestionar</a></div></div>`;
    if (t.type === 'mantenimiento') return `<div class="tl mantenimiento"><b>Mantenimiento ${esc(t.kind)}</b><div>${esc(t.description)}</div><div class="small muted">${local(t.at)} · ${esc(t.user_name || '')}${t.meter != null ? ` · lectura ${t.meter}` : ''}</div></div>`;
    return `<div class="tl estado"><b>${t.action === 'machine_enable' ? '✅ Equipo habilitado' : '⛔ Equipo bloqueado'}</b><div>${esc(t.detail.note || '')}</div><div class="small muted">${local(t.at)} · ${esc(t.user_name || '')}</div></div>`;
  }).join('') || '<p class="muted">Sin historial todavía.</p>';
  el.innerHTML = `<p><a href="#/machines">← Equipos</a></p>
   <div class="card"><div class="flex" style="align-items:flex-start"><div class="grow"><h1>${esc(m.code)} · ${esc(m.name)} ${mBadge(m.status)}</h1><p class="muted">${esc([m.brand, m.model].filter(Boolean).join(' '))} · Serie: ${esc(m.serial || '—')} · ${esc(m.type_name)} · ${m.meter} ${m.meter_unit} · Registrado ${local(m.created_at)}${m.service_interval ? ` · Servicio cada ${m.service_interval} (último a ${m.last_service_meter})` : ''}</p>
     ${m.status === 'no_apto' ? '<div class="alert bad">⛔ NO APTO PARA OPERAR hasta que personal autorizado lo revise y habilite.</div>' : ''}${m.needs_service ? '<div class="alert warn">🔧 Mantenimiento preventivo vencido.</div>' : ''}</div>
     ${m.photo ? `<img data-zoom src="${photoUrl(m.photo)}" alt="" style="width:120px;height:120px;object-fit:cover;border-radius:12px">` : ''}</div>
    <div class="flex"><a class="btn" href="/api/machines/${m.id}/qr.png">⬇ QR (PNG)</a><a class="btn" href="/api/machines/${m.id}/qr.pdf">⬇ QR (PDF imprimible)</a>
     ${m.status === 'no_apto' ? '<button class="btn green" id="en">Habilitar equipo</button>' : '<button class="btn red" id="bl">Marcar NO APTO</button>'}<button class="btn ghost" id="mt">Registrar mantenimiento</button>
     ${me.role === 'admin' ? '<button class="btn ghost" id="ed">Editar</button><label class="btn ghost" style="margin:0">📷 Foto<input type="file" id="ph" accept="image/*" hidden></label>' : ''}</div></div>
   <div class="card mt"><h2>Historial cronológico</h2><div class="timeline">${tl}</div></div>`;
  $$('[data-insp]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); showInspection(+a.dataset.insp); }));
  $$('a[data-issue]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); showIssue(+a.dataset.issue); }));
  const reload = () => viewAdmin();
  const noteDlg = (title, btn, cls, fn) => { const b = modal(`<h2>${title}</h2><div class="field"><label>Observación / revisión realizada *</label><textarea id="n"></textarea></div><div class="flex"><button class="btn ${cls}" id="ok">${btn}</button><button class="btn ghost" data-close>Cancelar</button></div>`); $('#ok', b).onclick = guard(async () => { await fn($('#n', b).value); b.close(); reload(); }); };
  if ($('#en')) $('#en').onclick = () => noteDlg('Habilitar equipo', 'Habilitar para operar', 'green', (n) => post(`/api/machines/${m.id}/enable`, { note: n }));
  if ($('#bl')) $('#bl').onclick = () => noteDlg('Marcar NO APTO PARA OPERAR', 'Bloquear equipo', 'red', (n) => post(`/api/machines/${m.id}/block`, { note: n }));
  $('#mt').onclick = () => { const b = modal(`<h2>Registrar mantenimiento</h2><div class="row"><div class="field"><label>Tipo</label><select id="k"><option value="preventivo">Preventivo (reinicia el contador de servicio)</option><option value="correctivo">Correctivo</option></select></div><div class="field"><label>Lectura horómetro/km</label><input id="mm" type="number" min="0" value="${m.meter}"></div></div><div class="field"><label>Trabajo realizado *</label><textarea id="d"></textarea></div><div class="flex"><button class="btn y" id="ok">Guardar</button><button class="btn ghost" data-close>Cancelar</button></div>`); $('#ok', b).onclick = guard(async () => { await post(`/api/machines/${m.id}/maintenance`, { kind: $('#k', b).value, meter: $('#mm', b).value, description: $('#d', b).value }); b.close(); toast('Mantenimiento registrado.', 'ok'); reload(); }); };
  if ($('#ed')) { $('#ed').onclick = () => machineForm(m, types, reload); $('#ph').onchange = guard(async (e) => { const fd = new FormData(); fd.append('photo', await compress(e.target.files[0]), 'm.jpg'); await api('POST', `/api/machines/${m.id}/photo`, fd); toast('Foto actualizada.', 'ok'); reload(); }); }
}

async function vIssues(el) {
  el.innerHTML = `<div class="flex"><h1 class="grow">Novedades y fallas</h1><a class="btn ghost" href="/api/export/issues.xlsx">⬇ Excel</a></div>
   <div class="filters"><div><label>Estado</label><select id="st"><option value="open">Abiertas</option><option value="">Todas</option>${Object.entries(IST).map(([k, v]) => `<option value="${k}">${v[1]}</option>`).join('')}</select></div></div><div class="card" id="tb"></div>`;
  const load = async () => { const v = $('#st').value; $('#tb').innerHTML = issueTable(await get(`/api/issues?${v === 'open' ? 'open=1' : v ? 'status=' + v : ''}`)); };
  $('#st').onchange = load; await load();
}
async function showIssue(id) {
  const [s, users] = await Promise.all([get(`/api/issues/${id}`), get('/api/users')]);
  const staff = users.filter((u) => u.active && u.role !== 'operador');
  const bg = modal(`<div class="flex"><h2 class="grow">Novedad #${s.id}: ${esc(s.title)}</h2><button class="btn sm ghost" data-close>Cerrar</button></div>
   <p>${iBadge(s.status)} ${s.critical ? '<span class="crit">⚠ Compromete la seguridad</span>' : ''} <span class="muted small">· <a href="#/machine/${s.machine_id}" data-close>${esc(s.machine_code)} ${esc(s.machine_name)}</a> · ${mBadge(s.machine_status)}</span></p>
   <p><b>Reporte del operador:</b> ${esc(s.description || '—')}<br><span class="muted small">${local(s.created_at)} · ${esc(s.reporter_name || '')}${s.inspection_id ? ` · <a href="#" id="vi">ver inspección #${s.inspection_id}</a>` : ''}</span></p>${thumbs(s.photos)}
   <div class="row mt"><div class="field"><label>Estado</label><select id="ns">${Object.entries(IST).map(([k, v]) => `<option value="${k}" ${k === s.status ? 'selected' : ''}>${v[1]}</option>`).join('')}</select></div>
    <div class="field"><label>Responsable</label><select id="as"><option value="">Sin asignar</option>${staff.map((u) => `<option value="${u.id}" ${u.id === s.assigned_to ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div></div>
   <div class="field"><label>Observación (opcional)</label><textarea id="no" style="min-height:60px"></textarea></div><button class="btn y" id="sv">Guardar cambios</button>
   <h3 class="mt">Registrar reparación</h3><div class="field"><textarea id="rp" style="min-height:60px" placeholder="Qué se reparó / repuestos usados…"></textarea></div><button class="btn green" id="rr">Registrar reparación</button>
   <h3 class="mt">Bitácora</h3>${s.updates.map((u) => `<div class="small" style="margin-bottom:.4rem"><b>${esc(u.kind)}</b> · ${esc(u.user_name || '')} · <span class="muted">${local(u.created_at)}</span><br>${esc(u.note || '')}</div>`).join('')}`, { wide: true });
  const vi = $('#vi', bg); if (vi) vi.onclick = (e) => { e.preventDefault(); showInspection(s.inspection_id); };
  const refresh = () => { bg.close(); if (location.hash.startsWith('#/machine') || true) viewAdmin(); };
  $('#sv', bg).onclick = guard(async () => { await put(`/api/issues/${id}`, { status: $('#ns', bg).value, assigned_to: $('#as', bg).value ? +$('#as', bg).value : null, note: $('#no', bg).value }); toast('Novedad actualizada.', 'ok'); refresh(); });
  $('#rr', bg).onclick = guard(async () => { await post(`/api/issues/${id}/repair`, { description: $('#rp', bg).value }); toast('Reparación registrada.', 'ok'); bg.close(); showIssue(id); });
}

async function vInspections(el) {
  const machines = await get('/api/machines'); const today = new Date().toISOString().slice(0, 10);
  el.innerHTML = `<div class="flex"><h1 class="grow">Historial de inspecciones</h1></div><div class="filters">
   <div><label>Equipo</label><select id="fm"><option value="">Todos</option>${machines.map((m) => `<option value="${m.id}">${esc(m.code)}</option>`).join('')}</select></div>
   <div><label>Desde</label><input id="ff" type="date"></div><div><label>Hasta</label><input id="ft" type="date" value="${today}"></div>
   <div><label>Con novedades</label><select id="fi"><option value="">Todas</option><option value="1">Solo con novedades</option></select></div>
   <div class="flex"><a class="btn ghost" id="xl" href="#">⬇ Excel</a><a class="btn ghost" id="pf" href="#">⬇ PDF</a></div></div><div class="card" id="tb"></div>`;
  const qs = () => new URLSearchParams(Object.entries({ machine_id: $('#fm').value, from: $('#ff').value, to: $('#ft').value, issues: $('#fi').value }).filter(([, v]) => v)).toString();
  const load = async () => {
    const rows = await get(`/api/inspections?${qs()}`);
    $('#xl').href = `/api/export/inspections.xlsx?${qs()}`; $('#pf').href = `/api/export/inspections.pdf?${qs()}`;
    $('#tb').innerHTML = rows.length ? `<div class="tbl"><table><thead><tr><th>#</th><th>Fecha</th><th>Equipo</th><th>Operador</th><th>Turno</th><th>Medidor</th><th>Resultado</th></tr></thead><tbody>${rows.map((r) => `<tr class="click" data-i="${r.id}"><td>${r.id}</td><td>${local(r.created_at)}</td><td><b>${esc(r.machine_code)}</b></td><td>${esc(r.operator_name)} <span class="muted">${esc(r.employee_id)}</span></td><td>${esc(r.shift)}</td><td>${r.meter}</td><td>${r.has_critical ? '<span class="badge b-bad">Falla de seguridad</span>' : r.has_issues ? '<span class="badge b-warn">Con novedades</span>' : '<span class="badge b-ok">Sin novedades</span>'}${r.corrections ? ' <span class="badge b-gray">corregida</span>' : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Sin resultados.</p>';
    $$('[data-i]').forEach((r) => (r.onclick = () => showInspection(+r.dataset.i)));
  };
  $$('.filters select,.filters input').forEach((i) => (i.onchange = load)); await load();
}

async function vUsers(el) {
  const list = await get('/api/users');
  el.innerHTML = `<div class="flex"><h1 class="grow">Usuarios</h1><button class="btn y" id="add">+ Nuevo usuario</button></div><div class="card tbl"><table><thead><tr><th>Nombre</th><th>Identificación</th><th>Rol</th><th>Estado</th><th></th></tr></thead><tbody>${list.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.employee_id)}</td><td>${ROLES[u.role]}</td><td>${u.active ? '<span class="badge b-ok">Activo</span>' : '<span class="badge b-gray">Inactivo</span>'}</td><td class="right"><button class="btn sm ghost" data-u="${u.id}">Editar</button></td></tr>`).join('')}</tbody></table></div>`;
  const form = (u) => userForm(u, () => viewAdmin());
  $('#add').onclick = () => form(null); $$('[data-u]').forEach((b) => (b.onclick = () => form(list.find((u) => u.id === +b.dataset.u))));
}

async function vTypes(el) {
  const types = await get('/api/types');
  el.innerHTML = `<div class="flex"><h1 class="grow">Listas de inspección por tipo de equipo</h1><button class="btn y" id="add">+ Nuevo tipo</button></div><p class="muted">Los puntos marcados como <b>Seguridad</b> bloquean el equipo (NO APTO) si el operador responde “Malo”. Los cambios aplican a inspecciones futuras; las ya enviadas conservan su lista original.</p>
  ${types.map((t) => `<div class="card mt"><div class="flex"><h2 class="grow">${esc(t.name)} <span class="badge b-gray">${t.meter_unit}</span></h2></div><div class="tbl"><table><tbody>${t.items.map((i) => `<tr style="${i.active ? '' : 'opacity:.45'}"><td>${esc(i.label)}</td><td><label class="flex" style="margin:0;font-weight:500"><input type="checkbox" data-crit="${i.id}" ${i.critical ? 'checked' : ''}> Seguridad</label></td><td class="right"><button class="btn sm ghost" data-ren="${i.id}">Renombrar</button> <button class="btn sm ghost" data-act="${i.id}" data-on="${i.active}">${i.active ? 'Desactivar' : 'Activar'}</button></td></tr>`).join('')}</tbody></table></div>
   <div class="flex mt"><input id="ni${t.id}" placeholder="Nuevo punto de inspección" style="flex:1"><label class="flex" style="margin:0"><input type="checkbox" id="nc${t.id}"> Seguridad</label><button class="btn sm y" data-new="${t.id}">Agregar</button></div></div>`).join('')}`;
  $$('[data-crit]').forEach((c) => (c.onchange = guard(async () => { await put(`/api/items/${c.dataset.crit}`, { critical: c.checked }); toast('Actualizado.', 'ok'); })));
  $$('[data-act]').forEach((b) => (b.onclick = guard(async () => { await put(`/api/items/${b.dataset.act}`, { active: b.dataset.on !== '1' && b.dataset.on !== 'true' ? true : false }); viewAdmin(); })));
  $$('[data-ren]').forEach((b) => (b.onclick = () => { const v = prompt('Nuevo nombre del punto:'); if (v) guard(async () => { await put(`/api/items/${b.dataset.ren}`, { label: v }); viewAdmin(); })(); }));
  $$('[data-new]').forEach((b) => (b.onclick = guard(async () => { const id = b.dataset.new; await post(`/api/types/${id}/items`, { label: $(`#ni${id}`).value, critical: $(`#nc${id}`).checked }); viewAdmin(); })));
  $('#add').onclick = () => { const b = modal(`<h2>Nuevo tipo de equipo</h2><div class="field"><label>Nombre</label><input id="n"></div><div class="field"><label>Medidor</label><select id="u"><option value="horas">Horómetro (horas)</option><option value="km">Kilometraje</option></select></div><div class="field"><label>Copiar lista de</label><select id="c"><option value="">Lista vacía</option>${types.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></div><div class="flex"><button class="btn y" id="ok">Crear</button><button class="btn ghost" data-close>Cancelar</button></div>`); $('#ok', b).onclick = guard(async () => { await post('/api/types', { name: $('#n', b).value, meter_unit: $('#u', b).value, copy_from: +$('#c', b).value || undefined }); b.close(); viewAdmin(); }); };
}

async function vAudit(el) {
  const rows = await get('/api/audit');
  el.innerHTML = `<h1>Registro de auditoría</h1><p class="muted">Bitácora inmutable de acciones administrativas (últimas 300).</p><div class="card tbl"><table><thead><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Entidad</th><th>Detalle</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${local(r.created_at)}</td><td>${esc(r.user_name || '—')}</td><td><b>${esc(r.action)}</b></td><td>${esc(r.entity || '')} ${r.entity_id ?? ''}</td><td class="small muted">${esc((r.detail || '').slice(0, 160))}</td></tr>`).join('')}</tbody></table></div>`;
}

// ---------------- Supervisión, trabajadores y alertas ----------------
const SST = { completada: ['b-ok', 'Completada'], con_novedades: ['b-warn', 'Con novedades'], falla_critica: ['b-bad', 'Falla crítica'], pendiente: ['b-gray', 'Pendiente'], incompleta: ['b-bad', 'Incompleta'], en_curso: ['b-blue', 'En curso'], sin_actividad: ['b-gray', 'Sin actividad'] };
const sBadge = (s) => `<span class="badge ${SST[s][0]}">${SST[s][1]}</span>`;
const loadChart = () => window.Chart ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/vendor/chart.js'; s.onload = res; s.onerror = () => rej(new Error('No se pudieron cargar los gráficos (sin conexión).')); document.head.append(s); });

let lastNotif = null, bellTimer;
async function pollNotifs() {
  if (!me || me.role === 'operador') return clearInterval(bellTimer);
  try {
    const n = await get('/api/notifications');
    $$('.nb').forEach((b) => { b.textContent = n.unread || ''; b.hidden = !n.unread; });
    if (lastNotif !== null) n.items.filter((i) => i.id > lastNotif).slice(0, 3).forEach((i) => toast(`🔔 ${i.title}`, i.severity === 'critical' ? 'err' : ''));
    if (n.items[0]) lastNotif = Math.max(lastNotif ?? 0, n.items[0].id); else lastNotif ??= 0;
  } catch { /* sin conexión */ }
}
async function openBell() {
  const n = await get('/api/notifications');
  const icon = { critica: '🚨', falla: '⚠️', novedad: '🛠', incompleta: '📝', mantenimiento: '🔧' };
  const bg = modal(`<div class="flex"><h2 class="grow">Alertas</h2><button class="btn sm ghost" data-close>Cerrar</button></div>${n.items.length ? n.items.map((i) => `<div class="alert ${i.severity === 'critical' ? 'bad' : i.severity === 'warning' ? 'warn' : 'ok'}" style="${i.id > n.seen ? '' : 'opacity:.65'}">${icon[i.type] || '•'} <b>${esc(i.title)}</b><div class="small">${esc(i.body || '')}</div><div class="small muted">${local(i.created_at)}${i.machine_id ? ` · <a href="#/machine/${i.machine_id}" data-close>ver equipo</a>` : ''}${i.inspection_id ? ` · <a href="#" data-insp="${i.inspection_id}">ver inspección</a>` : ''}</div></div>`).join('') : '<p class="muted">Sin alertas.</p>'}`);
  $$('[data-insp]', bg).forEach((a) => (a.onclick = (e) => { e.preventDefault(); bg.close(); showInspection(+a.dataset.insp); }));
  await post('/api/notifications/read'); pollNotifs();
}

async function vSupervision(el) {
  const draw = async (first) => {
    const date = $('#sd')?.value || '';
    const s = await get(`/api/supervision${date ? '?date=' + date : ''}`);
    if (!document.body.contains($('#supbody')) && !first) return;
    const sm = s.summary;
    $('#supbody').innerHTML = `<div class="kpis"><div class="kpi ok"><div class="n">${sm.completed}</div><div class="l">Completadas</div></div><div class="kpi warn"><div class="n">${sm.issues}</div><div class="l">Con novedades / fallas</div></div><div class="kpi"><div class="n">${sm.pending}</div><div class="l">Equipos pendientes</div></div><div class="kpi bad"><div class="n">${sm.incomplete}</div><div class="l">Incompletas / en curso</div></div></div>
     <div class="card"><h3>Inspecciones del ${s.date}</h3><div class="tbl"><table><thead><tr><th>Trabajador</th><th>Equipo</th><th>Fecha</th><th>Estado</th></tr></thead><tbody>${s.rows.map((r) => `<tr class="${r.inspection_id ? 'click' : ''}" ${r.inspection_id ? `data-i="${r.inspection_id}"` : ''}><td>${r.worker ? `<a href="#/worker/${r.worker_id}">${esc(r.worker)}</a>` : '<span class="muted">—</span>'}</td><td><b>${esc(r.machine)}</b> <span class="muted small">${esc(r.machine_name)}</span></td><td>${r.at ? local(r.at) : '—'}${r.shift ? ` · ${esc(r.shift)}` : ''}${r.offline ? ' <span class="badge b-gray" title="Enviada tras recuperar la conexión">sin conexión</span>' : ''}</td><td>${sBadge(r.state)}</td></tr>`).join('')}</tbody></table></div></div>
     <div class="grid2 mt"><div class="card"><h3>Trabajadores hoy</h3><table><tbody>${s.operators.map((o) => `<tr><td><a href="#/worker/${o.id}">${esc(o.name)}</a> <span class="muted small">${esc(o.employee_id)}</span></td><td>${o.inspections} insp.</td><td>${sBadge(o.state)}${o.reported_failure ? ' <span class="badge b-warn">reportó falla</span>' : ''}</td></tr>`).join('') || '<tr><td class="muted">Sin trabajadores activos.</td></tr>'}</tbody></table></div>
      <div class="card"><h3>Quién usa cada máquina</h3><table><tbody>${s.in_use.map((m) => `<tr><td><b>${esc(m.code)}</b></td><td>${m.status === 'no_apto' ? '<span class="badge b-bad">NO APTO</span>' : m.user ? esc(m.user) : '<span class="muted">Sin uso registrado</span>'}</td><td class="muted small">${m.since ? local(m.since) : ''}</td></tr>`).join('')}</tbody></table><p class="small muted">Se considera en uso al último trabajador que inspeccionó el equipo en el día.</p></div></div>
     <p class="small muted">Actualizado ${new Date().toLocaleTimeString('es-CO')} · se refresca solo cada 15 s</p>`;
    $$('#supbody [data-i]').forEach((r) => (r.onclick = (e) => { if (!e.target.closest('a')) showInspection(+r.dataset.i); }));
  };
  el.innerHTML = `<div class="flex"><h1 class="grow">Supervisión</h1><div><label>Fecha</label><input id="sd" type="date" value="${localDate()}"></div></div><div id="supbody"><p class="muted">Cargando…</p></div>`;
  $('#sd').onchange = () => draw();
  await draw(true);
  clearInterval(window.__sup);
  window.__sup = setInterval(() => { if (location.hash.startsWith('#/supervision') && me) draw().catch(() => {}); else clearInterval(window.__sup); }, 15000);
}

function userForm(u, done, defRole = 'operador') {
  const b = modal(`<h2>${u ? 'Editar usuario' : 'Nuevo usuario'}</h2><div class="row"><div class="field"><label>Nombre completo</label><input id="n" value="${esc(u?.name || '')}"></div><div class="field"><label>Identificación / n.º empleado</label><input id="e" value="${esc(u?.employee_id || '')}" ${u ? 'disabled' : ''}></div>
   <div class="field"><label>Rol</label><select id="r">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${(u?.role || defRole) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="field"><label>${u ? 'Nueva contraseña (opcional)' : 'Contraseña (mín. 8)'}</label><input id="p" type="password" autocomplete="new-password"></div></div>
   ${u ? `<label class="consent"><input type="checkbox" id="a" ${u.active ? 'checked' : ''}> <span>Cuenta activa</span></label>` : ''}<div class="flex mt"><button class="btn y" id="ok">Guardar</button><button class="btn ghost" data-close>Cancelar</button></div>`);
  $('#ok', b).onclick = guard(async () => {
    if (u) await put(`/api/users/${u.id}`, { name: $('#n', b).value, role: $('#r', b).value, active: $('#a', b).checked, password: $('#p', b).value || undefined });
    else await post('/api/users', { name: $('#n', b).value, employee_id: $('#e', b).value, role: $('#r', b).value, password: $('#p', b).value });
    b.close(); toast('Guardado.', 'ok'); done();
  });
}

async function vWorkers(el) {
  const list = await get('/api/workers');
  el.innerHTML = `<div class="flex"><h1 class="grow">Trabajadores (${list.length})</h1>${me.role === 'admin' ? '<button class="btn y" id="add">+ Nuevo trabajador</button>' : ''}</div>
   <div class="card tbl mt"><table><thead><tr><th>Trabajador</th><th>Cuenta</th><th>Inspecciones</th><th>Hoy</th><th>Con novedades</th><th>Fallas reportadas</th><th>Incompletas</th><th>Última</th></tr></thead><tbody>${list.map((w) => `<tr class="click" data-w="${w.id}"><td><b>${esc(w.name)}</b><div class="muted small">${esc(w.employee_id)}</div></td><td>${w.active ? '<span class="badge b-ok">Activa</span>' : '<span class="badge b-gray">Inactiva</span>'}</td><td>${w.total_inspections}</td><td>${w.today_inspections ? '✅ ' + w.today_inspections : '—'}</td><td>${w.reports_with_issues}</td><td>${w.issues_reported}</td><td>${w.incomplete ? `<span class="badge b-bad">${w.incomplete}</span>` : '0'}</td><td class="small">${w.last_inspection ? local(w.last_inspection) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
  $$('[data-w]').forEach((r) => (r.onclick = () => (location.hash = `#/worker/${r.dataset.w}`)));
  if ($('#add')) $('#add').onclick = () => userForm(null, () => viewAdmin(), 'operador');
}

async function vWorker(el, id) {
  const w = await get(`/api/workers/${id}`);
  el.innerHTML = `<p><a href="#/workers">← Trabajadores</a></p>
   <div class="card"><div class="flex"><h1 class="grow">${esc(w.name)} <span class="muted small">${esc(w.employee_id)}</span> ${w.active ? '<span class="badge b-ok">Activa</span>' : '<span class="badge b-gray">Inactiva</span>'}</h1>${me.role === 'admin' ? '<button class="btn ghost" id="ed">Editar</button><button class="btn ghost" id="tg">' + (w.active ? 'Desactivar cuenta' : 'Activar cuenta') + '</button>' : ''}</div>
    <div class="kpis mt"><div class="kpi"><div class="n">${w.total_inspections}</div><div class="l">Inspecciones realizadas</div></div><div class="kpi warn"><div class="n">${w.reports_with_issues}</div><div class="l">Con novedades</div></div><div class="kpi bad"><div class="n">${w.issues_reported}</div><div class="l">Fallas reportadas</div></div><div class="kpi bad"><div class="n">${w.incomplete}</div><div class="l">Incompletas</div></div></div></div>
   ${w.incomplete_list.length ? `<div class="card mt"><h2>Inspecciones incompletas</h2>${w.incomplete_list.map((d) => `<div class="alert warn">${esc(d.code)} ${esc(d.name)} — abierta ${local(d.started_at)}, sin enviar</div>`).join('')}</div>` : ''}
   <div class="grid2 mt"><div class="card"><h2>Máquinas inspeccionadas</h2>${w.machines.length ? `<table><tbody>${w.machines.map((m) => `<tr><td><a href="#/machine/${m.id}"><b>${esc(m.code)}</b></a> ${esc(m.name)}</td><td>${m.n} veces</td><td class="small muted">${local(m.last)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Ninguna todavía.</p>'}</div>
    <div class="card"><h2>Fallas que reportó</h2>${w.issues.length ? `<table><tbody>${w.issues.map((i) => `<tr class="click" data-issue="${i.id}"><td>${i.critical ? '<span class="crit">⚠</span> ' : ''}${esc(i.machine_code)} · ${esc(i.title)}</td><td>${iBadge(i.status)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Sin fallas reportadas.</p>'}</div></div>
   <div class="card mt"><h2>Historial de inspecciones</h2>${w.inspections.length ? `<div class="tbl"><table><thead><tr><th>#</th><th>Fecha</th><th>Equipo</th><th>Turno</th><th>Resultado</th><th>Observaciones y fotos</th></tr></thead><tbody>${w.inspections.map((i) => `<tr class="click" data-i="${i.id}"><td>${i.id}</td><td>${local(i.created_at)}</td><td><b>${esc(i.machine_code)}</b></td><td>${esc(i.shift)}</td><td>${i.has_critical ? '<span class="badge b-bad">Falla de seguridad</span>' : i.has_issues ? '<span class="badge b-warn">Con novedades</span>' : '<span class="badge b-ok">Completada</span>'}</td><td>${esc(i.observations || '')}${thumbs(i.photos)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Sin inspecciones.</p>'}</div>
   <div class="card mt"><h2>Actividad reciente (auditoría)</h2>${w.activity.map((a) => `<div class="small">${local(a.created_at)} · <b>${esc(a.action)}</b> ${esc(a.entity || '')} ${a.entity_id ?? ''}</div>`).join('') || '<p class="muted">Sin actividad.</p>'}</div>`;
  $$('[data-i]').forEach((r) => (r.onclick = (e) => { if (!e.target.closest('img')) showInspection(+r.dataset.i); }));
  if ($('#ed')) { $('#ed').onclick = () => userForm(w, () => viewAdmin()); $('#tg').onclick = guard(async () => { await put(`/api/users/${w.id}`, { active: !w.active }); toast(w.active ? 'Cuenta desactivada.' : 'Cuenta activada.', 'ok'); viewAdmin(); }); }
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
route();
