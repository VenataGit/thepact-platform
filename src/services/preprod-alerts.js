// Нова задача в Pre-Production → известие за снимки (Венци, 02.12.2026, гласова
// бележка в задача „Система за известяване").
//
// Всеки път, когато в Pre-Production влезе задача (нова карта или преместена там от
// друга дъска), в Message Board-а „Насрочване на снимки" (Video Production) идва
// съобщение, което тагва Захари: влезе такава задача — подгответе се да заснемете
// толкова видеа (броят е колкото „Видео N - …" секции има в задачата; карта на
// едно видео = 1).
// Добавка (Венци, 02.12.2026, втори гласов коментар): за контент план — датата на
// първото видео и датата за публикуване на всяко видео; за карта на едно видео — датата
// от стъпката „Production - Заснет материал" (кога трябва да е заснето); имената на
// видеата, линк към задачата и полезното за снимките (участници, локация, ресурси,
// описание, допълнителна информация от акаунт).
//
// Засичането не пита Basecamp наново — чете дневника на етапите bc_stage_events
// (stage-log.js), който снапшотът на PM агента пълни на 15 мин. Тук на 5 мин се
// взимат новите редове след последния обработен id (курсор в settings). При първото
// пускане курсорът се слага на най-новия ред — старите карти не се изпращат.
//
// Настройки (таблица settings):
//   preprod_alerts_enabled    — 'false' спира
//   preprod_alerts_board_url  — линк към Message Board-а (…/buckets/{project}/message_boards/{board})
//   preprod_alerts_person_ids — кого тагва (person_id-та със запетая; по подразбиране Захари)
//   preprod_alerts_last_id    — вътрешно: последният обработен ред от bc_stage_events
const cron = require('node-cron');
const config = require('../config');
const { query, queryOne, execute } = require('../db/pool');
const bc = require('./basecamp');
const { getServiceAuth } = require('./basecamp-token');
const { parsePlan, parsePublishDate, parsePlanDates, allDates, htmlToText } = require('./kp-plan');
const prodSteps = require('./steps');
const { videoNumberOf } = require('./bc-aggregate');

const DEFAULT_BOARD_URL = 'https://3.basecamp.com/5750544/buckets/39396506/message_boards/9175074179'; // „Насрочване на снимки"
const DEFAULT_PERSON_IDS = '46185342'; // Zahari Spasov — Head of Production
const PRE_BOARD = /^\s*pre[\s-]*production\s*$/i;
// Нова карта, засечена чак дни след създаването ѝ (върната от архив, дошла от друг
// проект) не е „нова задача" — за нея не се праща.
const MAX_CREATED_AGE_MS = 3 * 24 * 3600 * 1000;
const MAX_VIDEO_TITLES = 30; // таван на изброените видеа в едно съобщение

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const dm = (v) => {
  if (!v) return null;
  const s = v instanceof Date ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(v) : String(v).slice(0, 10);
  return s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
};
const asArr = (v) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };
const videosWord = (n) => (n === 1 ? '1 видео' : n + ' видеа');

function parseBoardUrl(url) {
  const m = String(url || '').match(/buckets\/(\d+)\/message_boards\/(\d+)/);
  return m ? { project: Number(m[1]), board: Number(m[2]) } : null;
}

const getSetting = async (key) => (await queryOne('SELECT value FROM settings WHERE key = $1', [key]))?.value ?? null;
const saveSetting = (key, value) => execute(
  `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
   ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
  [key, String(value)]
);

// Плейсхолдър от шаблона („ХХХ") — не е истинска информация.
const isPlaceholder = (t) => !String(t || '').trim() || /^[XxХх\s.\-–—?/]*$/.test(String(t).trim());
const MARK_RE = /\*\*|__|~~|\^\^/g;
const lineVal = (text, label) => {
  const m = String(text || '').replace(MARK_RE, '').match(new RegExp('^\\s*/?\\s*' + label + '\\s*[-–—:]\\s*(.+?)\\s*/?\\s*$', 'im'));
  return m && !isPlaceholder(m[1]) ? m[1].trim() : null;
};
const cutText = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

// Полезното за снимачния екип от един текст (секция на видео или цялата карта).
function shootInfo(text) {
  const info = {
    participants: lineVal(text, 'Участници'),
    location: lineVal(text, 'Локация'),
    resources: lineVal(text, 'Необходими\\s+ресурси'),
  };
  const d = String(text || '').replace(MARK_RE, '').match(/Описание\s*:?\s*\n([\s\S]+)/i);
  if (d) {
    const body = d[1].split(/\n\s*(?:Копи|Локация на файлове)/i)[0].replace(/^[AB]\d+$/gm, '');
    if (!isPlaceholder(body)) info.description = cutText(body, 300);
  }
  return info;
}

// Всичко за една задача: колко видеа, кога се публикуват и (при карта на едно видео)
// до кога трябва да е заснето по стъпката „Production - Заснет материал".
// Карта на едно видео („… - Видео 3 - …") = 1; контент план = броят „Видео N - …"
// секции; иначе броят не се знае (null).
function detailsOf(title, content, steps) {
  const prodStep = (Array.isArray(steps) ? steps : []).find((x) => x && prodSteps.keyOfTitle(x.title) === 'shoot');
  const out = { count: null, videos: [], firstPublish: null, shootBy: (prodStep && prodStep.due_on) || null, info: {} };
  let plan = { sections: [], header: '' };
  try { plan = parsePlan(String(content || '')); } catch { /* празно */ }
  if (videoNumberOf(title) != null || !plan.sections.length) {
    if (videoNumberOf(title) != null) out.count = 1;
    out.info = shootInfo(htmlToText(String(content || '')));
    return out;
  }
  const headerDates = parsePlanDates(plan.header);
  const seen = new Set();
  plan.sections.forEach((sec) => {
    if (seen.has(sec.videoNumber)) return;
    seen.add(sec.videoNumber);
    const i = out.videos.length;
    out.videos.push({
      n: sec.videoNumber,
      title: isPlaceholder(sec.title) ? null : sec.title,
      publish: parsePublishDate(sec.sectionText) || headerDates[i] || null,
      ...shootInfo(sec.sectionText),
    });
  });
  out.count = out.videos.length;
  const first = plan.header.match(/Дата\s+(?:на|за)\s+публикуване\s+на\s+първо\s+видео\s*[-–—:]?\s*(\d{1,2}[.\/]\d{1,2}[.\/]\d{4})/i);
  out.firstPublish = (first && allDates(first[1])[0]) || headerDates[0] || (out.videos[0] && out.videos[0].publish) || null;
  const extra = lineVal(plan.header, 'Допълнителна\\s+информация(?:\\s+от\\s+акаунт)?');
  if (extra) out.info = { extra };
  return out;
}

// Кои редове от дневника са „влезе задача в Pre-Production".
function isEntry(ev, now = Date.now()) {
  if (Number(ev.project_id) !== Number(config.BASECAMP_TEAM_PROJECT_ID)) return false;
  if (ev.event_type === 'board_moved') return PRE_BOARD.test(ev.to_board || '');
  if (ev.event_type === 'card_created') {
    if (!PRE_BOARD.test(ev.board_title || '')) return false;
    const t = ev.occurred_at ? new Date(ev.occurred_at).getTime() : now;
    return now - t <= MAX_CREATED_AGE_MS;
  }
  return false;
}

function mention(p) {
  if (p && p.attachable_sgid) return '<bc-attachment sgid="' + esc(p.attachable_sgid) + '"></bc-attachment>';
  return p ? '<strong>' + esc(p.name) + '</strong>' : '';
}

// Участници / локация / ресурси / описание — една или няколко реда.
function infoLines(info) {
  const out = [];
  const meta = [];
  if (info.participants) meta.push('👥 ' + esc(info.participants));
  if (info.location) meta.push('📍 ' + esc(info.location));
  if (info.resources) meta.push('🧰 ' + esc(info.resources));
  if (meta.length) out.push(meta.join(' · '));
  if (info.description) out.push('📝 ' + esc(info.description));
  if (info.extra) out.push('ℹ️ ' + esc(info.extra));
  return out;
}

// items: [{ title, url, column, moved_from, due_on, count, videos, firstPublish, shootBy, info }]
function buildMessage(items, people) {
  const total = items.reduce((s, i) => s + (i.count || 0), 0);
  const unknown = items.some((i) => i.count == null);
  const html = [];
  html.push(people.map(mention).join(' '));
  html.push(items.length === 1
    ? 'В Pre-Production влезе нова задача — подгответе се да заснемете ' + (items[0].count ? '<strong>' + videosWord(items[0].count) + '</strong>' : 'видеата по нея') + '.'
    : 'В Pre-Production влязоха <strong>' + items.length + '</strong> нови задачи — подгответе се да заснемете ' + (total ? '<strong>' + videosWord(total) + (unknown ? ' (+ задачи без посочен брой)' : '') + '</strong>' : 'видеата по тях') + '.');
  html.push('<ul>' + items.map((i) => {
    const url = esc(bc.normalizeAppUrl(i.url));
    const lines = ['<a href="' + url + '"><strong>' + esc(i.title) + '</strong></a>'];
    lines.push('🎬 ' + (i.count ? videosWord(i.count) : 'броят видеа не е посочен в задачата') +
      ' · ' + esc(i.column || 'Pre-Production') + (i.moved_from ? ' (дойде от ' + esc(i.moved_from) + ')' : ''));
    if (i.shootBy) lines.push('🎥 Трябва да е заснето до: <strong>' + dm(i.shootBy) + '</strong> (стъпка „Production - Заснет материал")');
    const videos = i.videos || [];
    if (videos.length) {
      if (i.firstPublish) lines.push('📅 Първото видео излиза на: <strong>' + dm(i.firstPublish) + '</strong>');
      const shown = videos.slice(0, MAX_VIDEO_TITLES).map((v) => {
        const head = 'Видео ' + v.n + (v.title ? ' - ' + esc(v.title) : '') + ' — публикуване ' + (dm(v.publish) || 'без дата');
        const extra = infoLines(v);
        return '• ' + head + (extra.length ? '<br>&nbsp;&nbsp;' + extra.join('<br>&nbsp;&nbsp;') : '');
      });
      if (videos.length > MAX_VIDEO_TITLES) shown.push('… и още ' + (videos.length - MAX_VIDEO_TITLES));
      lines.push(shown.join('<br>'));
    } else if (dm(i.due_on)) {
      lines.push('📅 Публикуване: <strong>' + dm(i.due_on) + '</strong>');
    }
    lines.push(...infoLines(i.info || {}));
    lines.push('🔗 Задачата: <a href="' + url + '">' + url + '</a>');
    return '<li>' + lines.join('<br>') + '</li>';
  }).join('') + '</ul>');
  const subject = items.length === 1
    ? '🎬 Нова задача за снимки: ' + items[0].title + (items[0].count ? ' — ' + videosWord(items[0].count) : '')
    : '🎬 Нови задачи за снимки (' + items.length + ')' + (total ? ' — ' + videosWord(total) : '');
  return { subject, content: '<div>' + html.join('<br>') + '</div>' };
}

let running = false;

// dryRun → само сглобява съобщението (от последните `lookback` реда), без да праща и
// без да мести курсора.
async function runPreprodAlerts({ dryRun = false, lookback = 50 } = {}) {
  if (running) return { skipped: 'running' };
  running = true;
  try {
    if (!dryRun && (await getSetting('preprod_alerts_enabled')) === 'false') return { skipped: 'disabled' };
    const boardUrl = (await getSetting('preprod_alerts_board_url')) || DEFAULT_BOARD_URL;
    const ids = parseBoardUrl(boardUrl);
    if (!ids) throw new Error('Невалиден линк към Message Board: ' + boardUrl);

    const max = await queryOne('SELECT COALESCE(MAX(id), 0) AS id FROM bc_stage_events').catch(() => null);
    if (!max) return { skipped: 'no stage log yet' };
    let last = Number(await getSetting('preprod_alerts_last_id'));
    if (dryRun) last = Math.max(0, Number(max.id) - lookback);
    else if (!Number.isFinite(last) || last <= 0) {
      await saveSetting('preprod_alerts_last_id', max.id); // първо пускане — без старите
      return { initialized: Number(max.id) };
    }

    const events = await query(
      `SELECT id, card_id, project_id, event_type, card_title, app_url, board_title, column_title,
              from_board, to_board, card_due_on, occurred_at
         FROM bc_stage_events
        WHERE id > $1 AND event_type IN ('card_created', 'board_moved')
        ORDER BY id`,
      [last]
    );
    const top = events.length ? Number(events[events.length - 1].id) : last;
    const now = Date.now();
    const byCard = new Map();
    events.filter((e) => isEntry(e, now)).forEach((e) => byCard.set(String(e.card_id), e));
    if (!byCard.size) {
      if (!dryRun && top > last) await saveSetting('preprod_alerts_last_id', top);
      return { entries: 0 };
    }

    const snaps = await query(
      'SELECT card_id, title, content, app_url, column_title, due_on, steps FROM bc_cards_snap WHERE card_id = ANY($1::bigint[])',
      [[...byCard.keys()]]
    ).catch(() => []);
    const snapById = new Map(snaps.map((s) => [String(s.card_id), s]));
    // Подредени по реда на засичане — курсорът върви след всяко пратено съобщение.
    const items = [...byCard.values()].sort((a, b) => Number(a.id) - Number(b.id)).map((e) => {
      const s = snapById.get(String(e.card_id)) || {};
      const title = s.title || e.card_title;
      return {
        eventId: Number(e.id), title, url: s.app_url || e.app_url, column: s.column_title || e.column_title,
        moved_from: e.event_type === 'board_moved' ? e.from_board : '',
        due_on: s.due_on || e.card_due_on, ...detailsOf(title, s.content, asArr(s.steps)),
      };
    });

    const personIds = String((await getSetting('preprod_alerts_person_ids')) || DEFAULT_PERSON_IDS)
      .split(/[\s,]+/).filter(Boolean);
    const people = personIds.length
      ? await query('SELECT person_id, name, attachable_sgid FROM bc_people WHERE person_id::text = ANY($1::text[])', [personIds]).catch(() => [])
      : [];
    // Всяка задача = отделно съобщение, никога не се обединяват (Венци, 02.12.2026:
    // „ако излязат 3 задачи по едно и също време — 3 отделни съобщения").
    if (dryRun) return { dryRun: true, entries: items.length, msgs: items.map((i) => buildMessage([i], people)) };

    const auth = await getServiceAuth();
    let sent = 0;
    for (const item of items) {
      await bc.createMessage(auth.token, auth.account, ids.project, ids.board, {
        ...buildMessage([item], people), subscriptions: personIds.map(Number).filter(Number.isFinite),
      });
      sent++;
      // чак след успешно пращане; при грешка по-нататък пратените не се повтарят
      await saveSetting('preprod_alerts_last_id', item.eventId);
    }
    await saveSetting('preprod_alerts_last_id', top);
    return { entries: items.length, sent };
  } finally {
    running = false;
  }
}

function initPreprodAlerts() {
  cron.schedule('*/5 * * * *', () => {
    runPreprodAlerts().then((r) => { if (r.sent || r.initialized) console.log('[preprod-alerts]', JSON.stringify(r)); })
      .catch((e) => console.error('[preprod-alerts]', e.message));
  }, { timezone: 'Europe/Sofia' });
  console.log('  Pre-Production → „Насрочване на снимки": active (на 5 мин)');
}

module.exports = { initPreprodAlerts, runPreprodAlerts, detailsOf, isEntry, buildMessage, parseBoardUrl, DEFAULT_BOARD_URL };
