// ==================== ГОТОВИ ЗАДАЧИ ====================
// Админ и мини админ виждат всички; всеки друг вижда САМО своите (13.10.2026 —
// „всеки да може да си следи колко видеа е направил"). Филтрирането е на
// сървъра (/api/task-completions/report), тук само се скрива класацията.
// Отделна страница от „Статистика" — Венци поиска да не се смесва с
// отчета по клиенти/отдели/хора (15.09.2026: „става голяма мешаница").
//
// Данни от бутона „✓ Готово" в The Pact Tools (в прозорчето на таймера) —
// изричен клик от самия човек, не автоматично засичане.
//
// „Кой още от отдела е работил" — вариант 2 от демото /demo/done-coworkers.html (избран от
// Венци): значка „👥 N" на реда разгъва кой друг ОТ СЪЩИЯ ОТДЕЛ е цъкнал по същата
// задача (14.10.2026: разни отдели по едно видео е нормално, не е застъпване), кога
// и дали преди/след; в класацията — „сам / с колега". Отдел = позицията на човека,
// закачена към Pre-Production / Production / Post-Production / Project Management
// в ⚙ Настройки на тази страница (само за пълен админ).

let _tcState = { from: null, to: null, person: null, dept: null, client: null, data: null, open: new Set() };

function tcDateStr(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function tcPreset(kind) {
  const now = new Date();
  const today = tcDateStr(now);
  if (kind === 'today') return { from: today, to: today };
  if (kind === 'week') {
    const d = new Date(now);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // понеделник
    return { from: tcDateStr(d), to: today };
  }
  if (kind === 'month') return { from: tcDateStr(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
  if (kind === 'lastmonth') {
    const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const last = new Date(now.getFullYear(), now.getMonth(), 0);
    return { from: tcDateStr(first), to: tcDateStr(last) };
  }
  const d30 = new Date(now); d30.setDate(d30.getDate() - 29);
  return { from: tcDateStr(d30), to: today };
}

function tcFmtWhen(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString('bg-BG', { day: '2-digit', month: '2-digit' }) + ' ' +
    d.toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' });
}

function tcIsFullAdmin() {
  return !!currentUser && currentUser.role === 'admin';
}

async function renderTaskCompletionsReport(el) {
  el.className = 'flush-top full-width'; // #pageContent иначе е max 1100px — кутията сама се спира на 1800px
  const mine = !currentUser || (currentUser.role !== 'admin' && currentUser.role !== 'mini_admin');
  if (!_tcState.from) Object.assign(_tcState, tcPreset('today'), { person: null, dept: null });

  el.innerHTML = `
    <div class="home-content-box home-content-box--wide tr-page tc-page">
      <div class="tr-head">
        <h2 id="tcH2">✓ ${mine ? 'Моите готови задачи' : 'Готови задачи'}</h2>
        <div class="tr-presets">
          <button class="tc-preset" data-p="today">Днес</button>
          <button class="tc-preset" data-p="week">Тази седмица</button>
          <button class="tc-preset" data-p="month">Този месец</button>
          <button class="tc-preset" data-p="lastmonth">Миналия месец</button>
          <button class="tc-preset" data-p="30">30 дни</button>
        </div>
        <div class="tr-range">
          <input type="date" id="tcFrom" value="${_tcState.from}">
          <span>—</span>
          <input type="date" id="tcTo" value="${_tcState.to}">
          <button class="tr-apply" id="tcApply">Покажи</button>
          <span id="tcTabs"></span>
          ${tcIsFullAdmin() ? '<a class="tr-csv" href="#/task-completions/settings" style="text-decoration:none" title="Цели, отсъствия, наблюдатели, капацитет, позиции → отдел (само за админ)">⚙ Настройки</a>' : ''}
        </div>
      </div>
      <p class="tr-dim" style="margin:0 0 12px">
        ${mine ? 'Виждаш само своите задачи — тези, които САМ си отбелязал с бутона „✓ Готово" в разширението.' : `Само задачите, които някой САМ е отбелязал с бутона „✓ Готово" в разширението — не автоматично
        засичане.`} „👥" показва кой още ОТ СЪЩИЯ ОТДЕЛ е цъкнал „✓ Готово" по същата задача (напр. двама монтажисти по едно видео). Видео, отбелязано от N души от един отдел, носи 1/N на всеки (двама видеографи по едно видео → по ½). Различните отдели не се делят. Данните тръгват от 10.09.2026 нататък.
      </p>
      <div class="tr-presets" id="tcDeptFilter" style="margin-bottom:12px"></div>
      <div class="tr-tiles" id="tcTiles"></div>
      <div class="tr-box" id="tcGoalsBox" style="display:none"><h3 id="tcGoalsTitle">🎯 Месечна цел</h3><div id="tcGoals"></div></div>
      <div class="tr-box" id="tcByUserBox"${mine ? ' style="display:none"' : ''}><h3 id="tcByUserTitle">Класация по човек</h3><div id="tcByUser"></div></div>
      <div class="tr-box"><h3 id="tcItemsTitle">Готови задачи</h3><div id="tcItems"></div></div>
    </div>`;

  el.querySelectorAll('.tc-preset').forEach((b) => b.addEventListener('click', () => {
    Object.assign(_tcState, tcPreset(b.dataset.p), { person: null, dept: null });
    renderTaskCompletionsReport(el);
  }));
  document.getElementById('tcApply').addEventListener('click', () => {
    _tcState.from = document.getElementById('tcFrom').value || _tcState.from;
    _tcState.to = document.getElementById('tcTo').value || _tcState.to;
    _tcState.person = null;
    _tcState.dept = null;
    renderTaskCompletionsReport(el);
  });

  await tcLoad();
}

async function tcLoad() {
  const q = '?from=' + _tcState.from + '&to=' + _tcState.to;
  const r = await fetch('/api/task-completions/report' + q);
  if (!r.ok) return;
  _tcState.data = await r.json();
  _tcState.open.clear();
  tcRenderAll();
}

function tcRenderAll() {
  // наблюдател на отдел (⚙ Настройки) вижда класацията като админа, но само за своите отдели
  const d = _tcState.data;
  if (d) {
    document.getElementById('tcByUserBox').style.display = d.mine ? 'none' : '';
    document.getElementById('tcH2').textContent = '✓ ' + (d.mine ? 'Моите готови задачи' : 'Готови задачи') +
      (d.watched && d.watched.length ? ' — ' + d.watched.join(', ') : '');
    document.getElementById('tcTabs').innerHTML = d.can_analyze
      ? '<a class="tr-csv" href="#/task-completions/analysis" style="text-decoration:none" title="Вътрешен разбор по човек и по клиент">📊 Анализ</a>' : '';
  }
  tcRenderDeptFilter();
  tcRenderTiles();
  tcRenderGoals();
  tcRenderByUser();
  tcRenderItems();
}

// ---------- филтри ----------

function tcDepartments() {
  const data = _tcState.data || {};
  const list = (data.departments || []).slice();
  // „(без отдел)" и др. — само ако реално ги има в периода
  (data.byUser || []).forEach((u) => { if (!list.includes(u.department)) list.push(u.department); });
  return list;
}

function tcVisible(row) {
  if (_tcState.dept && row.department !== _tcState.dept) return false;
  return true;
}

// Филтър по клиент (Венци, 31.12.2026: „да филтрирам видеата на всеки човек по клиент“).
// Клиентът идва от сървъра (по заглавието на картата, сверено с Активни клиенти).
function tcItemVisible(it) {
  return tcVisible(it) && (!_tcState.client || it.client === _tcState.client);
}

function tcClientSelect() {
  const counts = new Map();
  ((_tcState.data && _tcState.data.items) || []).filter(tcVisible).forEach((it) => {
    const c = it.client || '(без клиент)';
    counts.set(c, (counts.get(c) || 0) + (it.videos || 1));
  });
  if (_tcState.client && !counts.has(_tcState.client)) counts.set(_tcState.client, 0);
  const list = [...counts.keys()].sort((a, b) => a.localeCompare(b, 'bg'));
  return '<select id="tcClient" class="tc-sel" style="margin-left:8px" title="Покажи само задачите за един клиент">' +
    '<option value="">Всички клиенти</option>' +
    list.map((c) => '<option value="' + esc(c) + '"' + (_tcState.client === c ? ' selected' : '') + '>' + esc(c) + ' (' + counts.get(c) + ')</option>').join('') +
    '</select>';
}

function tcRenderDeptFilter() {
  const host = document.getElementById('tcDeptFilter');
  if (!_tcState.data) { host.innerHTML = ''; return; }
  host.innerHTML = (_tcState.data.mine ? '' : '<button class="tc-dept cr-tab tr-preset' + (!_tcState.dept ? ' active' : '') + '" data-d="">Всички отдели</button>' +
    tcDepartments().map((d) => '<button class="tc-dept cr-tab tr-preset' + (_tcState.dept === d ? ' active' : '') + '" data-d="' + esc(d) + '">' + esc(d) + '</button>').join('')) +
    tcClientSelect();
  document.getElementById('tcClient').addEventListener('change', (e) => {
    _tcState.client = e.target.value || null;
    _tcState.open.clear();
    tcRenderAll();
  });
  host.querySelectorAll('.tc-dept').forEach((b) => b.addEventListener('click', () => {
    _tcState.dept = b.dataset.d || null;
    _tcState.person = null; // смяна на отдел изчиства филтъра по конкретен човек
    _tcState.open.clear();
    tcRenderAll();
  }));
}

function tcRenderTiles() {
  const data = _tcState.data;
  const host = document.getElementById('tcTiles');
  if (!data) { host.innerHTML = ''; return; }
  const items = (data.items || []).filter(tcItemVisible);
  // уникални задачи — една задача, отбелязана от няколко души/отдела, се брои веднъж
  // КП карта (контент план) се брои като толкова задачи, колкото видеа има разписани в нея
  const byTask = new Map();
  items.forEach((it, i) => {
    const k = it.task != null ? it.task : 'i' + i;
    byTask.set(k, Math.max(byTask.get(k) || 0, it.videos || 1));
  });
  const tasks = [...byTask.values()].reduce((x, y) => x + y, 0);
  const people = new Set(items.map((it) => it.user_id)).size;
  const team = items.filter((it) => (it.others || []).length).length;
  host.innerHTML = (data.mine
    ? [['Мои готови видеа за периода', Math.round(items.reduce((x, it) => x + (it.credit || 0), 0) * 10) / 10], ['от тях с колега от отдела', team]].concat(
      ((g) => (g ? [['Моята цел за ' + tcMonthLabel() + (g.absent_days ? ' (' + g.absent_days + ' дни отсъствие)' : ''), g.target],['Изпълнено за месеца (' + g.done + ' / ' + g.target + ')', tcPct(g) + '%']] : []))(
        ((data.month && data.month.goals) || [])[0]))
    : [['Готови задачи за периода', tasks], ['Хора, отбелязали поне една', people], ['Застъпвания в отдела (2+ души по задача)', team]]
  ).map((x) => '<div class="tr-tile"><div class="tr-tile__num">' + x[1] + '</div><div class="tr-tile__label">' + x[0] + '</div></div>').join('');
}

function tcByUserFor(items) {
  const m = new Map();
  items.filter(tcItemVisible).forEach((it) => {
    const b = m.get(it.user_id) || { user_id: it.user_id, name: it.name, position: it.position, department: it.department, count: 0, credit: 0, team_count: 0 };
    b.count += it.videos || 1;
    b.credit = Math.round((b.credit + (it.credit || 0)) * 10) / 10;
    if ((it.others || []).length) b.team_count += 1;
    m.set(it.user_id, b);
  });
  return [...m.values()];
}

function tcFilterChips() {
  let html = '';
  if (_tcState.client) {
    html += ' <span class="tr-filterchip">' + esc(_tcState.client) + ' <a href="#" class="tc-clear-client" title="Махни филтъра по клиент">✕</a></span>';
  }
  if (_tcState.dept) {
    html += ' <span class="tr-filterchip">' + esc(_tcState.dept) + ' <a href="#" class="tc-clear-dept" title="Махни филтъра по отдел">✕</a></span>';
  }
  if (_tcState.person) {
    const u = ((_tcState.data && _tcState.data.byUser) || []).find((x) => x.user_id === _tcState.person);
    html += ' <span class="tr-filterchip">' + esc(u ? u.name : '') + ' <a href="#" class="tc-clear-filter" title="Махни филтъра">✕</a></span>';
  }
  return html;
}

// ---------- 🎯 месечна цел (задава се от ⚙ Настройки, само пълен админ) ----------
// Целта е месечна: броят се отметките от 1-во число на месеца на „до“ до „до“,
// независимо от избрания период.

function tcGoalOf(userId) {
  const m = _tcState.data && _tcState.data.month;
  return m ? (m.goals || []).find((g) => g.user_id === userId) : null;
}

function tcPct(g) {
  return g.target ? Math.round((g.done / g.target) * 100) : 100;
}

// „цел 40 → 34 (3 дни отсъствие)" — когато отпуска/болничен са намалили целта
function tcGoalNote(g) {
  return g.absent_days ? ' <span class="tr-dim" title="Целта е намалена спрямо работните дни, в които е бил на работа (' +
    (g.work_days - g.absent_days) + ' от ' + g.work_days + ')">(от ' + g.base_target + ' · ' + g.absent_days + ' дни отсъствие)</span>' : '';
}

function tcMonthLabel() {
  const m = _tcState.data && _tcState.data.month;
  if (!m) return '';
  const d = new Date(m.to + 'T12:00:00');
  return d.toLocaleDateString('bg-BG', { month: 'long', year: 'numeric' }) + ' (до ' +
    d.toLocaleDateString('bg-BG', { day: '2-digit', month: '2-digit' }) + ')';
}

function tcRenderGoals() {
  const box = document.getElementById('tcGoalsBox');
  const m = _tcState.data && _tcState.data.month;
  const goals = ((m && m.goals) || []).filter(tcVisible);
  // за админите целта е събрана в „Класация по човек“ (Венци, 03.12.2026)
  if (!goals.length || !_tcState.data.mine) { box.style.display = 'none'; return; }
  box.style.display = '';
  document.getElementById('tcGoalsTitle').textContent = '🎯 Месечна цел — ' + tcMonthLabel();
  document.getElementById('tcGoals').innerHTML = '<table class="admin-table tr-table"><thead><tr><th>Човек</th><th>Направени / цел</th><th style="width:45%">Изпълнение</th></tr></thead><tbody>' +
    goals.map((g) => '<tr><td><b>' + esc(g.name) + '</b></td><td>' + g.done + ' / ' + g.target + tcGoalNote(g) + '</td>' +
      '<td>' + tcGoalBar(g) + '</td></tr>').join('') + '</tbody></table>';
}

function tcGoalBar(g) {
  const pct = tcPct(g);
  return '<div style="display:flex;align-items:center;gap:8px;min-width:140px"><div style="flex:1;height:8px;border-radius:4px;background:rgba(127,127,127,.25);overflow:hidden">' +
    '<div style="height:100%;width:' + Math.min(pct, 100) + '%;background:' + (pct >= 100 ? '#2e9e5b' : '#3b82f6') + '"></div></div>' +
    '<b>' + pct + '%</b></div>';
}

// ---------- класация (+ месечната цел в същата таблица), сортира се по колона ----------
// Сортирането — Венци, 09.12.2026: „да мога да подредя по човек, позиция, отдел, готови
// задачи, месечна цел — от най-много към най-малко“. Клик върху заглавие; втори клик обръща.

const TC_SORTS = {
  name: (u) => u.name || '',
  position: (u) => u.position || '',
  department: (u) => u.department || '',
  credit: (u) => u.credit || 0,
  team: (u) => u.team_count || 0,
  goal: (u) => { const g = tcGoalOf(u.user_id); return g ? g.done : -1; },
  pct: (u) => { const g = tcGoalOf(u.user_id); return g ? g.done / (g.target || 1) : -1; },
};

function tcSortRows(rows) {
  const s = _tcState.sort || { key: 'credit', dir: -1 };
  const f = TC_SORTS[s.key] || TC_SORTS.credit;
  return rows.slice().sort((a, b) => {
    const x = f(a), y = f(b);
    const c = typeof x === 'string' ? x.localeCompare(y, 'bg') : x - y;
    return c * s.dir || (b.credit || 0) - (a.credit || 0) || String(a.name).localeCompare(String(b.name), 'bg');
  });
}

function tcTh(key, label, title) {
  const s = _tcState.sort || { key: 'credit', dir: -1 };
  const arrow = s.key === key ? (s.dir > 0 ? ' ▲' : ' ▼') : '';
  return '<th class="tc-sort" data-sort="' + key + '" style="cursor:pointer;user-select:none"' + (title ? ' title="' + title + '"' : '') + '>' + label + arrow + '</th>';
}

function tcRenderByUser() {
  const data = _tcState.data;
  // + хората с месечна цел, които още нямат отметки за периода (иначе биха изчезнали)
  // при избран клиент класацията се смята наново само от неговите задачи
  const all = _tcState.client ? tcByUserFor((data && data.items) || []) : ((data && data.byUser) || []).slice();
  ((data && data.month && data.month.goals) || []).forEach((g) => {
    if (!all.some((u) => u.user_id === g.user_id)) {
      all.push({ user_id: g.user_id, name: g.name, position: '', department: g.department, count: 0, credit: 0, team_count: 0 });
    }
  });
  const rows = tcSortRows(all.filter(tcVisible));
  const hasGoals = rows.some((u) => tcGoalOf(u.user_id));
  document.getElementById('tcByUserTitle').textContent = 'Класация по човек' + (hasGoals ? ' · 🎯 месечна цел — ' + tcMonthLabel() : '');
  const host = document.getElementById('tcByUser');
  host.innerHTML = rows.length
    ? '<table class="admin-table tr-table"><thead><tr><th>#</th>' + tcTh('name', 'Човек') + tcTh('position', 'Позиция') + tcTh('department', 'Отдел') +
      tcTh('credit', 'Готови видеа', 'Видео, отбелязано от N души от един отдел, носи 1/N на всеки. Отдолу — броят отметки.') +
      tcTh('team', 'сам / с колега', 'Колко от задачите е правил сам и колко заедно с колега от СЪЩИЯ отдел') +
      tcTh('goal', 'Месечна цел (направени / цел)', 'Месечната цел от ⚙ Настройки — броят се видеата (с разделянето) от 1-во число на месеца до датата „до“') +
      tcTh('pct', 'Изпълнение') + '</tr></thead><tbody>' +
      rows.map((u, i) => '<tr class="tc-user-row' + (_tcState.person === u.user_id ? ' cr-active' : '') + '" data-u="' + u.user_id + '">' +
        '<td>' + (i + 1) + '</td><td><b>' + esc(u.name) + '</b></td>' +
        '<td>' + esc(u.position) + '</td><td>' + esc(u.department) + '</td>' +
        '<td><b>' + (u.credit || 0) + '</b>' + (u.count && u.count !== u.credit ? ' <span class="tr-dim" style="font-size:11px">(' + u.count + ' отметки)</span>' : '') + '</td>' +
        '<td class="tc-split">' + (u.count - u.team_count) + ' сам · <b>' + u.team_count + ' с колега</b></td>' +
        ((g) => (g ? '<td>' + g.done + ' / ' + g.target + tcGoalNote(g) + '</td><td>' + tcGoalBar(g) + '</td>'
          : '<td><span class="tr-dim">—</span></td><td></td>'))(tcGoalOf(u.user_id)) + '</tr>').join('') +
      '</tbody></table>'
    : '<div class="tr-empty">Никой не е отбелязал задача като готова за периода.</div>';
  host.querySelectorAll('.tc-sort').forEach((th) => th.addEventListener('click', () => {
    const s = _tcState.sort || { key: 'credit', dir: -1 };
    const key = th.dataset.sort;
    const textual = key === 'name' || key === 'position' || key === 'department';
    _tcState.sort = s.key === key ? { key, dir: -s.dir } : { key, dir: textual ? 1 : -1 };
    tcRenderByUser();
  }));
  host.querySelectorAll('.tc-user-row').forEach((row) => row.addEventListener('click', () => {
    const id = Number(row.dataset.u);
    _tcState.person = _tcState.person === id ? null : id;
    _tcState.open.clear();
    tcRenderByUser();
    tcRenderItems();
  }));
}

// ---------- списък + „👥 N" разгъване ----------

// Сортиране на списъка (Венци, 31.12.2026): клик по „Кога“, „Човек“, „Отдел“, „Задача“, „👥“;
// втори клик обръща. „Задача“ е по азбучен ред с числата като числа (Видео 2 преди Видео 10),
// така еднаквите заглавия застават едно под друго.
const TC_ITEM_SORTS = {
  when: (it) => new Date(it.occurred_at).getTime(),
  name: (it) => it.name || '',
  department: (it) => it.department || '',
  title: (it) => String(it.title || '').replace(/\s+/g, ' ').trim(),
  team: (it) => (it.others || []).length,
};

function tcSortItems(items) {
  const s = _tcState.itemSort || { key: 'when', dir: -1 };
  const f = TC_ITEM_SORTS[s.key] || TC_ITEM_SORTS.when;
  const when = TC_ITEM_SORTS.when;
  return items.slice().sort((a, b) => {
    const x = f(a), y = f(b);
    const c = typeof x === 'string' ? x.localeCompare(y, 'bg', { numeric: true, sensitivity: 'base' }) : x - y;
    return c * s.dir || when(b) - when(a);
  });
}

function tcItemTh(key, label, title) {
  const s = _tcState.itemSort || { key: 'when', dir: -1 };
  const arrow = s.key === key ? (s.dir > 0 ? ' ▲' : ' ▼') : '';
  return '<th class="tc-isort" data-isort="' + key + '" style="cursor:pointer;user-select:none"' + (title ? ' title="' + title + '"' : '') + '>' + label + arrow + '</th>';
}

function tcRenderItems() {
  const data = _tcState.data;
  const all = (data && data.items) || [];
  const items = tcSortItems(all.filter((it) => tcItemVisible(it) && (!_tcState.person || it.user_id === _tcState.person)));
  document.getElementById('tcItemsTitle').innerHTML = 'Готови задачи (' + items.length + ')' + tcFilterChips();

  let html = '<table class="admin-table tr-table"><thead><tr>' + tcItemTh('when', 'Кога') + tcItemTh('name', 'Човек') + tcItemTh('department', 'Отдел') +
    tcItemTh('title', 'Задача', 'По азбучен ред — еднаквите задачи застават една под друга') +
    tcItemTh('team', '👥', 'Кой още от същия отдел е цъкнал „✓ Готово&quot; по същата задача') + '</tr></thead><tbody>';
  items.forEach((it) => {
    const idx = all.indexOf(it);
    const others = it.others || [];
    const open = _tcState.open.has(idx);
    html += '<tr><td>' + tcFmtWhen(it.occurred_at) + '</td><td>' + esc(it.name) + '</td>' +
      '<td>' + esc(it.department) + '</td>' +
      '<td>' + (it.url ? '<a href="' + esc(it.url) + '" target="_blank">' + esc(it.title || '') + ' ↗</a>' : esc(it.title || '')) +
        (it.videos ? (/статич/i.test(it.title || '')
          ? ' <span class="tr-filterchip" title="Статични постове — брои се като толкова задачи, колкото поста има в картата">🖼 ' + it.videos + ' поста</span>'
          : ' <span class="tr-filterchip" title="Контент план — брои се като толкова задачи, колкото видеа има разписани в картата">🎬 ' + it.videos + ' видеа</span>') : '') + '</td>' +
      '<td>' + (others.length
        ? '<button class="tc-cnt' + (open ? ' open' : '') + '" data-i="' + idx + '" title="Кой още от отдела е работил по задачата. Видеото се дели между тях — на този човек носи ' + it.credit + '">👥 ' + others.length + ' · ' + it.credit + '</button>'
        : '<span class="tr-dim">—</span>') + '</td></tr>';
    if (open) {
      const mineTs = new Date(it.occurred_at).getTime();
      const everyone = others.concat([{ user_id: it.user_id, name: it.name, position: it.position, department: it.department, occurred_at: it.occurred_at, me: true }])
        .sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at));
      html += '<tr class="tc-sub"><td colspan="5"><div class="tc-sublist">' + everyone.map((p) => {
        const rel = p.me ? 'избраният' : (new Date(p.occurred_at).getTime() < mineTs ? 'преди' : 'след');
        return '<div class="tc-subrow"><span class="tc-when">' + tcFmtWhen(p.occurred_at) + ' · ' + rel + '</span>' +
          '<span class="tc-chip' + (p.me ? ' me' : '') + '">' + esc(p.name) + ' <small>' + esc(p.position) + ' · ' + esc(p.department) + '</small></span></div>';
      }).join('') + '</div></td></tr>';
    }
  });
  html += '</tbody></table>';
  document.getElementById('tcItems').innerHTML = items.length
    ? html
    : '<div class="tr-empty">Няма отбелязани задачи за периода.</div>';

  document.querySelectorAll('.tc-isort').forEach((th) => th.addEventListener('click', () => {
    const s = _tcState.itemSort || { key: 'when', dir: -1 };
    const key = th.dataset.isort;
    const textual = key === 'name' || key === 'department' || key === 'title';
    _tcState.itemSort = s.key === key ? { key, dir: -s.dir } : { key, dir: textual ? 1 : -1 };
    tcRenderItems();
  }));
  document.querySelectorAll('.tc-cnt').forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.i);
    if (_tcState.open.has(i)) _tcState.open.delete(i); else _tcState.open.add(i);
    tcRenderItems();
  }));
  document.querySelectorAll('.tc-clear-filter')
    .forEach((a) => a.addEventListener('click', (ev) => {
      ev.preventDefault(); _tcState.person = null; tcRenderByUser(); tcRenderItems();
    }));
  document.querySelectorAll('.tc-clear-client')
    .forEach((a) => a.addEventListener('click', (ev) => {
      ev.preventDefault(); _tcState.client = null; tcRenderAll();
    }));
  document.querySelectorAll('.tc-clear-dept')
    .forEach((a) => a.addEventListener('click', (ev) => {
      ev.preventDefault(); _tcState.dept = null; tcRenderAll();
    }));
}

// ---------- ⚙ Настройки (само пълен админ; сървърът също го пази) ----------

async function tcApi(method, url, body) {
  const r = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Грешка');
  return data;
}

// Отделна страница #/task-completions/settings (Венци, 09.12.2026: „да не е поп-ъп, а
// отделна страница, за да добавяме още неща там“).
async function renderTcSettings(el) {
  el.className = 'flush-top full-width';
  if (!tcIsFullAdmin()) { location.hash = '#/task-completions'; return; }
  el.innerHTML = '<div class="home-content-box home-content-box--wide tr-page tc-page" id="tcSetPage"><div class="tr-empty">Зареждам…</div></div>';
  const body = document.getElementById('tcSetPage');
  let s, ab;
  try {
    [s, ab] = await Promise.all([tcApi('GET', '/api/task-completions/settings'), tcApi('GET', '/api/task-completions/settings/absences')]);
  } catch (e) {
    body.innerHTML = '<div class="tr-empty">' + esc(e.message) + '</div>';
    return;
  }
  const deptOpts = (cur) => '<option value=""' + (!s.departments.includes(cur) ? ' selected' : '') + '>(без отдел)</option>' +
    s.departments.map((d) => '<option' + (cur === d ? ' selected' : '') + '>' + esc(d) + '</option>').join('');
  const posOpts = (cur) => '<option value="">(без позиция)</option>' +
    s.positions.map((p) => '<option value="' + p.id + '"' + (cur === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');
  const cap = s.capacity || { demand: 0, clients: [], departments: [] };

  body.innerHTML =
    '<div class="tr-head"><h2>⚙ Настройки на „Готови задачи"</h2>' +
    '<div class="tr-range"><a class="tr-csv" href="#/task-completions" style="text-decoration:none">← Към отчета</a></div></div>' +
    '<p class="tr-dim">Само за админ. Промените се пазят веднага.</p>' +

    '<div class="tr-box"><h3>📊 Капацитет по отдели</h3>' +
    '<p class="tr-dim">Нужно = сборът от видеа на месец на активните клиенти в КП-Автоматизация (без тези на пауза) — ' +
      cap.clients.length + ' клиента, ' + cap.demand + ' видеа/месец. Всяко видео минава през всеки отдел. ' +
      'Капацитет = сборът от месечните цели на хората в отдела (задават се долу, в „Хора“).</p>' +
    '<table class="admin-table tr-table"><thead><tr><th>Отдел</th><th>Капацитет</th><th>Нужно</th><th>Разлика</th><th>Хора (цел)</th><th>Без цел</th></tr></thead><tbody>' +
    cap.departments.map((d) => '<tr><td><b>' + esc(d.department) + '</b></td><td>' + d.capacity + '</td><td>' + (d.demand == null ? '<span class="tr-dim" title="За добавените отдели още няма източник за „нужно“">—</span>' : d.demand) + '</td>' +
      '<td>' + (d.diff == null ? '<span class="tr-dim">—</span>' : '<b style="color:' + (d.diff >= 0 ? '#2e9e5b' : '#e5534b') + '">' + (d.diff >= 0 ? '+' + d.diff + ' свободни' : d.diff + ' не достигат') + '</b>') + '</td>' +
      '<td>' + (d.people.map((p) => esc(p.name) + ' (' + p.target + ')').join(', ') || '<span class="tr-dim">—</span>') + '</td>' +
      '<td class="tr-dim">' + (d.without_target.map(esc).join(', ') || '—') + '</td></tr>').join('') +
    '</tbody></table>' +
    '<details style="margin-top:8px"><summary class="tr-dim">Клиентите в сметката</summary><p class="tr-dim">' +
      cap.clients.map((c) => esc(c.name) + ' — ' + c.videos).join(' · ') + '</p></details></div>' +

    '<div class="tr-box"><h3>Хора</h3>' +
    '<p class="tr-dim">Позицията е същата като в Настройки → Екип и роли — смяната тук я сменя и там. ' +
      '„Цел / месец“ е в самостоятелни видеа: видео, отбелязано от двама души от един отдел, носи по ½ на всеки. ' +
      '„Наблюдава“ — човекът вижда в „Готови задачи“ всички хора от отметнатите отдели (готови задачи, класация, месечна цел), не само себе си. ' +
      '„Анализ“ — вижда таб „📊 Анализ“ (всички хора, разбивка по клиент). Пълният админ го вижда винаги.</p>' +
    '<table class="admin-table tr-table"><thead><tr><th>Човек</th><th>Позиция</th><th>Отдел</th><th>Отметки</th><th title="Колко видеа трябва да прави на месец (празно = без цел)">Цел / месец</th><th>Наблюдава отдел</th><th title="Вижда таб „📊 Анализ“ — разбора на всички хора по клиент">Анализ</th><th>В отчета</th></tr></thead><tbody>' +
    s.people.map((p) => '<tr' + (p.active ? '' : ' class="tc-inactive"') + '><td>' + esc(p.name) + (p.active ? '' : ' <span class="tr-dim">(неактивен)</span>') + '</td>' +
      '<td><select class="tc-sel" data-person="' + p.user_id + '">' + posOpts(p.position_id) + '</select></td>' +
      '<td class="tr-dim">' + esc(p.department) + '</td><td>' + p.total + '</td>' +
      '<td><input type="number" min="0" max="10000" step="1" style="width:70px" data-target="' + p.user_id + '" value="' + (p.target || '') + '" placeholder="—"></td>' +
      '<td style="white-space:nowrap">' + s.departments.map((d) => '<label style="margin-right:8px;font-size:12px"><input type="checkbox" data-watch="' + p.user_id + '" value="' + esc(d) + '"' +
        ((p.watches || []).includes(d) ? ' checked' : '') + '> ' + esc(d) + '</label>').join('') + '</td>' +
      '<td><input type="checkbox" data-analysis="' + p.user_id + '"' + (p.analysis ? ' checked' : '') + '></td>' +
      '<td><input type="checkbox" data-show="' + p.user_id + '"' + (p.hidden ? '' : ' checked') + '></td></tr>').join('') +
    '</tbody></table></div>' +

    '<div class="tr-box"><h3>Отсъствия (отпуска, болничен…)</h3>' +
    '<p class="tr-dim">Месечната цел се намалява спрямо работните дни, в които човекът е бил на работа. Пример: цел 40, месецът има 20 работни дни, 5 дни отпуска → цел 30. Уикендите и официалните празници не се броят.</p>' +
    '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px">' +
      '<select id="tcAbsUser"><option value="">— човек —</option>' + s.people.filter((p) => p.active).map((p) => '<option value="' + p.user_id + '">' + esc(p.name) + '</option>').join('') + '</select>' +
      '<select id="tcAbsKind">' + ab.kinds.map((k) => '<option>' + esc(k) + '</option>').join('') + '</select>' +
      '<span>от</span><input type="date" id="tcAbsFrom"><span>до</span><input type="date" id="tcAbsTo">' +
      '<input type="text" id="tcAbsNote" placeholder="бележка (по желание)" maxlength="300" style="width:160px">' +
      '<button class="tr-apply" id="tcAbsAdd">+ Добави</button></div>' +
    (ab.absences.length
      ? '<table class="admin-table tr-table"><thead><tr><th>Човек</th><th>Вид</th><th>От</th><th>До</th><th>Работни дни</th><th>Бележка</th><th></th></tr></thead><tbody>' +
        ab.absences.map((a) => '<tr><td>' + esc(a.name) + '</td><td>' + esc(a.kind) + '</td><td>' + esc(a.date_from) + '</td><td>' + esc(a.date_to) + '</td>' +
          '<td>' + a.work_days + '</td><td class="tr-dim">' + esc(a.note || '') + '</td>' +
          '<td><button class="tc-modal__x" data-abs-del="' + a.id + '" title="Изтрий">✕</button></td></tr>').join('') +
        '</tbody></table>'
      : '<div class="tr-empty">Няма въведени отсъствия.</div>') + '</div>' +

    '<div class="tr-box"><h3>Отдели</h3>' +
    '<p class="tr-dim">Основните 4 са фиксирани. Нов отдел (напр. Static Design, Ad Campaigns) се добавя тук и веднага се появява в „Позиции → отдел“, във филтъра на отчета, в „Наблюдава отдел“ и в капацитета.</p>' +
    '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px">' +
      s.departments.map((d) => '<span class="tr-filterchip">' + esc(d) + ((s.base_departments || []).includes(d)
        ? ' <span class="tr-dim" style="font-size:11px">основен</span>'
        : ' <a href="#" data-dept-del="' + esc(d) + '" title="Изтрий отдела">✕</a>') + '</span>').join('') +
    '</div>' +
    '<div style="display:flex;gap:6px;align-items:center"><input type="text" id="tcDeptName" placeholder="Име на нов отдел" maxlength="60" style="width:220px">' +
      '<button class="tr-apply" id="tcDeptAdd">+ Добави отдел</button></div></div>' +

    '<div class="tr-box"><h3>Позиции → отдел</h3>' +
    '<p class="tr-dim">Позициите са същите като в Настройки → Екип и роли (една обща таблица). Нова позиция, добавена тук, се появява и там.</p>' +
    '<table class="admin-table tr-table"><thead><tr><th>Позиция</th><th>Отдел в отчета</th></tr></thead><tbody>' +
    s.positions.map((p) => '<tr><td>' + esc(p.name) + '</td><td><select class="tc-sel" data-pos="' + p.id + '">' + deptOpts(p.department) + '</select></td></tr>').join('') +
    '</tbody></table>' +
    '<div style="display:flex;gap:6px;align-items:center;margin-top:10px"><input type="text" id="tcPosName" placeholder="Име на нова позиция (напр. Дизайнер)" maxlength="100" style="width:260px">' +
      '<button class="tr-apply" id="tcPosAdd">+ Добави позиция</button></div></div>' +

    '<div class="tr-box"><h3>ℹ Как работи</h3><div class="tr-dim" style="line-height:1.6">' +
    '<p><b>Позиции</b> — длъжностите (Видеограф, Монтажист, Контент криейтър…). Пазят се в една таблица с Настройки → Екип и роли. ' +
      'На всеки човек позицията се задава в „Хора“ тук или в Екип и роли — едно и също поле.</p>' +
    '<p><b>Отдели</b> — групите в отчета. Всяка позиция се закача към един отдел в „Позиции → отдел“; човекът е в отдела на позицията си. ' +
      'Позиция без отдел = „(без отдел)“ — човекът се вижда в отчета, но не се дели с никого.</p>' +
    '<p><b>Нов човек на нова длъжност</b> (напр. дизайнер): 1) „+ Добави отдел“ → Static Design; 2) „+ Добави позиция“ → Дизайнер; ' +
      '3) в „Позиции → отдел“ закачи Дизайнер към Static Design; 4) в „Хора“ избери позиция Дизайнер на човека и му сложи цел.</p>' +
    '<p><b>Броене</b> — всяко „✓ Готово“ от разширението е една отметка. КП карта носи толкова видеа, колкото са разписани в нея; карта „Статични постове“ — толкова, колкото поста има в нея. ' +
      'Ако N души от един и същ отдел са отбелязали една задача, всеки получава 1/N. Различни отдели по едно видео не се делят.</p>' +
    '<p><b>Месечна цел</b> — в самостоятелни видеа; намалява се с отсъствията спрямо работните дни. <b>Капацитет</b> = сборът от целите в отдела срещу видеата на месец на активните клиенти в КП-Автоматизация. ' +
      'За добавените отдели „нужно“ още няма източник.</p>' +
    '<p><b>Видимост</b> — админът вижда всички; „Наблюдава отдел“ дава на човек да вижда хората от тези отдели; всички останали виждат само себе си. „В отчета“ = скрий/покажи човек.</p>' +
    '</div></div>';

  const saved = async (fn) => {
    try {
      await fn();
      if (typeof showToast === 'function') showToast('Запазено', 'success', 1500);
      const y = window.scrollY;
      await renderTcSettings(el); // отделът и капацитетът зависят от всичко — презареждаме
      window.scrollTo(0, y);
    } catch (e) {
      if (typeof showToast === 'function') showToast(e.message, 'error', 4000);
    }
  };
  document.getElementById('tcDeptAdd').addEventListener('click', () => saved(() =>
    tcApi('POST', '/api/task-completions/settings/departments', { name: document.getElementById('tcDeptName').value })));
  body.querySelectorAll('[data-dept-del]').forEach((a) => a.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (!confirm('Да изтрия ли отдел „' + a.dataset.deptDel + '“? Позициите към него стават „без отдел“.')) return;
    saved(() => tcApi('DELETE', '/api/task-completions/settings/departments/' + encodeURIComponent(a.dataset.deptDel)));
  }));
  document.getElementById('tcPosAdd').addEventListener('click', () => {
    const name = document.getElementById('tcPosName').value.trim();
    if (!name) { if (typeof showToast === 'function') showToast('Въведи име на позицията.', 'error', 3000); return; }
    saved(() => tcApi('POST', '/api/positions', { name }));
  });
  body.querySelectorAll('[data-pos]').forEach((sel) => sel.addEventListener('change', () => saved(() =>
    tcApi('PUT', '/api/task-completions/settings/positions/' + sel.dataset.pos, { department: sel.value }))));
  body.querySelectorAll('[data-person]').forEach((sel) => sel.addEventListener('change', () => saved(() =>
    tcApi('PUT', '/api/task-completions/settings/people/' + sel.dataset.person, { position_id: sel.value || null }))));
  body.querySelectorAll('[data-target]').forEach((inp) => inp.addEventListener('change', () => saved(() =>
    tcApi('PUT', '/api/task-completions/settings/people/' + inp.dataset.target, { target: inp.value === '' ? null : Number(inp.value) }))));
  body.querySelectorAll('[data-watch]').forEach((cb) => cb.addEventListener('change', () => {
    const uid = cb.dataset.watch;
    const watches = [...body.querySelectorAll('[data-watch="' + uid + '"]')].filter((x) => x.checked).map((x) => x.value);
    saved(() => tcApi('PUT', '/api/task-completions/settings/people/' + uid, { watches }));
  }));
  body.querySelectorAll('[data-analysis]').forEach((cb) => cb.addEventListener('change', () => saved(() =>
    tcApi('PUT', '/api/task-completions/settings/people/' + cb.dataset.analysis, { analysis: cb.checked }))));
  body.querySelectorAll('[data-show]').forEach((cb) => cb.addEventListener('change', () => saved(() =>
    tcApi('PUT', '/api/task-completions/settings/people/' + cb.dataset.show, { hidden: !cb.checked }))));
  document.getElementById('tcAbsFrom').addEventListener('change', (e) => {
    const to = document.getElementById('tcAbsTo');
    if (!to.value || to.value < e.target.value) to.value = e.target.value;
  });
  document.getElementById('tcAbsAdd').addEventListener('click', () => saved(() =>
    tcApi('POST', '/api/task-completions/settings/absences', {
      user_id: document.getElementById('tcAbsUser').value,
      kind: document.getElementById('tcAbsKind').value,
      date_from: document.getElementById('tcAbsFrom').value,
      date_to: document.getElementById('tcAbsTo').value,
      note: document.getElementById('tcAbsNote').value,
    })));
  body.querySelectorAll('[data-abs-del]').forEach((b) => b.addEventListener('click', () => {
    if (!confirm('Да изтрия ли това отсъствие?')) return;
    saved(() => tcApi('DELETE', '/api/task-completions/settings/absences/' + b.dataset.absDel));
  }));
}


// ==================== 📊 АНАЛИЗ ====================
// Вътрешен разбор (Венци, 31.12.2026): всеки човек за периода и колко видеа / постове /
// задачи е направил за всеки клиент. Само пълен админ + поименно пуснатите (⚙ Настройки →
// Хора → „Анализ“); сървърът също го пази (?scope=analysis → 403 без достъп).
// Числата са със същото броене като отчета: КП/статични карти = толкова, колкото видеа/поста
// има вътре; N души от един отдел по една задача → по 1/N.

const TC_KINDS = [['video', 'Видеа'], ['post', 'Постове'], ['task', 'Задачи']];
const tcR1 = (x) => Math.round(x * 10) / 10;

async function renderTcAnalysis(el) {
  el.className = 'flush-top full-width';
  if (!_tcState.from) Object.assign(_tcState, tcPreset('month'));
  el.innerHTML = `
    <div class="home-content-box home-content-box--wide tr-page tc-page">
      <div class="tr-head">
        <h2>📊 Анализ</h2>
        <div class="tr-presets">
          <button class="tc-preset" data-p="today">Днес</button>
          <button class="tc-preset" data-p="week">Тази седмица</button>
          <button class="tc-preset" data-p="month">Този месец</button>
          <button class="tc-preset" data-p="lastmonth">Миналия месец</button>
          <button class="tc-preset" data-p="30">30 дни</button>
        </div>
        <div class="tr-range">
          <input type="date" id="tcFrom" value="${_tcState.from}">
          <span>—</span>
          <input type="date" id="tcTo" value="${_tcState.to}">
          <button class="tr-apply" id="tcApply">Покажи</button>
          <a class="tr-csv" href="#/task-completions" style="text-decoration:none">← Към отчета</a>
        </div>
      </div>
      <p class="tr-dim" style="margin:0 0 12px">Вътрешен разбор — виждаш го само ти и хората с отметка „Анализ“ в ⚙ Настройки → Хора.
        Видът е по заглавието на картата: пост = статични постове (брои се всеки пост вътре), „Пост“, „Карусел“, „Постер“, „Визии“; задача = явно не е съдържание (разширение, сайт, лого, оферта…); видео = всичко останало (КП карта = колкото видеа са разписани).
        При човек: двама души от един отдел по една задача → по ½. При клиент: всяка задача се брои веднъж, без значение колко души/отдела са по нея.</p>
      <div id="tcAn"><div class="tr-empty">Зареждам…</div></div>
    </div>`;
  el.querySelectorAll('.tc-preset').forEach((b) => b.addEventListener('click', () => {
    Object.assign(_tcState, tcPreset(b.dataset.p));
    renderTcAnalysis(el);
  }));
  document.getElementById('tcApply').addEventListener('click', () => {
    _tcState.from = document.getElementById('tcFrom').value || _tcState.from;
    _tcState.to = document.getElementById('tcTo').value || _tcState.to;
    renderTcAnalysis(el);
  });

  const host = document.getElementById('tcAn');
  const r = await fetch('/api/task-completions/report?scope=analysis&from=' + _tcState.from + '&to=' + _tcState.to);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { host.innerHTML = '<div class="tr-empty">' + esc(data.error || 'Грешка') + '</div>'; return; }
  host.innerHTML = tcAnalysisHtml(data);
}

function tcAnalysisHtml(data) {
  const items = data.items || [];
  if (!items.length) return '<div class="tr-empty">Няма отбелязани задачи за периода.</div>';
  const goals = new Map(((data.month && data.month.goals) || []).map((g) => [g.user_id, g]));
  const zero = () => ({ video: 0, post: 0, task: 0 });
  const total = (o) => tcR1(o.video + o.post + o.task);
  const cells = (o) => TC_KINDS.map(([k]) => '<td>' + (o[k] ? tcR1(o[k]) : '<span class="tr-dim">—</span>') + '</td>').join('') + '<td><b>' + total(o) + '</b></td>';
  const head = (first) => '<thead><tr>' + first + TC_KINDS.map(([, l]) => '<th>' + l + '</th>').join('') + '<th>Общо</th>';

  // --- по клиент: всяка задача веднъж (група task), с нейния брой видеа/постове ---
  const tasks = new Map();
  items.forEach((it, i) => {
    const k = it.task != null ? it.task : 'i' + i;
    const t = tasks.get(k) || { client: it.client || '(без клиент)', kind: it.kind || 'task', n: 0, people: new Set() };
    t.n = Math.max(t.n, it.videos || 1);
    t.people.add(it.name);
    tasks.set(k, t);
  });
  const byClient = new Map();
  tasks.forEach((t) => {
    const c = byClient.get(t.client) || Object.assign(zero(), { people: new Set() });
    c[t.kind] += t.n;
    t.people.forEach((p) => c.people.add(p));
    byClient.set(t.client, c);
  });
  const grand = zero();
  byClient.forEach((c) => TC_KINDS.forEach(([k]) => { grand[k] += c[k]; }));
  const clientRows = [...byClient.entries()].sort((a, b) => total(b[1]) - total(a[1]) || a[0].localeCompare(b[0], 'bg'));

  // --- по човек: с деленето 1/N, и разбивка по клиент ---
  const byPerson = new Map();
  items.forEach((it) => {
    const p = byPerson.get(it.user_id) || Object.assign(zero(), { name: it.name, department: it.department, position: it.position, clients: new Map() });
    const kind = it.kind || 'task';
    p[kind] += it.credit || 0;
    const c = p.clients.get(it.client || '(без клиент)') || zero();
    c[kind] += it.credit || 0;
    p.clients.set(it.client || '(без клиент)', c);
    byPerson.set(it.user_id, p);
  });
  const people = [...byPerson.entries()].sort((a, b) => total(b[1]) - total(a[1]) || a[1].name.localeCompare(b[1].name, 'bg'));

  const tiles = [['Видеа', grand.video], ['Постове', grand.post], ['Задачи', grand.task], ['Клиенти', byClient.size], ['Хора', byPerson.size]]
    .map((x) => '<div class="tr-tile"><div class="tr-tile__num">' + tcR1(x[1]) + '</div><div class="tr-tile__label">' + x[0] + ' за периода</div></div>').join('');

  return '<div class="tr-tiles">' + tiles + '</div>' +
    '<div class="tr-box"><h3>Общо по клиенти</h3>' +
    '<table class="admin-table tr-table">' + head('<th>Клиент</th>') + '<th>Кой е работил</th></tr></thead><tbody>' +
    clientRows.map(([name, c]) => '<tr><td><b>' + esc(name) + '</b></td>' + cells(c) +
      '<td class="tr-dim">' + [...c.people].sort((a, b) => a.localeCompare(b, 'bg')).map(esc).join(', ') + '</td></tr>').join('') +
    '<tr><td><b>Общо</b></td>' + cells(grand) + '<td></td></tr></tbody></table></div>' +

    '<div class="tr-box"><h3>По човек</h3><p class="tr-dim" style="margin-top:0">Цъкни човек, за да видиш разбивката му по клиенти.</p>' +
    people.map(([uid, p]) => {
      const g = goals.get(uid);
      const goal = g ? ' · месечна цел ' + g.done + ' / ' + g.target + ' (' + tcPct(g) + '%)' : '';
      const clients = [...p.clients.entries()].sort((a, b) => total(b[1]) - total(a[1]) || a[0].localeCompare(b[0], 'bg'));
      return '<details class="tc-an-person" style="margin:6px 0;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:8px 12px">' +
        '<summary style="cursor:pointer"><b>' + esc(p.name) + '</b> <span class="tr-dim">' + esc(p.position || '') + ' · ' + esc(p.department || '') + '</span> — ' +
          TC_KINDS.map(([k, l]) => l.toLowerCase() + ' <b>' + tcR1(p[k]) + '</b>').join(', ') + ' · общо <b>' + total(p) + '</b>' +
          ' · ' + clients.length + ' клиента' + '<span class="tr-dim">' + goal + '</span></summary>' +
        '<table class="admin-table tr-table" style="margin-top:8px">' + head('<th>Клиент</th>') + '</tr></thead><tbody>' +
        clients.map(([name, c]) => '<tr><td>' + esc(name) + '</td>' + cells(c) + '</tr>').join('') +
        '</tbody></table></details>';
    }).join('') + '</div>';
}
