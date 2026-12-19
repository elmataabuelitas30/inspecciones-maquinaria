// Capa de base de datos relacional (SQLite nativo de Node, esquema portable a PostgreSQL/Supabase).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
const db = new DatabaseSync(process.env.DB_FILE || path.join(DATA_DIR, 'app.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  employee_id TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','mantenimiento','operador')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS machine_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  meter_unit TEXT NOT NULL DEFAULT 'horas' CHECK (meter_unit IN ('horas','km'))
);
CREATE TABLE IF NOT EXISTS checklist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type_id INTEGER NOT NULL REFERENCES machine_types(id),
  position INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL,
  critical INTEGER NOT NULL DEFAULT 0,   -- 1 = falla compromete la seguridad => NO APTO
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS machines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  brand TEXT, model TEXT, serial TEXT,
  type_id INTEGER NOT NULL REFERENCES machine_types(id),
  meter REAL NOT NULL DEFAULT 0,
  service_interval REAL,                 -- cada cuántas horas/km requiere mantenimiento
  last_service_meter REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'disponible' CHECK (status IN ('disponible','con_novedad','no_apto')),
  photo TEXT,
  qr_token TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_uuid TEXT UNIQUE,
  machine_id INTEGER NOT NULL REFERENCES machines(id),
  operator_id INTEGER NOT NULL REFERENCES users(id),
  operator_name TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  shift TEXT NOT NULL,
  meter REAL NOT NULL,
  observations TEXT,
  signature TEXT NOT NULL,
  declaration TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  has_issues INTEGER NOT NULL DEFAULT 0,
  has_critical INTEGER NOT NULL DEFAULT 0,
  inspection_date TEXT NOT NULL,         -- YYYY-MM-DD (hora local del servidor)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_insp_machine ON inspections(machine_id, created_at);
CREATE INDEX IF NOT EXISTS ix_insp_date ON inspections(inspection_date);
CREATE TABLE IF NOT EXISTS inspection_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL REFERENCES inspections(id),
  item_id INTEGER NOT NULL,
  label TEXT NOT NULL,
  critical INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL CHECK (result IN ('bueno','malo','na')),
  comment TEXT
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  machine_id INTEGER REFERENCES machines(id),
  inspection_id INTEGER REFERENCES inspections(id),
  answer_id INTEGER REFERENCES inspection_answers(id),
  issue_id INTEGER,
  operator_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'inspection',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  machine_id INTEGER NOT NULL REFERENCES machines(id),
  inspection_id INTEGER REFERENCES inspections(id),
  answer_id INTEGER REFERENCES inspection_answers(id),
  title TEXT NOT NULL,
  description TEXT,
  critical INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'reportado' CHECK (status IN ('reportado','pendiente_revision','en_mantenimiento','solucionado')),
  reported_by INTEGER REFERENCES users(id),
  assigned_to INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_issue_machine ON issues(machine_id, status);
CREATE TABLE IF NOT EXISTS issue_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id),
  user_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS maintenance_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  machine_id INTEGER NOT NULL REFERENCES machines(id),
  issue_id INTEGER REFERENCES issues(id),
  user_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'correctivo',
  description TEXT NOT NULL,
  meter REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS inspection_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL REFERENCES inspections(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  field TEXT NOT NULL,
  old_value TEXT, new_value TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT, entity_id INTEGER,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Inmutabilidad: los registros enviados no se pueden modificar ni borrar (ni siquiera con SQL directo desde la app).
CREATE TRIGGER IF NOT EXISTS inspections_no_update BEFORE UPDATE ON inspections BEGIN SELECT RAISE(ABORT,'Las inspecciones enviadas son inmutables'); END;
CREATE TRIGGER IF NOT EXISTS inspections_no_delete BEFORE DELETE ON inspections BEGIN SELECT RAISE(ABORT,'Las inspecciones enviadas no se pueden eliminar'); END;
CREATE TRIGGER IF NOT EXISTS answers_no_update BEFORE UPDATE ON inspection_answers BEGIN SELECT RAISE(ABORT,'Respuestas inmutables'); END;
CREATE TRIGGER IF NOT EXISTS answers_no_delete BEFORE DELETE ON inspection_answers BEGIN SELECT RAISE(ABORT,'Respuestas inmutables'); END;
CREATE TRIGGER IF NOT EXISTS photos_no_delete BEFORE DELETE ON photos BEGIN SELECT RAISE(ABORT,'Evidencia inmutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT,'Auditoría inmutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT,'Auditoría inmutable'); END;
CREATE TRIGGER IF NOT EXISTS corr_no_update BEFORE UPDATE ON inspection_corrections BEGIN SELECT RAISE(ABORT,'Correcciones inmutables'); END;
CREATE TRIGGER IF NOT EXISTS corr_no_delete BEFORE DELETE ON inspection_corrections BEGIN SELECT RAISE(ABORT,'Correcciones inmutables'); END;
`);

const DEFAULT_ITEMS = [
  ['Estado de las llantas', 1], ['Frenos', 1], ['Dirección', 1], ['Luces', 0], ['Bocina', 0],
  ['Espejos', 0], ['Cinturón de seguridad', 1], ['Horquillas', 1], ['Mástil de elevación', 1],
  ['Fugas de aceite', 0], ['Fugas hidráulicas', 0], ['Estado de la batería', 0], ['Niveles de fluidos', 0],
  ['Estado general de la máquina', 0], ['Funcionamiento de los controles', 1], ['Elementos de seguridad', 1],
];

function seed() {
  if (!db.prepare('SELECT 1 FROM machine_types LIMIT 1').get()) {
    const t = db.prepare('INSERT INTO machine_types(name, meter_unit) VALUES (?,?)');
    const montacargas = Number(t.run('Montacargas', 'horas').lastInsertRowid);
    t.run('Vehículo / Camión', 'km');
    const ins = db.prepare('INSERT INTO checklist_items(type_id, position, label, critical) VALUES (?,?,?,?)');
    DEFAULT_ITEMS.forEach(([label, crit], i) => ins.run(montacargas, i + 1, label, crit));
  }
  if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
    const pwd = process.env.ADMIN_PASSWORD || 'Admin123!';
    db.prepare("INSERT INTO users(name, employee_id, password_hash, role) VALUES (?,?,?, 'admin')")
      .run('Administrador', process.env.ADMIN_ID || 'admin', bcrypt.hashSync(pwd, 10));
    if (!process.env.ADMIN_PASSWORD) console.warn('⚠ Usuario inicial: admin / Admin123!  — cámbielo en Usuarios > Mi cuenta.');
  }
}
// ---- migraciones incrementales ----
const hasCol = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((r) => r.name === c);
if (!hasCol('inspections', 'captured_at')) db.exec('ALTER TABLE inspections ADD COLUMN captured_at TEXT');   // hora del celular (puede ser offline)
if (!hasCol('inspections', 'offline')) db.exec('ALTER TABLE inspections ADD COLUMN offline INTEGER NOT NULL DEFAULT 0');
if (!hasCol('users', 'notif_seen')) db.exec('ALTER TABLE users ADD COLUMN notif_seen INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS drafts (           -- formularios abiertos y aún no enviados (para detectar "incompletas")
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  machine_id INTEGER NOT NULL REFERENCES machines(id),
  draft_date TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'abierta' CHECK (status IN ('abierta','incompleta','enviada')),
  UNIQUE (user_id, machine_id, draft_date)
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,                          -- falla | critica | novedad | incompleta | mantenimiento
  severity TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT,
  machine_id INTEGER, issue_id INTEGER, inspection_id INTEGER, user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
function notify(type, severity, title, body, refs = {}) {
  db.prepare('INSERT INTO notifications(type,severity,title,body,machine_id,issue_id,inspection_id,user_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(type, severity, title, body || null, refs.machine_id ?? null, refs.issue_id ?? null, refs.inspection_id ?? null, refs.user_id ?? null);
}
seed();

const newToken = () => crypto.randomBytes(12).toString('hex');
function audit(userId, action, entity, entityId, detail) {
  db.prepare('INSERT INTO audit_log(user_id, action, entity, entity_id, detail) VALUES (?,?,?,?,?)')
    .run(userId ?? null, action, entity ?? null, entityId ?? null, detail ? JSON.stringify(detail) : null);
}
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

module.exports = { db, DATA_DIR, audit, tx, newToken, today, notify };
