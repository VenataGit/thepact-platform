// Basecamp 3/4 OAuth 2.0 + API helper (37signals "Launchpad").
// Docs: https://github.com/basecamp/api/blob/master/sections/authentication.md
//
// Auth flow:
//   1. redirect user -> buildAuthorizeUrl()
//   2. Basecamp redirects back with ?code -> exchangeCodeForToken(code)
//   3. getAuthorization(accessToken) -> identity + the accounts the user can access
//
// Basecamp is strict about the User-Agent header — it must identify the app + a contact.
const config = require('../config');

const AUTH_BASE = 'https://launchpad.37signals.com';

function isConfigured() {
  return Boolean(config.BASECAMP_CLIENT_ID && config.BASECAMP_CLIENT_SECRET);
}

function headers(extra = {}) {
  return { 'User-Agent': config.BASECAMP_USER_AGENT, Accept: 'application/json', ...extra };
}

// ---- Обща врата за всички API заявки към Basecamp (стабилност, 04.11.2026) ----
// Преди: без таймаут, без изчакване при 429 — PM агентът изчерпваше лимита на Basecamp
// (96% от грешките в лога) и с него страдаха таблото и автоматизациите (лимитът е общ за
// сървъра). Сега: темпо под лимита, фоновите задачи (bc.background) отстъпват на хората,
// при 429 всички изчакват колкото каже Basecamp (Retry-After) и заявката се повтаря.
const { AsyncLocalStorage } = require('async_hooks');
const lane = new AsyncLocalStorage();
const WINDOW_MS = 10_000;
// Лимитът на Basecamp е за всеки токен поотделно (всеки човек ползва своя). Затова:
//  - заявките на хората НЕ се забавят изкуствено — само при 429 се изчаква (Retry-After);
//  - фоновите задачи (PM агент, бекъп, sync на екипа — bc.background) се ограничават до
//    MAX_BG_PER_WINDOW на 10 сек за своя токен — те бяха източникът на 429-ите.
// (04.11.2026: първата версия имаше ОБЩ таван 40/10 сек за целия сървър → таблата на
// няколко души + PM агентът се редяха на една опашка и всичко стана бавно.)
const MAX_BG_PER_WINDOW = 20;
const MAX_BG_INFLIGHT = 4;
const MAX_INFLIGHT = 48;          // общ предпазител срещу лавина
const buckets = new Map();        // токен → { bgStarts: [t], bgInflight, pausedUntil }
let inflight = 0;
const bcStats = { requests: 0, r429: 0, timeouts: 0, retries: 0, since: new Date().toISOString() };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function bucketOf(opts) {
  const h = opts && opts.headers;
  const key = (h && (h.Authorization || h.authorization)) || 'anon';
  let b = buckets.get(key);
  if (!b) { b = { bgStarts: [], bgInflight: 0, pausedUntil: 0 }; buckets.set(key, b); }
  return b;
}
async function acquireSlot(b, bg) {
  for (;;) {
    const now = Date.now();
    while (b.bgStarts.length && now - b.bgStarts[0] > WINDOW_MS) b.bgStarts.shift();
    const ok = now >= b.pausedUntil && inflight < MAX_INFLIGHT
      && (!bg || (b.bgStarts.length < MAX_BG_PER_WINDOW && b.bgInflight < MAX_BG_INFLIGHT));
    if (ok) {
      inflight++;
      if (bg) { b.bgStarts.push(now); b.bgInflight++; }
      return;
    }
    const wait = b.pausedUntil > now ? b.pausedUntil - now
      : (bg && b.bgStarts.length >= MAX_BG_PER_WINDOW ? WINDOW_MS - (now - b.bgStarts[0]) + 5 : 50);
    await sleep(Math.max(20, Math.min(wait, 1000)));
  }
}

// fetch с таймаут + повторение. 429 значи „не е обработено" → безопасно да се повтори
// дори при POST. Мрежова грешка/5xx се повтаря само при GET (POST може вече да е минал).
async function bcFetch(url, opts = {}, { timeoutMs = 30_000, tries = 4 } = {}) {
  const bg = lane.getStore() === 'background';
  const b = bucketOf(opts);
  const method = (opts.method || 'GET').toUpperCase();
  for (let attempt = 1; ; attempt++) {
    await acquireSlot(b, bg);
    let r;
    try {
      bcStats.requests++;
      r = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) bcStats.timeouts++;
      if (method === 'GET' && attempt < 2) { bcStats.retries++; await sleep(2000); continue; }
      throw err;
    } finally {
      inflight--;
      if (bg) b.bgInflight--;
    }
    if (r.status === 429 && attempt < tries) {
      bcStats.r429++; bcStats.retries++;
      const ra = parseInt(r.headers.get('Retry-After'), 10);
      const waitMs = (Number.isFinite(ra) && ra > 0 ? ra * 1000 : 5000 * attempt) + Math.floor(Math.random() * 500);
      b.pausedUntil = Math.max(b.pausedUntil, Date.now() + waitMs);
      await sleep(waitMs);
      continue;
    }
    if (r.status === 429) bcStats.r429++;
    if (r.status >= 500 && method === 'GET' && attempt < 2) { bcStats.retries++; await sleep(2000); continue; }
    return r;
  }
}

// Изпълнява fn като фонова работа: заявките ѝ отстъпват място на тези от хората.
function background(fn) { return lane.run('background', fn); }
function getBcStats() { return { ...bcStats, inflight, tokens: buckets.size }; }

// URL we send the user to so they can grant access. `state` guards against CSRF.
function buildAuthorizeUrl(state) {
  const params = new URLSearchParams({
    type: 'web_server',
    client_id: config.BASECAMP_CLIENT_ID,
    redirect_uri: config.BASECAMP_REDIRECT_URI,
  });
  if (state) params.set('state', state);
  return `${AUTH_BASE}/authorization/new?${params.toString()}`;
}

// Exchange the ?code from the callback for { access_token, refresh_token, expires_in }.
async function exchangeCodeForToken(code) {
  const params = new URLSearchParams({
    type: 'web_server',
    client_id: config.BASECAMP_CLIENT_ID,
    redirect_uri: config.BASECAMP_REDIRECT_URI,
    client_secret: config.BASECAMP_CLIENT_SECRET,
    code,
  });
  const res = await fetch(`${AUTH_BASE}/authorization/token?${params.toString()}`, {
    method: 'POST',
    headers: headers(),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Basecamp token exchange failed (${res.status}): ${body.slice(0, 300)}`);
  }
  return res.json();
}

// Refresh an expired access token using the stored refresh_token.
async function refreshAccessToken(refreshToken) {
  const params = new URLSearchParams({
    type: 'refresh',
    refresh_token: refreshToken,
    client_id: config.BASECAMP_CLIENT_ID,
    client_secret: config.BASECAMP_CLIENT_SECRET,
  });
  const res = await fetch(`${AUTH_BASE}/authorization/token?${params.toString()}`, {
    method: 'POST',
    headers: headers(),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Basecamp token refresh failed (${res.status}): ${body.slice(0, 300)}`);
  }
  return res.json();
}

// The authenticated user's identity + the list of Basecamp accounts they can access.
// Shape: { identity: { id, email_address, first_name, last_name }, accounts: [{ id, name, product, href }] }
async function getAuthorization(accessToken) {
  const res = await fetch(`${AUTH_BASE}/authorization.json`, {
    headers: headers({ Authorization: `Bearer ${accessToken}` }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Basecamp identity fetch failed (${res.status}): ${body.slice(0, 300)}`);
  }
  return res.json();
}

// Authenticated GET that also surfaces the Link rel="next" pagination cursor.
async function authedGet(url, accessToken) {
  const r = await bcFetch(url, { headers: headers({ Authorization: `Bearer ${accessToken}` }) });
  if (!r.ok) throw new Error(`Basecamp GET failed (${r.status}): ${url}`);
  const json = await r.json();
  const link = r.headers.get('Link') || '';
  const m = link.match(/<([^>]+)>;\s*rel="next"/);
  return { json, next: m ? m[1] : null };
}

// Decide whether a person (by their own access token) may use the platform.
// Allowed if they are an internal team member (non-client) OR a member of the team project
// (e.g. Video Production). Returns { allowed, reason, errored }; `errored` is true when
// Basecamp could not be reached, so the caller can avoid locking out already-known users.
async function isTeamMember(accessToken, accountId, teamProjectId) {
  let errored = false;
  // 1) Internal team member (non-client) — from their own profile.
  try {
    const { json: profile } = await authedGet(`https://3.basecampapi.com/${accountId}/my/profile.json`, accessToken);
    if (profile && profile.client === false) return { allowed: true, reason: 'employee', errored: false };
  } catch (e) { errored = true; console.warn('[basecamp] profile check failed:', e.message); }
  // 2) Member of the team project.
  if (teamProjectId) {
    try {
      let url = `https://3.basecampapi.com/${accountId}/projects.json`;
      let pages = 0;
      while (url && pages < 25) {
        const { json, next } = await authedGet(url, accessToken);
        if (Array.isArray(json) && json.some((p) => String(p.id) === String(teamProjectId))) {
          return { allowed: true, reason: 'project', errored: false };
        }
        url = next;
        pages += 1;
      }
      return { allowed: false, reason: 'not-member', errored };
    } catch (e) { errored = true; console.warn('[basecamp] projects check failed:', e.message); }
  }
  return { allowed: false, reason: 'not-member', errored };
}

// ---- Card Table (kanban) API — all helpers take whatever token the caller provides ----
const API_BASE = 'https://3.basecampapi.com';

// Basecamp's API returns app_url links on their NEW app.basecamp.com host, but the team's
// browser sessions — and the per-account appearance setting (dark mode) — live on the
// classic 3.basecamp.com. The two are separate origins, so a link opened on app.* renders
// the default LIGHT theme even for people who set "Always dark" (Ventsi, 13.07.2026).
// Rewrite every link we hand out to the classic host; if Basecamp ever retires it, the
// old host just 302s forward and nothing breaks.
function normalizeAppUrl(url) {
  return typeof url === 'string' ? url.replace(/^https:\/\/app\.basecamp\.com\//i, 'https://3.basecamp.com/') : url;
}

async function getProject(token, account, projectId) {
  return (await authedGet(`${API_BASE}/${account}/projects/${projectId}.json`, token)).json;
}

// The signed-in person's own profile — includes name, email_address and avatar_url.
async function getMyProfile(token, account) {
  return (await authedGet(`${API_BASE}/${account}/my/profile.json`, token)).json;
}

async function getCardTable(token, account, projectId, cardTableId) {
  return (await authedGet(`${API_BASE}/${account}/buckets/${projectId}/card_tables/${cardTableId}.json`, token)).json;
}

// All cards in a column/list (follows pagination).
async function getColumnCards(token, account, projectId, listId) {
  let url = `${API_BASE}/${account}/buckets/${projectId}/card_tables/lists/${listId}/cards.json`;
  const out = [];
  while (url) {
    const { json, next } = await authedGet(url, token);
    if (Array.isArray(json)) out.push(...json);
    url = next;
  }
  return out;
}

// Move a card to another column within the same card table. POST .../card_tables/{id}/moves.json
// body { source_id: cardId, target_id: columnId, position }. Returns true on 204.
async function moveCard(token, account, projectId, cardTableId, cardId, targetColumnId, position = 0) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/card_tables/${cardTableId}/moves.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ source_id: cardId, target_id: targetColumnId, position }),
  });
  if (!r.ok && r.status !== 204) {
    const b = await r.text().catch(() => '');
    throw new Error(`Basecamp move failed (${r.status}): ${b.slice(0, 200)}`);
  }
  return true;
}

// ---- Moving a card to ANOTHER card table ("wormholes") ----
// Basecamp refuses a plain move into a column of a different card table. The only
// sanctioned route is a wormhole: a portal created ON THE SOURCE table that points at a
// column of the destination table. Dropping a card on the wormhole teleports it.
// Docs: bc3-api sections/card_table_wormholes.md + card_table_cards.md ("Move a card").
// The rules we have to live with:
//   * max 4 wormholes per card table (create returns 422 above that);
//   * the teleport is QUEUED — 204 means accepted, not arrived;
//   * the card comes out the other side with a NEW id (the old one 404s afterwards);
//   * `position` is ignored for a teleport.

// The card table payload carries its portals in `wormholes`. The destination id sits in
// different places depending on the payload version, so read it defensively.
function wormholeDestinationId(w) {
  if (!w) return null;
  const id = w.destination_recording_id || (w.destination && w.destination.id) || w.destination_id;
  return id ? String(id) : null;
}

// POST .../card_tables/{tableId}/wormholes.json  body { destination_recording_id }
async function createWormhole(token, account, projectId, cardTableId, destinationColumnId) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/card_tables/${cardTableId}/wormholes.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ destination_recording_id: destinationColumnId }),
  });
  if (!r.ok) {
    const b = await r.text().catch(() => '');
    const e = new Error(`Basecamp create wormhole failed (${r.status}): ${b.slice(0, 200)}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

// DELETE .../card_tables/wormholes/{id}.json — 204 on success.
async function deleteWormhole(token, account, projectId, wormholeId) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/card_tables/wormholes/${wormholeId}.json`, {
    method: 'DELETE',
    headers: headers({ Authorization: `Bearer ${token}` }),
  });
  if (!r.ok && r.status !== 204) {
    const b = await r.text().catch(() => '');
    throw new Error(`Basecamp delete wormhole failed (${r.status}): ${b.slice(0, 200)}`);
  }
  return true;
}

// POST .../card_tables/cards/{cardId}/moves.json  body { column_id, position }.
// `column_id` may be a normal column OR a wormhole id (that is what makes it a teleport).
//
// `position` е ПО ИЗБОР и се брои ОТ 1, не от 0. Подаден 0 връща 400 „Position out of
// bounds" и картата изобщо не се мести (закриването на КП плана се спъна точно в това —
// Венци, 22.08.2026). Затова тук минава само цяло число >= 1; всичко друго просто не се
// праща и Basecamp сам решава къде да сложи картата.
async function moveCardToColumn(token, account, projectId, cardId, columnId, position) {
  const body = { column_id: columnId };
  if (Number.isInteger(position) && position >= 1) body.position = position;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/card_tables/cards/${cardId}/moves.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok && r.status !== 204) {
    const b = await r.text().catch(() => '');
    throw new Error(`Basecamp card move failed (${r.status}): ${b.slice(0, 200)}`);
  }
  return true;
}

// Fetch a single card with its full payload (incl. `content` rich HTML + steps).
async function getCard(token, account, projectId, cardId) {
  return (await authedGet(`${API_BASE}/${account}/buckets/${projectId}/card_tables/cards/${cardId}.json`, token)).json;
}

// Всяко Basecamp recording (карта, съобщение, задача) си води списък със събития:
// кой и кога го е пипал. Картата сама по себе си казва само `updated_at`, но не и
// КОЙ я е променил — това се разбира само оттук. Няма стар текст в събитието,
// затова старата версия я пазим ние (виж pm-agent/snapshot.js).
async function getRecordingEvents(token, account, projectId, recordingId) {
  const { json } = await authedGet(
    `${API_BASE}/${account}/buckets/${projectId}/recordings/${recordingId}/events.json`, token);
  return Array.isArray(json) ? json : [];
}

// Create a card in a column/list. POST .../card_tables/lists/{listId}/cards.json
// body { title (required), content (rich HTML), due_on, notify }. Returns the created card JSON.
async function createCard(token, account, projectId, listId, { title, content, due_on, notify } = {}) {
  const body = { title };
  if (content != null) body.content = content;
  if (due_on) body.due_on = due_on;
  if (notify) body.notify = true;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/card_tables/lists/${listId}/cards.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create card failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Update a card. PUT .../card_tables/cards/{cardId}.json
// ВНИМАНИЕ: Basecamp прави ПЪЛНА замяна — каквото не пратиш, се изтрива (същото
// важи и за стъпките, виж services/bc-date-sync.js). Затова подавай `card`-а,
// който току-що си прочел, а в `fields` само това, което сменяш.
async function updateCard(token, account, projectId, card, fields = {}) {
  const body = {
    title: fields.title != null ? fields.title : card.title,
    content: fields.content != null ? fields.content : (card.content || ''),
    assignee_ids: fields.assignee_ids || (card.assignees || []).map((a) => a.id),
  };
  const due = fields.due_on !== undefined ? fields.due_on : card.due_on;
  if (due) body.due_on = due;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/card_tables/cards/${card.id}.json`, {
    method: 'PUT',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp update card failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Финалната колона на една card table. Basecamp я маркира с type
// "Kanban::Column::DoneColumn" — това е източникът на истината, защото името ѝ е
// свободно („Done", „Done - Pre-Production", „Готово"). Затова заглавието е само
// резерва и се търси СВОБОДНО в него, не с точно съвпадение.
function pickDoneColumn(lists) {
  const l = lists || [];
  return l.find((c) => /DoneColumn/i.test(c.type || ''))
    || l.find((c) => /\bdone\b|готов|приключ/i.test(c.title || ''))
    || null;
}

// Колоната „Not now" на една card table — type "Kanban::Column::NotNowColumn",
// заглавието е резерва (същата логика като pickDoneColumn).
function pickNotNowColumn(lists) {
  const l = lists || [];
  return l.find((c) => /NotNowColumn/i.test(c.type || ''))
    || l.find((c) => /not\s*now/i.test(c.title || ''))
    || null;
}

// ---- Docs & Files (vaults) — архивът на контент плановете ----
// Едно „vault" е една папка. Папките са вложени: подпапките на дадена папка се
// четат/създават на .../vaults/{id}/vaults.json, а документите в нея — на
// .../vaults/{id}/documents.json.

// Подпапките на една папка.
async function getVaultFolders(token, account, projectId, vaultId) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/vaults/${vaultId}/vaults.json`, token, 20);
}

// Нова подпапка. POST .../vaults/{vaultId}/vaults.json body { title }.
async function createVaultFolder(token, account, projectId, vaultId, title) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/vaults/${vaultId}/vaults.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title }),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create folder failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Документите в една папка.
async function getVaultDocuments(token, account, projectId, vaultId) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/vaults/${vaultId}/documents.json`, token, 40);
}

async function getDocument(token, account, projectId, documentId) {
  return (await authedGet(`${API_BASE}/${account}/buckets/${projectId}/documents/${documentId}.json`, token)).json;
}

// Качените файлове в една папка (различни от Documents — двоично съдържание).
async function getVaultUploads(token, account, projectId, vaultId) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/vaults/${vaultId}/uploads.json`, token, 40);
}

// Нов документ. POST .../vaults/{vaultId}/documents.json body { title, content, status }.
// Без status: 'active' документът остава чернова и не се вижда в папката.
async function createDocument(token, account, projectId, vaultId, { title, content }) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/vaults/${vaultId}/documents.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title, content, status: 'active' }),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create document failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// PUT .../documents/{id}.json — пълна замяна, затова title се праща винаги.
async function updateDocument(token, account, projectId, documentId, { title, content }) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/documents/${documentId}.json`, {
    method: 'PUT',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title, content }),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp update document failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Create a step (to-do) on a card. POST .../card_tables/cards/{cardId}/steps.json
async function createStep(token, account, projectId, cardId, { title, due_on, assignee_ids } = {}) {
  const body = { title };
  if (due_on) body.due_on = due_on;
  if (assignee_ids && assignee_ids.length) body.assignee_ids = assignee_ids;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/card_tables/cards/${cardId}/steps.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create step failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Everyone on a project (follows pagination). Includes `attachable_sgid` per person —
// needed for @mentions in rich text (<bc-attachment sgid="...">).
async function getProjectPeople(token, account, projectId) {
  let url = `${API_BASE}/${account}/projects/${projectId}/people.json`;
  const out = [];
  while (url) {
    const { json, next } = await authedGet(url, token);
    if (Array.isArray(json)) out.push(...json);
    url = next;
  }
  return out;
}

// ---- Read helpers за PM Agent (Фаза 0) — всичко е само GET, с пагинация ----

// Follows Link rel="next" pagination and returns the concatenated array.
// `maxPages` пази от неочаквано огромни списъци (15 елемента/страница).
async function pagedGet(url, token, maxPages = 100) {
  const out = [];
  let pages = 0;
  while (url && pages < maxPages) {
    const { json, next } = await authedGet(url, token);
    if (Array.isArray(json)) out.push(...json);
    url = next;
    pages += 1;
  }
  return out;
}

// Всички проекти, които токенът вижда (Video Production + клиентските).
async function getProjects(token, account) {
  return pagedGet(`${API_BASE}/${account}/projects.json`, token, 30);
}

// Коментарите под който и да е recording (карта, съобщение, todo...).
async function getComments(token, account, projectId, recordingId) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/recordings/${recordingId}/comments.json`, token, 40);
}

// Съобщенията от message board (най-новите първи).
async function getMessages(token, account, projectId, boardId) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/message_boards/${boardId}/messages.json`, token, 20);
}

// To-do списъците на проект (през todoset id от dock-а).
async function getTodoLists(token, account, projectId, todosetId) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/todosets/${todosetId}/todolists.json`, token, 20);
}

// To-do задачите в списък. По подразбиране само отворените; completed=true връща
// САМО завършените (Basecamp няма режим „всички наведнъж").
async function getTodos(token, account, projectId, todolistId, { completed = false } = {}) {
  const qs = completed ? '?completed=true' : '';
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/todolists/${todolistId}/todos.json${qs}`, token, 30);
}

// Нов to-do списък в todoset. POST .../todosets/{id}/todolists.json
async function createTodoList(token, account, projectId, todosetId, { name, description } = {}) {
  const body = { name };
  if (description) body.description = description;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/todosets/${todosetId}/todolists.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create todolist failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Нова to-do задача в списък. notify=true известява отговорниците (assignee_ids).
async function createTodo(token, account, projectId, todolistId, { content, description, assignee_ids, due_on, notify } = {}) {
  const body = { content };
  if (description) body.description = description;
  if (assignee_ids && assignee_ids.length) body.assignee_ids = assignee_ids;
  if (due_on) body.due_on = due_on;
  if (notify) body.notify = true;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/todolists/${todolistId}/todos.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create todo failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Групите вътре в един to-do лист (Basecamp ги връща като mini-списъци със свои
// id-та; задачите в група НЕ излизат от todos.json на родителския лист).
async function getTodoGroups(token, account, projectId, todolistId) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/todolists/${todolistId}/groups.json`, token, 10);
}

// Campfire редове (чат) — най-новите първи; по подразбиране само първите страници.
async function getCampfireLines(token, account, projectId, chatId, maxPages = 2) {
  return pagedGet(`${API_BASE}/${account}/buckets/${projectId}/chats/${chatId}/lines.json`, token, maxPages);
}

// Recordings cross-project: всички записи от даден тип (Comment/Message/Todo)
// през ВСИЧКИ проекти, сортирани по updated_at desc. Спира щом стигне запис,
// по-стар от `sinceIso` (или изчерпи maxPages). Идеално за инкрементален sync.
async function getRecordingsSince(token, account, type, sinceIso, maxPages = 30) {
  let url = `${API_BASE}/${account}/projects/recordings.json?type=${encodeURIComponent(type)}&sort=updated_at&direction=desc`;
  const out = [];
  let pages = 0;
  const since = sinceIso ? new Date(sinceIso).getTime() : 0;
  while (url && pages < maxPages) {
    const { json, next } = await authedGet(url, token);
    if (!Array.isArray(json) || !json.length) break;
    let reachedOld = false;
    for (const rec of json) {
      const at = new Date(rec.updated_at || rec.created_at || 0).getTime();
      if (since && at < since) { reachedOld = true; break; }
      out.push(rec);
    }
    if (reachedOld) break;
    url = next;
    pages += 1;
  }
  return out;
}

// Post a message to a Message Board. status:'active' publishes it immediately.
// ВАЖНО: без `subscriptions` Basecamp известява ЦЕЛИЯ проект при публикуване.
// Подаваме масив от person ids → само те са абонирани/известени ("notify: No one"
// за всички останали). Returns the created message JSON.
async function createMessage(token, account, projectId, boardId, { subject, content, subscriptions } = {}) {
  const body = { subject, content, status: 'active' };
  if (Array.isArray(subscriptions)) body.subscriptions = subscriptions;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/message_boards/${boardId}/messages.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create message failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Post a line to a Campfire chat. Content is rich text — <bc-attachment sgid>
// mentions work and notify the mentioned people (closest thing to a Ping the
// public API offers; real Pings/DMs are not exposed by Basecamp).
// Pings (в API-то „Circles“): активните Pings, в които е токенът. Не е paginated.
// Редовете се четат/пишат с getCampfireLines/createCampfireLine (bucket = id-то на Ping-а).
async function getPings(token, account) {
  const r = await bcFetch(`${API_BASE}/${account}/circles.json`, { headers: headers({ Authorization: `Bearer ${token}` }) });
  if (r.status === 403) return []; // Pings са изключени за акаунта
  if (!r.ok) throw new Error(`Basecamp pings failed (${r.status})`);
  return r.json();
}

async function createCampfireLine(token, account, projectId, chatId, content) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/chats/${chatId}/lines.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ content, content_type: 'text/html' }), // без това Pings показват <br> буквално
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp campfire line failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Comment under any recording (e.g. a message). Notifies the thread's subscribers.
async function createComment(token, account, projectId, recordingId, content) {
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/recordings/${recordingId}/comments.json`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ content }),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp create comment failed (${r.status}): ${b.slice(0, 200)}`); }
  return r.json();
}

// Replace the exact subscriber list of a recording (who gets notified about it).
// PUT subscription.json приема { subscriptions: [...ids] } за добавяне и
// { unsubscriptions: [...ids] } за махане.
async function setSubscription(token, account, projectId, recordingId, { subscriptions, unsubscriptions } = {}) {
  const body = {};
  if (Array.isArray(subscriptions) && subscriptions.length) body.subscriptions = subscriptions;
  if (Array.isArray(unsubscriptions) && unsubscriptions.length) body.unsubscriptions = unsubscriptions;
  if (!Object.keys(body).length) return true;
  const r = await bcFetch(`${API_BASE}/${account}/buckets/${projectId}/recordings/${recordingId}/subscription.json`, {
    method: 'PUT',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp subscription update failed (${r.status}): ${b.slice(0, 200)}`); }
  return true;
}

// Download a file (e.g. an attachment's `href` storage URL) as a Buffer.
// Accept */* — the shared headers() default of application/json would make the file
// server return a JSON error instead of the bytes.
async function downloadFile(token, url) {
  const r = await bcFetch(url, { headers: headers({ Authorization: `Bearer ${token}`, Accept: '*/*' }), redirect: 'follow' }, { timeoutMs: 300_000 });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`download ${r.status} ${r.headers.get('content-type') || ''} ${b.slice(0, 80)}`.trim()); }
  const buffer = Buffer.from(await r.arrayBuffer());
  return { buffer, contentType: r.headers.get('content-type') || '' };
}

// Upload raw bytes to get a fresh attachable_sgid. POST /attachments.json?name=<file>
// (rich-text attachments can't be reused across cards, so each must be re-uploaded).
async function uploadAttachment(token, account, { name, contentType, buffer }) {
  const r = await bcFetch(`${API_BASE}/${account}/attachments.json?name=${encodeURIComponent(name || 'file')}`, {
    method: 'POST',
    headers: headers({ Authorization: `Bearer ${token}`, 'Content-Type': contentType || 'application/octet-stream', 'Content-Length': String(buffer.length) }),
    body: buffer,
  }, { timeoutMs: 300_000 });
  if (!r.ok) { const b = await r.text().catch(() => ''); throw new Error(`Basecamp upload failed (${r.status}): ${b.slice(0, 150)}`); }
  return (await r.json()).attachable_sgid;
}

module.exports = {
  bcFetch,
  background,
  getBcStats,
  AUTH_BASE,
  API_BASE,
  normalizeAppUrl,
  isConfigured,
  buildAuthorizeUrl,
  exchangeCodeForToken,
  refreshAccessToken,
  getAuthorization,
  authedGet,
  isTeamMember,
  getMyProfile,
  getProject,
  getCardTable,
  getColumnCards,
  moveCard,
  wormholeDestinationId,
  createWormhole,
  deleteWormhole,
  moveCardToColumn,
  getCard,
  getRecordingEvents,
  createCard,
  updateCard,
  createStep,
  pickDoneColumn,
  pickNotNowColumn,
  getVaultFolders,
  createVaultFolder,
  getVaultDocuments,
  getVaultUploads,
  getDocument,
  createDocument,
  updateDocument,
  getProjectPeople,
  getProjects,
  getComments,
  getMessages,
  getTodoLists,
  getTodos,
  getTodoGroups,
  createTodoList,
  createTodo,
  getCampfireLines,
  getRecordingsSince,
  createMessage,
  createCampfireLine,
  getPings,
  createComment,
  setSubscription,
  downloadFile,
  uploadAttachment,
};
