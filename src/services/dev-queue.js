// Dev Queue — „Basecamp задача → Claude Code" мост.
//
// Личният проект на Венци има отделен to-dos панел (settings: dev_queue_bc_project /
// dev_queue_bc_todoset). Всяка отворена задача там влиза в опашката dev_tasks —
// с изключение на листите от dev_queue_skip_lists (чисти записки, които Венци пълни
// за себе си и после сам превръща в задача). Плюс листите от dev_queue_extra_lists
// (от други панели в същия проект — напр. „Цялостно разписване на процеси"). Watcher скрипт на компютъра му тегли задачите през
// /api/dev-queue (secret header) и пуска headless Claude Code сесия с абонамента му.
// Всички Basecamp write-ове (коментари) минават оттук, през бота ThePactAlerts —
// watcher-ът никога не говори директно с Basecamp.
//
// Диалог: върне ли Claude въпрос, задачата минава в waiting_reply. Следващ коментар
// под задачата, който не е от бота, я връща в pending с reply_html — watcher-ът
// продължава СЪЩАТА сесия (claude --resume session_id). Същото важи и за
// приключени (done/error) задачи с още отворен todo (без давност): нов коментар = нова итерация.
const cron = require('node-cron');
const config = require('../config');
const { query, queryOne, execute } = require('../db/pool');
const bc = require('./basecamp');
const { getDevQueueAuth, isBotCreator } = require('./devqueue-account');

const EventEmitter = require('events');

const TZ = 'Europe/Sofia';
let running = false;

// Почти мигновен режим (19.11.2026): Basecamp webhook за личния проект → kick() →
// пълен pollOnce след кратка пауза (събира няколко събития в един полл). Ако полл
// вече върви, след него тръгва още един — събитието не се губи. Щом в опашката има
// чакаща задача, waitForWork() (long-poll-ът на watcher-а) се събужда веднага.
// Cron-ът на 2 мин остава като предпазна мрежа (изпуснат webhook, рестарт).
const bus = new EventEmitter();
bus.setMaxListeners(50);
let kickTimer = null;
let rerun = false;
let queueProject = 47742842; // кеш от loadCfg — за бърза проверка в webhook приемника

function initDevQueue() {
  try {
    cron.schedule('*/2 * * * *', () => {
      pollOnce().catch((err) => console.error('[dev-queue] poll error:', err.message));
    }, { timezone: TZ });
    console.log('  Dev Queue: active (every 2 minutes)');
  } catch (err) {
    console.log('  Dev Queue: skipped —', err.message);
  }
}

// Листи в панела, които НЕ са опашка (Венци си трупа сурови записки там и после
// сам ги превръща в задача). Настройка dev_queue_skip_lists = ID-та, разделени със запетая.
const DEFAULT_SKIP_LISTS = [10216966758]; // „Записки - Венцислав Калчев - бизнес"
// Листи ИЗВЪН панела-опашка, които също влизат в опашката (08.12.2026):
// „Цялостно разписване на процеси" в отделния панел „Процеси" — записки за процесите,
// които watcher-ът обработва в режим „процеси" (обобщение + база на PC-то, без код).
const DEFAULT_EXTRA_LISTS = [10586059115];

async function loadCfg() {
  const rows = await query(
    "SELECT key, value FROM settings WHERE key IN ('dev_queue_enabled','dev_queue_bc_project','dev_queue_bc_todoset','dev_queue_stale_minutes','dev_queue_skip_lists','dev_queue_extra_lists')"
  );
  const s = {};
  for (const r of rows) s[r.key] = r.value;
  const skip = s.dev_queue_skip_lists === undefined
    ? DEFAULT_SKIP_LISTS
    : String(s.dev_queue_skip_lists).split(',').map((x) => parseInt(x.trim())).filter(Boolean);
  const extra = s.dev_queue_extra_lists === undefined
    ? DEFAULT_EXTRA_LISTS
    : String(s.dev_queue_extra_lists).split(',').map((x) => parseInt(x.trim())).filter(Boolean);
  return {
    enabled: s.dev_queue_enabled !== 'false', // default включено
    project: parseInt(s.dev_queue_bc_project) || 47742842,       // личният проект на Венци
    todoset: parseInt(s.dev_queue_bc_todoset) || 10095785275,    // to-dos панелът-опашка
    staleMinutes: parseInt(s.dev_queue_stale_minutes) || 240,    // заседнал running → ретрай
    skipLists: new Set(skip),                                    // листи само за четене от човек
    extraLists: extra,                                           // листи от други панели в същия проект
  };
}

function kick() {
  if (kickTimer) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    if (running) { rerun = true; return; }
    pollOnce().catch((err) => console.error('[dev-queue] kick poll error:', err.message));
  }, 2000);
  if (kickTimer.unref) kickTimer.unref(); // не държи процеса жив (тестове)
}

// Webhook от Basecamp: събитие в проекта на опашката → kick. Връща true, ако е наше.
function onWebhook(bucketId) {
  if (!bucketId || Number(bucketId) !== Number(queueProject)) return false;
  kick();
  return true;
}

// Броят се и чакащите чат съобщения (Pings, 21.11.2026) — иначе daemon-ът на PC-то
// би ги вдигнал чак при пълния си цикъл на 5 мин.
async function hasPending() {
  return !!(await queryOne(
    "SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM dev_tasks WHERE status = 'pending') OR EXISTS (SELECT 1 FROM dev_chat WHERE status = 'pending' LIMIT 1)"
  ));
}

// Събуди long-poll-а на watcher-а веднага (ползва се от dev-chat при нов Ping).
function notifyWork() { bus.emit('work'); }

// Long-poll за watcher-а: true веднага щом има чакаща задача, false след ms.
async function waitForWork(ms) {
  if (await hasPending()) return true;
  return new Promise((resolve) => {
    const on = () => { clearTimeout(t); resolve(true); };
    const t = setTimeout(() => { bus.off('work', on); resolve(false); }, ms);
    bus.once('work', on);
  });
}

function isBot(comment) {
  return isBotCreator(comment.creator); // ThePactAlerts или акаунтът на личния проект
}

// Всички отворени задачи от панела: всеки лист + групите вътре в него.
// ВСЯКА грешка освен 404 на groups.json се хвърля нагоре — при частичен fetch
// НЕ бива да стигаме до auto-close стъпката с непълен списък.
async function fetchOpenTodos(auth, cfg) {
  const lists = await bc.getTodoLists(auth.token, auth.account, cfg.project, cfg.todoset);
  const out = [];
  // Допълнителни листи от други панели в същия проект. Изтрит/архивиран лист (404)
  // се прескача — неговите чакащи задачи минават през индивидуалната проверка долу.
  for (const id of cfg.extraLists || []) {
    if (lists.some((l) => Number(l.id) === Number(id))) continue;
    try {
      const { json } = await bc.authedGet(`${bc.API_BASE}/${auth.account}/buckets/${cfg.project}/todolists/${id}.json`, auth.token);
      if (json && json.id && json.status !== 'trashed') lists.push(json);
    } catch (err) {
      if (!String(err.message).includes('(404)')) throw err;
    }
  }
  for (const list of lists) {
    if (cfg.skipLists.has(Number(list.id))) continue; // лист само за записки — не е опашка
    const listName = list.title || list.name || '';
    const containers = [list];
    try {
      const groups = await bc.getTodoGroups(auth.token, auth.account, cfg.project, list.id);
      containers.push(...groups);
    } catch (err) {
      // Само 404 (лист без групи / стар акаунт) е безопасно да се игнорира.
      if (!String(err.message).includes('(404)')) throw err;
    }
    for (const c of containers) {
      const todos = await bc.getTodos(auth.token, auth.account, cfg.project, c.id);
      for (const t of todos) out.push({ todo: t, listId: list.id, listName });
    }
  }
  return out;
}

// Точният статус на конкретен todo — за проверка преди auto-close.
// Връща { exists, completed }.
async function getTodoState(auth, projectId, todoId) {
  try {
    const { json } = await bc.authedGet(`${bc.API_BASE}/${auth.account}/buckets/${projectId}/todos/${todoId}.json`, auth.token);
    return { exists: true, completed: !!json?.completed };
  } catch (err) {
    if (String(err.message).includes('(404)')) return { exists: false, completed: false };
    throw err;
  }
}

async function pollOnce() {
  if (running) return;
  running = true;
  try {
    const cfg = await loadCfg();
    queueProject = cfg.project;
    if (!cfg.enabled) return;

    // 1) Stale recovery ПЪРВО — чисто DB стъпка, работи и при паднал Basecamp/токен.
    //    stale_retries (не attempts!) брои само сривовете — диалоговите resume-и
    //    легитимно вдигат attempts и не бива да изяждат ретрая.
    const stale = await query(
      "SELECT * FROM dev_tasks WHERE status = 'running' AND updated_at < NOW() - make_interval(mins => $1)",
      [cfg.staleMinutes]
    );
    for (const task of stale) {
      if ((task.stale_retries || 0) < 1) {
        await execute(
          "UPDATE dev_tasks SET status = 'pending', stale_retries = stale_retries + 1, updated_at = NOW() WHERE id = $1",
          [task.id]);
        console.log(`[dev-queue] задача #${task.id} заседна — връщам я в опашката`);
      } else {
        await execute(
          "UPDATE dev_tasks SET status = 'error', result = 'прекъсната (watcher не върна резултат)', updated_at = NOW() WHERE id = $1",
          [task.id]);
        try {
          const auth = await getDevQueueAuth();
          await bc.createComment(auth.token, auth.account, task.bc_project_id, task.bc_todo_id,
            '<p>⚠️ Работата по задачата прекъсна два пъти, без да стигне до резултат. Ще я погледна ръчно.</p>');
        } catch (e) { console.error('[dev-queue] stale comment:', e.message); }
      }
    }

    // 1б) Записки, влезли в опашката преди листът да бъде изключен — изваждат се тихо.
    //     'ignored' не влиза в claimNext, в auto-close проверката, нито в диалога.
    if (cfg.skipLists.size) {
      const ignored = await query(
        `UPDATE dev_tasks SET status = 'ignored', result = 'лист само за записки', updated_at = NOW()
         WHERE status IN ('pending', 'waiting_reply') AND bc_list_id = ANY($1::bigint[]) RETURNING id`,
        [[...cfg.skipLists]]
      );
      if (ignored.length) console.log(`[dev-queue] ${ignored.length} записки извън опашката`);
    }

    const auth = await getDevQueueAuth();

    // 2) Нови/променени отворени задачи → pending (заглавие и notes се опресняват,
    //    докато задачата още чака — взима се актуалният текст при стартиране).
    const open = await fetchOpenTodos(auth, cfg);
    const openIds = new Set(open.map((x) => Number(x.todo.id)));
    for (const { todo: t, listId, listName } of open) {
      await execute(
        `INSERT INTO dev_tasks (bc_todo_id, bc_project_id, bc_list_id, list_name, title, notes_html, todo_url)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (bc_todo_id) DO UPDATE SET
           title = EXCLUDED.title, notes_html = EXCLUDED.notes_html,
           list_name = EXCLUDED.list_name, updated_at = NOW()
         WHERE dev_tasks.status = 'pending'`,
        [t.id, cfg.project, listId, listName, t.content || t.title || '(без заглавие)',
         t.description || '', bc.normalizeAppUrl(t.app_url || '')]
      );
    }

    // 3) Чакащи задачи, които липсват от отворените → проверка ЕДНА ПО ЕДНА срещу
    //    Basecamp преди затваряне (пази от ръбовете: архивиран лист, пагинационен
    //    таван, todo преместен другаде). Затваряме само реално completed/изтрити.
    const missing = await query(
      `SELECT * FROM dev_tasks WHERE status IN ('pending', 'waiting_reply') AND bc_project_id = $1`,
      [cfg.project]
    );
    for (const task of missing) {
      if (openIds.has(Number(task.bc_todo_id))) continue;
      try {
        const st = await getTodoState(auth, task.bc_project_id, task.bc_todo_id);
        if (!st.exists || st.completed) {
          await execute(
            "UPDATE dev_tasks SET status = 'done', result = $1, updated_at = NOW() WHERE id = $2 AND status IN ('pending','waiting_reply')",
            [st.exists ? 'затворена в Basecamp' : 'изтрита в Basecamp', task.id]);
          console.log(`[dev-queue] задача #${task.id} е ${st.exists ? 'затворена' : 'изтрита'} в Basecamp`);
        }
      } catch (e) {
        console.error(`[dev-queue] проверка на todo ${task.bc_todo_id}:`, e.message);
      }
    }

    // 4) Диалог: нови коментари (не от бота) активират задачата.
    //    - waiting_reply → отговор на въпроса ни;
    //    - done/error с още отворен todo → нова итерация по същата задача
    //      (без давност — докато todo-то е отворено, коментарът под него е поръчка;
    //      отметнатите отпадат долу чрез openIds, така броят проверки остава малък).
    //    Per-task try/catch — един лош ред не замразява останалите.
    const watchable = await query(
      `SELECT * FROM dev_tasks
       WHERE status = 'waiting_reply'
          OR status IN ('done', 'error')`
    );
    for (const task of watchable) {
      try {
        if (cfg.skipLists.has(Number(task.bc_list_id))) continue; // записка — коментар под нея не я събужда
        if (task.status !== 'waiting_reply' && !openIds.has(Number(task.bc_todo_id))) continue; // отметната/изтрита — не пипаме
        const comments = await bc.getComments(auth.token, auth.account, task.bc_project_id, task.bc_todo_id);
        const fresh = comments.filter((c) => Number(c.id) > Number(task.last_comment_id || 0) && !isBot(c));
        if (!fresh.length) continue;
        fresh.sort((a, b) => Number(a.id) - Number(b.id));
        const replyHtml = fresh.map((c) => c.content || '').join('\n<hr>\n');
        const maxId = comments.reduce((m, c) => Math.max(m, Number(c.id) || 0), 0);
        await execute(
          `UPDATE dev_tasks SET status = 'pending', reply_html = $1, last_comment_id = $2, updated_at = NOW()
           WHERE id = $3 AND status = $4`,
          [replyHtml, maxId, task.id, task.status]
        );
        console.log(`[dev-queue] коментар активира задача #${task.id} („${task.title}")`);
      } catch (e) {
        console.error(`[dev-queue] диалог за задача #${task.id}:`, e.message);
      }
    }
  } finally {
    running = false;
    hasPending().then((yes) => { if (yes) bus.emit('work'); }).catch(() => {});
    if (rerun) {
      rerun = false;
      setImmediate(() => pollOnce().catch((err) => console.error('[dev-queue] rerun poll error:', err.message)));
    }
  }
}

// Атомарно взимане на следващата чакаща задача (watcher-ът я заключва като running).
// attempts е и fencing токен: watcher-ът го връща при /comment и /complete, така
// закъснял („зомби") watcher от предишен claim не може да пипа новия.
// Стартов коментар се пуска само при чисто нова задача — не при продължение на диалог.
async function claimNext() {
  const task = await queryOne(
    `UPDATE dev_tasks SET status = 'running', attempts = attempts + 1, updated_at = NOW()
     WHERE id = (SELECT id FROM dev_tasks WHERE status = 'pending' ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`
  );
  if (!task) return null;
  if (!task.reply_html && task.attempts === 1) {
    try {
      const auth = await getDevQueueAuth();
      const c = await bc.createComment(auth.token, auth.account, task.bc_project_id, task.bc_todo_id,
        '<p>🤖 Започвам работа по задачата.</p>');
      await execute('UPDATE dev_tasks SET last_comment_id = $1 WHERE id = $2', [c.id, task.id]);
      task.last_comment_id = c.id;
    } catch (e) {
      console.error('[dev-queue] start comment:', e.message); // не блокира работата
    }
  } else if (task.reply_html) {
    // Продължение след коментар — кратко „видях" веднага, за да не се чуди дали е стигнал.
    // last_comment_id НЕ се мести: коментар от Венци, дошъл междувременно, не бива да се прескочи
    // (редовете на бота и без това се филтрират в диалога).
    try {
      const auth = await getDevQueueAuth();
      await bc.createComment(auth.token, auth.account, task.bc_project_id, task.bc_todo_id,
        '<p>🤖 Видях коментара — започвам.</p>');
    } catch (e) {
      console.error('[dev-queue] ack comment:', e.message);
    }
  }
  return task;
}

module.exports = { initDevQueue, pollOnce, claimNext, kick, onWebhook, waitForWork, notifyWork };
