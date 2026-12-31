// Бутонът „✓ Готово" в The Pact Tools (Basecamp): изричен сигнал от самия
// човек, че той е свършил конкретна задача — за разлика от bc_stage_events,
// където „кой" е ЗАСЕЧЕН (findEditor, приблизително). Тук няма гадаене: човекът
// е логнат с токена на разширението (requireAuth поддържа Bearer pt_<hash>,
// виж middleware/auth.js), значи user_id идва направо от заявката.
//
// Отдел = позицията на човека в Настройки → Екип и роли (positions, зададена
// върху bc_people — виж /report) — Венци го поиска изрично така (10.09.2026): „и отдел
// (това като знаем кой за кой отдел работи)", а не отдела на картата в
// момента на клика (една карта минава през няколко отдела).
//
// Клик = превключвател (toggle), не натрупващ запис: същият човек на същата
// карта или маркира, или размаркира — пази се по един ред на (user_id, card).
const express = require('express');
const router = express.Router();
const { query, queryOne, execute } = require('../db/pool');
const { requireAuth, requireAdmin } = require('../middleware/auth');

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = execute(`
      CREATE TABLE IF NOT EXISTS task_completions (
        id            BIGSERIAL PRIMARY KEY,
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        bc_project_id BIGINT,
        bc_card_id    BIGINT NOT NULL,
        title         TEXT NOT NULL DEFAULT '',
        url           TEXT NOT NULL DEFAULT '',
        occurred_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, bc_card_id)
      )`)
      .then(() => execute(
        'CREATE INDEX IF NOT EXISTS idx_task_completions_occurred ON task_completions (occurred_at DESC)'
      ))
      // брой разписани видеа в КП карта (виж countPlanVideos); NULL = обикновена задача
      .then(() => execute('ALTER TABLE task_completions ADD COLUMN IF NOT EXISTS videos INTEGER'))
      // отпуска / болничен / друго — за месечната цел (виж /report и /settings/absences)
      .then(() => execute(`
        CREATE TABLE IF NOT EXISTS task_absences (
          id         BIGSERIAL PRIMARY KEY,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          date_from  DATE NOT NULL,
          date_to    DATE NOT NULL,
          kind       TEXT NOT NULL DEFAULT 'Отпуска',
          note       TEXT NOT NULL DEFAULT '',
          created_by INTEGER,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`))
      .catch((err) => {
        schemaReady = null; // да опита пак при следващото писане
        throw err;
      });
  }
  return schemaReady;
}

// Контент план (КП карта): контент криейтърът цъква „✓ Готово“, когато е разписал
// плана — и това трябва да се брои като толкова задачи, колкото видеа има в него
// (Венци, 03.12.2026). Видеата в КП картата са заглавия „Видео N - …“. Броят се
// РАЗЛИЧНИТЕ номера — затова преведените на английски („Видео 1 - … (EN)“) не
// удвояват; редове с „англ/EN/English/превод“ изобщо не се броят. Статичните постове
// („Статичен пост N“) не са „Видео“ и не влизат. Неразписан шаблон („Видео 3 - ХХХ“)
// не се брои. Карта на отделно видео („… КП-5 - Видео 2 - …“) → null (една задача).
// Само карти „… КП-N“; „статични постове“ не са видеа, дори вътре да пише „Видео N“
// (Fornetti - статични постове (декември) е точно така).
function isPlanTitle(title) {
  const t = String(title || '');
  return /КП/i.test(t) && !/статич/i.test(t) && !/(^|[^\p{L}])(видео|video)\s*\d/iu.test(t);
}

// Карта за статични постове (Венци, 22.12.2026: „да не се брои за 1 задача, а за
// колкото постове има вътре“) — „X КП-1 - Статични Постове“, „Fornetti - статични
// постове (декември)“. Отделен пост („ReShape - Статичен Пост - …“) няма номерирани
// заглавия вътре → остава 1.
function isStaticTitle(title) {
  const t = String(title || '');
  return /статич/i.test(t) && !/(^|[^\p{L}])(видео|video)\s*\d/iu.test(t);
}

// Постовете в такава карта: „Статичен Пост 1 …“, „Пост 1 - …“, а някои карти ги
// наричат „Видео 1 - …“ (Fornetti декември). Броят се различните номера; празно
// „Пост 3 -“ се брои (така са разписани), „Пост 3 - ХХХ“ — не.
const STATIC_HEAD = /^\s*(?:статичен\s+пост|пост|post|видео|video)\s*№?\s*(\d{1,3})(?!\d)\s*[-–—:.]?\s*(.*)$/i;
const PLAN_HEAD = /^\s*(?:видео|video)\s*№?\s*(\d{1,3})(?!\d)\s*[-–—:.]?\s*(.*)$/i;

function countPlanVideos(html, title) {
  const isStatic = isStaticTitle(title);
  if (!isStatic && !isPlanTitle(title)) return null;
  const text = String(html || '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li|h\d|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  const nums = new Set();
  text.split('\n').forEach((line) => {
    const head = isStatic ? STATIC_HEAD : PLAN_HEAD;
    // статус с главни букви отпред: „КАЧЕНО - Статичен Пост 1“, „ГОТОВО: Видео 3 - …“
    const m = head.exec(line) || head.exec(line.replace(/^\s*[A-ZА-ЯЁ][A-ZА-ЯЁ0-9 /!.]{2,}\s*[-–—:]\s*/, ''));
    if (!m) return;
    if (/англ|english|превод|(^|[^A-Za-z])(EN|ENG)([^A-Za-z]|$)/i.test(m[2])) return;
    if (/^[ХXх x\s.,]*$/.test(m[2]) && m[2].trim()) return; // „ХХХ“ — още не е разписано
    nums.add(Number(m[1]));
  });
  return nums.size || null;
}

// След отметката (на заден план — кликът не чака Basecamp): брои видеата в картата.
function fillVideos(projectId, cardId, title) {
  if (!projectId || !(isPlanTitle(title) || isStaticTitle(title))) return;
  (async () => {
    const { getServiceAuth } = require('../services/basecamp-token');
    const bc = require('../services/basecamp');
    const auth = await getServiceAuth();
    const card = await bc.getCard(auth.token, auth.account, projectId, cardId);
    const n = countPlanVideos(card && card.content, (card && card.title) || title);
    if (n) await execute('UPDATE task_completions SET videos = $1 WHERE bc_card_id = $2', [n, cardId]);
  })().catch((err) => console.error('[task-completions videos]', err.message));
}

// ---------- работни дни за месечната цел (уикенди + официални празници) ----------
const { holidaySet, ymd } = require('../services/workdays');

function isWorkDay(d) {
  const w = d.getUTCDay();
  return w !== 0 && w !== 6 && !holidaySet(d.getUTCFullYear()).has(ymd(d));
}

// Работни дни от from до to включително ('YYYY-MM-DD').
function workDaysBetween(from, to) {
  let n = 0;
  const d = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  for (let i = 0; d <= end && i < 4000; i++, d.setUTCDate(d.getUTCDate() + 1)) if (isWorkDay(d)) n++;
  return n;
}

function monthEnd(monthFrom) {
  const d = new Date(monthFrom + 'T00:00:00Z');
  return ymd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}

// Колко РАБОТНИ дни от месеца човекът е отсъствал — застъпващите се записи не се
// броят двойно, а уикендите и празниците в отпуската не намаляват целта.
function absentWorkDays(absences, monthFrom, monthTo) {
  const days = new Set();
  absences.forEach((a) => {
    const d = new Date((a.date_from > monthFrom ? a.date_from : monthFrom) + 'T00:00:00Z');
    const end = new Date((a.date_to < monthTo ? a.date_to : monthTo) + 'T00:00:00Z');
    for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) if (isWorkDay(d)) days.add(ymd(d));
  });
  return days.size;
}

function cardIdOf(raw) {
  const id = String(raw || '').replace(/\D/g, '');
  return id || null;
}

// Местене на карта в друг отдел (Pre-Production → Production) я прави НОВ запис
// в Basecamp, с нов bc_card_id — отметката оставаше на стария номер и „се
// губеше" (Венци, 12.10.2026). Затова търсим по номер ИЛИ по заглавие (както
// времето), винаги само за ТОЗИ човек. Заглавието се сравнява без разлика в
// празните места; под 3 знака не се ползва — твърде общо.
function titleKey(raw) {
  // само обикновени интервали/нови редове — точно както в SQL-а долу (Postgres
  // не смята непрекъсваемия интервал за празно място, JS-овото \s го смята)
  const t = String(raw || '').replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '').slice(0, 300);
  return t.length >= 3 ? t : '';
}

async function findMine(userId, cardId, title) {
  return queryOne(
    `SELECT id, bc_card_id, occurred_at FROM task_completions
      WHERE user_id = $1
        AND (bc_card_id = $2
             OR ($3 <> '' AND btrim(regexp_replace(title, E'[ \\t\\r\\n]+', ' ', 'g')) = $3))
      ORDER BY (bc_card_id = $2) DESC, occurred_at DESC
      LIMIT 1`,
    [userId, cardId, titleKey(title)]
  );
}

// Намерено по заглавие на нов номер → пренасочваме реда към новата карта, за да
// е по номер следващия път. Само ако за новия номер още няма ред (UNIQUE).
async function relink(row, cardId, url) {
  if (!row || String(row.bc_card_id) === String(cardId)) return;
  try {
    await query(
      `UPDATE task_completions SET bc_card_id = $2, url = COALESCE(NULLIF($3, ''), url)
        WHERE id = $1
          AND NOT EXISTS (SELECT 1 FROM task_completions t2
                           WHERE t2.user_id = task_completions.user_id AND t2.bc_card_id = $2)`,
      [row.id, cardId, String(url || '').slice(0, 500)]
    );
  } catch (err) {
    console.error('[task-completions relink]', err.message);
  }
}

// GET /api/task-completions/status?bc_card_id=&title=&url= — маркирал ли Е ТОЗИ човек тази карта.
router.get('/status', requireAuth, async (req, res) => {
  try {
    await ensureSchema();
    const cardId = cardIdOf(req.query.bc_card_id);
    if (!cardId) return res.status(400).json({ error: 'bc_card_id е задължителен' });
    const row = await findMine(req.user.userId, cardId, req.query.title);
    if (row) await relink(row, cardId, req.query.url);
    const who = await whoMarked(cardId, req.query.title, req.user.userId);
    res.json({ done: !!row, occurredAt: row ? row.occurred_at : null, who });
  } catch (err) {
    console.error('[task-completions status]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// POST /api/task-completions/toggle { bc_project_id, bc_card_id, title, url }
router.post('/toggle', requireAuth, async (req, res) => {
  try {
    await ensureSchema();
    const cardId = cardIdOf(req.body && req.body.bc_card_id);
    if (!cardId) return res.status(400).json({ error: 'bc_card_id е задължителен' });

    const existing = await findMine(req.user.userId, cardId, req.body && req.body.title);
    if (existing) {
      await query('DELETE FROM task_completions WHERE id = $1', [existing.id]);
      return res.json({ done: false });
    }

    const projectId = cardIdOf(req.body && req.body.bc_project_id);
    const row = await queryOne(
      `INSERT INTO task_completions (user_id, bc_project_id, bc_card_id, title, url)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, bc_card_id) DO NOTHING
       RETURNING occurred_at`,
      [req.user.userId, projectId, cardId,
       String((req.body && req.body.title) || '').slice(0, 300),
       String((req.body && req.body.url) || '').slice(0, 500)]
    );
    fillVideos(projectId, cardId, req.body && req.body.title);
    // ON CONFLICT DO NOTHING връща null само при надпревара между два бързи клика —
    // и в двата случая крайният резултат Е "маркирано", затова връщаме done: true.
    res.json({ done: true, occurredAt: row ? row.occurred_at : new Date() });
  } catch (err) {
    console.error('[task-completions toggle]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// ---------- позиция → отдел + скрити хора (⚙ Настройки на „Готови задачи") ----------
//
// Позициите в Екип и роли са длъжности (Видеограф, Монтажист…), а Венци филтрира
// по отдели (Pre-Production / Production / Post-Production / Project Management) —
// затова всяка позиция се закача към отдел. Пази се в `settings` (един JSON ред),
// без нова таблица. Ключът е id на позицията (преименуване не я откача).
const DEPARTMENTS = ['Pre-Production', 'Production', 'Post-Production', 'Project Management'];
const NO_DEPT = '(без отдел)';
// Предложението от демото (13.10.2026) — важи, докато админът не избере друго.
const DEFAULT_DEPT_BY_NAME = {
  'контент криейтър': 'Pre-Production',
  'видеограф': 'Production',
  'монтажист': 'Post-Production',
  'мениджър': 'Project Management',
  'акаунт мениджър': 'Project Management',
};
const CONFIG_KEY = 'done_report_config';

async function loadConfig() {
  const row = await queryOne('SELECT value FROM settings WHERE key = $1', [CONFIG_KEY]);
  let cfg = {};
  try { cfg = row && row.value ? JSON.parse(row.value) : {}; } catch (e) { cfg = {}; }
  return {
    deptMap: cfg.deptMap && typeof cfg.deptMap === 'object' ? cfg.deptMap : {},
    hidden: Array.isArray(cfg.hidden) ? cfg.hidden.map(Number).filter(Boolean) : [],
    // Месечна цел по човек: { userId: брой задачи на месец } (Венци, 02.12.2026)
    targets: cfg.targets && typeof cfg.targets === 'object' ? cfg.targets : {},
    // Наблюдатели: { userId: ['Production', …] } — виждат хората от тези отдели (Венци, 09.12.2026)
    watchers: cfg.watchers && typeof cfg.watchers === 'object' ? cfg.watchers : {},
    // Допълнителни отдели, добавени от админа (Венци, 09.12.2026: Static Design, Ad Campaigns…)
    extraDepts: Array.isArray(cfg.extraDepts) ? cfg.extraDepts.filter((d) => typeof d === 'string' && d.trim()) : [],
    // Кой освен пълния админ вижда таб „Анализ“ (Венци, 31.12.2026)
    analysisAccess: Array.isArray(cfg.analysisAccess) ? cfg.analysisAccess.map(Number).filter(Boolean) : [],
  };
}

// Основните 4 отдела + добавените от ⚙ Настройки → Отдели.
function allDepts(cfg) {
  return DEPARTMENTS.concat(cfg.extraDepts.filter((d) => !DEPARTMENTS.includes(d)));
}

async function saveConfig(cfg) {
  await execute(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [CONFIG_KEY, JSON.stringify({ deptMap: cfg.deptMap, hidden: cfg.hidden, targets: cfg.targets, watchers: cfg.watchers, extraDepts: cfg.extraDepts, analysisAccess: cfg.analysisAccess })]
  );
}

function deptOfPosition(cfg, positionId, positionName) {
  if (positionId && Object.prototype.hasOwnProperty.call(cfg.deptMap, String(positionId))) {
    const d = cfg.deptMap[String(positionId)];
    return d && allDepts(cfg).includes(d) ? d : NO_DEPT; // изтрит отдел → без отдел
  }
  return DEFAULT_DEPT_BY_NAME[String(positionName || '').trim().toLowerCase()] || NO_DEPT;
}

// Позицията и човекът от Basecamp за всеки профил. Позицията се задава в Екип и
// роли ВЪРХУ човека от Basecamp (bc_people.position_id), не върху профила —
// users.position_id е старото поле и остава само като резерва. Връзката профил ↔
// bc_people НЕ е тривиална (проверено на живо, 13.10.2026): users.basecamp_user_id
// е Launchpad id-то от OAuth входа, а bc_people.person_id е id-то в акаунта — две
// различни числа за един човек; а имейлите в bc_people Basecamp ги връща маскирани
// („k••••@…"). Затова: id → имейл → точно име.
const MATCH_BP = `(bp.person_id = u.basecamp_user_id
                   OR (bp.email <> '' AND bp.email = LOWER(u.email))
                   OR LOWER(TRIM(bp.name)) = LOWER(TRIM(u.name)))`;
const MATCH_ORDER = `(bp.person_id = u.basecamp_user_id) DESC NULLS LAST,
                     (bp.email = LOWER(u.email)) DESC, bp.active DESC`;

async function userPositions() {
  const rows = await query(
    `SELECT u.id AS user_id, u.name, u.is_active,
            anyp.person_id AS bc_person_id,
            COALESCE(withp.position_id, u.position_id) AS position_id,
            pos.name AS position_name
       FROM users u
       LEFT JOIN LATERAL (
         SELECT bp.person_id FROM bc_people bp WHERE ${MATCH_BP}
          ORDER BY ${MATCH_ORDER} LIMIT 1
       ) anyp ON TRUE
       LEFT JOIN LATERAL (
         SELECT bp.position_id FROM bc_people bp
          WHERE bp.position_id IS NOT NULL AND ${MATCH_BP}
          ORDER BY ${MATCH_ORDER} LIMIT 1
       ) withp ON TRUE
       LEFT JOIN positions pos ON pos.id = COALESCE(withp.position_id, u.position_id)`
  );
  const map = new Map();
  rows.forEach((r) => map.set(r.user_id, r));
  return map;
}

// същото нормализиране на заглавието като findMine()
const TITLE_SQL = `btrim(regexp_replace(t.title, E'[ \\t\\r\\n]+', ' ', 'g'))`;

// Кой е отбелязал задачата и от кой отдел — за подсказката върху кръглата отметка
// в разширението (Венци, 19.11.2026: „Pre-Production - Ventsislav Kalchev").
// Отделът е същият като в отчета: позицията на човека → отдел (⚙ Настройки). Ако
// човекът още няма позиция — дъската, на която е била картата, когато е цъкнал.
// Скритите от отчета хора не се показват и тук.
async function whoMarked(cardId, title, meId) {
  const key = titleKey(title);
  const [cfg, positions, rows] = await Promise.all([
    loadConfig(),
    userPositions(),
    query(
      `SELECT DISTINCT ON (t.user_id) t.user_id, u.name, t.occurred_at, s.board_title
         FROM task_completions t
         JOIN users u ON u.id = t.user_id
         LEFT JOIN LATERAL (SELECT board_title FROM bc_cards_snap WHERE card_id = t.bc_card_id LIMIT 1) s ON TRUE
        WHERE t.bc_card_id = $1 OR ($2 <> '' AND ${TITLE_SQL} = $2)
        ORDER BY t.user_id, t.occurred_at`,
      [cardId, key]
    ),
  ]);
  const hidden = new Set(cfg.hidden);
  const rank = (d) => (allDepts(cfg).indexOf(d) + 1) || 99;
  return rows
    .filter((r) => !hidden.has(r.user_id) || r.user_id === meId)
    .map((r) => {
      const p = positions.get(r.user_id) || {};
      let department = deptOfPosition(cfg, p.position_id, p.position_name);
      if (department === NO_DEPT) department = r.board_title || '';
      return { name: p.name || r.name || '', department, me: r.user_id === meId, at: r.occurred_at };
    })
    .sort((a, b) => rank(a.department) - rank(b.department) || new Date(a.at) - new Date(b.at));
}

// Към всяка отметка — ДРУГИТЕ хора от СЪЩИЯ отдел, цъкнали „✓ Готово" по същата
// задача (по номер на картата или по заглавие, както findMine), БЕЗ ограничение по
// период: двама видеографи може да са цъкнали в различни седмици по едно видео.
// САМО колеги от СЪЩИЯ отдел (Венци, 14.10.2026): „нормално е някой да е заснел
// видеото преди то да стигне до монтаж" — разни отдели по едно видео не са
// застъпване. Хора без отдел не се броят за „един отдел" помежду си.
async function sameDeptOthers(rows, hidden, person) {
  if (!rows.length) return [];
  const cardIds = [...new Set(rows.map((r) => String(r.bc_card_id)))];
  const keys = [...new Set(rows.map((r) => r.tkey).filter((k) => k && k.length >= 3))];
  const related = await query(
    `SELECT t.user_id, u.name, t.bc_card_id, t.occurred_at, ${TITLE_SQL} AS tkey
       FROM task_completions t
       JOIN users u ON u.id = t.user_id
      WHERE t.bc_card_id = ANY($1::bigint[]) OR ${TITLE_SQL} = ANY($2::text[])`,
    [cardIds, keys]
  );
  return rows.map((r) => {
    const me = person(r.user_id, r.name);
    if (me.department === NO_DEPT) return [];
    const seen = new Set([r.user_id]);
    return related
      .filter((o) => !hidden.has(o.user_id)
        && (String(o.bc_card_id) === String(r.bc_card_id) || (r.tkey && r.tkey.length >= 3 && o.tkey === r.tkey)))
      .sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at))
      .filter((o) => (seen.has(o.user_id) ? false : seen.add(o.user_id)))
      .map((o) => Object.assign({ user_id: o.user_id, occurred_at: o.occurred_at }, person(o.user_id, o.name)))
      .filter((o) => o.department === me.department);
  });
}

// Клиентът на задачата — за филтъра по клиент (Венци, 31.12.2026). Картите нямат поле
// „клиент“ (всички са в Video Production), затова се взима от заглавието: първо се
// търси име/друго изписване от „Активни клиенти“ в началото му („Fornetti КП-11 - …“,
// „Sirvis - КП-2“, „Privé“/„Prive“), иначе — текстът преди „КП“ или първото „ - “.
function clientKey(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

async function clientMatcher() {
  const list = await query(
    "SELECT name, aliases FROM active_clients WHERE deleted_at IS NULL"
  ).catch(() => []);
  const names = [];
  list.forEach((c) => {
    [c.name].concat(String(c.aliases || '').split(/[,;\n]/)).forEach((a) => {
      const k = clientKey(a);
      if (k.length >= 2) names.push({ k, name: c.name });
    });
  });
  names.sort((a, b) => b.k.length - a.k.length); // най-дългото съвпадение печели
  return (title) => {
    const t = clientKey(title);
    const hit = names.find((n) => t.startsWith(n.k) && !/[\p{L}\d]/u.test(t.charAt(n.k.length)));
    if (hit) return hit.name;
    const guess = String(title || '').split(/\s*[-–—]?\s*КП[-\s]?\d|\s+[-–—]\s+/i)[0].trim();
    return guess || '(без клиент)';
  };
}

// Вид на задачата за „Анализ“ (по заглавието — картите нямат поле „вид“):
//  • пост — статични постове, „Пост“, „Карусел“, „Постер“, „Визии“;
//  • задача — явно не е съдържание (разширение, сайт, лого, оферта, фактура, „Edit card“…);
//  • видео — всичко останало: в Video Production почти всяка карта е видео (проверено на
//    реалните заглавия 09–12.2026: операции на ReShape, ъпдейти на MoE, B/A, шортове…).
const POST_RE = /статич|(^|[^\p{L}])(пост|post|карусел|carousel|постер|poster|визи[яи])(?![\p{L}])/iu;
const TASK_RE = /chrome|extension|разширени|edit card|(^|[^\p{L}])(сайт|website|лого|logo|оферт|фактур|презентаци|договор|тест)(?![\p{L}])/iu;
function kindOf(row) {
  const t = String(row.title || '');
  if (POST_RE.test(t)) return 'post';
  if (TASK_RE.test(t) && !/(^|[^\p{L}])(видео|video)/iu.test(t)) return 'task';
  return 'video';
}

// Колко „видеа“ носи една отметка (вариант А, Венци 09.12.2026): видеото е 1 за всеки
// отдел; ако N души от ЕДИН отдел са го отбелязали, всеки получава 1/N. КП карта =
// толкова видеа, колкото са разписани в нея (и те се делят, ако са двама криейтъри).
function creditOf(row, others) {
  return (row.videos || 1) / (1 + others.length);
}
const round1 = (x) => Math.round(x * 10) / 10;

// GET /api/task-completions/report?from=YYYY-MM-DD&to=YYYY-MM-DD — класация по
// човек (+ позиция и отдел) за периода и списъкът с отметките.
// Админ и мини админ виждат всички. Наблюдател на отдел (⚙ Настройки → Наблюдатели,
// Венци 09.12.2026) вижда своите + хората от наблюдаваните отдели. Всеки друг — САМО
// своите (Венци, 13.10.2026).
router.get('/report', requireAuth, async (req, res) => {
  try {
    await ensureSchema();
    const from = String(req.query.from || '').slice(0, 10);
    const to = String(req.query.to || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return res.status(400).json({ error: 'from/to параметри са задължителни (YYYY-MM-DD)' });
    }
    const meId = req.user.userId;
    const [cfg, positions] = await Promise.all([loadConfig(), userPositions()]);
    // Таб „Анализ“ (Венци, 31.12.2026): пълен админ + поименно пуснатите от ⚙ Настройки → Хора.
    // С ?scope=analysis те виждат всички хора, независимо от ролята си.
    const canAnalyze = req.user.role === 'admin' || cfg.analysisAccess.includes(meId);
    const analysis = req.query.scope === 'analysis';
    if (analysis && !canAnalyze) return res.status(403).json({ error: 'Нямаш достъп до „Анализ“.' });
    const seeAll = analysis || req.user.role === 'admin' || req.user.role === 'mini_admin';
    const watched = seeAll ? [] : (cfg.watchers[meId] || []).filter((d) => allDepts(cfg).includes(d));
    // $3 = NULL → всички (после се филтрира по отдел); иначе само редовете на логнатия човек.
    const onlyUser = seeAll || watched.length ? null : meId;
    const rows = await query(
      `SELECT t.user_id, u.name, t.bc_card_id, t.title, t.url, t.occurred_at, t.videos, ${TITLE_SQL} AS tkey
         FROM task_completions t
         JOIN users u ON u.id = t.user_id
        WHERE t.occurred_at >= $1::date AND t.occurred_at < $2::date + interval '1 day'
          AND ($3::int IS NULL OR t.user_id = $3::int)
        ORDER BY t.occurred_at DESC`,
      [from, to, onlyUser]
    );
    const hidden = new Set(cfg.hidden);

    const person = (userId, fallbackName) => {
      const p = positions.get(userId) || {};
      return {
        name: p.name || fallbackName || '',
        position: p.position_name || '(без позиция)',
        department: deptOfPosition(cfg, p.position_id, p.position_name),
      };
    };
    const canSee = (userId) => !hidden.has(userId)
      && (seeAll || userId === meId || watched.includes(person(userId).department));
    const items = rows.filter((r) => canSee(r.user_id));
    const clientOf = await clientMatcher();
    const othersOf = await sameDeptOthers(items, hidden, person);

    // Една и съща задача, цъкната от няколко души (или от няколко отдела) = ЕДНА
    // готова задача (Венци, 23.11.2026). Групиране по номер на картата ИЛИ по
    // заглавие (както „кой още") — карта, преместена в друг отдел, е с нов номер.
    const parent = items.map((_, i) => i);
    const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    const firstBy = new Map();
    items.forEach((r, i) => {
      ['c' + r.bc_card_id, r.tkey && r.tkey.length >= 3 ? 't' + r.tkey : null].forEach((k) => {
        if (!k) return;
        if (firstBy.has(k)) parent[root(i)] = root(firstBy.get(k)); else firstBy.set(k, i);
      });
    });

    const byUser = new Map();
    const outItems = items.map((r, i) => {
      const me = person(r.user_id, r.name);
      const others = othersOf[i];
      const credit = creditOf(r, others);
      const b = byUser.get(r.user_id) || Object.assign({ user_id: r.user_id, count: 0, credit: 0, team_count: 0 }, me);
      b.count += r.videos || 1; // отметки (КП карта = толкова, колкото видеа има разписани)
      b.credit += credit;
      if (others.length) b.team_count += 1;
      byUser.set(r.user_id, b);
      return Object.assign({ user_id: r.user_id, task: root(i), videos: r.videos || null, credit: round1(credit),
        client: clientOf(r.title), kind: kindOf(r), title: r.title, url: r.url, occurred_at: r.occurred_at, others }, me);
    });
    byUser.forEach((b) => { b.credit = round1(b.credit); });

    // Месечна цел (Венци, 02.12.2026): колко видеа трябва да прави всеки на месец и
    // колко % е изпълнил. Броят се видеата му (с разделянето 1/N) от 1-во число на
    // месеца на „до“ до „до“ включително — независимо от избрания период.
    const monthFrom = to.slice(0, 7) + '-01';
    const targetIds = Object.keys(cfg.targets).map(Number).filter((id) => cfg.targets[id] > 0 && canSee(id));
    const monthRows = targetIds.length ? await query(
      `SELECT t.user_id, u.name, t.bc_card_id, t.videos, ${TITLE_SQL} AS tkey
         FROM task_completions t JOIN users u ON u.id = t.user_id
        WHERE t.user_id = ANY($1::int[]) AND t.occurred_at >= $2::date AND t.occurred_at < $3::date + interval '1 day'`,
      [targetIds, monthFrom, to]
    ) : [];
    const monthOthers = await sameDeptOthers(monthRows, hidden, person);
    const doneOf = new Map();
    monthRows.forEach((r, i) => doneOf.set(r.user_id, (doneOf.get(r.user_id) || 0) + creditOf(r, monthOthers[i])));
    // Отсъствия (отпуска, болничен…; Венци, 03.12.2026): целта се смята спрямо
    // работните дни, в които човекът реално е бил на работа през месеца.
    const monthTo = monthEnd(monthFrom);
    const workDays = workDaysBetween(monthFrom, monthTo);
    const absences = targetIds.length ? await query(
      `SELECT user_id, to_char(date_from, 'YYYY-MM-DD') AS date_from, to_char(date_to, 'YYYY-MM-DD') AS date_to
         FROM task_absences WHERE user_id = ANY($1::int[]) AND date_from <= $3::date AND date_to >= $2::date`,
      [targetIds, monthFrom, monthTo]
    ) : [];
    const goals = targetIds.map((id) => {
      const absent = absentWorkDays(absences.filter((a) => a.user_id === id), monthFrom, monthTo);
      const base = Number(cfg.targets[id]);
      const target = workDays ? Math.round(base * Math.max(workDays - absent, 0) / workDays) : base;
      return {
        user_id: id, name: person(id).name, department: person(id).department,
        target, base_target: base, absent_days: absent, work_days: workDays, done: round1(doneOf.get(id) || 0),
      };
    }).sort((a, b) => (b.target ? b.done / b.target : 0) - (a.target ? a.done / a.target : 0));

    res.json({
      from, to, mine: !seeAll && !watched.length, watched, can_analyze: canAnalyze,
      month: { from: monthFrom, to, work_days: workDays, goals },
      departments: seeAll ? allDepts(cfg) : watched,
      byUser: [...byUser.values()].sort((a, b) => b.credit - a.credit || a.name.localeCompare(b.name, 'bg')),
      items: outItems,
    });
  } catch (err) {
    console.error('[task-completions report]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// ---------- ⚙ Настройки (само админ — Венци: „достъп само админите") ----------

// GET /api/task-completions/settings — позиции с отдела им + хората.
router.get('/settings', requireAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const [cfg, positions, posList, counts] = await Promise.all([
      loadConfig(),
      userPositions(),
      query('SELECT id, name FROM positions ORDER BY name'),
      query('SELECT user_id, COUNT(*)::int AS n FROM task_completions GROUP BY user_id'),
    ]);
    const countOf = new Map(counts.map((c) => [c.user_id, c.n]));
    const people = [...positions.values()]
      // активните + всеки с отметки (дори да е деактивиран, за да може да се скрие)
      .filter((p) => p.is_active !== false || countOf.has(p.user_id))
      .map((p) => ({
        user_id: p.user_id, name: p.name, active: p.is_active !== false,
        position_id: p.position_id || null, position_name: p.position_name || '',
        department: deptOfPosition(cfg, p.position_id, p.position_name),
        has_bc_person: !!p.bc_person_id,
        hidden: cfg.hidden.includes(p.user_id),
        target: Number(cfg.targets[p.user_id]) || 0,
        watches: (cfg.watchers[p.user_id] || []).filter((d) => allDepts(cfg).includes(d)),
        analysis: cfg.analysisAccess.includes(p.user_id),
        total: countOf.get(p.user_id) || 0,
      }))
      .sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name, 'bg'));

    // Капацитет по отдел (Венци, 09.12.2026): сборът от месечните цели на хората в
    // отдела срещу нужното — всеки активен клиент от КП-Автоматизация (без пауза) иска
    // videos_per_month видеа, и всяко видео минава през всеки отдел.
    const clients = await query(
      `SELECT name, videos_per_month FROM kp_clients
        WHERE active = TRUE AND COALESCE(paused, FALSE) = FALSE ORDER BY name`
    ).catch(() => []);
    const demand = clients.reduce((x, c) => x + (Number(c.videos_per_month) || 0), 0);
    // Нужното (видеа от КП) важи само за 4-те видео отдела; добавените (Static Design,
    // Ad Campaigns…) нямат още източник за „нужно“ — показва се само капацитетът им.
    const capacity = allDepts(cfg).map((d) => {
      const inDept = people.filter((p) => p.active && !p.hidden && p.department === d);
      const cap = inDept.reduce((x, p) => x + p.target, 0);
      const need = DEPARTMENTS.includes(d) ? demand : null;
      return { department: d, capacity: cap, demand: need, diff: need == null ? null : cap - need, custom: !DEPARTMENTS.includes(d),
        people: inDept.filter((p) => p.target).map((p) => ({ name: p.name, target: p.target })),
        without_target: inDept.filter((p) => !p.target).map((p) => p.name) };
    });

    res.json({
      departments: allDepts(cfg),
      base_departments: DEPARTMENTS,
      positions: posList.map((p) => ({ id: p.id, name: p.name, department: deptOfPosition(cfg, p.id, p.name) })),
      people,
      capacity: { demand, clients: clients.map((c) => ({ name: c.name, videos: Number(c.videos_per_month) || 0 })), departments: capacity },
    });
  } catch (err) {
    console.error('[task-completions settings]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// PUT /api/task-completions/settings/positions/:id { department } — към кой отдел е позицията.
router.put('/settings/positions/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const dept = String((req.body && req.body.department) || '');
    if (!id) return res.status(400).json({ error: 'Невалидна позиция.' });
    const cfg = await loadConfig();
    if (dept && !allDepts(cfg).includes(dept)) return res.status(400).json({ error: 'Невалиден отдел.' });
    if (!await queryOne('SELECT id FROM positions WHERE id = $1', [id])) {
      return res.status(404).json({ error: 'Позицията не съществува.' });
    }
    cfg.deptMap[String(id)] = dept; // '' = изрично „без отдел"
    await saveConfig(cfg);
    res.json({ ok: true });
  } catch (err) {
    console.error('[task-completions settings/positions]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// PUT /api/task-completions/settings/people/:userId { position_id?, hidden? }
// Позицията се пише на СЪЩОТО място като Настройки → Екип и роли (bc_people) —
// един източник, за да не се разминават двете места. Ако човекът няма запис в
// екипа от Basecamp, се пише в профила (users.position_id).
router.put('/settings/people/:userId', requireAuth, requireAdmin, async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.status(400).json({ error: 'Невалиден човек.' });
    const body = req.body || {};

    if (Object.prototype.hasOwnProperty.call(body, 'position_id')) {
      const posId = body.position_id ? parseInt(body.position_id, 10) : null;
      if (posId && !await queryOne('SELECT id FROM positions WHERE id = $1', [posId])) {
        return res.status(404).json({ error: 'Позицията не съществува.' });
      }
      const p = (await userPositions()).get(userId);
      if (!p) return res.status(404).json({ error: 'Няма такъв човек.' });
      if (p.bc_person_id) {
        await execute('UPDATE bc_people SET position_id = $1 WHERE person_id = $2', [posId, p.bc_person_id]);
      } else {
        await execute('UPDATE users SET position_id = $1, updated_at = NOW() WHERE id = $2', [posId, userId]);
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'target')) {
      const n = parseInt(body.target, 10);
      if (body.target !== null && body.target !== '' && (!Number.isFinite(n) || n < 0 || n > 10000)) {
        return res.status(400).json({ error: 'Целта трябва да е число от 0 до 10000.' });
      }
      const cfg = await loadConfig();
      if (n > 0) cfg.targets[userId] = n; else delete cfg.targets[userId]; // 0/празно = без цел
      await saveConfig(cfg);
    }

    if (Object.prototype.hasOwnProperty.call(body, 'watches')) {
      const cfg = await loadConfig();
      const list = (Array.isArray(body.watches) ? body.watches : []).filter((d) => allDepts(cfg).includes(d));
      if (list.length) cfg.watchers[userId] = [...new Set(list)]; else delete cfg.watchers[userId];
      await saveConfig(cfg);
    }

    if (Object.prototype.hasOwnProperty.call(body, 'analysis')) {
      const cfg = await loadConfig();
      const set = new Set(cfg.analysisAccess);
      if (body.analysis) set.add(userId); else set.delete(userId);
      cfg.analysisAccess = [...set];
      await saveConfig(cfg);
    }

    if (Object.prototype.hasOwnProperty.call(body, 'hidden')) {
      const cfg = await loadConfig();
      const set = new Set(cfg.hidden);
      if (body.hidden) set.add(userId); else set.delete(userId);
      cfg.hidden = [...set];
      await saveConfig(cfg);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[task-completions settings/people]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// ---------- Отдели (само админ) ----------
// POST /api/task-completions/settings/departments { name } — нов отдел (напр. Static Design).
router.post('/settings/departments', requireAuth, requireAdmin, async (req, res) => {
  try {
    const name = String((req.body && req.body.name) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'Въведи име на отдела.' });
    if (name === NO_DEPT) return res.status(400).json({ error: 'Невалидно име.' });
    const cfg = await loadConfig();
    if (allDepts(cfg).some((d) => d.toLowerCase() === name.toLowerCase())) {
      return res.status(409).json({ error: 'Такъв отдел вече има.' });
    }
    cfg.extraDepts.push(name);
    await saveConfig(cfg);
    res.json({ ok: true });
  } catch (err) {
    console.error('[task-completions departments add]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// DELETE /api/task-completions/settings/departments/:name — само добавен отдел; основните 4 не се трият.
// Позициите, закачени към него, стават „без отдел“ (deptOfPosition), наблюдателите го губят.
router.delete('/settings/departments/:name', requireAuth, requireAdmin, async (req, res) => {
  try {
    const name = String(req.params.name || '');
    if (DEPARTMENTS.includes(name)) return res.status(400).json({ error: 'Основните отдели не се трият.' });
    const cfg = await loadConfig();
    if (!cfg.extraDepts.includes(name)) return res.status(404).json({ error: 'Няма такъв отдел.' });
    cfg.extraDepts = cfg.extraDepts.filter((d) => d !== name);
    await saveConfig(cfg);
    res.json({ ok: true });
  } catch (err) {
    console.error('[task-completions departments delete]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// ---------- Отсъствия (само админ) ----------
const ABSENCE_KINDS = ['Отпуска', 'Болничен', 'Друго'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/task-completions/settings/absences — последните 6 месеца + бъдещите.
router.get('/settings/absences', requireAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const rows = await query(
      `SELECT a.id, a.user_id, u.name, to_char(a.date_from, 'YYYY-MM-DD') AS date_from,
              to_char(a.date_to, 'YYYY-MM-DD') AS date_to, a.kind, a.note
         FROM task_absences a JOIN users u ON u.id = a.user_id
        WHERE a.date_to >= CURRENT_DATE - interval '6 months'
        ORDER BY a.date_from DESC, u.name`
    );
    res.json({
      kinds: ABSENCE_KINDS,
      absences: rows.map((r) => Object.assign(r, { work_days: workDaysBetween(r.date_from, r.date_to) })),
    });
  } catch (err) {
    console.error('[task-completions absences]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// POST /api/task-completions/settings/absences { user_id, date_from, date_to, kind, note }
router.post('/settings/absences', requireAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const b = req.body || {};
    const userId = parseInt(b.user_id, 10);
    const from = String(b.date_from || '').slice(0, 10);
    const to = String(b.date_to || from).slice(0, 10);
    const kind = ABSENCE_KINDS.includes(b.kind) ? b.kind : 'Друго';
    if (!userId || !await queryOne('SELECT id FROM users WHERE id = $1', [userId])) {
      return res.status(400).json({ error: 'Избери човек.' });
    }
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) return res.status(400).json({ error: 'Въведи дати.' });
    if (to < from) return res.status(400).json({ error: '„До“ е преди „От“.' });
    if (workDaysBetween(from, to) > 400) return res.status(400).json({ error: 'Твърде дълъг период.' });
    await execute(
      `INSERT INTO task_absences (user_id, date_from, date_to, kind, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, from, to, kind, String(b.note || '').slice(0, 300), req.user.userId || null]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[task-completions absences add]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

// DELETE /api/task-completions/settings/absences/:id — грешно въведено отсъствие.
router.delete('/settings/absences/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    await ensureSchema();
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ error: 'Невалиден запис.' });
    await execute('DELETE FROM task_absences WHERE id = $1', [id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[task-completions absences delete]', err.message);
    res.status(500).json({ error: 'Вътрешна грешка' });
  }
});

module.exports = router;
module.exports.countPlanVideos = countPlanVideos;
module.exports.isStaticTitle = isStaticTitle;
module.exports.clientMatcher = clientMatcher;
module.exports.kindOf = kindOf;
module.exports.absentWorkDays = absentWorkDays;
module.exports.workDaysBetween = workDaysBetween;
