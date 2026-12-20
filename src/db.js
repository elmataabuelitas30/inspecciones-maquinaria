// Capa de base de datos PostgreSQL.
//  - Producción: Supabase (o cualquier Postgres) vía DATABASE_URL.
//  - Sin DATABASE_URL: PostgreSQL embebido (PGlite) guardado en DATA_DIR/pgdata, para desarrollo y pruebas.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const bcrypt = require('bcryptjs');
const { createStorage } = require('./storage');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const storage = createStorage(DATA_DIR);

const NOW = "to_char((now() at time zone 'utc'),'YYYY-MM-DD HH24:MI:SS')";
const num = (v) => (v === null ? null : parseFloat(v));

// ---------- adaptador (pg o PGlite) ----------
let backend;
if (process.env.DATABASE_URL) {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, (v) => parseInt(v, 10));   // int8 / COUNT
  types.setTypeParser(1700, num);                     // numeric / SUM
  const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: local ? false : { rejectUnauthorized: false },
    max: +process.env.DB_POOL_MAX || 3,
    idleTimeoutMillis: 10000,
  });
  backend = {
    kind: 'postgres',
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    exec: async (sql) => { await pool.query(sql); },
    async transaction(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await fn((sql, params) => c.query(sql, params).then((x) => x.rows));
        await c.query('COMMIT');
        return r;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    },
    async withLock(fn) {
      const c = await pool.connect();
      try { await c.query('SELECT pg_advisory_lock(727301)'); return await fn((sql, params) => c.query(sql, params).then((x) => x.rows)); } finally { await c.query('SELECT pg_advisory_unlock(727301)').catch(() => {}); c.release(); }
    },
  };
} else {
  const { PGlite } = require('@electric-sql/pglite');
  const pgl = new PGlite(process.env.PGLITE_MEMORY ? undefined : path.join(DATA_DIR, 'pgdata'), { parsers: { 20: (v) => parseInt(v, 10), 1700: num } });
  backend = {
    kind: 'pglite',
    query: async (sql, params) => (await pgl.query(sql, params)).rows,
    exec: async (sql) => { await pgl.exec(sql); },
    transaction: (fn) => pgl.transaction((t) => fn((sql, params) => t.query(sql, params).then((x) => x.rows))),
    withLock: (fn) => fn((sql, params) => (params ? pgl.query(sql, params).then((x) => x.rows) : pgl.exec(sql).then(() => []))),
  };
}

// ---------- traducción mínima SQLite → PostgreSQL y API prepare().get/all/run ----------
const als = new AsyncLocalStorage();
function tr(sql) {
  sql = sql.replace(/datetime\('now'\)/g, NOW).replace(/MAX\((\w+),\s*\?\)/g, 'GREATEST($1,?)');
  let n = 0, out = '', q = false;
  for (const ch of sql) {
    if (ch === "'") q = !q;
    out += ch === '?' && !q ? `$${++n}` : ch;
  }
  return out;
}
const run = (sql, params) => { const s = als.getStore(); return s ? s.q(sql, params) : backend.query(sql, params); };
const db = {
  prepare(sql) {
    const text = tr(sql);
    return {
      get: async (...a) => (await run(text, a))[0],
      all: (...a) => run(text, a),
      run: async (...a) => {
        const isIns = /^\s*insert/i.test(text) && !/returning|app_settings/i.test(text);
        const rows = await run(isIns ? `${text} RETURNING id` : text, a);
        return { lastInsertRowid: isIns ? rows[0]?.id : undefined };
      },
    };
  },
  exec: (sql) => backend.exec(sql),
};
async function tx(fn) {
  if (als.getStore()) return fn();   // ya dentro de una transacción
  return backend.transaction((q) => als.run({ q }, fn));
}

// ---------- esquema ----------
const TS = `TEXT NOT NULL DEFAULT (${NOW})`;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY, name TEXT NOT NULL, employee_id TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','mantenimiento','operador')),
  active INTEGER NOT NULL DEFAULT 1, created_at ${TS}, notif_seen INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS machine_types (
  id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  meter_unit TEXT NOT NULL DEFAULT 'horas' CHECK (meter_unit IN ('horas','km'))
);
CREATE TABLE IF NOT EXISTS checklist_items (
  id SERIAL PRIMARY KEY, type_id INTEGER NOT NULL REFERENCES machine_types(id), position INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL, critical INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS machines (
  id SERIAL PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, brand TEXT, model TEXT, serial TEXT,
  type_id INTEGER NOT NULL REFERENCES machine_types(id),
  meter DOUBLE PRECISION NOT NULL DEFAULT 0, service_interval DOUBLE PRECISION, last_service_meter DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'disponible' CHECK (status IN ('disponible','con_novedad','no_apto')),
  photo TEXT, qr_token TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS inspections (
  id SERIAL PRIMARY KEY, client_uuid TEXT UNIQUE, machine_id INTEGER NOT NULL REFERENCES machines(id),
  operator_id INTEGER NOT NULL REFERENCES users(id), operator_name TEXT NOT NULL, employee_id TEXT NOT NULL,
  shift TEXT NOT NULL, meter DOUBLE PRECISION NOT NULL, observations TEXT, signature TEXT NOT NULL, declaration TEXT NOT NULL,
  accepted_at TEXT NOT NULL, has_issues INTEGER NOT NULL DEFAULT 0, has_critical INTEGER NOT NULL DEFAULT 0,
  inspection_date TEXT NOT NULL, created_at ${TS}, captured_at TEXT, offline INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_insp_machine ON inspections(machine_id, created_at);
CREATE INDEX IF NOT EXISTS ix_insp_date ON inspections(inspection_date);
CREATE UNIQUE INDEX IF NOT EXISTS ux_insp_dup ON inspections(machine_id, operator_id, shift, inspection_date);
CREATE TABLE IF NOT EXISTS inspection_answers (
  id SERIAL PRIMARY KEY, inspection_id INTEGER NOT NULL REFERENCES inspections(id), item_id INTEGER NOT NULL,
  label TEXT NOT NULL, critical INTEGER NOT NULL DEFAULT 0, result TEXT NOT NULL CHECK (result IN ('bueno','malo','na')), comment TEXT
);
CREATE TABLE IF NOT EXISTS photos (
  id SERIAL PRIMARY KEY, filename TEXT NOT NULL, machine_id INTEGER REFERENCES machines(id),
  inspection_id INTEGER REFERENCES inspections(id), answer_id INTEGER REFERENCES inspection_answers(id),
  issue_id INTEGER, operator_id INTEGER, kind TEXT NOT NULL DEFAULT 'inspection', created_at ${TS}
);
CREATE TABLE IF NOT EXISTS issues (
  id SERIAL PRIMARY KEY, machine_id INTEGER NOT NULL REFERENCES machines(id), inspection_id INTEGER REFERENCES inspections(id),
  answer_id INTEGER REFERENCES inspection_answers(id), title TEXT NOT NULL, description TEXT, critical INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'reportado' CHECK (status IN ('reportado','pendiente_revision','en_mantenimiento','solucionado')),
  reported_by INTEGER REFERENCES users(id), assigned_to INTEGER REFERENCES users(id), created_at ${TS}, resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_issue_machine ON issues(machine_id, status);
CREATE TABLE IF NOT EXISTS issue_updates (
  id SERIAL PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id), user_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL, note TEXT, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS maintenance_records (
  id SERIAL PRIMARY KEY, machine_id INTEGER NOT NULL REFERENCES machines(id), issue_id INTEGER REFERENCES issues(id),
  user_id INTEGER REFERENCES users(id), kind TEXT NOT NULL DEFAULT 'correctivo', description TEXT NOT NULL,
  meter DOUBLE PRECISION, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS inspection_corrections (
  id SERIAL PRIMARY KEY, inspection_id INTEGER NOT NULL REFERENCES inspections(id), user_id INTEGER NOT NULL REFERENCES users(id),
  field TEXT NOT NULL, old_value TEXT, new_value TEXT, reason TEXT NOT NULL, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY, user_id INTEGER, action TEXT NOT NULL, entity TEXT, entity_id INTEGER, detail TEXT, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS drafts (
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), machine_id INTEGER NOT NULL REFERENCES machines(id),
  draft_date TEXT NOT NULL, started_at ${TS}, last_seen ${TS},
  status TEXT NOT NULL DEFAULT 'abierta' CHECK (status IN ('abierta','incompleta','enviada')),
  UNIQUE (user_id, machine_id, draft_date)
);
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY, type TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info', title TEXT NOT NULL, body TEXT,
  machine_id INTEGER, issue_id INTEGER, inspection_id INTEGER, user_id INTEGER, created_at ${TS}
);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Inmutabilidad: los registros enviados no se pueden modificar ni borrar.
CREATE OR REPLACE FUNCTION guard_immutable() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION '%', TG_ARGV[0]; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS inspections_no_update ON inspections;
CREATE TRIGGER inspections_no_update BEFORE UPDATE ON inspections FOR EACH ROW EXECUTE FUNCTION guard_immutable('Las inspecciones enviadas son inmutables');
DROP TRIGGER IF EXISTS inspections_no_delete ON inspections;
CREATE TRIGGER inspections_no_delete BEFORE DELETE ON inspections FOR EACH ROW EXECUTE FUNCTION guard_immutable('Las inspecciones enviadas no se pueden eliminar');
DROP TRIGGER IF EXISTS answers_no_update ON inspection_answers;
CREATE TRIGGER answers_no_update BEFORE UPDATE ON inspection_answers FOR EACH ROW EXECUTE FUNCTION guard_immutable('Respuestas inmutables');
DROP TRIGGER IF EXISTS answers_no_delete ON inspection_answers;
CREATE TRIGGER answers_no_delete BEFORE DELETE ON inspection_answers FOR EACH ROW EXECUTE FUNCTION guard_immutable('Respuestas inmutables');
DROP TRIGGER IF EXISTS photos_no_delete ON photos;
CREATE TRIGGER photos_no_delete BEFORE DELETE ON photos FOR EACH ROW EXECUTE FUNCTION guard_immutable('Evidencia inmutable');
DROP TRIGGER IF EXISTS audit_no_update ON audit_log;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION guard_immutable('Auditoría inmutable');
DROP TRIGGER IF EXISTS audit_no_delete ON audit_log;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION guard_immutable('Auditoría inmutable');
DROP TRIGGER IF EXISTS corr_no_update ON inspection_corrections;
CREATE TRIGGER corr_no_update BEFORE UPDATE ON inspection_corrections FOR EACH ROW EXECUTE FUNCTION guard_immutable('Correcciones inmutables');
DROP TRIGGER IF EXISTS corr_no_delete ON inspection_corrections;
CREATE TRIGGER corr_no_delete BEFORE DELETE ON inspection_corrections FOR EACH ROW EXECUTE FUNCTION guard_immutable('Correcciones inmutables');
`;

const DEFAULT_ITEMS = [
  ['Estado de las llantas', 1], ['Frenos', 1], ['Dirección', 1], ['Luces', 0], ['Bocina', 0],
  ['Espejos', 0], ['Cinturón de seguridad', 1], ['Horquillas', 1], ['Mástil de elevación', 1],
  ['Fugas de aceite', 0], ['Fugas hidráulicas', 0], ['Estado de la batería', 0], ['Niveles de fluidos', 0],
  ['Estado general de la máquina', 0], ['Funcionamiento de los controles', 1], ['Elementos de seguridad', 1],
];

async function seed() {
  if (!(await db.prepare('SELECT 1 FROM machine_types LIMIT 1').get())) {
    const t = db.prepare('INSERT INTO machine_types(name, meter_unit) VALUES (?,?)');
    const montacargas = (await t.run('Montacargas', 'horas')).lastInsertRowid;
    await t.run('Vehículo / Camión', 'km');
    const ins = db.prepare('INSERT INTO checklist_items(type_id, position, label, critical) VALUES (?,?,?,?)');
    for (const [i, [label, crit]] of DEFAULT_ITEMS.entries()) await ins.run(montacargas, i + 1, label, crit);
  }
  if (!(await db.prepare('SELECT 1 FROM users LIMIT 1').get())) {
    const pwd = process.env.ADMIN_PASSWORD || 'Admin123!';
    await db.prepare("INSERT INTO users(name, employee_id, password_hash, role) VALUES (?,?,?, 'admin')")
      .run('Administrador', process.env.ADMIN_ID || 'admin', bcrypt.hashSync(pwd, 10));
    if (!process.env.ADMIN_PASSWORD) console.warn('⚠ Usuario inicial: admin / Admin123!  — cámbielo en Usuarios > Mi cuenta.');
  }
}

const state = { jwtSecret: process.env.JWT_SECRET || null };
const ready = backend.withLock((q) => als.run({ q }, async () => {
  await q(SCHEMA);
  await seed();
  if (!state.jwtSecret) {
    const row = await db.prepare("SELECT value FROM app_settings WHERE key='jwt_secret'").get();
    if (row) state.jwtSecret = row.value;
    else {
      const s = crypto.randomBytes(48).toString('hex');
      await db.prepare("INSERT INTO app_settings(key,value) VALUES ('jwt_secret',?)").run(s);
      state.jwtSecret = s;
    }
  }
}));
ready.catch((e) => console.error('Error al preparar la base de datos:', e));

async function notify(type, severity, title, body, refs = {}) {
  await db.prepare('INSERT INTO notifications(type,severity,title,body,machine_id,issue_id,inspection_id,user_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(type, severity, title, body || null, refs.machine_id ?? null, refs.issue_id ?? null, refs.inspection_id ?? null, refs.user_id ?? null);
}
const newToken = () => crypto.randomBytes(12).toString('hex');
async function audit(userId, action, entity, entityId, detail) {
  await db.prepare('INSERT INTO audit_log(user_id, action, entity, entity_id, detail) VALUES (?,?,?,?,?)')
    .run(userId ?? null, action, entity ?? null, entityId ?? null, detail ? JSON.stringify(detail) : null);
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

module.exports = { db, DATA_DIR, audit, tx, newToken, today, notify, ready, storage, state, NOW, kind: backend.kind };
