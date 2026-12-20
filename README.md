# Inspección preoperacional y mantenimiento de maquinaria

Plataforma web (móvil + panel administrativo) para reemplazar los formatos de papel: cada máquina tiene un QR único; el operador lo escanea, se identifica, revisa, toma fotos, firma y envía. Mantenimiento ve las novedades en tiempo real.

## Arquitectura

```
Celular / PC ──HTTPS──► Express (Node 22+)  ──►  PostgreSQL (Supabase)  tablas relacionales + triggers de inmutabilidad
                                      └─► Supabase Storage (fotografías)
  SPA (HTML+JS)          src/app.js                data/uploads/          fotos y firmas (acceso solo con sesión)
  /i/<token>  operador   API REST /api/*
  #/panel     staff      JWT en cookie httpOnly · bcrypt · roles
```

| Capa | Implementación |
|---|---|
| Frontend | SPA sin build en `public/` (operador móvil: botones grandes, compresión de fotos en cliente, firma táctil; panel con Chart.js) |
| Backend | `src/app.js` (API REST, validaciones, roles, QR, Excel con ExcelJS, PDF con PDFKit) |
| Base de datos | `src/db.js` — esquema relacional + triggers que impiden UPDATE/DELETE en inspecciones, respuestas, evidencias y auditoría |
| Auth | Usuario = identificación de empleado + contraseña; JWT 12 h en cookie `httpOnly`; límite de intentos de login |
| Roles | `admin` (todo) · `mantenimiento` (inspecciones, novedades, mantenimientos, habilitar equipos) · `operador` (inspeccionar y ver lo suyo) |

### Reglas de negocio implementadas
- QR → `/i/<token aleatorio>`; el token identifica solo a esa máquina (no se puede adivinar por el código).
- Cada punto: Bueno / Malo / No aplica. **Malo** ⇒ comentario (≥5 caracteres) y ≥1 foto obligatorios; crea una *novedad* automática.
- Puntos marcados como **Seguridad** (configurable por tipo de equipo): un "Malo" deja el equipo **NO APTO PARA OPERAR**. Solo se habilita con una revisión escrita, y no se permite habilitar mientras haya fallas de seguridad sin solucionar.
- Novedades: Reportado → Pendiente de revisión → En mantenimiento → Solucionado (requiere reparación registrada), con responsable y bitácora.
- Duplicados: `client_uuid` (doble clic / reintento) y una inspección por equipo + operador + turno + día.
- El horómetro/km no puede disminuir. Declaración, firma y fecha/hora (servidor) obligatorias.
- Inmutabilidad: las inspecciones no se editan; el admin registra **correcciones** anexas (campo, valor anterior, nuevo, motivo, autor) y todo queda en `audit_log`.
- Tipos de equipo y listas de inspección configurables (Admin ▸ Listas de inspección). Mantenimiento preventivo por intervalo de horas/km.
- Exportación: Excel (inspecciones + detalle, novedades), PDF (listado e inspección individual con firma y fotos), QR en PNG y PDF A5 imprimible.

## Ejecutar

```powershell
npm install
npm start                       # http://localhost:3000
```

Variables: `PORT`, `ADMIN_ID` (def. `admin`), `ADMIN_PASSWORD` (def. `Admin123!` — **cámbiela**), `PUBLIC_URL` (URL pública que se codifica en los QR, p. ej. `https://inspecciones.miempresa.com`), `DATA_DIR`, `JWT_SECRET`.

Datos de demostración (8 montacargas, 2 operadores, 1 técnico): `node scripts/seed-demo.js`

**Importante para producción:** los QR contienen `PUBLIC_URL` al generarse; defina esa variable *antes* de imprimirlos. La cámara y los celulares requieren HTTPS (use un proxy como Caddy/Nginx o una plataforma con TLS). Haga copias de seguridad de `data/` (base de datos + fotos).

## Pruebas

```powershell
npm test
```
14 pruebas de integración contra el servidor real con base de datos temporal: auth, roles, validaciones, QR, duplicados, falla de seguridad → NO APTO, flujo de mantenimiento, inmutabilidad, correcciones, dashboard, Excel/PDF, subida de archivos.

## Producción con Supabase + Vercel
La app usa **PostgreSQL** y guarda las fotografías en **Supabase Storage**. Sin configuración usa un PostgreSQL embebido (PGlite) en `DATA_DIR/pgdata` y las fotos en disco, ideal para desarrollo y pruebas.

1. En Supabase crea un proyecto y copia: la cadena de conexión (*Project Settings → Database → Connection string → Transaction pooler*), la URL del proyecto y la *service role key* (*Settings → API*).
2. Variables de entorno (Vercel → Settings → Environment Variables):

| Variable | Valor |
|---|---|
| `DATABASE_URL` | cadena de conexión de Supabase (pooler, puerto 6543) |
| `SUPABASE_URL` | `https://xxxx.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | clave *service role* (secreta, nunca en el código) |
| `SUPABASE_BUCKET` | opcional, por defecto `inspecciones` (se crea privado automáticamente) |
| `ADMIN_PASSWORD` | contraseña inicial del administrador |
| `COMPANY_NAME`, `SUPPORT_CONTACT` | nombre de la empresa y contacto de soporte |
| `JWT_SECRET` | opcional; si falta se genera y se guarda en la base de datos |

3. Al primer arranque se crean tablas, triggers de inmutabilidad y el administrador. No hace falta ejecutar migraciones a mano.
4. Límite de Vercel: el cuerpo de una petición no puede superar ~4,5 MB; las fotos se comprimen en el celular (1280 px) para quedar muy por debajo.

## Supervisión, alertas y trabajadores
- **Supervisión** (`#/supervision`): tabla Trabajador · Equipo · Fecha · Estado (Completada / Con novedades / Falla crítica / Pendiente / Incompleta / En curso), quién usa cada máquina y estado de cada trabajador; se refresca sola cada 15 s.
- **Trabajadores**: alta/edición/activación (admin), contador de inspecciones, fallas reportadas, incompletas, máquinas inspeccionadas, fotos y observaciones.
- **Alertas** (campana 🔔, cada 30 s): falla reportada, falla crítica, equipo con novedades, inspección incompleta (formulario abierto sin enviar por `INCOMPLETE_MIN`=45 min) y mantenimiento preventivo vencido.
- Auditoría: quién, cuándo y qué cambió (`#/audit`, solo admin).

## Móvil, PWA y sin conexión
- Instalable (manifest + íconos + service worker); la app abre sin internet. `node scripts/make-icons.js` regenera los íconos.
- **Autoguardado**: cada cambio del formulario (respuestas, fotos, firma) se guarda en IndexedDB y se recupera tras bloqueo de pantalla, cierre del navegador o corte.
- **Cola de envío**: al enviar, la inspección se guarda primero en el teléfono y se sube sola al volver la señal (reintento cada 30 s y al evento `online`), sin duplicar (`client_uuid`). Si el servidor la rechaza, queda visible con el motivo.
- Los equipos se guardan en el teléfono al visitarlos o con “Guardar equipos para usar sin internet” (se precargan solos cada 12 h). Compromiso: esto entrega a cada operador autenticado los tokens QR de todos los equipos.
- Fotos comprimidas en el celular (1280 px, JPEG 75 %), respuestas con gzip, Chart.js solo se carga en el panel. La hora del celular se guarda aparte (`captured_at`); la oficial es la del servidor.
