// ==================== АКТИВНИ КЛИЕНТИ ====================
// Венци, 10.12.2026: едно място — основата за активните клиенти (точното име, папката
// на сървъра, видеа, интервал, реклами, статични постове, стратегия). Автоматизациите
// по-нататък ще четат оттук, за да няма разминавания в имената.
//  #/active-clients          — списъкът (всички четат)
//  #/active-clients/new      — нов клиент (само с права)
//  #/active-clients/<id>     — карта на клиента; редакция само с права
//  #/active-clients/access   — 🔒 кой може да редактира (само пълен админ)
// Правата се решават на сървъра (/api/active-clients → canEdit, isAdmin).

// 10.12.2026 (3): „Архивиран“ — с тях вече не работим (не е пауза за месец-два). Не се трият,
// не се виждат сред паузираните, връщат се с „↩ Върни“.
const AC_STATUS = { active: '🟢 Активен', paused: '⏸ На пауза', archived: '🗄 Архивиран' };
// 10.12.2026 (2): числа и за реклами / статични постове (като видеата) + бележка как точно
// се качва (напр. Altea: видео, празен ден, снимка, празен ден…). Формата е по секции.
const AC_FIELDS = {
  // ключ: [етикет, вид, подсказка]
  name: ['Име (точно както се изписва)', 'text', 'напр. Pulse Fitness'],
  aliases: ['Други изписвания (за справка)', 'text', 'напр. Пулс Фитнес, Pulse'],
  // 10.12.2026 (8): едно име за двете папки — основната в корена на сървъра (работните файлове)
  // и тази в Exported Videos (готовите видеа). Локацията е различна, името е едно и също.
  server_folder: ['Наименование на папките на сървъра', 'text', 'същото и за основната, и в Exported Videos'],
  bc_project_url: ['Basecamp проект (линк)', 'text', 'https://3.basecamp.com/…'],
  videos_per_month: ['Видеа на месец', 'number', ''],
  ads_per_month: ['Реклами на месец', 'number', ''],
  static_posts_per_month: ['Статични постове на месец', 'number', ''],
  publish_interval_days: ['Качване през (дни)', 'number', ''],
  publish_notes: ['Допълнителна информация за качване', 'area', 'напр. през ден: видео, празен ден, снимка, празен ден…'],
  ads: ['Реклами — подробно', 'area', 'какви реклами, бюджет, платформи…'],
  static_posts: ['Статични постове — подробно', 'area', 'какви, кой ги прави…'],
  strategy: ['Стратегия / специфики — какво прилагаме', 'area', ''],
  // 10.12.2026 (6): какво искаме от клиента преди контент плана — за контент криейтърите.
  info_requests: ['Изискване на информация (преди контент плана)', 'area', 'каква информация изискваме от клиента — за продукти, услуги, снимки…'],
  notes: ['Други бележки', 'area', ''],
};
// Колоните в списъка — клик по заглавие сортира (втори клик — обратно).
const AC_COLS = [
  ['name', 'Клиент'], ['status', 'Статус'], ['videos_per_month', 'Видеа/мес.'],
  ['ads_per_month', 'Реклами/мес.'], ['static_posts_per_month', 'Статични/мес.'],
  ['publish_interval_days', 'Качване'], ['server_folder', 'Папки на сървъра'],
  // 10.12.2026 (11): кога за последно е пипан клиентът — да се вижда при кого има нещо ново.
  ['updated_at', 'Последна промяна'],
  // 10.12.2026 (12): има ли разписана стратегия — сама се смята от полето, никой не я цъка.
  ['has_strategy', 'Стратегия'],
];

let _ac = { clients: [], canEdit: false, isAdmin: false, q: '', sort: 'name', dir: 1, showPaused: false, showArchived: false };

async function acLoad() {
  const r = await fetch('/api/active-clients');
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Грешка при зареждане');
  _ac.clients = (d.clients || []).map((c) => Object.assign(c, { has_strategy: String(c.strategy || '').trim() ? 1 : 0 }));
  _ac.canEdit = !!d.canEdit;
  _ac.isAdmin = !!d.isAdmin;
}

async function renderActiveClients(el, sub) {
  el.className = 'flush-top full-width'; // като Готови задачи — до 1800px (Венци, 10.12.2026)
  setBreadcrumb([]);
  el.innerHTML = '<div class="home-content-box home-content-box--wide tr-page ac-page"><div class="tr-empty">Зареждане…</div></div>';
  try { await acLoad(); }
  catch (e) { el.querySelector('.ac-page').innerHTML = '<div class="tr-empty">' + esc(e.message) + '</div>'; return; }
  const box = el.querySelector('.ac-page');
  if (sub === 'access') return _ac.isAdmin ? acRenderAccess(box) : (location.hash = '#/active-clients');
  if (sub === 'new') return _ac.canEdit ? acRenderForm(box, null) : (location.hash = '#/active-clients');
  if (sub && /^\d+$/.test(sub)) {
    const c = _ac.clients.find((x) => String(x.id) === sub);
    if (!c) { box.innerHTML = '<div class="tr-empty">Няма такъв клиент. <a href="#/active-clients">← Към списъка</a></div>'; return; }
    return acRenderForm(box, c);
  }
  acRenderList(box);
}

// 10.12.2026 (3): горе са само активните — сортирането подрежда само тях. Паузираните и
// архивираните са в отделни таблици най-долу, скрити зад бутон (Венци).
function acRenderList(box) {
  const count = (st) => _ac.clients.filter((c) => c.status === st).length;
  box.innerHTML = `
    <div class="tr-head">
      <h2>Активни клиенти</h2>
      <span class="tr-dim">${count('active')} активни · ${count('paused')} на пауза · ${count('archived')} в архива</span>
      <input type="search" id="acSearch" class="ac-search" placeholder="Търси…" value="${esc(_ac.q)}">
      <div class="ac-actions">
        ${_ac.canEdit ? '<a class="tr-apply ac-btn" href="#/active-clients/new">＋ Нов клиент</a>' : ''}
        ${_ac.isAdmin ? '<a class="tr-csv ac-btn" href="#/active-clients/access" title="Кой може да редактира и добавя">🔒 Достъп</a>' : ''}
      </div>
    </div>
    <p class="tr-dim ac-intro">Основата за активните клиенти — името тук е <strong>точното</strong> изписване, което да ползваме навсякъде (задачи, папки на сървъра, автоматизации).
      ${_ac.canEdit ? '' : 'Само определени хора могат да редактират.'}</p>
    <div id="acBody"></div>`;
  const num = (v) => (v == null ? '—' : v);
  const sorted = (list) => list.sort((x, y) => {
    const a = x[_ac.sort], b = y[_ac.sort];
    if (a == null || a === '') return (b == null || b === '') ? 0 : 1; // празните винаги най-долу
    if (b == null || b === '') return -1;
    const r = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'bg');
    return (r || String(x.name).localeCompare(String(y.name), 'bg')) * _ac.dir;
  });
  const table = (list, restore) => `<div class="tr-box ac-table-wrap"><table class="ac-table">
      <thead><tr>${AC_COLS.map(([k, label]) =>
        `<th data-k="${k}" class="ac-sort${_ac.sort === k ? ' on' : ''}">${esc(label)}${_ac.sort === k ? (_ac.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}${restore ? '<th></th>' : ''}</tr></thead>
      <tbody>${list.length ? list.map((c) => `
      <tr onclick="location.hash='#/active-clients/${c.id}'" class="${c.status !== 'active' ? 'ac-paused' : ''}">
        <td><strong>${esc(c.name)}</strong></td>
        <td>${AC_STATUS[c.status] || esc(c.status)}</td>
        <td>${num(c.videos_per_month)}</td>
        <td>${num(c.ads_per_month)}</td>
        <td>${num(c.static_posts_per_month)}</td>
        <td>${c.publish_interval_days == null ? '—' : 'през ' + c.publish_interval_days + ' дни'}${c.publish_notes ? '<div class="tr-dim ac-clip">' + esc(c.publish_notes) + '</div>' : ''}</td>
        <td><code>${esc(c.server_folder) || '—'}</code></td>
        <td class="ac-date">${c.updated_at ? new Date(c.updated_at).toLocaleDateString('bg-BG') : '—'}</td>
        <td class="ac-has" title="${c.has_strategy ? 'Има разписана стратегия' : 'Няма разписана стратегия'}">${c.has_strategy ? '✅' : '—'}</td>
        ${restore ? `<td><button class="tr-csv ac-restore" data-id="${c.id}" title="Обратно сред активните">↩ Върни</button></td>` : ''}
      </tr>`).join('') : '<tr><td colspan="' + (AC_COLS.length + (restore ? 1 : 0)) + '" class="tr-empty">Няма клиенти.</td></tr>'}</tbody>
    </table></div>`;
  const rows = () => {
    const q = _ac.q.trim().toLowerCase();
    const match = _ac.clients.filter((c) => !q || (c.name + ' ' + c.aliases + ' ' + c.server_folder).toLowerCase().includes(q));
    const of = (st) => sorted(match.filter((c) => c.status === st));
    const paused = of('paused'), archived = of('archived');
    document.getElementById('acBody').innerHTML = table(of('active'), false) + `
      <button class="tr-csv ac-toggle" data-t="showPaused">${_ac.showPaused ? '▾' : '▸'} ⏸ На пауза (${paused.length})</button>
      ${_ac.showPaused ? table(paused, false) : ''}
      <button class="tr-csv ac-toggle" data-t="showArchived">${_ac.showArchived ? '▾' : '▸'} 🗄 Архив (${archived.length})</button>
      ${_ac.showArchived ? table(archived, _ac.canEdit) : ''}`;
    document.querySelectorAll('#acBody th.ac-sort').forEach((th) => {
      th.onclick = () => { const k = th.dataset.k; _ac.dir = _ac.sort === k ? -_ac.dir : (k === 'updated_at' || k === 'has_strategy' ? -1 : 1); _ac.sort = k; rows(); }; // датата — първо най-новите
    });
    document.querySelectorAll('#acBody .ac-toggle').forEach((b) => {
      b.onclick = () => { _ac[b.dataset.t] = !_ac[b.dataset.t]; rows(); };
    });
    document.querySelectorAll('#acBody .ac-restore').forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        const r = await fetch('/api/active-clients/' + b.dataset.id + '/status', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'active' }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) return showToast(d.error || 'Грешка', 'error');
        const c = _ac.clients.find((x) => String(x.id) === b.dataset.id);
        if (c) c.status = 'active';
        showToast('Върнат сред активните', 'success');
        acRenderList(box);
      };
    });
  };
  rows();
  document.getElementById('acSearch').addEventListener('input', (e) => { _ac.q = e.target.value; rows(); });
}

function acRenderForm(box, c) {
  const isNew = !c;
  const ro = !_ac.canEdit;
  const v = (k) => (c && c[k] != null ? c[k] : '');
  const field = (k) => {
    const [label, kind, ph] = AC_FIELDS[k];
    // 10.12.2026 (9): Basecamp проектът се отваря с клик — при четене е линк вместо поле,
    // при редакция до етикета има „Отвори ↗“.
    if (k === 'bc_project_url') {
      const url = /^https:\/\//i.test(String(v(k))) ? String(v(k)) : '';
      const open = url ? ` <a class="ac-open" href="${esc(url)}" target="_blank" rel="noopener">Отвори ↗</a>` : '';
      if (ro) return `<div class="ot-f">${esc(label)}${url ? `<a class="ac-link" href="${esc(url)}" target="_blank" rel="noopener">Отвори Basecamp проекта ↗</a>` : '<span class="ac-link ac-link--empty">—</span>'}</div>`;
      return `<label class="ot-f"><span>${esc(label)}${open}</span><input type="text" id="acf_${k}" value="${esc(v(k))}" placeholder="${esc(ph)}"></label>`;
    }
    if (kind === 'area') return `<label class="ot-f ac-wide">${esc(label)}<textarea id="acf_${k}" rows="1" placeholder="${esc(ph)}"${ro ? ' readonly' : ''}>${esc(v(k))}</textarea></label>`;
    return `<label class="ot-f">${esc(label)}<input type="${kind}" id="acf_${k}" value="${esc(v(k))}" placeholder="${esc(ph)}"${kind === 'number' ? ' min="0" max="1000"' : ''}${ro ? ' readonly' : ''}></label>`;
  };
  const statusSel = `<label class="ot-f">Статус<select id="acf_status"${ro ? ' disabled' : ''}>
          ${Object.keys(AC_STATUS).map((s) => `<option value="${s}"${(v('status') || 'active') === s ? ' selected' : ''}>${AC_STATUS[s]}</option>`).join('')}
        </select></label>`;
  box.innerHTML = `
    <div class="tr-head">
      <h2>${isNew ? '＋ Нов клиент' : esc(c.name)}</h2>
      <a class="tr-csv ac-btn" href="#/active-clients">← Всички клиенти</a>
    </div>
    <div class="tr-box ac-form">
      <h3>Основни</h3>
      <div class="ac-grid ac-grid5">${field('name')}${field('aliases')}${field('bc_project_url')}${field('server_folder')}${statusSel}</div>
      <h3>Съдържание и график за качване</h3>
      <div class="ac-grid ac-grid4">${field('videos_per_month')}${field('ads_per_month')}${field('static_posts_per_month')}${field('publish_interval_days')}${field('publish_notes')}</div>
      <h3>Подробно</h3>
      <div class="ac-grid">${field('strategy')}${field('info_requests')}${field('notes')}${field('ads')}${field('static_posts')}</div>
      ${!isNew && c.updated_at ? `<p class="tr-dim">Последна промяна: ${new Date(c.updated_at).toLocaleString('bg-BG')}${c.updated_by_name ? ' — ' + esc(c.updated_by_name) : ''}</p>` : ''}
      ${ro ? '<p class="tr-dim">Само за четене — нямаш права да редактираш активните клиенти.</p>' : `
      <div class="ac-actions">
        <button class="tr-apply" id="acSave">${isNew ? 'Добави клиента' : 'Запази'}</button>
        ${!isNew && c.status === 'archived' ? '<button class="tr-csv ac-del" id="acDel">Махни от списъка</button>' : ''}
      </div>`}
    </div>`;
  // 10.12.2026 (5): текстовите полета растат според текста — всички виждат всичко без
  // да разтягат прозорчето (и при четене, и докато пише).
  box.querySelectorAll('.ac-form textarea').forEach((t) => {
    const fit = () => { t.style.height = 'auto'; t.style.height = (t.scrollHeight + 2) + 'px'; };
    t.addEventListener('input', fit);
    requestAnimationFrame(fit);
  });
  if (ro) return;
  document.getElementById('acSave').onclick = async () => {
    const body = { status: document.getElementById('acf_status').value };
    Object.keys(AC_FIELDS).forEach((k) => { body[k] = document.getElementById('acf_' + k).value; });
    const r = await fetch('/api/active-clients' + (isNew ? '' : '/' + c.id), {
      method: isNew ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return showToast(d.error || 'Грешка при запис', 'error');
    showToast(isNew ? 'Клиентът е добавен' : 'Запазено', 'success');
    location.hash = '#/active-clients';
  };
  const del = document.getElementById('acDel');
  if (del) del.onclick = async () => {
    if (!confirm('Да махна „' + c.name + '“ от активните клиенти?')) return;
    const r = await fetch('/api/active-clients/' + c.id, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return showToast(d.error || 'Грешка', 'error');
    showToast('Махнат от списъка', 'success');
    location.hash = '#/active-clients';
  };
}

async function acRenderAccess(box) {
  box.innerHTML = `
    <div class="tr-head">
      <h2>🔒 Активни клиенти — кой може да редактира</h2>
      <a class="tr-csv ac-btn" href="#/active-clients">← Всички клиенти</a>
    </div>
    <p class="tr-dim ac-intro">Всички в екипа виждат страницата. Редактират, добавят и махат клиенти само админите и отметнатите тук. Достъп дава само пълен админ.</p>
    <div class="tr-box"><div id="acPeople"><div class="tr-empty">Зареждане…</div></div></div>`;
  const r = await fetch('/api/active-clients/editors');
  const d = await r.json().catch(() => ({}));
  const wrap = document.getElementById('acPeople');
  if (!r.ok) { wrap.innerHTML = '<div class="tr-empty">' + esc(d.error || 'Грешка') + '</div>'; return; }
  wrap.innerHTML = (d.people || []).map((p) => {
    const admin = p.role === 'admin';
    return `<label class="ac-person">
      <input type="checkbox" data-id="${p.id}"${p.granted || admin ? ' checked' : ''}${admin ? ' disabled' : ''}>
      <span><strong>${esc(p.name)}</strong> <span class="tr-dim">${esc(p.position_name || '')}${admin ? ' · админ (винаги)' : ''}${p.granted && p.granted_by_name ? ' · пуснат от ' + esc(p.granted_by_name) : ''}</span></span>
    </label>`;
  }).join('') || '<div class="tr-empty">Няма хора.</div>';
  wrap.querySelectorAll('input[type=checkbox]:not([disabled])').forEach((cb) => {
    cb.onchange = async () => {
      const res = await fetch('/api/active-clients/editors/' + cb.dataset.id, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ granted: cb.checked }),
      });
      if (!res.ok) { cb.checked = !cb.checked; return showToast('Грешка при запис', 'error'); }
      showToast(cb.checked ? 'Достъпът е даден' : 'Достъпът е отнет', 'success');
    };
  });
}
