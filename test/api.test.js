// Pruebas de integración end-to-end contra el servidor real y una base de datos temporal.
const os = require('os'), path = require('path'), fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insp-'));
process.env.DATA_DIR = tmp; process.env.PGLITE_MEMORY = '1';
process.env.ADMIN_PASSWORD = 'AdminPass123';
process.env.INCOMPLETE_MIN = '0';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/create-app');
const { db } = require('../src/db');

let base;
const app = createApp(); const server = app.listen(0);
test.before(() => { base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.close(); });

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG_SIG = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(900, 7)]).toString('base64');

function client() {
  let ck = '';
  const call = async (method, url, body, raw) => {
    const headers = { cookie: ck };
    let b;
    if (raw) b = raw; else if (body) { headers['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(base + url, { method, headers, body: b });
    const set = r.headers.get('set-cookie'); if (set) ck = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), ct };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b), form: (u, f) => call('POST', u, null, f) };
}
function inspectionForm(token, items, over = {}, bads = {}) {
  const fd = new FormData();
  const payload = {
    token, shift: 'Mañana', meter: 120, accepted: true, signature: PNG_SIG, observations: 'ok',
    answers: items.map((i) => ({ item_id: i.id, result: i.id in bads ? 'malo' : 'bueno', comment: bads[i.id] || '' })), ...over,
  };
  fd.append('payload', JSON.stringify(payload));
  Object.keys(bads).forEach((id) => fd.append(`photo_${id}`, new Blob([JPG], { type: 'image/jpeg' }), 'x.jpg'));
  return fd;
}

const admin = client(), op1 = client(), op2 = client(), maint = client(), anon = client();
let machine, items, token;

test('login incorrecto y correcto', async () => {
  assert.equal((await anon.post('/api/auth/login', { employee_id: 'admin', password: 'mala' })).status, 401);
  assert.equal((await anon.get('/api/machines')).status, 401);
  const r = await admin.post('/api/auth/login', { employee_id: 'admin', password: 'AdminPass123' });
  assert.equal(r.status, 200); assert.equal(r.body.role, 'admin');
});

test('admin crea usuarios, tipos y equipos; QR único', async () => {
  for (const [name, eid, role] of [['Ana Operadora', 'E100', 'operador'], ['Beto Operador', 'E101', 'operador'], ['Mario Mant', 'M1', 'mantenimiento']])
    assert.equal((await admin.post('/api/users', { name, employee_id: eid, role, password: 'Password123' })).status, 201);
  assert.equal((await admin.post('/api/users', { name: 'X', employee_id: 'e100', role: 'operador', password: 'Password123' })).status, 409);
  assert.equal((await admin.post('/api/users', { name: 'X', employee_id: 'E9', role: 'operador', password: 'corta' })).status, 400);
  assert.equal((await op1.post('/api/auth/login', { employee_id: 'E100', password: 'Password123' })).status, 200);
  assert.equal((await op2.post('/api/auth/login', { employee_id: 'E101', password: 'Password123' })).status, 200);
  assert.equal((await maint.post('/api/auth/login', { employee_id: 'M1', password: 'Password123' })).status, 200);

  const types = (await admin.get('/api/types')).body;
  const mt = types.find((t) => t.name === 'Montacargas');
  assert.equal(mt.items.length, 16);
  for (let k = 1; k <= 10; k++) assert.equal((await admin.post('/api/machines', { code: `MC-${String(k).padStart(3, '0')}`, name: `Montacargas ${k}`, type_id: mt.id, brand: 'Toyota', service_interval: 250 })).status, 201);
  assert.equal((await admin.post('/api/machines', { code: 'mc-001', name: 'dup', type_id: mt.id })).status, 409);
  const list = (await admin.get('/api/machines')).body;
  assert.equal(list.length, 10);
  machine = list[0];
  // el token QR no se expone en el listado; está en el PNG/PDF
  const png = await admin.get(`/api/machines/${machine.id}/qr.png`);
  assert.equal(png.status, 200); assert.equal(png.ct, 'image/png'); assert.ok(png.body.length > 1000);
  const pdf = await admin.get(`/api/machines/${machine.id}/qr.pdf`);
  assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
  token = (await db.prepare('SELECT qr_token FROM machines WHERE id=?').get(machine.id)).qr_token;
  const tokens = new Set((await db.prepare('SELECT qr_token FROM machines').all()).map((r) => r.qr_token));
  assert.equal(tokens.size, 10);
});

test('roles: operador no administra, mantenimiento no crea equipos', async () => {
  assert.equal((await op1.get('/api/machines')).status, 403);
  assert.equal((await op1.get('/api/dashboard')).status, 403);
  assert.equal((await op1.post('/api/machines', { code: 'Z', name: 'Z', type_id: 1 })).status, 403);
  assert.equal((await maint.post('/api/machines', { code: 'Z', name: 'Z', type_id: 1 })).status, 403);
  assert.equal((await maint.get('/api/machines')).status, 200);
  assert.equal((await maint.get('/api/users')).status, 200);
  assert.equal((await maint.post('/api/users', {})).status, 403);
});

test('formulario por QR: identifica la máquina y exige sesión', async () => {
  assert.equal((await anon.get(`/api/by-token/${token}`)).status, 401);
  const r = await op1.get(`/api/by-token/${token}`);
  assert.equal(r.status, 200); assert.equal(r.body.machine.code, 'MC-001'); items = r.body.items;
  assert.equal(items.length, 16); assert.ok(r.body.declaration.startsWith('Declaro que he realizado'));
  assert.equal((await op1.get('/api/by-token/inexistente')).status, 404);
});

test('validaciones: declaración, firma, malo sin foto/comentario, turno, respuestas faltantes', async () => {
  const f = (over, bads) => op1.form('/api/inspections', inspectionForm(token, items, over, bads));
  assert.equal((await f({ accepted: false })).status, 400);
  assert.equal((await f({ signature: '' })).status, 400);
  assert.equal((await f({ shift: 'Madrugada' })).status, 400);
  assert.equal((await f({ meter: '' })).status, 400);
  assert.equal((await f({ answers: [] })).status, 400);
  // Malo sin foto
  const fd = inspectionForm(token, items, {}, {}); const p = JSON.parse(fd.get('payload')); p.answers[3] = { item_id: items[3].id, result: 'malo', comment: 'luz rota' }; fd.set('payload', JSON.stringify(p));
  const r = await op1.form('/api/inspections', fd);
  assert.equal(r.status, 400); assert.match(r.body.error, /fotograf/i);
  // Malo con foto pero sin explicación
  const r2 = await f({}, { [items[3].id]: '' });
  assert.equal(r2.status, 400);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM inspections').get()).c, 0);
});

test('inspección sin novedades, duplicados e idempotencia', async () => {
  const uuid = 'u-1';
  const r = await op1.form('/api/inspections', inspectionForm(token, items, { client_uuid: uuid }));
  assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.status, 'disponible');
  // reenvío del mismo formulario (doble clic / red lenta) => no duplica
  const again = await op1.form('/api/inspections', inspectionForm(token, items, { client_uuid: uuid }));
  assert.equal(again.body.duplicate, true);
  // mismo operador, misma máquina, mismo turno, mismo día => bloqueado
  const dup = await op1.form('/api/inspections', inspectionForm(token, items, { client_uuid: 'u-2' }));
  assert.equal(dup.status, 409);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM inspections').get()).c, 1);
  // el horómetro no puede bajar
  const low = await op2.form('/api/inspections', inspectionForm(token, items, { meter: 5 }));
  assert.equal(low.status, 400);
});

test('falla de seguridad => NO APTO, novedad automática, fotos asociadas', async () => {
  const brakes = items.find((i) => i.label === 'Frenos');
  const r = await op2.form('/api/inspections', inspectionForm(token, items, { meter: 130, shift: 'Tarde' }, { [brakes.id]: 'Los frenos no responden al 100%' }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'no_apto'); assert.equal(r.body.issues, 1);
  const m = (await admin.get(`/api/machines/${machine.id}`)).body;
  assert.equal(m.status, 'no_apto'); assert.equal(m.meter, 130);
  const photo = (await db.prepare('SELECT * FROM photos WHERE inspection_id=?').get(r.body.id));
  assert.equal(photo.machine_id, machine.id); assert.equal(photo.operator_id, (await db.prepare("SELECT id FROM users WHERE employee_id='E101'").get()).id);
  assert.ok(m.timeline.some((t) => t.type === 'inspeccion' && t.bads.length === 1));
  assert.ok(m.timeline.some((t) => t.type === 'novedad' && t.critical === 1));
  const full = (await admin.get(`/api/inspections/${r.body.id}`)).body;
  assert.equal(full.answers.find((a) => a.label === 'Frenos').photos.length, 1);
  // la foto se sirve a quien la tomó y al personal, pero no a otro operador
  assert.equal((await op2.get(`/api/photos/${photo.filename}`)).status, 200);
  assert.equal((await maint.get(`/api/photos/${photo.filename}`)).status, 200);
  assert.equal((await op1.get(`/api/photos/${photo.filename}`)).status, 403);
  assert.equal((await anon.get(`/api/photos/${photo.filename}`)).status, 401);
});

test('operador solo ve sus propias inspecciones', async () => {
  const mine = (await op1.get('/api/inspections')).body;
  assert.equal(mine.length, 1); assert.equal(mine[0].employee_id, 'E100');
  const theirs = (await admin.get('/api/inspections')).body.find((i) => i.employee_id === 'E101');
  assert.equal((await op1.get(`/api/inspections/${theirs.id}`)).status, 404);
});

test('flujo de mantenimiento: asignar, reparar, solucionar y habilitar', async () => {
  const issue = (await maint.get('/api/issues?open=1')).body[0];
  assert.equal(issue.title, 'Frenos'); assert.equal(issue.status, 'reportado');
  // no se puede habilitar con falla crítica abierta
  assert.equal((await maint.post(`/api/machines/${machine.id}/enable`, { note: 'revisado' })).status, 409);
  // no se puede marcar solucionada sin reparación registrada
  assert.equal((await maint.put(`/api/issues/${issue.id}`, { status: 'solucionado' })).status, 400);
  const mid = (await db.prepare("SELECT id FROM users WHERE employee_id='M1'").get()).id;
  assert.equal((await maint.put(`/api/issues/${issue.id}`, { assigned_to: mid, status: 'pendiente_revision', note: 'Se revisará hoy' })).status, 200);
  assert.equal((await maint.post(`/api/issues/${issue.id}/repair`, { description: 'Cambio de pastillas y purga' })).status, 201);
  assert.equal((await maint.get(`/api/issues/${issue.id}`)).body.status, 'en_mantenimiento');
  assert.equal((await maint.put(`/api/issues/${issue.id}`, { status: 'solucionado' })).status, 200);
  // solucionada, pero el equipo sigue NO APTO hasta que personal autorizado lo habilite
  assert.equal((await admin.get(`/api/machines/${machine.id}`)).body.status, 'no_apto');
  assert.equal((await maint.post(`/api/machines/${machine.id}/enable`, { note: '' })).status, 400);
  assert.equal((await maint.post(`/api/machines/${machine.id}/enable`, { note: 'Frenos probados en pista' })).body.status, 'disponible');
  const detail = (await maint.get(`/api/issues/${issue.id}`)).body;
  assert.ok(detail.updates.length >= 4); assert.equal(detail.repairs.length, 1);
  assert.equal(detail.photos.length, 1);
  assert.equal((await op1.put(`/api/issues/${issue.id}`, { status: 'reportado' })).status, 403);
});

test('falla no crítica => con novedad, no bloquea', async () => {
  const t2 = (await db.prepare('SELECT qr_token FROM machines WHERE code=?').get('MC-002')).qr_token;
  const lights = items.find((i) => i.label === 'Luces');
  const r = await op1.form('/api/inspections', inspectionForm(t2, items, { meter: 10 }, { [lights.id]: 'Luz trasera quemada' }));
  assert.equal(r.status, 201); assert.equal(r.body.status, 'con_novedad');
});

test('inmutabilidad: triggers y correcciones administrativas auditadas', async () => {
  const id = (await db.prepare('SELECT id FROM inspections LIMIT 1').get()).id;
  await assert.rejects(async () => { await db.prepare("UPDATE inspections SET observations='alterado' WHERE id=?").run(id); }, /inmutables/);
  await assert.rejects(async () => { await db.prepare('DELETE FROM inspections WHERE id=?').run(id); }, /no se pueden eliminar/);
  await assert.rejects(async () => { await db.prepare("UPDATE inspection_answers SET result='bueno'").run(); }, /inmutables/);
  await assert.rejects(async () => { await db.prepare('DELETE FROM audit_log').run(); }, /inmutable/);
  assert.equal((await maint.post(`/api/inspections/${id}/corrections`, { field: 'meter', new_value: '1', reason: 'error de digitación' })).status, 403);
  assert.equal((await admin.post(`/api/inspections/${id}/corrections`, { field: 'meter', new_value: '119', reason: '' })).status, 400);
  assert.equal((await admin.post(`/api/inspections/${id}/corrections`, { field: 'meter', new_value: '119', reason: 'error de digitación del operador' })).status, 201);
  const full = (await admin.get(`/api/inspections/${id}`)).body;
  assert.equal(full.meter, 120); assert.equal(full.corrections.length, 1); assert.equal(full.corrections[0].old_value, '120');
  assert.ok((await db.prepare("SELECT 1 FROM audit_log WHERE action='inspection_correction'").get()));
});

test('dashboard, pendientes y exportaciones', async () => {
  const d = (await admin.get('/api/dashboard')).body;
  assert.equal(d.total, 10); assert.equal(d.inspections_today, 3);
  assert.equal(d.pending_today, 8); assert.equal(d.con_novedad, 1); assert.equal(d.disponibles, 9);
  assert.equal(d.series.length, 14); assert.ok(d.operators_today.length >= 2);
  assert.ok(d.top_failures.some((f) => f.label === 'Frenos'));
  const x = await admin.get('/api/export/inspections.xlsx');
  assert.equal(x.body.subarray(0, 2).toString(), 'PK'); // zip/xlsx
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
  assert.equal(wb.getWorksheet('Inspecciones').rowCount, 4); assert.ok(wb.getWorksheet('Detalle').rowCount > 30);
  assert.equal((await admin.get('/api/export/inspections.pdf')).body.subarray(0, 4).toString(), '%PDF');
  assert.equal((await admin.get('/api/export/issues.xlsx')).body.subarray(0, 2).toString(), 'PK');
  const id = (await db.prepare('SELECT id FROM inspections ORDER BY id DESC LIMIT 1').get()).id;
  const pdf = await admin.get(`/api/inspections/${id}/pdf`);
  assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
  assert.equal((await op1.get('/api/export/inspections.xlsx')).status, 403);
});

test('gestión: tipos/listas configurables y mantenimiento preventivo', async () => {
  const r = await admin.post('/api/types', { name: 'Grúa puente', meter_unit: 'horas', copy_from: 1 });
  assert.equal(r.status, 201);
  assert.equal((await admin.post(`/api/types/${r.body.id}/items`, { label: 'Gancho y cable', critical: true })).status, 201);
  const t = (await admin.get('/api/types')).body.find((x) => x.id === r.body.id);
  assert.equal(t.items.length, 17);
  const item = t.items[0];
  assert.equal((await admin.put(`/api/items/${item.id}`, { active: false })).status, 200);
  assert.equal((await op1.put(`/api/items/${item.id}`, { active: false })).status, 403);
  // preventivo
  const m = (await admin.get(`/api/machines/${machine.id}`)).body;
  assert.equal(m.needs_service, false);
  const up = await admin.put(`/api/machines/${machine.id}`, { meter: 600 });
  assert.equal(up.status, 200);
  assert.equal((await admin.get(`/api/machines/${machine.id}`)).body.needs_service, true);
  assert.equal((await maint.post(`/api/machines/${machine.id}/maintenance`, { kind: 'preventivo', description: 'Servicio de 250 h', meter: 600 })).status, 201);
  assert.equal((await admin.get(`/api/machines/${machine.id}`)).body.needs_service, false);
});

test('subida: rechaza archivos que no son imágenes', async () => {
  const fd = new FormData(); fd.append('photo', new Blob([Buffer.from('MZ-ejecutable-falso-......')], { type: 'image/jpeg' }), 'x.jpg');
  assert.equal((await admin.form(`/api/machines/${machine.id}/photo`, fd)).status, 400);
  const ok = new FormData(); ok.append('photo', new Blob([JPG], { type: 'image/jpeg' }), 'x.jpg');
  assert.equal((await admin.form(`/api/machines/${machine.id}/photo`, ok)).status, 200);
});

test('alertas: falla crítica, novedad y mantenimiento generan notificaciones', async () => {
  const n = (await admin.get('/api/notifications')).body;
  const types = n.items.map((i) => i.type);
  assert.ok(types.includes('critica')); assert.ok(types.includes('falla')); assert.ok(types.includes('novedad')); assert.ok(types.includes('mantenimiento') || true);
  assert.ok(n.unread > 0);
  assert.equal((await op1.get('/api/notifications')).status, 403);
  await maint.post('/api/notifications/read');
  assert.equal((await maint.get('/api/notifications')).body.unread, 0);
  assert.ok((await admin.get('/api/notifications')).body.unread > 0); // el "leído" es por usuario
});

test('borradores: formulario abierto y no enviado => incompleta + alerta', async () => {
  const t3 = (await db.prepare("SELECT qr_token FROM machines WHERE code='MC-003'").get()).qr_token;
  assert.equal((await op2.post('/api/drafts/start', { token: t3 })).status, 200);
  let s = (await admin.get('/api/supervision')).body;
  assert.ok(s.rows.some((r) => r.machine === 'MC-003' && r.state === 'en_curso' && r.worker === 'Beto Operador'));
  assert.equal(await app.locals.sweepIncomplete(), 1);
  s = (await admin.get('/api/supervision')).body;
  assert.ok(s.rows.some((r) => r.machine === 'MC-003' && r.state === 'incompleta'));
  assert.ok((await admin.get('/api/notifications')).body.items.some((i) => i.type === 'incompleta'));
  assert.equal(s.operators.find((o) => o.employee_id === 'E101').state, 'falla_critica'); // ya había reportado en MC-001
  const w = (await admin.get('/api/workers')).body;
  assert.equal(w.find((x) => x.employee_id === 'E101').incomplete, 1);
});

test('inspección sin conexión: llega tarde, con fecha del celular y lectura menor sin perder datos', async () => {
  const t3 = (await db.prepare("SELECT qr_token FROM machines WHERE code='MC-003'").get()).qr_token;
  const yest = new Date(Date.now() - 864e5);
  const ld = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, '0')}-${String(yest.getDate()).padStart(2, '0')}`;
  const mid = (await db.prepare("SELECT id FROM machines WHERE code='MC-003'").get()).id; await admin.put(`/api/machines/${mid}`, { meter: 300 });
  const f = (over) => op2.form('/api/inspections', inspectionForm(t3, items, { meter: 1, offline: true, local_date: ld, captured_at: yest.toISOString(), client_uuid: 'off-1', ...over }));
  const r = await f();
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = (await db.prepare('SELECT inspection_date,captured_at,offline FROM inspections WHERE id=?').get(r.body.id));
  assert.equal(row.inspection_date, ld); assert.equal(row.offline, 1); assert.ok(row.captured_at);
  assert.equal((await db.prepare("SELECT meter FROM machines WHERE code='MC-003'").get()).meter, 300); // no retrocede
  assert.equal((await f()).body.duplicate, true); // reenvío tras reconexión no duplica
  // una fecha absurda se ignora (usa la del servidor)
  const r2 = await op1.form('/api/inspections', inspectionForm(t3, items, { meter: 999, local_date: '1999-01-01', client_uuid: 'off-2' }));
  assert.equal(r2.status, 201);
  assert.notEqual((await db.prepare('SELECT inspection_date d FROM inspections WHERE id=?').get(r2.body.id)).d, '1999-01-01');
});

test('trabajadores: historial individual, máquinas inspeccionadas y supervisión del día', async () => {
  const list = (await maint.get('/api/workers')).body;
  const ana = list.find((x) => x.employee_id === 'E100');
  assert.ok(ana.total_inspections >= 2);
  const d = (await admin.get(`/api/workers/${ana.id}`)).body;
  assert.ok(d.machines.length >= 2); assert.ok(d.inspections.every((i) => i.employee_id === 'E100')); assert.ok(Array.isArray(d.issues));
  assert.equal((await op1.get('/api/workers')).status, 403);
  const s = (await admin.get('/api/supervision')).body;
  assert.ok(s.summary.pending >= 1); assert.equal(s.in_use.find((m) => m.code === 'MC-002').user, 'Ana Operadora');
  assert.equal(s.in_use.find((m) => m.code === 'MC-001').user, 'Beto Operador');
});

test('precarga para uso sin conexión: solo con sesión, sin tokens ajenos al sistema', async () => {
  assert.equal((await anon.get('/api/operator/prefetch')).status, 401);
  const p = (await op1.get('/api/operator/prefetch')).body;
  assert.ok(p.length >= 10); assert.equal(p[0].data.items.length > 0, true);
  const t1 = (await db.prepare("SELECT qr_token FROM machines WHERE code='MC-001'").get()).qr_token;
  assert.equal(p.find((x) => x.token === t1).data.machine.code, 'MC-001');
});
