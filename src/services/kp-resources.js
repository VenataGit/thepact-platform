// „Необходими ресурси по КП" (Венци, 03.12.2026).
//
// При „Създай задачи по КП" се избира кой контент криейтър е писал плана (или двама —
// тогава за всяко видео се избира чие е). От всяко видео се вади редът
// „/Необходими ресурси - …/" и за ЦЕЛИЯ план се пуска ЕДНА to-do задача в
// Video Production → „Необходими ресурси по КП":
//   • отговорник = контент криейтърът (тагнат в описанието);
//   • за всяко видео — името на задачата и какво трябва да е подготвено;
//   • указание да тагне видеографите, щом е готов;
//   • срок 2 работни дни от пускането.
// Пише ThePactAlerts (роботът) — ново известие към екипа.
const bc = require('./basecamp');
const bch = require('./bc-html');
const { addWorkingDays } = require('./workdays');
const { query } = require('../db/pool');

// To-do инструментът „Необходими ресурси по КП" в Video Production.
const RESOURCES_TODOSET_ID = 10571558034;
const DEFAULT_LIST_NAME = 'Необходими ресурси по КП';
const DUE_WORKING_DAYS = 2;

// Редът в секцията: „/Необходими ресурси - Балон/". Празно, „ХХХ" (шаблонът) или
// „няма" = няма какво да се подготвя.
const RES_RE = /^\s*\/?\s*Необходими\s+ресурси\s*[-–—:]\s*(.*?)\s*\/?\s*$/i;
function parseResources(sectionText) {
  for (const raw of String(sectionText || '').split('\n')) {
    const m = raw.match(RES_RE);
    if (!m) continue;
    const v = m[1].trim().replace(/\/$/, '').trim();
    if (!v || /^[ХXхx.\s]+$/.test(v) || /^(няма|не|-|–|—|n\/a)$/i.test(v)) return '';
    return v;
  }
  return '';
}

// Редът, който отива най-долу в описанието на всяка пусната задача (само името, без таг).
function creatorLine(name) {
  return 'Контент криейтър - ' + String(name || '').trim();
}

// Хората за падащото меню: активният екип без ботовете, контент криейтърите първи.
async function listPeople() {
  return query(
    `SELECT p.person_id, p.name, COALESCE(pos.kp_responsible, FALSE) AS kp_responsible
       FROM bc_people p LEFT JOIN positions pos ON pos.id = p.position_id
      WHERE p.active = TRUE AND COALESCE(p.title, '') NOT IN ('Automation', 'Bot')
      ORDER BY COALESCE(pos.kp_responsible, FALSE) DESC, p.name`
  );
}

async function peopleByIds(ids) {
  const list = [...new Set((ids || []).map(String).filter((x) => /^\d+$/.test(x)))];
  if (!list.length) return new Map();
  const rows = await query(
    'SELECT person_id, name, attachable_sgid FROM bc_people WHERE active = TRUE AND person_id = ANY($1::bigint[])', [list]
  );
  return new Map(rows.map((r) => [String(r.person_id), r]));
}

// Видеографите = позиция „Видеограф" (Екип и роли) или длъжност Videographer / Head of Production.
async function videographers() {
  const rows = await query(
    `SELECT p.name FROM bc_people p LEFT JOIN positions pos ON pos.id = p.position_id
      WHERE p.active = TRUE AND (pos.name ILIKE '%видеограф%' OR p.title ~* '(videograph|видеограф|head of production)')
      ORDER BY p.name`
  );
  return rows.map((r) => r.name);
}

const mention = (p) => (p && p.attachable_sgid
  ? '<bc-attachment sgid="' + bch.escAttr(p.attachable_sgid) + '" content-type="application/vnd.basecamp.mention"></bc-attachment>'
  : bch.esc((p && p.name) || ''));

// items: [{ cardTitle, resources, creator: { person_id, name, attachable_sgid } }]
// (само видеата, за които има какво да се подготви). Връща { title, description, assigneeIds }.
function buildTodo({ planTitle, items, videographerNames }) {
  const byCreator = new Map();
  for (const it of items) {
    const k = String(it.creator.person_id);
    if (!byCreator.has(k)) byCreator.set(k, { creator: it.creator, items: [] });
    byCreator.get(k).items.push(it);
  }
  const parts = [];
  parts.push('<div>Контент план: <strong>' + bch.esc(planTitle) + '</strong><br>' +
    'Задачите по плана са пуснати. За видеата по-долу трябва да се подготвят необходимите ресурси преди снимките.</div>');
  for (const g of byCreator.values()) {
    parts.push('<div><br>' + mention(g.creator) + ' — видеата, които си писал(а):</div>');
    parts.push('<ul>' + g.items.map((it) =>
      '<li><strong>' + bch.esc(it.cardTitle) + '</strong><br>Необходими ресурси: ' + bch.esc(it.resources) + '</li>'
    ).join('') + '</ul>');
  }
  const vg = (videographerNames || []).length ? ' (' + videographerNames.map(bch.esc).join(', ') + ')' : '';
  parts.push('<div><br>Когато подготвиш всичко нужно, напиши коментар тук и тагни видеографите' + vg +
    ', че ресурсите са готови. Срок: ' + DUE_WORKING_DAYS + ' работни дни.</div>');
  return {
    title: 'Необходими ресурси — ' + planTitle,
    description: parts.join(''),
    assigneeIds: [...byCreator.keys()].map(Number),
  };
}

function todayIso() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Пуска to-do задачата. Не хвърля — връща { ok, url?, count, skipped?, error? }.
async function postResourcesTodo({ auth, projectId, planTitle, items }) {
  const count = items.length;
  if (!count) return { ok: true, count: 0, none: true };
  try {
    const { token, account } = auth;
    let lists = await bc.getTodoLists(token, account, projectId, RESOURCES_TODOSET_ID);
    let list = lists.find((l) => /ресурс/i.test(l.name || l.title || '')) || lists[0];
    if (!list) list = await bc.createTodoList(token, account, projectId, RESOURCES_TODOSET_ID, { name: DEFAULT_LIST_NAME });
    const todo = buildTodo({ planTitle, items, videographerNames: await videographers() });
    // Повторно пускане на същия план не прави втора задача.
    const open = await bc.getTodos(token, account, projectId, list.id);
    const dup = open.find((t) => (t.content || t.title || '').trim() === todo.title.trim());
    if (dup) return { ok: true, count, skipped: true, url: bc.normalizeAppUrl(dup.app_url) };
    const created = await bc.createTodo(token, account, projectId, list.id, {
      content: todo.title, description: todo.description, assignee_ids: todo.assigneeIds,
      due_on: addWorkingDays(todayIso(), DUE_WORKING_DAYS), notify: true,
    });
    return { ok: true, count, url: bc.normalizeAppUrl(created.app_url), due_on: created.due_on };
  } catch (e) {
    console.error('[kp-resources]', e.message);
    return { ok: false, count, error: e.message };
  }
}

module.exports = {
  RESOURCES_TODOSET_ID, parseResources, creatorLine, listPeople, peopleByIds,
  videographers, buildTodo, postResourcesTodo,
};
