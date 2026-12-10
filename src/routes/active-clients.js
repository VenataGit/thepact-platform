// Активни клиенти — Венци, 10.12.2026 (гласова бележка, задача „Активни клиенти").
// Едно място, което е ОСНОВАТА за активните клиенти: как точно се изписва името,
// папката на сървъра, колко видеа, интервал на качване, реклами, статични постове,
// стратегия/специфики. Идеята е автоматизациите по-нататък да четат оттук, за да
// няма разминавания в имената („Sirvis -", няколко папки за Pulse Fitness…).
//  • Всички в екипа ЧЕТАТ.
//  • Редактират/добавят/махат: пълен админ (role = admin) + поименно пуснатите
//    (таблица active_clients_editors). Кой е пуснат избира САМО пълен админ —
//    от бутона „🔒 Достъп" на самата страница.
//  • Махането е меко (deleted_at) — нищо не се трие наистина.
//  • Първоначалният списък се пълни веднъж от КП-Автоматизация (kp_clients, active).
// Засега само се води — нищо в автоматизациите още не чете оттук.
const express = require('express');
const router = express.Router();
const { query, queryOne, execute } = require('../db/pool');
const { requireAuth, requireAdmin } = require('../middleware/auth');

// 10.12.2026 (3): + 'archived' — с тях вече не работим; не се трият, връщат се от архива.
const STATUSES = ['active', 'paused', 'archived'];
// Текстови полета: ключ → максимална дължина.
const TEXT_FIELDS = {
  name: 200, aliases: 1000, server_folder: 300, work_folder: 300, bc_project_url: 500,
  ads: 4000, static_posts: 4000, publish_notes: 4000, strategy: 8000, info_requests: 8000, notes: 8000,
};
// 10.12.2026 (2): и брой реклами / статични постове на месец — като видеата.
const INT_FIELDS = ['videos_per_month', 'ads_per_month', 'static_posts_per_month', 'publish_interval_days'];

// Папките в „Z:\Exported Videos", които се изписват различно от името в КП-Автоматизация.
const SEED_FOLDERS = { 'Aula': 'AULA', 'ЕКОПАК': 'Екопак' };

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = execute(`
      CREATE TABLE IF NOT EXISTS active_clients (
        id                    BIGSERIAL PRIMARY KEY,
        name                  TEXT NOT NULL,
        aliases               TEXT NOT NULL DEFAULT '',
        status                TEXT NOT NULL DEFAULT 'active',
        server_folder         TEXT NOT NULL DEFAULT '',
        bc_project_url        TEXT NOT NULL DEFAULT '',
        videos_per_month      INTEGER,
        publish_interval_days INTEGER,
        ads                   TEXT NOT NULL DEFAULT '',
        static_posts          TEXT NOT NULL DEFAULT '',
        strategy              TEXT NOT NULL DEFAULT '',
        notes                 TEXT NOT NULL DEFAULT '',
        created_by            INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by            INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at            TIMESTAMPTZ
      )`)
      .then(() => execute(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_active_clients_name
           ON active_clients (LOWER(name)) WHERE deleted_at IS NULL`
      ))
      // 10.12.2026 (2): числа за реклами/статични постове + бележка как точно се качва.
      .then(() => execute(`
        ALTER TABLE active_clients
          ADD COLUMN IF NOT EXISTS ads_per_month INTEGER,
          ADD COLUMN IF NOT EXISTS static_posts_per_month INTEGER,
          ADD COLUMN IF NOT EXISTS publish_notes TEXT NOT NULL DEFAULT ''`))
      // 10.12.2026 (6): какво изискваме от клиента преди контент плана (за контент криейтърите).
      .then(() => execute(
        "ALTER TABLE active_clients ADD COLUMN IF NOT EXISTS info_requests TEXT NOT NULL DEFAULT ''"))
      // 10.12.2026 (7): и основната папка на клиента (работните файлове), не само Exported Videos.
      .then(() => execute(
        "ALTER TABLE active_clients ADD COLUMN IF NOT EXISTS work_folder TEXT NOT NULL DEFAULT ''"))
      .then(() => execute(`
        CREATE TABLE IF NOT EXISTS active_clients_editors (
          user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`))
      .then(seedOnce)
      .catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Само ако таблицата е съвсем празна (и без изтрити) — значи никога не е пълнена.
async function seedOnce() {
  const row = await queryOne('SELECT COUNT(*)::int AS n FROM active_clients');
  if (!row || row.n > 0) return;
  const kp = await query(
    `SELECT name, videos_per_month, publish_interval_days, paused, bc_project_id
       FROM kp_clients
      WHERE active = TRUE AND is_active = TRUE
      ORDER BY name`
  ).catch(() => []);
  const seen = new Set();
  for (const c of kp || []) {
    const name = String(c.name || '').trim();
    if (!name || /^(test|testing|тест)/i.test(name) || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    await execute(
      `INSERT INTO active_clients (name, status, server_folder, bc_project_url, videos_per_month, publish_interval_days)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        name, c.paused ? 'paused' : 'active', SEED_FOLDERS[name] || name,
        c.bc_project_id ? `https://3.basecamp.com/5750544/projects/${c.bc_project_id}` : '',
        c.videos_per_month || null, c.publish_interval_days || null,
      ]
    );
  }
}

const isAdmin = (req) => req.user && req.user.role === 'admin';
async function canEdit(req) {
  if (!req.user) return false;
  if (isAdmin(req)) return true;
  await ensureSchema();
  return !!(await queryOne('SELECT 1 FROM active_clients_editors WHERE user_id = $1', [req.user.userId]));
}
async function requireEditor(req, res, next) {
  try {
    if (await canEdit(req)) return next();
    res.status(403).json({ error: 'Нямаш права да редактираш активните клиенти' });
  } catch (err) {
    console.error('[active-clients] access check', err.message);
    res.status(500).json({ error: 'Грешка при проверка на достъпа' });
  }
}

// Чисти и проверява тялото на заявката. Връща { data } или { error }.
function clean(body) {
  const b = body || {};
  const data = {};
  for (const [k, max] of Object.entries(TEXT_FIELDS)) {
    data[k] = String(b[k] == null ? '' : b[k]).trim().slice(0, max);
  }
  if (!data.name) return { error: 'Името на клиента е задължително' };
  data.status = STATUSES.includes(b.status) ? b.status : 'active';
  for (const k of INT_FIELDS) {
    const v = b[k];
    if (v === '' || v == null) { data[k] = null; continue; }
    const n = parseInt(v, 10);
    if (!Number.isFinite(n) || n < 0 || n > 1000) return { error: 'Невалидно число: ' + k };
    data[k] = n;
  }
  return { data };
}

const COLS = ['name', 'aliases', 'status', 'server_folder', 'work_folder', 'bc_project_url', 'videos_per_month',
  'ads_per_month', 'static_posts_per_month', 'publish_interval_days', 'publish_notes',
  'ads', 'static_posts', 'strategy', 'info_requests', 'notes'];

// GET /api/active-clients — списъкът (за всички) + може ли текущият да редактира.
router.get('/', requireAuth, async (req, res) => {
  try {
    await ensureSchema();
    const clients = await query(
      `SELECT c.id, ${COLS.map((k) => 'c.' + k).join(', ')}, c.updated_at, u.name AS updated_by_name
         FROM active_clients c
         LEFT JOIN users u ON u.id = c.updated_by
        WHERE c.deleted_at IS NULL
        ORDER BY LOWER(c.name)`
    );
    res.json({ clients, canEdit: await canEdit(req), isAdmin: isAdmin(req) });
  } catch (err) {
    console.error('[active-clients] list', err.message);
    res.status(500).json({ error: 'Грешка при зареждане' });
  }
});

// POST /api/active-clients — нов клиент.
router.post('/', requireAuth, requireEditor, async (req, res) => {
  try {
    const { data, error } = clean(req.body);
    if (error) return res.status(400).json({ error });
    const dup = await queryOne(
      'SELECT id FROM active_clients WHERE LOWER(name) = LOWER($1) AND deleted_at IS NULL', [data.name]);
    if (dup) return res.status(409).json({ error: 'Вече има клиент с това име' });
    const row = await queryOne(
      `INSERT INTO active_clients (${COLS.join(', ')}, created_by, updated_by)
       VALUES (${COLS.map((_, i) => '$' + (i + 1)).join(', ')}, $${COLS.length + 1}, $${COLS.length + 1})
       RETURNING id`,
      [...COLS.map((k) => data[k]), req.user.userId]
    );
    res.json({ ok: true, id: row && row.id });
  } catch (err) {
    console.error('[active-clients] create', err.message);
    res.status(500).json({ error: 'Грешка при запис' });
  }
});

// PUT /api/active-clients/:id — редакция.
router.put('/:id(\\d+)', requireAuth, requireEditor, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { data, error } = clean(req.body);
    if (error) return res.status(400).json({ error });
    const dup = await queryOne(
      'SELECT id FROM active_clients WHERE LOWER(name) = LOWER($1) AND deleted_at IS NULL AND id <> $2',
      [data.name, id]);
    if (dup) return res.status(409).json({ error: 'Вече има клиент с това име' });
    const row = await queryOne(
      `UPDATE active_clients SET ${COLS.map((k, i) => k + ' = $' + (i + 1)).join(', ')},
              updated_by = $${COLS.length + 1}, updated_at = NOW()
        WHERE id = $${COLS.length + 2} AND deleted_at IS NULL
        RETURNING id`,
      [...COLS.map((k) => data[k]), req.user.userId, id]
    );
    if (!row) return res.status(404).json({ error: 'Няма такъв клиент' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[active-clients] update', err.message);
    res.status(500).json({ error: 'Грешка при запис' });
  }
});

// PUT /api/active-clients/:id/status { status } — само статусът (архивиране / „↩ Върни“).
router.put('/:id(\\d+)/status', requireAuth, requireEditor, async (req, res) => {
  try {
    const status = req.body && req.body.status;
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Невалиден статус' });
    const row = await queryOne(
      `UPDATE active_clients SET status = $1, updated_by = $2, updated_at = NOW()
        WHERE id = $3 AND deleted_at IS NULL RETURNING id`,
      [status, req.user.userId, parseInt(req.params.id, 10)]);
    if (!row) return res.status(404).json({ error: 'Няма такъв клиент' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[active-clients] status', err.message);
    res.status(500).json({ error: 'Грешка при запис' });
  }
});

// DELETE /api/active-clients/:id — меко махане от списъка.
// 10.12.2026 (4): само за АРХИВИРАН клиент — за да не махне някой без да иска активен/паузиран.
router.delete('/:id(\\d+)', requireAuth, requireEditor, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const cur = await queryOne('SELECT status FROM active_clients WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!cur) return res.status(404).json({ error: 'Няма такъв клиент' });
    if (cur.status !== 'archived') return res.status(409).json({ error: 'Само архивиран клиент може да се махне от списъка' });
    const row = await queryOne(
      `UPDATE active_clients SET deleted_at = NOW(), updated_by = $1, updated_at = NOW()
        WHERE id = $2 AND deleted_at IS NULL AND status = 'archived' RETURNING id`, [req.user.userId, id]);
    if (!row) return res.status(404).json({ error: 'Няма такъв клиент' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[active-clients] delete', err.message);
    res.status(500).json({ error: 'Грешка при махане' });
  }
});

// ---------- Кой може да редактира — само пълен админ ----------
// GET /api/active-clients/editors
router.get('/editors', requireAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const people = await query(
      `SELECT u.id, u.name, u.role, p.name AS position_name,
              e.user_id IS NOT NULL AS granted, e.granted_at, g.name AS granted_by_name
         FROM users u
         LEFT JOIN positions p ON p.id = u.position_id
         LEFT JOIN active_clients_editors e ON e.user_id = u.id
         LEFT JOIN users g ON g.id = e.granted_by
        WHERE u.is_active = TRUE
        ORDER BY u.name`
    );
    res.json({ people });
  } catch (err) {
    console.error('[active-clients] editors list', err.message);
    res.status(500).json({ error: 'Грешка при зареждане' });
  }
});

// PUT /api/active-clients/editors/:userId { granted: true|false }
router.put('/editors/:userId', requireAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.status(400).json({ error: 'Невалиден човек' });
    if (req.body && req.body.granted) {
      const u = await queryOne('SELECT id FROM users WHERE id = $1 AND is_active = TRUE', [userId]);
      if (!u) return res.status(404).json({ error: 'Няма такъв активен човек' });
      await execute(
        `INSERT INTO active_clients_editors (user_id, granted_by) VALUES ($1, $2)
         ON CONFLICT (user_id) DO NOTHING`, [userId, req.user.userId]);
    } else {
      await execute('DELETE FROM active_clients_editors WHERE user_id = $1', [userId]);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[active-clients] editors set', err.message);
    res.status(500).json({ error: 'Грешка при запис' });
  }
});

module.exports = router;
module.exports.ensureSchema = ensureSchema;
