// Jarvis — живият гласов/текстов интерфейс на Венци (#/jarvis, 21.12.2026).
//
// Надгражда брифинга (briefing.js) и снапшота на PM агента — не е нов агент.
// Разликата от чата (chat.js): БЕЗ tool use, защото AI опашката (абонаментът на
// компютъра) не поддържа инструменти. Вместо това на всяка заявка подаваме готов
// контекст от снапшота: какво чака Венци + картите със срок около днес + натоварване
// по хора + предстоящите почивни дни.
const { query } = require('../../db/pool');
const { callClaude } = require('./claude');
const { collect } = require('./briefing');

const PAST_DAYS = 30;    // просрочени до толкова назад
const AHEAD_DAYS = 21;   // предстоящи до толкова напред
const MAX_CARDS = 220;

// Официални почивни дни в България (Кодекса на труда + Великден по православния
// календар). Пренесените почивни дни се обявяват от МС отделно — тях ги няма.
const BG_HOLIDAYS = [
  ['2026-12-24', 'Бъдни вечер'], ['2026-12-25', 'Коледа'], ['2026-12-26', 'Коледа (втори ден)'],
  ['2027-01-01', 'Нова година'], ['2027-03-03', 'Освобождението на България'],
  ['2027-04-30', 'Разпети петък'], ['2027-05-01', 'Велика събота / Ден на труда'],
  ['2027-05-02', 'Великден'], ['2027-05-03', 'Великден (втори ден)'],
  ['2027-05-06', 'Гергьовден'], ['2027-05-24', 'Ден на славянската писменост'],
  ['2027-09-06', 'Съединението'], ['2027-09-22', 'Независимостта'],
  ['2027-12-24', 'Бъдни вечер'], ['2027-12-25', 'Коледа'], ['2027-12-26', 'Коледа (втори ден)'],
];

function sofiaToday() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Sofia' }); // YYYY-MM-DD
}
function addDays(ymd, n) {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function names(arr) {
  return (Array.isArray(arr) ? arr : []).map((a) => a && a.name).filter(Boolean);
}

async function windowCards(today) {
  const from = addDays(today, -PAST_DAYS);
  const to = addDays(today, AHEAD_DAYS);
  const rows = await query(
    `SELECT c.title, c.board_title, c.column_title, c.due_on, c.assignees, c.steps, c.on_hold
       FROM bc_cards_snap c
       JOIN bc_projects p ON p.project_id = c.project_id
      WHERE c.active AND NOT c.completed
        AND c.due_on BETWEEN $1::date AND $2::date
      ORDER BY c.due_on ASC
      LIMIT $3`, [from, to, MAX_CARDS]);
  return rows.map((c) => {
    const due = c.due_on instanceof Date ? c.due_on.toISOString().slice(0, 10) : String(c.due_on || '').slice(0, 10);
    const openSteps = (Array.isArray(c.steps) ? c.steps : [])
      .filter((s) => s && !s.completed)
      .slice(0, 4)
      .map((s) => [s.title, s.due_on || '', names(s.assignees).join(', ')].filter(Boolean).join(' | '));
    return {
      карта: c.title,
      къде: [c.board_title, c.column_title].filter(Boolean).join(' / '),
      срок: due,
      просрочена: due < today,
      хора: names(c.assignees),
      на_пауза: c.on_hold || undefined,
      отворени_стъпки: openSteps.length ? openSteps : undefined,
    };
  });
}

function workload(cards, today) {
  const to = addDays(today, 14);
  const per = {};
  for (const c of cards) {
    if (c.срок > to) continue;
    for (const n of c.хора) {
      per[n] = per[n] || { общо_до_2_седмици: 0, просрочени: 0 };
      per[n].общо_до_2_седмици++;
      if (c.просрочена) per[n].просрочени++;
    }
  }
  return per;
}

function slimItem(i) {
  const lc = i.last_comment;
  return {
    какво: i.title, къде: i.where, срок: i.due_on ? new Date(i.due_on).toISOString().slice(0, 10) : undefined,
    при: i.with_me && i.with_me.length ? i.with_me : undefined,
    описание: i.summary ? String(i.summary).slice(0, 250) : undefined,
    стъпки: i.open_steps && i.open_steps.length ? i.open_steps : undefined,
    последен_коментар: lc ? `${lc.by || ''}${lc.is_client ? ' (клиент)' : ''}, ${lc.at ? new Date(lc.at).toISOString().slice(0, 10) : ''}: ${lc.text || ''}` : undefined,
  };
}

async function buildContext() {
  const today = sofiaToday();
  const [brief, cards] = await Promise.all([collect({ onlyNew: false }), windowCards(today)]);
  const holidays = BG_HOLIDAYS.filter(([d]) => d >= today && d <= addDays(today, 60))
    .map(([d, n]) => `${d} — ${n}`);
  const weekday = new Date().toLocaleDateString('bg-BG', { timeZone: 'Europe/Sofia', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return {
    today,
    text: JSON.stringify({
      днес: `${weekday} (${today})`,
      почивни_дни_до_60_дни: holidays,
      чака_венци: brief.mine.map(slimItem),
      тагнат_е: brief.mentioned.map(slimItem),
      бави_се: brief.stalled.map(slimItem),
      натоварване_по_хора: workload(cards, today),
      карти_със_срок: cards,
    }, null, 1),
  };
}

const STYLE = `Ти си Jarvis — личният асистент и project manager на Венци (основател на българската видео агенция The Pact). Говориш само с него, на „ти", на български.

Работата тече в Basecamp: Video Production с дъски Pre-Production → Production → Post-Production, плюс Project Management и Static Design. Картите са „Клиент КП-X - Видео Y - Заглавие".

Текстът ти ще бъде ИЗЧЕТЕН НА ГЛАС и показан на екрана. Затова:
- чист текст, без markdown, звездички, емоджита и линкове;
- кратки изречения, всяко на нов ред;
- датите — както се казват („в сряда", „след три дни").

Правила:
- Ползвай САМО подадените данни. Не си измисляй карти, хора, дати или коментари. Ако нещо липсва в данните, кажи го.
- Ти не правиш нещата вместо екипа — ти казваш какво трябва да се направи, от кого и до кога. Бъди активен и директен, „юркай".
- Мисли напред: почивни дни, натрупване на срокове, хора с твърде много карти, неща без отговорник, просрочено.`;

const ANALYZE_SYSTEM = `${STYLE}

Задача: сутрешен брифинг, когато Венци отвори Jarvis.
Структура:
1. Едно изречение общо: какво е положението днес.
2. Кое изисква ТЕБ (Венци) — отговори, прегледи, решения.
3. Къде да се обърне внимание в екипа: просрочено, рискови срокове, натоварени хора, празници напред и кой какво трябва да подготви преди тях.
4. Накрая: три най-важни действия за днес, в ред.
Максимум около 350 думи.`;

const ASK_SYSTEM = `${STYLE}

Сега водиш разговор на живо. Отговаряй стегнато (до около 150 думи, освен ако не те помоли за повече): първо изводът, после детайлите.
Ако Венци ти даде задача (напр. „напомни ми", „запиши"), потвърди я кратко и я повтори ясно — засега не можеш сам да пишеш в Basecamp, кажи му го, ако той очаква това.`;

async function analyze() {
  const ctx = await buildContext();
  const res = await callClaude({
    system: ANALYZE_SYSTEM,
    messages: [{ role: 'user', content: `Данните от Basecamp (снапшот):\n\n${ctx.text}\n\nНаправи брифинга.` }],
    maxTokens: 3000,
    effort: 'medium',
  });
  return (res.text || '').trim() || 'Не успях да съставя брифинга.';
}

// history: [{role:'user'|'assistant', text}] от браузъра (последните реплики).
async function ask(text, history) {
  const ctx = await buildContext();
  const past = (Array.isArray(history) ? history : [])
    .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string' && h.text.trim())
    .slice(-12)
    .map((h) => ({ role: h.role, content: h.text.slice(0, 4000) }));
  // Историята трябва да започва с user и да редува ролите.
  while (past.length && past[0].role !== 'user') past.shift();
  const msgs = [];
  for (const m of past) {
    if (msgs.length && msgs[msgs.length - 1].role === m.role) msgs[msgs.length - 1].content += '\n' + m.content;
    else msgs.push({ ...m });
  }
  if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
  msgs.push({ role: 'user', content: `Актуалните данни от Basecamp (снапшот):\n\n${ctx.text}\n\n---\nВенци: ${text}` });
  const res = await callClaude({ system: ASK_SYSTEM, messages: msgs, maxTokens: 2000, effort: 'medium' });
  return (res.text || '').trim() || 'Нямам отговор.';
}

module.exports = { analyze, ask, buildContext, BG_HOLIDAYS };
