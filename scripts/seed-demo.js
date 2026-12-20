// Datos de demostración: node scripts/seed-demo.js  (no sobrescribe si ya hay equipos)
const bcrypt = require('bcryptjs');
async function run() {
  const { db, newToken, ready } = require('../src/db');
  await ready;
  if (await db.prepare('SELECT 1 FROM machines LIMIT 1').get()) { console.log('Ya existen equipos; no se agrega nada.'); return; }
  const tipo = (await db.prepare("SELECT id FROM machine_types WHERE name='Montacargas'").get()).id;
  const ins = db.prepare('INSERT INTO machines(code,name,brand,model,serial,type_id,meter,service_interval,last_service_meter,qr_token) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const marcas = [['Toyota', '8FGU25'], ['Hyster', 'H50FT'], ['Yale', 'GLP040'], ['Crown', 'FC5200'], ['Komatsu', 'FG25T'], ['Linde', 'H25D'], ['Toyota', '8FBE20'], ['Nissan', 'PF50']];
  for (const [k, [b, m]] of marcas.entries()) await ins.run(`MC-${String(k + 1).padStart(3, '0')}`, `Montacargas ${String(k + 1).padStart(3, '0')}`, b, m, `SN-${1000 + k}`, tipo, 100 * (k + 1), 250, 0, newToken());
  const pwd = process.env.DEMO_PASSWORD || 'Operador123', pw = bcrypt.hashSync(pwd, 10);
  const u = db.prepare('INSERT INTO users(name,employee_id,password_hash,role) VALUES (?,?,?,?) ON CONFLICT (employee_id) DO NOTHING');
  await u.run('Carlos Ramírez', '1001', pw, 'operador'); await u.run('Laura Gómez', '1002', pw, 'operador'); await u.run('Marcos Torres', 'mant1', pw, 'mantenimiento');
  console.log('Demo creada: operadores 1001/1002 y mantenimiento mant1.');
}
module.exports = run;
if (require.main === module) run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
