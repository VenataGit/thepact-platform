// КП → mini-tasks bridge. Reads a Pre-Production content-plan card, parses its
// "Видео N - Заглавие" sections, and creates one card per video in the chosen
// board's "Разпределение" column. Acts AS the logged-in user (their Basecamp token).
//
// Preview-before-create safety: /preview only parses (no writes); /create writes.
// Carries: title + text copy + publish date (→ card due date + computed step dates) +
// media (images/videos) re-uploaded into the new card. Links inside text are kept as text.
const express = require('express');
const router = express.Router();
const { requireAuth, requireAdmin } = require('../middleware/auth');
const config = require('../config');
const bc = require('../services/basecamp');
const { getUserAuth } = require('../services/basecamp-token');
const { subtractWorkingDays } = require('../services/workdays');
const kpPlan = require('../services/kp-plan');
const { parsePlan, parsePublishDate, planHtml } = kpPlan;
const fp = require('../services/folder-paths');
const fq = require('../services/folder-queue');
const bch = require('../services/bc-html');
const kpArchive = require('../services/kp-archive');
const kpRes = require('../services/kp-resources');
const { getServiceAuth } = require('../services/basecamp-token');

const MAX_VIDEOS = 30; // hard safety cap so a malformed plan can't flood the board
const MAX_ATTACH_BYTES = 200 * 1024 * 1024; // skip media larger than this

// Стъпките и отмесванията идват от services/steps.js — същият списък, който ползват
// инструментът за задачи и авто-синхронът, за да не се разминават датите. От 16.08.2026
// всяка разбита задача получава и стъпката за сценарий (16 работни дни), която досега
// я имаше само инструментът „Създаване на задачи".
const prodSteps = require('../services/steps');
const { query, queryOne, execute } = require('../db/pool');

// ---- Чернова на прегледа (Венци, 24.11.2026) ----
// Сменените дати / „Пропусни" / подредбата се пазят в платформата (не в браузъра),
// докато задачите не са пуснати — всеки, който отвори същия план, ги вижда.
// Таблицата идва и с миграция 074; тук е идемпотентно, ако runner-ът е спрял.
let draftsReady = null;
function ensureDraftsTable() {
  if (!draftsReady) {
    draftsReady = execute(`
      CREATE TABLE IF NOT EXISTS kp_split_drafts (
        card_id         TEXT PRIMARY KEY,
        data            JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_by      INTEGER,
        updated_by_name TEXT NOT NULL DEFAULT '',
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`).catch((err) => { draftsReady = null; throw err; });
  }
  return draftsReady;
}
// Само позволените полета: { dates: {N: 'YYYY-MM-DD'|''}, skip: [N], sort: 'num'|'date' }.
function cleanDraft(d) {
  const out = { dates: {}, skip: [], sort: (d && d.sort) === 'date' ? 'date' : 'num' };
  const dates = (d && d.dates) || {};
  Object.keys(dates).slice(0, 500).forEach((k) => {
    const n = parseInt(k, 10), v = String(dates[k] || '');
    if (n > 0 && (v === '' || ISO_RE.test(v))) out.dates[n] = v;
  });
  (Array.isArray(d && d.skip) ? d.skip : []).slice(0, 500).forEach((x) => {
    const n = parseInt(x, 10); if (n > 0 && out.skip.indexOf(n) === -1) out.skip.push(n);
  });
  return out;
}
const VIDEO_STEPS = prodSteps.STEPS;

const escAttr = (s) => (s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// --- parsing (attachment-aware) ---
// Самото парсване живее в services/kp-plan.js (споделено с kp-results.js).

// Attachment indices a section references (placeholders are whole lines).
function attachmentIdxs(sectionText) {
  const out = [];
  sectionText.split('\n').forEach((line) => {
    const m = line.trim().match(/^A(\d+)$/);
    if (m) out.push(parseInt(m[1], 10));
  });
  return out;
}

// Редовете на една секция → елементи за описанието: обикновените редове стават inline
// части (services/bc-html.js — escape + оцветените заглавия), а placeholder-ите за медия
// стават самостоятелни <bc-attachment> елементи (attachMap: idx -> tag HTML, '' когато
// медията не е могла да се пренесе — тогава редът просто отпада). Таблиците/списъците
// (placeholder "B<idx>", виж kp-plan.js) се връщат като суровия си HTML, 1:1 от плана.
function sectionItems(sectionText, attachMap, blocks) {
  if (!sectionText) return [];
  const out = [];
  for (const raw of sectionText.split('\n')) {
    const t = raw.trim();
    const bm = t.match(/^B(\d+)$/);
    if (bm && blocks && blocks[bm[1]]) { out.push({ attachment: blocks[bm[1]] }); continue; }
    const pm = t.match(/^A(\d+)$/);
    if (pm) {
      const tag = attachMap[pm[1]];
      if (tag) out.push({ attachment: tag });
      continue;
    }
    out.push(bch.line(t));
  }
  return out;
}

// Елементите → готовия HTML: последователните редове влизат в ЕДИН Trix блок (иначе
// празните редове изчезват при първата редакция), а всяко прикачено файлче остава
// самостоятелен елемент между блоковете — точно както Trix ги пази.
function itemsToHtml(items) {
  const out = [];
  let run = [];
  const flush = () => { const b = bch.block(run); if (b) out.push(b); run = []; };
  for (const it of items) {
    if (it && it.attachment) { flush(); out.push(it.attachment); }
    else run.push(it);
  }
  flush();
  return out.join('');
}

function snippetOf(sectionText) {
  return sectionText.split('\n').filter((l) => !/^[AB]\d+$/.test(l.trim())).slice(1).join(' ').trim().slice(0, 180);
}

// Целият текст, който ще влезе в описанието на новата карта — точно както го
// сглобява /create, само че в четим вид: placeholder-ите за медия стават
// „📎 име-на-файла", а блокът с локациите се показва на мястото си.
// Ползва се от бутона „Преглед" в модала (Венци, 21.08.2026).
function previewBody(sectionText, attachments, title, blocks) {
  const named = (text) => String(text || '').split('\n').map((l) => {
    const bm = l.trim().match(/^B(\d+)$/);
    if (bm && blocks && blocks[bm[1]]) return kpPlan.rawBlockText(blocks[bm[1]]);
    const m = l.trim().match(/^A(\d+)$/);
    if (!m) return l;
    const a = attachments[parseInt(m[1], 10)];
    return '📎 ' + ((a && a.filename) || 'файл');
  });
  const split = fp.splitForLocation(sectionText);
  const paths = fp.pathsForTitle(title);
  const loc = paths ? [
    'Локация на файлове:',
    'Windows: ' + paths.files.win,
    'Mac: ' + paths.files.mac,
    'Локация на експортираното видео:',
    'Windows: ' + paths.exported.win,
    'Mac: ' + paths.exported.mac,
  ] : [];
  const groups = [named(split.before), loc, split.after ? named(split.after) : []];
  return groups.filter((g) => g.some((l) => String(l).trim() !== '')).map((g) => g.join('\n')).join('\n\n');
}

// Стъпките, които картата ще получи, с изчислените дати (работни дни + БГ празници).
function stepsFor(publishDate) {
  return [
    ...VIDEO_STEPS.map((s) => ({
      title: s.title,
      due_on: publishDate ? subtractWorkingDays(publishDate, s.offset) : null,
    })),
    // Прегледът показва и „Приоритет", за да отговаря на това, което наистина се създава.
    // Тя е без дата и си остава без дата. (Венци, 25.08.2026)
    { title: prodSteps.PRIORITY_STEP.title, due_on: null },
  ];
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

// { "3": "2026-09-08" } → чист обект само с валидните двойки.
function cleanDateOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const n = parseInt(k, 10);
    if (!Number.isFinite(n)) continue;
    if (typeof v !== 'string' || !ISO_RE.test(v)) continue;
    out[n] = v;
  }
  return out;
}

// Кои от подготвените дати в главата на плана остават без видео.
function unusedPlanDates(planDates, videoDates) {
  const used = new Set(videoDates.filter(Boolean));
  return (planDates || []).filter((d) => !used.has(d));
}

function todayIso() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Колоната Not now на Pre-Production — там отива планът, след като е разбит.
// Не в Done: Basecamp трие картите в Done след ~месец, а планът трябва да остане
// за справка; от Not now го местят ръчно, когато решат (Венци, 12.10.2026).
// Разпознаването живее в services/basecamp.js (pickNotNowColumn). Тук освен колоната
// връщаме и списъка с всички колони, за да го каже съобщението за грешка, вместо да
// остане глухо „не намерих Not now".
async function notNowColumnOfPre(token, tools) {
  const preTool = findTool(tools, /pre[\s-]*produc|предпрод/i);
  if (!preTool) return { column: null, columns: [], board: null };
  const table = (await bc.authedGet(preTool.url, token)).json;
  const lists = table.lists || [];
  const col = bc.pickNotNowColumn(lists);
  return {
    column: col ? { id: col.id, title: col.title } : null,
    columns: lists.map((l) => l.title || '?'),
    board: preTool.title || table.title || 'Pre-Production',
  };
}

// Card-title prefix from the plan card's title (strip "контент план" tails).
function planPrefix(title) {
  let t = (title || '').trim();
  t = t.replace(/[-–—\s]*(контент(?:\s|-)?план|content\s*plan|план)\s*$/i, '').trim();
  t = t.replace(/[-–—\s]+$/, '').trim();
  t = t.replace(/^Видео\s+\d+\s*[-–—]\s*/i, '').trim(); // don't double a "Видео N" prefix
  return t || (title || '').trim();
}

const findTool = (tools, re) => tools.find((t) => re.test(t.title || ''));
async function dock(token, account) {
  const projectId = config.BASECAMP_TEAM_PROJECT_ID;
  const project = await bc.getProject(token, account, projectId);
  const tools = (project.dock || []).filter((t) => t.enabled && /kanban|card/i.test(t.name));
  return { projectId, tools };
}

// The only allowed destinations: Production + Post-Production card tables.
async function resolveDestinations(token, tools) {
  const prodTool = tools.find((t) => /produc/i.test(t.title || '') && !/pre|post|пост|пред/i.test(t.title || ''));
  const postTool = findTool(tools, /post[\s-]*produc|пост/i);
  const out = [];
  for (const t of [prodTool, postTool]) {
    if (!t) continue;
    const table = (await bc.authedGet(t.url, token)).json;
    out.push({ id: table.id, title: t.title || table.title });
  }
  return out;
}

// Plans come from the `description` field (it carries the attachments' download `href`).

// GET /api/kp-split/init — content-plan cards to pick + the destination boards.
router.get('/init', requireAuth, async (req, res) => {
  try {
    const { token, account } = await getUserAuth(req.user.userId);
    const { projectId, tools } = await dock(token, account);

    const preTool = findTool(tools, /pre[\s-]*produc|предпрод/i);
    const destinations = await resolveDestinations(token, tools);

    // Plans = only the cards in Pre-Production's "В продукция" column (ready to split).
    const plans = [];
    if (preTool) {
      const table = (await bc.authedGet(preTool.url, token)).json;
      const list = (table.lists || []).find((l) => /в\s*продукция/i.test(l.title || ''));
      if (list && list.cards_count) {
        const cards = await bc.getColumnCards(token, account, projectId, list.id);
        cards.forEach((c) => plans.push({ id: c.id, title: c.title, column: list.title }));
      }
    }
    // Кои планове имат незавършена чернова — за маркировка и автоматичен избор.
    try {
      await ensureDraftsTable();
      const ids = plans.map((p) => String(p.id));
      if (ids.length) {
        const rows = await query('SELECT card_id, updated_by_name, updated_at FROM kp_split_drafts WHERE card_id = ANY($1::text[])', [ids]);
        const m = new Map(rows.map((r) => [r.card_id, r]));
        plans.forEach((p) => { const r = m.get(String(p.id)); if (r) p.draft = { by: r.updated_by_name, at: r.updated_at }; });
      }
    } catch (e) { console.error('[kp-split drafts init]', e.message); }
    // Падащото меню „Контент криейтър" (Венци, 03.12.2026) — криейтърите първи.
    let people = [];
    try { people = await kpRes.listPeople(); } catch (e) { console.error('[kp-split people]', e.message); }
    res.json({ destinations, plans, people });
  } catch (err) {
    console.error('[kp-split init]', err.message);
    res.status(err.code === 'NO_USER_TOKEN' ? 401 : 502).json({ error: err.message });
  }
});

// POST /api/kp-split/preview { cardId, destBoardId? } — parse only, no writes.
router.post('/preview', requireAuth, async (req, res) => {
  try {
    const { cardId, destBoardId } = req.body || {};
    if (!cardId) return res.status(400).json({ error: 'cardId required' });
    const { token, account } = await getUserAuth(req.user.userId);
    const projectId = config.BASECAMP_TEAM_PROJECT_ID;
    const card = await bc.getCard(token, account, projectId, cardId);
    const prefix = planPrefix(card.title);
    let { sections, attachments, blocks, header } = parsePlan(planHtml(card));
    const truncated = sections.length > MAX_VIDEOS;
    if (truncated) sections = sections.slice(0, MAX_VIDEOS);

    // Сигнал "вече има задача с това заглавие" (Венци, 28.08.2026) — същата проверка
    // по точно заглавие, която /create прави за идемпотентност, само че тук се вика
    // рано, за да може човекът да види и да цъкне "Пропусни" ПРЕДИ да създава нищо.
    // Без избрана дестинация (destBoardId) прескачаме — прегледът пак работи, само
    // без сигнала.
    const existingByTitle = new Map();
    if (destBoardId) {
      try {
        const destTable = await bc.getCardTable(token, account, projectId, destBoardId);
        const target = (destTable.lists || []).find((l) => /разпределение/i.test(l.title || ''))
          || (destTable.lists || []).find((l) => /Triage/i.test(l.type || ''));
        if (target) {
          const existing = await bc.getColumnCards(token, account, projectId, target.id);
          existing.forEach((c) => existingByTitle.set((c.title || '').trim(), c));
        }
      } catch (e) { console.warn('[kp-split preview] existing-cards check failed:', e.message); }
    }

    const videos = sections.map((s) => {
      const cardTitle = prefix + ' - Видео ' + s.videoNumber + ' - ' + s.title;
      const publishDate = parsePublishDate(s.sectionText);
      const existing = existingByTitle.get(cardTitle.trim());
      return {
        videoNumber: s.videoNumber,
        cardTitle,
        publishDate,
        mediaCount: attachmentIdxs(s.sectionText).length,
        snippet: snippetOf(s.sectionText),
        body: previewBody(s.sectionText, attachments, cardTitle, blocks),
        steps: stepsFor(publishDate),
        existingCardUrl: existing ? bc.normalizeAppUrl(existing.app_url) : null,
      };
    });
    const planDates = kpPlan.parsePlanDates(header);
    res.json({
      planTitle: card.title, count: videos.length, truncated, videos, planDates,
      unusedDates: unusedPlanDates(planDates, videos.map((v) => v.publishDate)),
    });
  } catch (err) {
    console.error('[kp-split preview]', err.message);
    res.status(502).json({ error: err.message });
  }
});

// POST /api/kp-split/create { cardId, destBoardId, dates? } — create the cards + steps + media.
// `dates` = { videoNumber: 'YYYY-MM-DD' } — датите, редактирани в прегледа. Всяка
// променена дата се записва И в самия контент план (Венци, 21.08.2026), за да не
// се разминават планът и разбитите задачи.
router.post('/create', requireAuth, async (req, res) => {
  try {
    const { cardId, destBoardId } = req.body || {};
    const overrides = cleanDateOverrides((req.body || {}).dates);
    if (!cardId || !destBoardId) return res.status(400).json({ error: 'cardId and destBoardId required' });
    const { token, account } = await getUserAuth(req.user.userId);
    const { projectId, tools } = await dock(token, account);

    // Only allow the destinations /init offered (Production / Post-Production).
    const allowed = await resolveDestinations(token, tools);
    if (!allowed.some((d) => String(d.id) === String(destBoardId))) {
      return res.status(400).json({ error: 'Невалидна дестинация — избери Production или Post-Production.' });
    }

    const card = await bc.getCard(token, account, projectId, cardId);
    const prefix = planPrefix(card.title);
    let { sections, attachments, blocks, header } = parsePlan(planHtml(card));
    if (!sections.length) return res.status(400).json({ error: 'Няма разпознати „Видео N - …" секции в плана.' });
    const truncated = sections.length > MAX_VIDEOS;
    if (truncated) sections = sections.slice(0, MAX_VIDEOS);

    // Видеата, които потребителят изрично е маркирал "Пропусни" в прегледа
    // (Венци, 28.08.2026) — изключват се напълно: не се създават, не пипат датите
    // в плана, не влизат в никое от резюметата по-долу.
    const skippedByUser = new Set(
      (Array.isArray((req.body || {}).skip) ? req.body.skip : [])
        .map((n) => parseInt(n, 10)).filter(Number.isFinite)
    );
    if (skippedByUser.size) sections = sections.filter((s) => !skippedByUser.has(s.videoNumber));

    // Кой контент криейтър е писал всяко видео (Венци, 03.12.2026): { N: personId }.
    // Името отива най-долу в описанието на задачата („Контент криейтър - Х", без таг),
    // а той става отговорник на to-do-то за необходимите ресурси.
    const creatorIdOf = {};
    const rawCreators = ((req.body || {}).creators) || {};
    for (const [k, v] of Object.entries(rawCreators)) {
      const n = parseInt(k, 10);
      if (Number.isFinite(n) && /^\d+$/.test(String(v || ''))) creatorIdOf[n] = String(v);
    }
    const creatorPeople = await kpRes.peopleByIds(Object.values(creatorIdOf));
    const creatorOf = (n) => creatorPeople.get(creatorIdOf[n]) || null;
    const noCreator = sections.filter((s) => !creatorOf(s.videoNumber)).map((s) => s.videoNumber);
    if (sections.length && noCreator.length) {
      return res.status(400).json({ error: 'Избери контент криейтър за всички видеа (липсва за видео ' + noCreator.join(', ') + ').' });
    }

    // Find the "Разпределение" (Triage) column in the destination board.
    // ВАЖНО: намираме я ПРЕДИ да пипнем датите в плана — иначе при липсваща колона
    // планът щеше да остане пренаписан, без да е създадена нито една задача.
    const destTable = await bc.getCardTable(token, account, projectId, destBoardId);
    const target = (destTable.lists || []).find((l) => /разпределение/i.test(l.title || ''))
      || (destTable.lists || []).find((l) => /Triage/i.test(l.type || ''));
    if (!target) return res.status(400).json({ error: 'Не намерих колона „Разпределение" в избраната дъска.' });

    // --- сменените дати: първо в плана, после в новите карти ---
    // Датата на всяко видео СЛЕД редакциите (тя отива и в Due On, и в стъпките).
    const dateOf = {};
    const changed = [];
    for (const s of sections) {
      const was = parsePublishDate(s.sectionText);
      const now = overrides[s.videoNumber] || was;
      dateOf[s.videoNumber] = now || null;
      if (now && now !== was) changed.push({ videoNumber: s.videoNumber, from: was, to: now });
    }

    // Описанието на плана такова, каквото е СЕГА — след редакциите на датите. От него
    // се прави и архивът, за да не се архивира стара версия.
    let planNowHtml = planHtml(card);

    const planUpdate = { changed: changed.length, ok: false, failed: [] };
    if (changed.length) {
      let html = planNowHtml;
      for (const ch of changed) {
        const r = kpPlan.setPublishDateInHtml(html, ch.videoNumber, ch.to);
        if (r.ok) html = r.html;
        else planUpdate.failed.push({ videoNumber: ch.videoNumber, reason: r.reason });
        // Описанието на новата карта също трябва да носи новата дата.
        const sec = sections.find((s) => s.videoNumber === ch.videoNumber);
        if (sec) sec.sectionText = kpPlan.setPublishDateInText(sec.sectionText, ch.to);
      }
      if (planUpdate.failed.length < changed.length) {
        try {
          await bc.updateCard(token, account, projectId, card, { content: html });
          planUpdate.ok = true;
          planNowHtml = html;
        } catch (e) {
          console.error('[kp-split] plan card update failed:', e.message);
          planUpdate.error = e.message;
        }
      }
    }

    // Idempotency: skip any card whose title already exists in the target column.
    const existing = await bc.getColumnCards(token, account, projectId, target.id);
    const seen = new Set(existing.map((c) => (c.title || '').trim()));

    const mediaErrors = [];
    async function attachTagFor(idx) {
      const a = attachments[idx];
      if (!a || !a.sgid) { mediaErrors.push({ filename: a ? a.filename : ('#' + idx), error: 'no sgid' }); return ''; }
      // Reuse the plan's original attachment sgid directly — Basecamp's storage URLs
      // need a browser session, so server-side download isn't possible. If Basecamp
      // rejects reuse, the card is still created (media just absent).
      return '<bc-attachment sgid="' + a.sgid + '"' + (a.caption ? ' caption="' + escAttr(a.caption) + '"' : '') + '></bc-attachment>';
    }

    const created = [], errors = [], skipped = [];
    for (const s of sections) {
      const title = (prefix + ' - Видео ' + s.videoNumber + ' - ' + s.title).trim();
      if (seen.has(title)) { skipped.push(title); continue; }
      seen.add(title);
      const publishDate = dateOf[s.videoNumber];
      const idxs = attachmentIdxs(s.sectionText);
      try {
        const attachMap = {};
        for (const idx of idxs) attachMap[idx] = await attachTagFor(idx);
        // Локациите идват от заглавието на картата и стоят ГОРЕ — след водещите /…/
        // редове, преди „Описание:" (services/folder-paths.js).
        const split = fp.splitForLocation(s.sectionText);
        const content = itemsToHtml(bch.join([
          sectionItems(split.before, attachMap, blocks),
          fp.locationLines(title),
          sectionItems(split.after, attachMap, blocks),
          [bch.line(kpRes.creatorLine(creatorOf(s.videoNumber).name))],
        ]));
        const newCard = await bc.createCard(token, account, projectId, target.id, { title, content, due_on: publishDate || undefined });
        // Папките ги прави агентът в офиса — тук само записваме заявката (никога не хвърля).
        await fq.enqueue({ cardId: newCard.id, title });
        for (const step of VIDEO_STEPS) {
          const stepDate = publishDate ? subtractWorkingDays(publishDate, step.offset) : undefined;
          try { await bc.createStep(token, account, projectId, newCard.id, { title: step.title, due_on: stepDate }); }
          catch (e) { console.warn('[kp-split] step failed', step.title, e.message); }
        }
        // Последна отметка „Приоритет" — БЕЗ дата, нарочно (виж services/steps.js). Стои
        // нечекната; чекне ли я някой, картата става бяла и отива най-отгоре, независимо
        // от колоната и датата. (Венци, 25.08.2026)
        try { await bc.createStep(token, account, projectId, newCard.id, { title: prodSteps.PRIORITY_STEP.title }); }
        catch (e) { console.warn('[kp-split] priority step failed', e.message); }
        created.push({ id: newCard.id, title: newCard.title, url: bc.normalizeAppUrl(newCard.app_url), publishDate: publishDate || null, media: idxs.length });
      } catch (e) {
        errors.push({ title, error: e.message });
      }
    }
    // --- необходимите ресурси → една to-do задача за целия план (Венци, 03.12.2026) ---
    // Видеата от тази операция, в които „/Необходими ресурси - …/" има съдържание.
    // Пише роботът ThePactAlerts; грешка тук не спира нищо друго.
    const resItems = sections.map((s) => ({
      cardTitle: (prefix + ' - Видео ' + s.videoNumber + ' - ' + s.title).trim(),
      resources: kpRes.parseResources(s.sectionText),
      creator: creatorOf(s.videoNumber),
    })).filter((it) => it.resources && it.creator);
    let resourcesTodo;
    try {
      resourcesTodo = await kpRes.postResourcesTodo({ auth: await getServiceAuth(), projectId, planTitle: card.title, items: resItems });
    } catch (e) {
      resourcesTodo = { ok: false, count: resItems.length, error: e.message };
    }

    // --- планът си свърши работата: архивира се и отива в Not now (Венци, 22.08.2026;
    // от 12.10.2026 Not now вместо Done, за да не го изтрие Basecamp след месец) ---
    // Условието е „планът е разбит ДОКРАЙ", а не „създадени са нови карти". Разликата
    // има значение при повторно пускане: тогава всички задачи вече съществуват, нищо
    // не се създава — и с предишното условие (created.length) планът си оставаше в
    // „В продукция", което Венци видя на живо. Пропаднала ли е поне една задача обаче,
    // планът НЕ се закрива — има какво да се доправи.
    // Двете стъпки са идемпотентни: архивният документ се презаписва, а местене в
    // колоната, в която картата вече стои, е без ефект.
    // Оригиналната карта НЕ се изпразва: архивът е копие, не преместване на текста.
    const fullySplit = sections.length > 0 && errors.length === 0;
    let archive = null, movedToDone = null;
    if (fullySplit) {
      try {
        archive = await kpArchive.archivePlan({
          auth: { token, account }, projectId,
          planTitle: card.title, planHtml: planNowHtml, archivedOn: todayIso(),
        });
      } catch (e) {
        console.error('[kp-split] archive failed:', e.message);
        archive = { basecampError: e.message };
      }
      try {
        const nn = await notNowColumnOfPre(token, tools);
        if (!nn.column) {
          movedToDone = {
            ok: false,
            error: 'не намерих колона Not now в „' + (nn.board || 'Pre-Production') + '"'
              + (nn.columns.length ? ' — колоните са: ' + nn.columns.join(', ') : ''),
          };
        } else if (String((card.parent && card.parent.id) || '') === String(nn.column.id)) {
          movedToDone = { ok: true, column: nn.column.title, already: true };
        } else {
          // Без позиция — Basecamp сам решава къде в колоната да сложи картата. Подадена
          // 0 връща 400 „Position out of bounds" (позициите се броят от 1).
          await bc.moveCardToColumn(token, account, projectId, cardId, nn.column.id);
          movedToDone = { ok: true, column: nn.column.title };
        }
      } catch (e) {
        console.error('[kp-split] move plan to Not now failed:', e.message);
        movedToDone = { ok: false, error: e.message };
      }
    } else if (errors.length) {
      movedToDone = { ok: false, error: errors.length + ' задачи не се създадоха — планът остава отворен, докато не минат' };
    }

    // Всичко е пуснато → черновата вече не трябва. При грешки я пазим.
    if (!errors.length) {
      try { await ensureDraftsTable(); await execute('DELETE FROM kp_split_drafts WHERE card_id = $1', [String(cardId)]); }
      catch (e) { console.error('[kp-split draft clear]', e.message); }
    }

    const planDates = kpPlan.parsePlanDates(header);
    res.json({
      created, errors, skipped, skippedByUser: skippedByUser.size, truncated, mediaErrors,
      board: destTable.title, column: target.title,
      planUpdate,
      planDates,
      unusedDates: unusedPlanDates(planDates, sections.map((s) => dateOf[s.videoNumber])),
      archive, movedToDone, resourcesTodo,
    });
  } catch (err) {
    console.error('[kp-split create]', err.message);
    res.status(502).json({ error: err.message });
  }
});

// GET /api/kp-split/draft?card=ID — запазената чернова за плана (или null).
router.get('/draft', requireAuth, async (req, res) => {
  try {
    const cardId = String(req.query.card || '');
    if (!cardId) return res.status(400).json({ error: 'card required' });
    await ensureDraftsTable();
    const r = await queryOne('SELECT data, updated_by_name, updated_at FROM kp_split_drafts WHERE card_id = $1', [cardId]);
    res.json({ draft: r ? Object.assign(cleanDraft(r.data), { by: r.updated_by_name, at: r.updated_at }) : null });
  } catch (err) {
    console.error('[kp-split draft get]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/kp-split/draft { cardId, dates, skip, sort } — записва черновата.
// Празна чернова (няма промени и подредбата е по номер) = изтрива реда.
router.put('/draft', requireAuth, async (req, res) => {
  try {
    const cardId = String((req.body || {}).cardId || '');
    if (!cardId) return res.status(400).json({ error: 'cardId required' });
    const d = cleanDraft(req.body);
    await ensureDraftsTable();
    if (!Object.keys(d.dates).length && !d.skip.length && d.sort === 'num') {
      await execute('DELETE FROM kp_split_drafts WHERE card_id = $1', [cardId]);
      return res.json({ ok: true, empty: true });
    }
    await execute(
      `INSERT INTO kp_split_drafts (card_id, data, updated_by, updated_by_name, updated_at)
       VALUES ($1, $2::jsonb, $3, $4, NOW())
       ON CONFLICT (card_id) DO UPDATE SET data = EXCLUDED.data, updated_by = EXCLUDED.updated_by,
         updated_by_name = EXCLUDED.updated_by_name, updated_at = NOW()`,
      [cardId, JSON.stringify(d), req.user.userId || null, req.user.name || '']
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[kp-split draft put]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/kp-split/draft?card=ID — „Върни датите от плана".
router.delete('/draft', requireAuth, async (req, res) => {
  try {
    const cardId = String(req.query.card || '');
    if (!cardId) return res.status(400).json({ error: 'card required' });
    await ensureDraftsTable();
    await execute('DELETE FROM kp_split_drafts WHERE card_id = $1', [cardId]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[kp-split draft delete]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/kp-split/step-dates?date=YYYY-MM-DD — стъпките с преизчислени дати за
// новоизбрана дата на публикуване. Само сметка, без Basecamp — ползва се от
// прегледа, когато датата се смени преди създаването.
router.get('/step-dates', requireAuth, (req, res) => {
  const date = String(req.query.date || '');
  if (date && !ISO_RE.test(date)) return res.status(400).json({ error: 'bad date' });
  res.json({ steps: stepsFor(date || null) });
});

// GET /api/kp-split/test-download?card=<id> — admin diagnostic: try downloading the
// first attachment of a plan and report exactly what happens (status / error / bytes).
router.get('/test-download', requireAuth, requireAdmin, async (req, res) => {
  try {
    const cardId = req.query.card;
    if (!cardId) return res.status(400).json({ error: 'card required' });
    const { token, account } = await getUserAuth(req.user.userId);
    const projectId = config.BASECAMP_TEAM_PROJECT_ID;
    const card = await bc.getCard(token, account, projectId, cardId);
    const descA = (parsePlan(card.description || '').attachments)[0] || {};
    const contA = (parsePlan(card.content || '').attachments)[0] || {};
    const tryDl = async (url, withAuth) => {
      if (!url) return { skipped: true };
      try {
        const headers = withAuth
          ? { 'User-Agent': config.BASECAMP_USER_AGENT, Accept: '*/*', Authorization: 'Bearer ' + token }
          : { 'User-Agent': config.BASECAMP_USER_AGENT, Accept: '*/*' };
        const r = await fetch(url, { headers, redirect: 'follow' });
        if (!r.ok) { const b = await r.text().catch(() => ''); return { ok: false, status: r.status, ct: r.headers.get('content-type'), body: b.slice(0, 60) }; }
        const buf = Buffer.from(await r.arrayBuffer());
        return { ok: true, bytes: buf.length, ct: r.headers.get('content-type') };
      } catch (e) { return { ok: false, error: e.message }; }
    };
    res.json({
      filename: descA.filename, contentType: descA.contentType, filesize: descA.filesize,
      hrefDownload_auth: { url: descA.href, ...(await tryDl(descA.href, true)) },
      signed_auth: { url: contA.href, ...(await tryDl(contA.href, true)) },
      signed_noauth: { url: contA.href, ...(await tryDl(contA.href, false)) },
    });
  } catch (err) {
    console.error('[kp-split test-download]', err.message);
    res.status(502).json({ error: err.message });
  }
});

module.exports = router;
