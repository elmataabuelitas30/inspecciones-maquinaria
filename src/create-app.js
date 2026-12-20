const express = require('express');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const compression = require('compression');
const { db, audit, tx, newToken, today, notify, ready, storage, state, NOW } = require('./db');

const DECLARATION = 'Declaro que he realizado la inspección preoperacional del equipo asignado y que la información registrada corresponde a su estado actual. Me comprometo a utilizarlo responsablemente, reportar cualquier anomalía y cumplir los procedimientos de seguridad establecidos.';
const SHIFTS = ['Mañana', 'Tarde', 'Noche'];
const ISSUE_STATES = ['reportado', 'pendiente_revision', 'en_mantenimiento', 'solucionado'];
const STAFF = ['admin', 'mantenimiento'];
const ST_LABEL = { reportado: 'Reportado', pendiente_revision: 'Pendiente de revisión', en_mantenimiento: 'En mantenimiento', solucionado: 'Solucionado' };
const M_LABEL = { disponible: 'Disponible', con_novedad: 'Con novedad', no_apto: 'NO APTO PARA OPERAR' };
const RES_LABEL = { bueno: 'Bueno', malo: 'Malo', na: 'No aplica' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (m) => new HttpError(400, m);
const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function detectImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'webp';
  if (buf.subarray(4, 8).toString() === 'ftyp') return 'heic';
  return null;
}
async function saveImage(buf) {
  const ext = detectImage(buf);
  if (!ext) throw bad('Archivo no válido: solo se permiten imágenes (JPG, PNG, WEBP, HEIC).');
  const name = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  await storage.put(name, buf);
  return name;
}
async function savePng(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw bad('La firma digital es obligatoria.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 600 || detectImage(buf) !== 'png') throw bad('La firma digital es obligatoria.');
  if (buf.length > 2_000_000) throw bad('Firma demasiado grande.');
  return saveImage(buf);
}

async function recomputeMachine(machineId, { forceStatus } = {}) {
  const m = await db.prepare('SELECT status FROM machines WHERE id=?').get(machineId);
  let status = forceStatus || m.status;
  if (status !== 'no_apto') {
    const open = (await db.prepare("SELECT COUNT(*) c FROM issues WHERE machine_id=? AND status!='solucionado'").get(machineId)).c;
    status = open ? 'con_novedad' : 'disponible';
  }
  await db.prepare('UPDATE machines SET status=? WHERE id=?').run(status, machineId);
  return status;
}

function needsService(m) {
  return !!(m.service_interval && m.meter - m.last_service_meter >= m.service_interval);
}
function machineOut(m) {
  return { ...m, needs_service: needsService(m), status_label: M_LABEL[m.status], qr_token: undefined, qr_url: undefined };
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(compression());
  app.use(express.json({ limit: '3mb' }));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    next();
  });
  // La API espera a que la base de datos esté lista (útil en arranques en frío).
  app.use('/api', async (req, res, next) => { await ready; next(); });

  // ---------- auth ----------
  const cookie = (req, n) => (req.headers.cookie || '').split(';').map((s) => s.trim().split('=')).find(([k]) => k === n)?.[1];
  app.use('/api', async (req, res, next) => {
    const tok = cookie(req, 'sid');
    if (tok) {
      try {
        const p = jwt.verify(tok, state.jwtSecret);
        const u = await db.prepare('SELECT id,name,employee_id,role,active FROM users WHERE id=?').get(p.id);
        if (u && u.active) req.user = u;
      } catch { /* sesión inválida */ }
    }
    next();
  });
  const need = (...roles) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Inicie sesión.' });
    if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'No tiene permisos para esta acción.' });
    next();
  };
  const fails = new Map();
  app.get('/api/config', (req, res) => res.json({
    company: process.env.COMPANY_NAME || 'Gestión de Maquinaria Industrial',
    support: process.env.SUPPORT_CONTACT || 'su supervisor o el área de mantenimiento',
    version: require('../package.json').version,
  }));
  app.post('/api/auth/login', async (req, res) => {
    const id = str(req.body.employee_id, 60), pw = String(req.body.password || '');
    const key = `${req.ip}|${id.toLowerCase()}`;
    const f = fails.get(key);
    if (f && f.n >= 8 && Date.now() - f.t < 15 * 60e3) return res.status(429).json({ error: 'Demasiados intentos. Espere 15 minutos.' });
    const u = await db.prepare('SELECT * FROM users WHERE lower(employee_id)=lower(?)').get(id);
    if (!u || !u.active || !bcrypt.compareSync(pw, u.password_hash)) {
      fails.set(key, { n: (f && Date.now() - f.t < 15 * 60e3 ? f.n : 0) + 1, t: Date.now() });
      return res.status(401).json({ error: 'Identificación o contraseña incorrecta.' });
    }
    fails.delete(key);
    const token = jwt.sign({ id: u.id }, state.jwtSecret, { expiresIn: u.role === 'operador' ? '72h' : '12h' });
    res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: (u.role === 'operador' ? 72 : 12) * 3600e3 });
    await audit(u.id, 'login', 'user', u.id);
    res.json({ id: u.id, name: u.name, employee_id: u.employee_id, role: u.role });
  });
  app.post('/api/auth/logout', (req, res) => { res.clearCookie('sid'); res.json({ ok: true }); });
  app.get('/api/auth/me', need(), (req, res) => res.json(req.user));
  app.post('/api/auth/password', need(), async (req, res) => {
    const u = await db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!bcrypt.compareSync(String(req.body.current || ''), u.password_hash)) throw bad('La contraseña actual no es correcta.');
    const n = String(req.body.next || '');
    if (n.length < 8) throw bad('La nueva contraseña debe tener al menos 8 caracteres.');
    await db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(n, 10), u.id);
    await audit(u.id, 'password_change', 'user', u.id);
    res.json({ ok: true });
  });

  // ---------- usuarios ----------
  app.get('/api/users', need(...STAFF), async (req, res) =>
    res.json(await db.prepare('SELECT id,name,employee_id,role,active,created_at FROM users ORDER BY name').all()));
  app.post('/api/users', need('admin'), async (req, res) => {
    const name = str(req.body.name, 120), eid = str(req.body.employee_id, 60), role = req.body.role, pw = String(req.body.password || '');
    if (!name || !eid) throw bad('Nombre e identificación son obligatorios.');
    if (!['admin', 'mantenimiento', 'operador'].includes(role)) throw bad('Rol no válido.');
    if (pw.length < 8) throw bad('La contraseña debe tener al menos 8 caracteres.');
    if (await db.prepare('SELECT 1 FROM users WHERE lower(employee_id)=lower(?)').get(eid)) throw new HttpError(409, 'Ya existe un usuario con esa identificación.');
    const r = await db.prepare('INSERT INTO users(name,employee_id,password_hash,role) VALUES (?,?,?,?)').run(name, eid, bcrypt.hashSync(pw, 10), role);
    await audit(req.user.id, 'user_create', 'user', r.lastInsertRowid, { eid, role });
    res.status(201).json({ id: r.lastInsertRowid });
  });
  app.put('/api/users/:id', need('admin'), async (req, res) => {
    const u = await db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) throw new HttpError(404, 'Usuario no encontrado.');
    const name = str(req.body.name, 120) || u.name;
    const role = req.body.role ?? u.role;
    const active = req.body.active === undefined ? u.active : req.body.active ? 1 : 0;
    if (!['admin', 'mantenimiento', 'operador'].includes(role)) throw bad('Rol no válido.');
    if (u.id === req.user.id && (!active || role !== 'admin')) throw bad('No puede desactivarse ni quitarse el rol de administrador.');
    let hash = u.password_hash;
    if (req.body.password) { if (String(req.body.password).length < 8) throw bad('La contraseña debe tener al menos 8 caracteres.'); hash = bcrypt.hashSync(String(req.body.password), 10); }
    await db.prepare('UPDATE users SET name=?, role=?, active=?, password_hash=? WHERE id=?').run(name, role, active, hash, u.id);
    await audit(req.user.id, 'user_update', 'user', u.id, { role, active, password_reset: !!req.body.password });
    res.json({ ok: true });
  });

  // ---------- tipos y listas de inspección ----------
  const typesWithItems = async () => {
    const out = [];
    for (const t of await db.prepare('SELECT * FROM machine_types ORDER BY name').all()) {
      out.push({ ...t, items: await db.prepare('SELECT id,position,label,critical,active FROM checklist_items WHERE type_id=? ORDER BY position,id').all(t.id) });
    }
    return out;
  };
  app.get('/api/types', need(...STAFF), async (req, res) => res.json(await typesWithItems()));
  app.post('/api/types', need('admin'), async (req, res) => {
    const name = str(req.body.name, 80), unit = req.body.meter_unit === 'km' ? 'km' : 'horas';
    if (!name) throw bad('Nombre obligatorio.');
    if (await db.prepare('SELECT 1 FROM machine_types WHERE lower(name)=lower(?)').get(name)) throw new HttpError(409, 'Ya existe ese tipo.');
    const id = (await db.prepare('INSERT INTO machine_types(name,meter_unit) VALUES (?,?)').run(name, unit)).lastInsertRowid;
    if (req.body.copy_from) {
      const ins = db.prepare('INSERT INTO checklist_items(type_id,position,label,critical) VALUES (?,?,?,?)');
      for (const i of await db.prepare('SELECT position,label,critical FROM checklist_items WHERE type_id=? AND active=1').all(req.body.copy_from)) await ins.run(id, i.position, i.label, i.critical);
    }
    await audit(req.user.id, 'type_create', 'machine_type', id, { name });
    res.status(201).json({ id });
  });
  app.post('/api/types/:id/items', need('admin'), async (req, res) => {
    const label = str(req.body.label, 120);
    if (!label) throw bad('Texto obligatorio.');
    const pos = (await db.prepare('SELECT COALESCE(MAX(position),0)+1 p FROM checklist_items WHERE type_id=?').get(req.params.id)).p;
    const id = (await db.prepare('INSERT INTO checklist_items(type_id,position,label,critical) VALUES (?,?,?,?)').run(req.params.id, pos, label, req.body.critical ? 1 : 0)).lastInsertRowid;
    await audit(req.user.id, 'item_create', 'checklist_item', id, { label });
    res.status(201).json({ id });
  });
  app.put('/api/items/:id', need('admin'), async (req, res) => {
    const it = await db.prepare('SELECT * FROM checklist_items WHERE id=?').get(req.params.id);
    if (!it) throw new HttpError(404, 'Elemento no encontrado.');
    await db.prepare('UPDATE checklist_items SET label=?, critical=?, active=?, position=? WHERE id=?').run(
      str(req.body.label, 120) || it.label,
      req.body.critical === undefined ? it.critical : req.body.critical ? 1 : 0,
      req.body.active === undefined ? it.active : req.body.active ? 1 : 0,
      Number.isFinite(+req.body.position) && req.body.position !== undefined ? +req.body.position : it.position, it.id);
    await audit(req.user.id, 'item_update', 'checklist_item', it.id, req.body);
    res.json({ ok: true });
  });

  // ---------- máquinas ----------
  const MACH_SQL = `SELECT m.*, t.name type_name, t.meter_unit,
    (SELECT COUNT(*) FROM issues i WHERE i.machine_id=m.id AND i.status!='solucionado') open_issues,
    (SELECT MAX(created_at) FROM inspections i WHERE i.machine_id=m.id) last_inspection,
    (SELECT COUNT(*) FROM inspections i WHERE i.machine_id=m.id AND i.inspection_date=?) inspected_today
    FROM machines m JOIN machine_types t ON t.id=m.type_id`;
  app.get('/api/machines', need(...STAFF), async (req, res) =>
    res.json((await db.prepare(MACH_SQL + ' ORDER BY m.code').all(today())).map(machineOut)));

  async function machineBody(b, existing) {
    const code = str(b.code, 40) || existing?.code, name = str(b.name, 120) || existing?.name;
    if (!code || !name) throw bad('Código interno y nombre son obligatorios.');
    const type_id = +b.type_id || existing?.type_id;
    if (!(await db.prepare('SELECT 1 FROM machine_types WHERE id=?').get(type_id))) throw bad('Tipo de equipo no válido.');
    const num = (v, d) => (v === '' || v === null || v === undefined ? d : Number.isFinite(+v) && +v >= 0 ? +v : (() => { throw bad('Valor numérico no válido.'); })());
    return {
      code, name, type_id, brand: str(b.brand, 80), model: str(b.model, 80), serial: str(b.serial, 80),
      meter: num(b.meter, existing?.meter ?? 0), service_interval: num(b.service_interval, existing?.service_interval ?? null),
      last_service_meter: num(b.last_service_meter, existing?.last_service_meter ?? 0),
    };
  }
  app.post('/api/machines', need('admin'), async (req, res) => {
    const b = await machineBody(req.body);
    if (await db.prepare('SELECT 1 FROM machines WHERE lower(code)=lower(?)').get(b.code)) throw new HttpError(409, 'Ya existe un equipo con ese código interno.');
    const id = (await db.prepare(`INSERT INTO machines(code,name,brand,model,serial,type_id,meter,service_interval,last_service_meter,qr_token)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(b.code, b.name, b.brand, b.model, b.serial, b.type_id, b.meter, b.service_interval, b.last_service_meter, newToken())).lastInsertRowid;
    await audit(req.user.id, 'machine_create', 'machine', id, b);
    res.status(201).json({ id });
  });
  app.put('/api/machines/:id', need('admin'), async (req, res) => {
    const m = await db.prepare('SELECT * FROM machines WHERE id=?').get(req.params.id);
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const b = await machineBody(req.body, m);
    if (await db.prepare('SELECT 1 FROM machines WHERE lower(code)=lower(?) AND id!=?').get(b.code, m.id)) throw new HttpError(409, 'Ya existe un equipo con ese código interno.');
    const active = req.body.active === undefined ? m.active : req.body.active ? 1 : 0;
    await db.prepare('UPDATE machines SET code=?,name=?,brand=?,model=?,serial=?,type_id=?,meter=?,service_interval=?,last_service_meter=?,active=? WHERE id=?')
      .run(b.code, b.name, b.brand, b.model, b.serial, b.type_id, b.meter, b.service_interval, b.last_service_meter, active, m.id);
    await audit(req.user.id, 'machine_update', 'machine', m.id, { before: { code: m.code, name: m.name, meter: m.meter, active: m.active }, after: { ...b, active } });
    res.json({ ok: true });
  });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 40 } });
  app.post('/api/machines/:id/photo', need('admin'), upload.single('photo'), async (req, res) => {
    if (!req.file) throw bad('Seleccione una fotografía.');
    const name = await saveImage(req.file.buffer);
    await db.prepare('UPDATE machines SET photo=? WHERE id=?').run(name, req.params.id);
    await db.prepare("INSERT INTO photos(filename,machine_id,kind,operator_id) VALUES (?,?, 'machine', ?)").run(name, req.params.id, req.user.id);
    await audit(req.user.id, 'machine_photo', 'machine', +req.params.id);
    res.json({ photo: name });
  });
  app.get('/api/machines/:id', need(...STAFF), async (req, res) => {
    const m = await db.prepare(MACH_SQL + ' WHERE m.id=?').get(today(), req.params.id);
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const timeline = [];
    for (const i of await db.prepare('SELECT id,operator_name,employee_id,shift,has_issues,has_critical,created_at FROM inspections WHERE machine_id=?').all(m.id)) {
      const photos = (await db.prepare('SELECT filename FROM photos WHERE inspection_id=?').all(i.id)).map((p) => p.filename);
      const bads = await db.prepare("SELECT label,comment FROM inspection_answers WHERE inspection_id=? AND result='malo'").all(i.id);
      timeline.push({ type: 'inspeccion', at: i.created_at, ...i, photos, bads });
    }
    (await db.prepare('SELECT id,title,status,critical,created_at,resolved_at FROM issues WHERE machine_id=?').all(m.id))
      .forEach((i) => timeline.push({ type: 'novedad', at: i.created_at, ...i, status_label: ST_LABEL[i.status] }));
    (await db.prepare('SELECT r.id,r.kind,r.description,r.meter,r.created_at,u.name user_name FROM maintenance_records r LEFT JOIN users u ON u.id=r.user_id WHERE r.machine_id=?').all(m.id))
      .forEach((r) => timeline.push({ type: 'mantenimiento', at: r.created_at, ...r }));
    (await db.prepare("SELECT a.id,a.action,a.detail,a.created_at,u.name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.entity='machine' AND a.entity_id=? AND a.action IN ('machine_enable','machine_block')").all(m.id))
      .forEach((a) => timeline.push({ type: 'estado', at: a.created_at, ...a, detail: JSON.parse(a.detail || '{}') }));
    timeline.sort((a, b) => (a.at < b.at ? 1 : -1));
    res.json({ ...machineOut(m), timeline });
  });
  app.post('/api/machines/:id/block', need(...STAFF), async (req, res) => {
    const note = str(req.body.note, 500);
    if (note.length < 5) throw bad('Indique el motivo del bloqueo.');
    const m = await db.prepare('SELECT id FROM machines WHERE id=?').get(req.params.id);
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    await db.prepare("UPDATE machines SET status='no_apto' WHERE id=?").run(m.id);
    await audit(req.user.id, 'machine_block', 'machine', m.id, { note });
    res.json({ status: 'no_apto' });
  });
  app.post('/api/machines/:id/enable', need(...STAFF), async (req, res) => {
    const note = str(req.body.note, 500);
    if (note.length < 5) throw bad('Indique la revisión realizada para habilitar el equipo.');
    const m = await db.prepare('SELECT * FROM machines WHERE id=?').get(req.params.id);
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const crit = (await db.prepare("SELECT COUNT(*) c FROM issues WHERE machine_id=? AND critical=1 AND status!='solucionado'").get(m.id)).c;
    if (crit) throw new HttpError(409, `Hay ${crit} falla(s) de seguridad sin solucionar. Márquelas como solucionadas antes de habilitar el equipo.`);
    await db.prepare("UPDATE machines SET status='disponible' WHERE id=?").run(m.id);
    const st = await recomputeMachine(m.id);
    await audit(req.user.id, 'machine_enable', 'machine', m.id, { note, status: st });
    res.json({ status: st });
  });
  app.post('/api/machines/:id/maintenance', need(...STAFF), async (req, res) => {
    const desc = str(req.body.description, 2000);
    if (desc.length < 5) throw bad('Describa el mantenimiento realizado.');
    const m = await db.prepare('SELECT * FROM machines WHERE id=?').get(req.params.id);
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const kind = ['preventivo', 'correctivo'].includes(req.body.kind) ? req.body.kind : 'preventivo';
    const meter = req.body.meter === '' || req.body.meter == null ? m.meter : +req.body.meter;
    if (!Number.isFinite(meter) || meter < 0) throw bad('Horómetro/kilometraje no válido.');
    await tx(async () => {
      const id = (await db.prepare('INSERT INTO maintenance_records(machine_id,user_id,kind,description,meter) VALUES (?,?,?,?,?)').run(m.id, req.user.id, kind, desc, meter)).lastInsertRowid;
      if (kind === 'preventivo') await db.prepare('UPDATE machines SET last_service_meter=?, meter=MAX(meter,?) WHERE id=?').run(meter, meter, m.id);
      await audit(req.user.id, 'maintenance_record', 'machine', m.id, { id, kind });
    });
    res.status(201).json({ ok: true });
  });

  // ---------- QR ----------
  const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const qrOf = (req, m) => `${baseUrl(req)}/i/${m.qr_token}`;
  app.get('/api/machines/:id/qr.png', need(...STAFF), async (req, res) => {
    const m = await db.prepare('SELECT * FROM machines WHERE id=?').get(req.params.id);
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const png = await QRCode.toBuffer(qrOf(req, m), { width: 900, margin: 2, errorCorrectionLevel: 'H' });
    res.set({ 'Content-Type': 'image/png', 'Content-Disposition': `attachment; filename="QR-${m.code}.png"` }).send(png);
  });
  app.get('/api/machines/:id/qr.pdf', need(...STAFF), async (req, res) => {
    const m = await db.prepare('SELECT m.*, t.name type_name FROM machines m JOIN machine_types t ON t.id=m.type_id WHERE m.id=?').get(req.params.id);
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const png = await QRCode.toBuffer(qrOf(req, m), { width: 900, margin: 1, errorCorrectionLevel: 'H' });
    const doc = new PDFDocument({ size: 'A5', margin: 30 });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="QR-${m.code}.pdf"` });
    doc.pipe(res);
    const w = doc.page.width - 60;
    doc.rect(30, 30, w, 70).fill('#14213d');
    doc.fillColor('#fca311').fontSize(30).font('Helvetica-Bold').text(m.code, 30, 45, { width: w, align: 'center' });
    doc.fillColor('#ffffff').fontSize(13).font('Helvetica').text(m.name, 30, 80, { width: w, align: 'center' });
    doc.image(png, 30 + (w - 280) / 2, 125, { width: 280 });
    doc.fillColor('#14213d').font('Helvetica-Bold').fontSize(18).text('INSPECCIÓN PREOPERACIONAL', 30, 420, { width: w, align: 'center' });
    doc.font('Helvetica').fontSize(12).fillColor('#333').text('Escanee este código con la cámara de su celular antes de usar el equipo.', 30, 450, { width: w, align: 'center' });
    doc.fontSize(9).fillColor('#777').text(`${m.type_name}${m.serial ? ' · Serie ' + m.serial : ''}`, 30, 500, { width: w, align: 'center' });
    doc.end();
  });

  // ---------- operador: abrir formulario por QR ----------
  app.get('/api/by-token/:token', need(), async (req, res) => {
    const m = await db.prepare('SELECT m.*, t.name type_name, t.meter_unit FROM machines m JOIN machine_types t ON t.id=m.type_id WHERE m.qr_token=?').get(req.params.token);
    if (!m || !m.active) throw new HttpError(404, 'Código QR no válido o equipo dado de baja.');
    const items = await db.prepare('SELECT id,label,critical FROM checklist_items WHERE type_id=? AND active=1 ORDER BY position,id').all(m.type_id);
    const open = await db.prepare("SELECT title,critical FROM issues WHERE machine_id=? AND status!='solucionado' ORDER BY critical DESC").all(m.id);
    res.json({
      machine: { id: m.id, code: m.code, name: m.name, brand: m.brand, model: m.model, status: m.status, status_label: M_LABEL[m.status], meter: m.meter, meter_unit: m.meter_unit, type_name: m.type_name, photo: m.photo },
      items, open_issues: open, shifts: SHIFTS, declaration: DECLARATION,
      already_today: (await db.prepare('SELECT shift FROM inspections WHERE machine_id=? AND operator_id=? AND inspection_date=?').all(m.id, req.user.id, today())).map((r) => r.shift),
    });
  });

  // ---------- inspecciones ----------
  app.post('/api/inspections', need(), upload.any(), async (req, res) => {
    let p;
    try { p = JSON.parse(req.body.payload || '{}'); } catch { throw bad('Datos del formulario inválidos.'); }
    const m = await db.prepare('SELECT * FROM machines WHERE qr_token=? AND active=1').get(str(p.token, 64));
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const shift = SHIFTS.find((s) => s === p.shift);
    if (!shift) throw bad('Seleccione el turno de trabajo.');
    const meter = Number(p.meter);
    if (p.meter === '' || p.meter == null || !Number.isFinite(meter) || meter < 0) throw bad('Ingrese el horómetro o kilometraje.');
    const offline = p.offline === true;
    if (!offline && meter < m.meter) throw bad(`El valor ingresado (${meter}) es menor al último registrado (${m.meter}). Verifique la lectura.`);
    if (p.accepted !== true) throw bad('Debe aceptar la declaración del operador.');
    const clientUuid = str(p.client_uuid, 80) || null;
    if (clientUuid) {
      const prev = await db.prepare('SELECT id FROM inspections WHERE client_uuid=?').get(clientUuid);
      if (prev) return res.status(200).json({ id: prev.id, duplicate: true });
    }
    // fecha: la del celular si es razonable (±3 días del servidor); si no, la del servidor
    const ld = /^\d{4}-\d{2}-\d{2}$/.test(p.local_date || '') && Math.abs(Date.parse(p.local_date) - Date.parse(today())) <= 3 * 864e5 ? p.local_date : today();
    const capturedAt = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(p.captured_at || '') ? p.captured_at.slice(0, 19).replace('T', ' ') : null;
    const dupMsg = (d) => `Ya registró la inspección de este equipo para el turno ${shift} de hoy${d ? ` (${d} UTC)` : ''}. No se permiten duplicados.`;
    const dup = await db.prepare('SELECT id,created_at FROM inspections WHERE machine_id=? AND operator_id=? AND shift=? AND inspection_date=?').get(m.id, req.user.id, shift, ld);
    if (dup) throw new HttpError(409, dupMsg(dup.created_at));

    const items = await db.prepare('SELECT id,label,critical FROM checklist_items WHERE type_id=? AND active=1').all(m.type_id);
    const given = new Map((Array.isArray(p.answers) ? p.answers : []).map((a) => [+a.item_id, a]));
    const files = req.files || [];
    const filesFor = (key) => files.filter((f) => f.fieldname === key);
    const rows = [];
    for (const it of items) {
      const a = given.get(it.id);
      if (!a || !['bueno', 'malo', 'na'].includes(a.result)) throw bad(`Falta responder: ${it.label}.`);
      const comment = str(a.comment, 1000);
      if (a.result === 'malo') {
        if (comment.length < 5) throw bad(`Explique el problema en "${it.label}".`);
        if (!filesFor(`photo_${it.id}`).length) throw bad(`Adjunte al menos una fotografía del problema en "${it.label}".`);
      }
      rows.push({ it, result: a.result, comment: a.result === 'malo' ? comment : null, photos: [] });
    }
    // Las imágenes se suben antes de abrir la transacción (el almacenamiento puede tardar).
    const saved = [];
    let sigName, generalPhotos = [];
    try {
      sigName = await savePng(p.signature); saved.push(sigName);
      for (const r of rows) if (r.result === 'malo') for (const f of filesFor(`photo_${r.it.id}`)) { const n = await saveImage(f.buffer); saved.push(n); r.photos.push(n); }
      for (const f of filesFor('general')) { const n = await saveImage(f.buffer); saved.push(n); generalPhotos.push(n); }
      const out = await tx(async () => {
        const hasBad = rows.some((r) => r.result === 'malo'), hasCrit = rows.some((r) => r.result === 'malo' && r.it.critical);
        const accepted = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const iid = (await db.prepare(`INSERT INTO inspections(client_uuid,machine_id,operator_id,operator_name,employee_id,shift,meter,observations,signature,declaration,accepted_at,has_issues,has_critical,inspection_date,captured_at,offline)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(clientUuid, m.id, req.user.id, req.user.name, req.user.employee_id, shift, meter, str(p.observations, 2000) || null, sigName, DECLARATION, accepted, hasBad ? 1 : 0, hasCrit ? 1 : 0, ld, capturedAt, offline ? 1 : 0)).lastInsertRowid;
        const insA = db.prepare('INSERT INTO inspection_answers(inspection_id,item_id,label,critical,result,comment) VALUES (?,?,?,?,?,?)');
        const insP = db.prepare('INSERT INTO photos(filename,machine_id,inspection_id,answer_id,issue_id,operator_id) VALUES (?,?,?,?,?,?)');
        const insI = db.prepare('INSERT INTO issues(machine_id,inspection_id,answer_id,title,description,critical,reported_by) VALUES (?,?,?,?,?,?,?)');
        const insU = db.prepare("INSERT INTO issue_updates(issue_id,user_id,kind,note) VALUES (?,?, 'reporte', ?)");
        for (const r of rows) {
          const aid = (await insA.run(iid, r.it.id, r.it.label, r.it.critical, r.result, r.comment)).lastInsertRowid;
          if (r.result === 'malo') {
            const issueId = (await insI.run(m.id, iid, aid, r.it.label, r.comment, r.it.critical, req.user.id)).lastInsertRowid;
            await insU.run(issueId, req.user.id, r.comment);
            for (const n of r.photos) await insP.run(n, m.id, iid, aid, issueId, req.user.id);
          }
        }
        for (const n of generalPhotos) await insP.run(n, m.id, iid, null, null, req.user.id);
        await db.prepare('UPDATE machines SET meter=MAX(meter,?) WHERE id=?').run(meter, m.id);
        const status = await recomputeMachine(m.id, hasCrit ? { forceStatus: 'no_apto' } : {});
        await db.prepare("UPDATE drafts SET status='enviada' WHERE user_id=? AND machine_id=? AND status!='enviada'").run(req.user.id, m.id);
        const refs = { machine_id: m.id, inspection_id: iid, user_id: req.user.id };
        for (const r of rows.filter((x) => x.result === 'malo')) {
          const critical = !!r.it.critical;
          await notify(critical ? 'critica' : 'falla', critical ? 'critical' : 'warning',
            `${critical ? 'FALLA CRÍTICA' : 'Falla reportada'} en ${m.code}: ${r.it.label}`, `${req.user.name}: ${r.comment}`, refs);
        }
        if (hasCrit) await notify('novedad', 'critical', `${m.code} quedó NO APTO PARA OPERAR`, 'Requiere revisión y habilitación por personal autorizado.', refs);
        else if (hasBad) await notify('novedad', 'warning', `${m.code} presenta novedades`, `Reportadas por ${req.user.name}.`, refs);
        const after = await db.prepare('SELECT * FROM machines WHERE id=?').get(m.id);
        if (needsService(after) && !needsService(m)) await notify('mantenimiento', 'warning', `${m.code} requiere mantenimiento preventivo`, `Lectura ${after.meter}; servicio cada ${after.service_interval}.`, { machine_id: m.id });
        await audit(req.user.id, 'inspection_submit', 'inspection', iid, { machine: m.code, shift, has_issues: hasBad, status });
        return { id: iid, status, status_label: M_LABEL[status], issues: rows.filter((x) => x.result === 'malo').length };
      });
      res.status(201).json(out);
    } catch (e) {
      await Promise.all(saved.map((n) => storage.remove(n)));
      if (e.code === '23505' && /ux_insp_dup/.test(e.constraint || e.message || '')) throw new HttpError(409, dupMsg());
      throw e;
    }
  });

  function inspFilters(req) {
    const w = [], a = [];
    if (req.user.role === 'operador') { w.push('i.operator_id=?'); a.push(req.user.id); }
    const q = req.query;
    if (q.machine_id) { w.push('i.machine_id=?'); a.push(+q.machine_id); }
    if (q.operator_id && req.user.role !== 'operador') { w.push('i.operator_id=?'); a.push(+q.operator_id); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.from || '')) { w.push('i.inspection_date>=?'); a.push(q.from); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.to || '')) { w.push('i.inspection_date<=?'); a.push(q.to); }
    if (q.issues === '1') w.push('i.has_issues=1');
    return { where: w.length ? 'WHERE ' + w.join(' AND ') : '', args: a };
  }
  const INSP_LIST = `SELECT i.id,i.machine_id,m.code machine_code,m.name machine_name,i.operator_name,i.employee_id,i.shift,i.meter,i.has_issues,i.has_critical,i.inspection_date,i.created_at,
    (SELECT COUNT(*) FROM inspection_corrections c WHERE c.inspection_id=i.id) corrections
    FROM inspections i JOIN machines m ON m.id=i.machine_id`;
  app.get('/api/inspections', need(), async (req, res) => {
    const { where, args } = inspFilters(req);
    const limit = Math.min(+req.query.limit || 200, 1000);
    res.json(await db.prepare(`${INSP_LIST} ${where} ORDER BY i.id DESC LIMIT ${limit}`).all(...args));
  });
  async function inspectionFull(req, id) {
    const i = await db.prepare('SELECT i.*, m.code machine_code, m.name machine_name, t.meter_unit FROM inspections i JOIN machines m ON m.id=i.machine_id JOIN machine_types t ON t.id=m.type_id WHERE i.id=?').get(id);
    if (!i || (req.user.role === 'operador' && i.operator_id !== req.user.id)) throw new HttpError(404, 'Inspección no encontrada.');
    const answers = await db.prepare('SELECT id,item_id,label,critical,result,comment FROM inspection_answers WHERE inspection_id=? ORDER BY id').all(id);
    const photos = await db.prepare('SELECT id,filename,answer_id FROM photos WHERE inspection_id=?').all(id);
    answers.forEach((a) => { a.photos = photos.filter((p) => p.answer_id === a.id).map((p) => p.filename); });
    const corrections = await db.prepare('SELECT c.field,c.old_value,c.new_value,c.reason,c.created_at,u.name user_name FROM inspection_corrections c JOIN users u ON u.id=c.user_id WHERE inspection_id=? ORDER BY c.id').all(id);
    const issues = await db.prepare('SELECT id,title,status,critical FROM issues WHERE inspection_id=?').all(id);
    return { ...i, answers, general_photos: photos.filter((p) => !p.answer_id).map((p) => p.filename), corrections, issues };
  }
  app.get('/api/inspections/:id', need(), async (req, res) => res.json(await inspectionFull(req, +req.params.id)));
  app.post('/api/inspections/:id/corrections', need('admin'), async (req, res) => {
    const i = await db.prepare('SELECT * FROM inspections WHERE id=?').get(req.params.id);
    if (!i) throw new HttpError(404, 'Inspección no encontrada.');
    const field = req.body.field, reason = str(req.body.reason, 500), val = str(req.body.new_value, 2000);
    if (!['observations', 'meter', 'shift'].includes(field)) throw bad('Campo no corregible.');
    if (reason.length < 5) throw bad('El motivo de la corrección es obligatorio.');
    if (field === 'shift' && !SHIFTS.includes(val)) throw bad('Turno no válido.');
    if (field === 'meter' && !(Number.isFinite(+val) && val !== '' && +val >= 0)) throw bad('Valor no válido.');
    await db.prepare('INSERT INTO inspection_corrections(inspection_id,user_id,field,old_value,new_value,reason) VALUES (?,?,?,?,?,?)')
      .run(i.id, req.user.id, field, i[field] == null ? null : String(i[field]), val, reason);
    await audit(req.user.id, 'inspection_correction', 'inspection', i.id, { field, reason });
    res.status(201).json({ ok: true });
  });

  // ---------- novedades ----------
  const ISSUE_SQL = `SELECT s.*, m.code machine_code, m.name machine_name, m.status machine_status, u.name assigned_name, r.name reporter_name
    FROM issues s JOIN machines m ON m.id=s.machine_id LEFT JOIN users u ON u.id=s.assigned_to LEFT JOIN users r ON r.id=s.reported_by`;
  app.get('/api/issues', need(...STAFF), async (req, res) => {
    const w = [], a = [];
    if (ISSUE_STATES.includes(req.query.status)) { w.push('s.status=?'); a.push(req.query.status); }
    if (req.query.open === '1') w.push("s.status!='solucionado'");
    if (req.query.machine_id) { w.push('s.machine_id=?'); a.push(+req.query.machine_id); }
    const rows = await db.prepare(`${ISSUE_SQL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY s.critical DESC, s.id DESC LIMIT 500`).all(...a);
    res.json(rows.map((r) => ({ ...r, status_label: ST_LABEL[r.status] })));
  });
  app.get('/api/issues/:id', need(...STAFF), async (req, res) => {
    const s = await db.prepare(ISSUE_SQL + ' WHERE s.id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'Novedad no encontrada.');
    res.json({
      ...s, status_label: ST_LABEL[s.status],
      photos: (await db.prepare('SELECT filename FROM photos WHERE issue_id=?').all(s.id)).map((p) => p.filename),
      updates: await db.prepare('SELECT x.kind,x.note,x.created_at,u.name user_name FROM issue_updates x LEFT JOIN users u ON u.id=x.user_id WHERE x.issue_id=? ORDER BY x.id').all(s.id),
      repairs: await db.prepare('SELECT r.kind,r.description,r.created_at,u.name user_name FROM maintenance_records r LEFT JOIN users u ON u.id=r.user_id WHERE r.issue_id=? ORDER BY r.id').all(s.id),
    });
  });
  app.put('/api/issues/:id', need(...STAFF), async (req, res) => {
    const s = await db.prepare('SELECT * FROM issues WHERE id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'Novedad no encontrada.');
    const b = req.body, notes = [];
    let status = s.status, assigned = s.assigned_to;
    if (b.status !== undefined && b.status !== s.status) {
      if (!ISSUE_STATES.includes(b.status)) throw bad('Estado no válido.');
      if (b.status === 'solucionado' && !(await db.prepare('SELECT 1 FROM maintenance_records WHERE issue_id=?').get(s.id))) throw bad('Registre la reparación realizada antes de marcar como solucionada.');
      status = b.status; notes.push(['estado', `${ST_LABEL[s.status]} → ${ST_LABEL[status]}`]);
    }
    if (b.assigned_to !== undefined && (b.assigned_to || null) !== s.assigned_to) {
      if (b.assigned_to && !(await db.prepare("SELECT 1 FROM users WHERE id=? AND active=1 AND role IN ('admin','mantenimiento')").get(b.assigned_to))) throw bad('Responsable no válido.');
      assigned = b.assigned_to || null; notes.push(['asignación', assigned ? (await db.prepare('SELECT name FROM users WHERE id=?').get(assigned)).name : 'Sin responsable']);
    }
    const obs = str(b.note, 2000);
    if (obs) notes.push(['observación', obs]);
    if (!notes.length) return res.json({ ok: true });
    await tx(async () => {
      await db.prepare("UPDATE issues SET status=?, assigned_to=?, resolved_at=CASE WHEN ?::text='solucionado' THEN COALESCE(resolved_at, datetime('now')) ELSE NULL END WHERE id=?").run(status, assigned, status, s.id);
      const ins = db.prepare('INSERT INTO issue_updates(issue_id,user_id,kind,note) VALUES (?,?,?,?)');
      for (const [k, n] of notes) await ins.run(s.id, req.user.id, k, n);
      await recomputeMachine(s.machine_id);
      await audit(req.user.id, 'issue_update', 'issue', s.id, { status, assigned });
    });
    res.json({ ok: true });
  });
  app.post('/api/issues/:id/repair', need(...STAFF), async (req, res) => {
    const s = await db.prepare('SELECT * FROM issues WHERE id=?').get(req.params.id);
    if (!s) throw new HttpError(404, 'Novedad no encontrada.');
    const desc = str(req.body.description, 2000);
    if (desc.length < 5) throw bad('Describa la reparación realizada.');
    await tx(async () => {
      await db.prepare("INSERT INTO maintenance_records(machine_id,issue_id,user_id,kind,description,meter) VALUES (?,?,?, 'correctivo', ?, (SELECT meter FROM machines WHERE id=?))").run(s.machine_id, s.id, req.user.id, desc, s.machine_id);
      await db.prepare("INSERT INTO issue_updates(issue_id,user_id,kind,note) VALUES (?,?, 'reparación', ?)").run(s.id, req.user.id, desc);
      if (s.status === 'reportado' || s.status === 'pendiente_revision') await db.prepare("UPDATE issues SET status='en_mantenimiento' WHERE id=?").run(s.id);
      await audit(req.user.id, 'repair_record', 'issue', s.id);
    });
    res.status(201).json({ ok: true });
  });

  // ---------- fotos protegidas ----------
  app.get('/api/photos/:name', need(), async (req, res) => {
    const name = path.basename(req.params.name);
    const p = await db.prepare('SELECT operator_id,kind FROM photos WHERE filename=?').get(name);
    const sig = await db.prepare('SELECT operator_id FROM inspections WHERE signature=?').get(name);
    if (!p && !sig) throw new HttpError(404, 'No encontrada.');
    if (req.user.role === 'operador' && !(p && p.kind === 'machine') && (p ? p.operator_id : sig.operator_id) !== req.user.id) throw new HttpError(403, 'Sin permiso.');
    const f = await storage.get(name);
    if (!f) throw new HttpError(404, 'No encontrada.');
    res.set({ 'Cache-Control': 'private, max-age=86400', 'Content-Type': f.type }).send(f.buf);
  });

  // ---------- dashboard ----------
  app.get('/api/dashboard', need(...STAFF), async (req, res) => {
    const d = today(), one = (sql, ...a) => db.prepare(sql).get(...a);
    const machines = await db.prepare('SELECT * FROM machines WHERE active=1').all();
    const by = (s) => machines.filter((m) => m.status === s).length;
    const insToday = (await db.prepare('SELECT machine_id FROM inspections WHERE inspection_date=?').all(d)).map((r) => r.machine_id);
    const pending = await db.prepare('SELECT id,code,name FROM machines WHERE active=1 AND id NOT IN (SELECT machine_id FROM inspections WHERE inspection_date=?) ORDER BY code').all(d);
    const series = await db.prepare("SELECT inspection_date d, COUNT(*) n, SUM(has_issues) bad FROM inspections WHERE inspection_date>=to_char((?::date - 13),'YYYY-MM-DD') GROUP BY inspection_date").all(d);
    const days = [...Array(14)].map((_, k) => { const x = new Date(); x.setDate(x.getDate() - 13 + k); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; });
    const needs = [];
    for (const m of machines.filter((x) => needsService(x) || x.status !== 'disponible')) {
      needs.push({ id: m.id, code: m.code, name: m.name, status: m.status, status_label: M_LABEL[m.status], service_due: needsService(m),
        open_issues: (await one("SELECT COUNT(*) c FROM issues WHERE machine_id=? AND status!='solucionado'", m.id)).c });
    }
    const byStatus = [];
    for (const s of ISSUE_STATES) byStatus.push({ status: s, label: ST_LABEL[s], n: (await one('SELECT COUNT(*) c FROM issues WHERE status=?', s)).c });
    res.json({
      total: machines.length, disponibles: by('disponible'), con_novedad: by('con_novedad'), no_apto: by('no_apto'),
      inspections_today: insToday.length, pending_today: pending.length, pending,
      open_issues: (await one("SELECT COUNT(*) c FROM issues WHERE status!='solucionado'")).c,
      issues_by_status: byStatus,
      series: days.map((x) => { const r = series.find((s) => s.d === x); return { date: x, n: r?.n || 0, bad: +r?.bad || 0 }; }),
      top_failures: await db.prepare("SELECT label, COUNT(*) n FROM inspection_answers WHERE result='malo' GROUP BY label ORDER BY n DESC LIMIT 6").all(),
      operators_today: await db.prepare('SELECT operator_name,employee_id,COUNT(*) n,MAX(created_at) AS "last" FROM inspections WHERE inspection_date=? GROUP BY operator_id,operator_name,employee_id ORDER BY "last" DESC').all(d),
      needs_maintenance: needs,
      recent_issues: (await db.prepare(`${ISSUE_SQL} WHERE s.status!='solucionado' ORDER BY s.critical DESC, s.id DESC LIMIT 6`).all()).map((r) => ({ ...r, status_label: ST_LABEL[r.status] })),
    });
  });

  // ---------- exportaciones ----------
  app.get('/api/export/inspections.xlsx', need(...STAFF), async (req, res) => {
    const { where, args } = inspFilters(req);
    const rows = await db.prepare(`${INSP_LIST} ${where} ORDER BY i.id DESC`).all(...args);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Inspecciones');
    ws.columns = [['ID', 8, 'id'], ['Fecha', 12, 'inspection_date'], ['Registro (UTC)', 20, 'created_at'], ['Equipo', 12, 'machine_code'], ['Nombre equipo', 26, 'machine_name'], ['Operador', 26, 'operator_name'], ['Identificación', 16, 'employee_id'], ['Turno', 10, 'shift'], ['Horómetro/Km', 14, 'meter'], ['Con novedades', 14, 'has_issues'], ['Falla de seguridad', 16, 'has_critical']]
      .map(([header, width, key]) => ({ header, width, key }));
    rows.forEach((r) => ws.addRow({ ...r, has_issues: r.has_issues ? 'Sí' : 'No', has_critical: r.has_critical ? 'Sí' : 'No' }));
    const wd = wb.addWorksheet('Detalle');
    wd.columns = ['ID inspección', 'Equipo', 'Elemento', 'Resultado', 'Comentario'].map((header, k) => ({ header, width: [14, 12, 34, 12, 60][k] }));
    const ids = rows.map((r) => r.id);
    for (let k = 0; k < ids.length; k += 500) {
      const chunk = ids.slice(k, k + 500);
      (await db.prepare(`SELECT a.inspection_id,m.code,a.label,a.result,a.comment FROM inspection_answers a JOIN inspections i ON i.id=a.inspection_id JOIN machines m ON m.id=i.machine_id WHERE a.inspection_id IN (${chunk.map(() => '?').join(',')}) ORDER BY a.inspection_id DESC, a.id`)
        .all(...chunk)).forEach((a) => wd.addRow([a.inspection_id, a.code, a.label, RES_LABEL[a.result], a.comment || '']));
    }
    [ws, wd].forEach((s) => { s.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; s.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14213D' } }; s.views = [{ state: 'frozen', ySplit: 1 }]; s.autoFilter = { from: 'A1', to: { row: 1, column: s.columns.length } }; });
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="inspecciones.xlsx"' });
    await wb.xlsx.write(res); res.end();
  });
  app.get('/api/export/issues.xlsx', need(...STAFF), async (req, res) => {
    const rows = await db.prepare(`${ISSUE_SQL} ORDER BY s.id DESC`).all();
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Novedades');
    ws.columns = ['ID', 'Equipo', 'Falla', 'Descripción', 'Seguridad', 'Estado', 'Responsable', 'Reportó', 'Fecha', 'Solucionada'].map((header, k) => ({ header, width: [8, 12, 28, 50, 12, 22, 22, 22, 20, 20][k] }));
    rows.forEach((r) => ws.addRow([r.id, r.machine_code, r.title, r.description, r.critical ? 'Sí' : 'No', ST_LABEL[r.status], r.assigned_name || '', r.reporter_name || '', r.created_at, r.resolved_at || '']));
    ws.getRow(1).font = { bold: true };
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="novedades.xlsx"' });
    await wb.xlsx.write(res); res.end();
  });
  app.get('/api/export/inspections.pdf', need(...STAFF), async (req, res) => {
    const { where, args } = inspFilters(req);
    const rows = await db.prepare(`${INSP_LIST} ${where} ORDER BY i.id DESC LIMIT 2000`).all(...args);
    const doc = new PDFDocument({ size: 'A4', margin: 36, layout: 'landscape' });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="inspecciones.pdf"' });
    doc.pipe(res);
    doc.font('Helvetica-Bold').fontSize(16).fillColor('#14213d').text('Reporte de inspecciones preoperacionales');
    doc.font('Helvetica').fontSize(9).fillColor('#555').text(`Generado: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ${rows.length} registros`).moveDown(0.8);
    const cols = [['ID', 40], ['Fecha', 70], ['Equipo', 90], ['Operador', 170], ['Turno', 60], ['Medidor', 70], ['Novedades', 90], ['Registro (UTC)', 120]];
    const head = () => { let x = 36; const y = doc.y; doc.rect(36, y - 2, 710, 16).fill('#14213d'); doc.fillColor('#fff').font('Helvetica-Bold').fontSize(9); cols.forEach(([t, w]) => { doc.text(t, x + 3, y + 1, { width: w }); x += w; }); doc.y = y + 18; };
    head();
    rows.forEach((r, k) => {
      if (doc.y > 530) { doc.addPage(); head(); }
      const y = doc.y; let x = 36;
      if (k % 2) doc.rect(36, y - 2, 710, 14).fill('#f1f3f8');
      doc.fillColor(r.has_critical ? '#b00020' : '#222').font('Helvetica').fontSize(8.5);
      [r.id, r.inspection_date, r.machine_code, `${r.operator_name} (${r.employee_id})`, r.shift, r.meter, r.has_critical ? 'FALLA SEGURIDAD' : r.has_issues ? 'Con novedades' : 'Sin novedades', r.created_at].forEach((v, j) => { doc.text(String(v), x + 3, y, { width: cols[j][1] - 4, lineBreak: false }); x += cols[j][1]; });
      doc.y = y + 14;
    });
    doc.end();
  });
  app.get('/api/inspections/:id/pdf', need(), async (req, res) => {
    const i = await inspectionFull(req, +req.params.id);
    const imgs = new Map();
    const names = [i.signature, ...i.answers.flatMap((a) => a.photos.slice(0, 4))];
    for (const n of names) { const f = await storage.get(n); if (f) imgs.set(n, f.buf); }
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="inspeccion-${i.id}-${i.machine_code}.pdf"` });
    doc.pipe(res);
    doc.rect(40, 40, 515, 50).fill('#14213d');
    doc.fillColor('#fca311').font('Helvetica-Bold').fontSize(16).text('INSPECCIÓN PREOPERACIONAL', 52, 52);
    doc.fillColor('#fff').font('Helvetica').fontSize(10).text(`N.º ${i.id} · ${i.machine_code} — ${i.machine_name}`, 52, 72);
    doc.fillColor('#222').fontSize(10).font('Helvetica');
    doc.text(`Operador: ${i.operator_name} (${i.employee_id})`, 40, 105).text(`Turno: ${i.shift}   ·   ${i.meter_unit === 'km' ? 'Kilometraje' : 'Horómetro'}: ${i.meter}`).text(`Registrado (UTC): ${i.created_at}   ·   Declaración aceptada: ${i.accepted_at}`).moveDown(0.6);
    const photoDoc = (name, w) => { try { if (!imgs.has(name)) return false; doc.image(imgs.get(name), { fit: [w, w * 0.75] }); return true; } catch { return false; } };
    i.answers.forEach((a) => {
      if (doc.y > 720) doc.addPage();
      const col = a.result === 'malo' ? '#b00020' : a.result === 'bueno' ? '#1b7a3a' : '#777';
      doc.font('Helvetica').fillColor('#222').fontSize(10).text(a.label + (a.critical ? ' (seguridad)' : ''), 40, doc.y, { continued: true, width: 380 }).fillColor(col).font('Helvetica-Bold').text(`   ${RES_LABEL[a.result]}`);
      if (a.comment) doc.font('Helvetica-Oblique').fillColor('#444').fontSize(9).text(`   Problema: ${a.comment}`);
      if (a.photos.length) { const y = doc.y; let x = 52; a.photos.slice(0, 4).forEach((n) => { if (doc.y > 650) { doc.addPage(); } try { if (imgs.has(n)) doc.image(imgs.get(n), x, doc.y, { fit: [110, 80] }); } catch { /* formato no soportado en PDF */ } x += 118; }); doc.y = Math.max(doc.y, y + 86); doc.x = 40; }
      doc.moveDown(0.15);
    });
    if (i.observations) doc.moveDown(0.5).font('Helvetica-Bold').fillColor('#222').text('Observaciones generales').font('Helvetica').text(i.observations);
    if (i.corrections.length) { doc.moveDown(0.5).font('Helvetica-Bold').fillColor('#b36b00').text('Correcciones administrativas'); i.corrections.forEach((c) => doc.font('Helvetica').fontSize(9).text(`${c.created_at} · ${c.user_name}: ${c.field} "${c.old_value ?? ''}" → "${c.new_value}" (${c.reason})`)); }
    if (doc.y > 600) doc.addPage();
    doc.moveDown(1).font('Helvetica').fontSize(9).fillColor('#444').text(i.declaration, 40, doc.y, { width: 515 });
    doc.moveDown(0.5); photoDoc(i.signature, 200); doc.fontSize(9).text(`Firma de ${i.operator_name} — ${i.accepted_at} UTC`);
    doc.end();
  });
  app.get('/api/audit', need('admin'), async (req, res) =>
    res.json(await db.prepare('SELECT a.id,a.action,a.entity,a.entity_id,a.detail,a.created_at,u.name user_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 300').all()));

  // ---------- borradores / incompletas ----------
  app.post('/api/drafts/start', need(), async (req, res) => {
    const m = await db.prepare('SELECT id FROM machines WHERE qr_token=? AND active=1').get(str(req.body.token, 64));
    if (!m) throw new HttpError(404, 'Equipo no encontrado.');
    const d = today();
    await db.prepare(`INSERT INTO drafts(user_id,machine_id,draft_date) VALUES (?,?,?)
      ON CONFLICT(user_id,machine_id,draft_date) DO UPDATE SET last_seen=${NOW}, status=CASE WHEN drafts.status='enviada' THEN 'enviada' ELSE 'abierta' END`).run(req.user.id, m.id, d);
    res.json({ ok: true });
  });
  const INCOMPLETE_MIN = process.env.INCOMPLETE_MIN !== undefined ? +process.env.INCOMPLETE_MIN : 45;
  async function sweepIncomplete() {
    const rows = await db.prepare(`SELECT d.id,d.machine_id,d.user_id,u.name,m.code FROM drafts d JOIN users u ON u.id=d.user_id JOIN machines m ON m.id=d.machine_id
      WHERE d.status='abierta' AND d.last_seen <= to_char(((now() at time zone 'utc') - (?::int * interval '1 minute')),'YYYY-MM-DD HH24:MI:SS')`).all(INCOMPLETE_MIN);
    for (const r of rows) {
      await db.prepare("UPDATE drafts SET status='incompleta' WHERE id=?").run(r.id);
      await notify('incompleta', 'warning', `Inspección incompleta de ${r.code}`, `${r.name} abrió el formulario y no lo envió.`, { machine_id: r.machine_id, user_id: r.user_id });
    }
    return rows.length;
  }
  app.locals.sweepIncomplete = sweepIncomplete;
  // En servidores permanentes corre cada 2 min; en serverless (Vercel) se ejecuta al consultar alertas/supervisión.
  if (!process.env.VERCEL) setInterval(() => sweepIncomplete().catch(() => {}), 2 * 60e3).unref();
  let lastSweep = 0;
  const maybeSweep = async () => { if (Date.now() - lastSweep > 60e3) { lastSweep = Date.now(); await sweepIncomplete().catch(() => {}); } };

  // ---------- alertas administrativas ----------
  app.get('/api/notifications', need(...STAFF), async (req, res) => {
    await maybeSweep();
    const seen = (await db.prepare('SELECT notif_seen s FROM users WHERE id=?').get(req.user.id)).s;
    const rows = await db.prepare('SELECT n.*, m.code machine_code FROM notifications n LEFT JOIN machines m ON m.id=n.machine_id ORDER BY n.id DESC LIMIT 60').all();
    res.json({ unread: rows.filter((r) => r.id > seen).length, seen, items: rows });
  });
  app.post('/api/notifications/read', need(...STAFF), async (req, res) => {
    await db.prepare('UPDATE users SET notif_seen=(SELECT COALESCE(MAX(id),0) FROM notifications) WHERE id=?').run(req.user.id);
    res.json({ ok: true });
  });

  // ---------- trabajadores ----------
  const WORKER_SQL = `SELECT u.id,u.name,u.employee_id,u.role,u.active,u.created_at,
    (SELECT COUNT(*) FROM inspections i WHERE i.operator_id=u.id) total_inspections,
    (SELECT COUNT(*) FROM inspections i WHERE i.operator_id=u.id AND i.inspection_date=?) today_inspections,
    (SELECT COUNT(*) FROM inspections i WHERE i.operator_id=u.id AND i.has_issues=1) reports_with_issues,
    (SELECT COUNT(*) FROM issues s WHERE s.reported_by=u.id) issues_reported,
    (SELECT COUNT(*) FROM drafts d WHERE d.user_id=u.id AND d.status='incompleta') incomplete,
    (SELECT MAX(created_at) FROM inspections i WHERE i.operator_id=u.id) last_inspection
    FROM users u`;
  app.get('/api/workers', need(...STAFF), async (req, res) =>
    res.json(await db.prepare(WORKER_SQL + " WHERE u.role='operador' ORDER BY u.active DESC, u.name").all(today())));
  app.get('/api/workers/:id', need(...STAFF), async (req, res) => {
    const w = await db.prepare(WORKER_SQL + ' WHERE u.id=?').get(today(), req.params.id);
    if (!w) throw new HttpError(404, 'Trabajador no encontrado.');
    const inspections = [];
    for (const i of await db.prepare(`${INSP_LIST} WHERE i.operator_id=? ORDER BY i.id DESC LIMIT 200`).all(w.id)) {
      inspections.push({
        ...i, observations: (await db.prepare('SELECT observations FROM inspections WHERE id=?').get(i.id)).observations,
        photos: (await db.prepare('SELECT filename FROM photos WHERE inspection_id=?').all(i.id)).map((p) => p.filename).slice(0, 6),
      });
    }
    res.json({
      ...w, inspections,
      machines: await db.prepare('SELECT m.id,m.code,m.name,COUNT(*) n,MAX(i.created_at) AS "last" FROM inspections i JOIN machines m ON m.id=i.machine_id WHERE i.operator_id=? GROUP BY m.id ORDER BY n DESC').all(w.id),
      incomplete_list: await db.prepare("SELECT d.draft_date,d.started_at,d.last_seen,m.code,m.name FROM drafts d JOIN machines m ON m.id=d.machine_id WHERE d.user_id=? AND d.status='incompleta' ORDER BY d.id DESC LIMIT 50").all(w.id),
      issues: (await db.prepare('SELECT s.id,s.title,s.critical,s.status,s.created_at,m.code machine_code FROM issues s JOIN machines m ON m.id=s.machine_id WHERE s.reported_by=? ORDER BY s.id DESC LIMIT 50').all(w.id)).map((r) => ({ ...r, status_label: ST_LABEL[r.status] })),
      activity: await db.prepare('SELECT a.action,a.entity,a.entity_id,a.created_at FROM audit_log a WHERE a.user_id=? ORDER BY a.id DESC LIMIT 40').all(w.id),
    });
  });

  // ---------- supervisión ----------
  app.get('/api/supervision', need(...STAFF), async (req, res) => {
    await maybeSweep();
    const d = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : today();
    const machines = await db.prepare('SELECT id,code,name,status FROM machines WHERE active=1 ORDER BY code').all();
    const insp = await db.prepare('SELECT i.id,i.machine_id,i.operator_id,i.operator_name,i.employee_id,i.shift,i.has_issues,i.has_critical,i.created_at,i.offline FROM inspections i WHERE i.inspection_date=? ORDER BY i.id DESC').all(d);
    const drafts = await db.prepare("SELECT d.machine_id,d.user_id,u.name,u.employee_id,d.status,d.started_at,d.last_seen FROM drafts d JOIN users u ON u.id=d.user_id WHERE d.draft_date=? AND d.status IN ('abierta','incompleta')").all(d);
    const rows = [];
    for (const m of machines) {
      const mi = insp.filter((i) => i.machine_id === m.id), md = drafts.filter((x) => x.machine_id === m.id);
      mi.forEach((i) => rows.push({ kind: 'inspeccion', inspection_id: i.id, worker: i.operator_name, worker_id: i.operator_id, employee_id: i.employee_id, machine_id: m.id, machine: m.code, machine_name: m.name, at: i.created_at, shift: i.shift, offline: i.offline,
        state: i.has_critical ? 'falla_critica' : i.has_issues ? 'con_novedades' : 'completada' }));
      md.forEach((x) => rows.push({ kind: 'borrador', worker: x.name, worker_id: x.user_id, employee_id: x.employee_id, machine_id: m.id, machine: m.code, machine_name: m.name, at: x.started_at, state: x.status === 'incompleta' ? 'incompleta' : 'en_curso' }));
      if (!mi.length && !md.length) rows.push({ kind: 'pendiente', worker: null, machine_id: m.id, machine: m.code, machine_name: m.name, at: null, state: 'pendiente' });
    }
    const last = (id) => insp.find((i) => i.machine_id === id);
    const operators = (await db.prepare("SELECT id,name,employee_id FROM users WHERE role='operador' AND active=1 ORDER BY name").all()).map((u) => {
      const mine = insp.filter((i) => i.operator_id === u.id), dr = drafts.filter((x) => x.user_id === u.id);
      const state = mine.length ? (mine.some((i) => i.has_critical) ? 'falla_critica' : mine.some((i) => i.has_issues) ? 'con_novedades' : 'completada') : dr.some((x) => x.status === 'incompleta') ? 'incompleta' : dr.length ? 'en_curso' : 'sin_actividad';
      return { ...u, state, inspections: mine.length, reported_failure: mine.some((i) => i.has_issues), last_at: mine[0]?.created_at || null };
    });
    res.json({
      date: d, rows, operators,
      in_use: machines.map((m) => ({ machine_id: m.id, code: m.code, name: m.name, status: m.status, user: m.status === 'no_apto' ? null : last(m.id)?.operator_name || null, since: m.status === 'no_apto' ? null : last(m.id)?.created_at || null })),
      summary: { completed: rows.filter((r) => r.state === 'completada').length, issues: rows.filter((r) => ['con_novedades', 'falla_critica'].includes(r.state)).length, pending: rows.filter((r) => r.state === 'pendiente').length, incomplete: rows.filter((r) => r.state === 'incompleta' || r.state === 'en_curso').length },
    });
  });

  // ---------- uso sin conexión: datos de equipos para precargar ----------
  app.get('/api/operator/prefetch', need(), async (req, res) => {
    const ms = await db.prepare('SELECT m.*, t.name type_name, t.meter_unit FROM machines m JOIN machine_types t ON t.id=m.type_id WHERE m.active=1').all();
    const out = [];
    for (const m of ms) {
      out.push({
        token: m.qr_token,
        data: {
          machine: { id: m.id, code: m.code, name: m.name, brand: m.brand, model: m.model, status: m.status, status_label: M_LABEL[m.status], meter: m.meter, meter_unit: m.meter_unit, type_name: m.type_name, photo: null },
          items: await db.prepare('SELECT id,label,critical FROM checklist_items WHERE type_id=? AND active=1 ORDER BY position,id').all(m.type_id),
          open_issues: await db.prepare("SELECT title,critical FROM issues WHERE machine_id=? AND status!='solucionado' ORDER BY critical DESC").all(m.id),
          shifts: SHIFTS, declaration: DECLARATION, already_today: [],
        },
      });
    }
    res.json(out);
  });

  // ---------- estáticos y SPA ----------
  app.use('/vendor/chart.js', express.static(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist', 'chart.umd.js'), { dotfiles: 'allow' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: false, maxAge: 0, dotfiles: 'allow' }));
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'No encontrado.' });
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'), { dotfiles: 'allow' });
  });
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Una fotografía supera los 12 MB.' : 'Error al subir archivos.' });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Solicitud demasiado grande.' });
    if (err instanceof SyntaxError) return res.status(400).json({ error: 'JSON inválido.' });
    console.error(err);
    res.status(500).json({ error: 'Error interno del servidor.' });
  });
  return app;
}

module.exports = { createApp };
