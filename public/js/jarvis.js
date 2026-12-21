// ==================== JARVIS (#/jarvis) ====================
// Венци, 21.12.2026: отварям го сутрин в офиса → сам прави анализ на Basecamp и ми
// го казва на глас + текст; мога да го спра/мютна по всяко време, да го питам с глас
// или текст и после да си прочета казаното. Само за собственика (сървърът също пази).
//
// Мозъкът: /api/agent/jarvis/* (pm-agent/jarvis.js) — снапшотът на PM агента, през
// абонамента (AI опашката), затова отговорът отнема от няколко секунди до минута.
// Гласът: speechSynthesis на браузъра — най-хубав е в Microsoft Edge (Borislav Online).

const _jv = {
  msgs: [],          // [{role:'assistant'|'user', text, at}]
  muted: false,
  busy: false,
  speakingIdx: -1,
  rec: null, chunks: [], stream: null,
  voice: null,
  autoStarted: false,
};
const JV_STORE = 'thepact-jarvis-msgs';

function jvLoad() {
  try {
    const raw = JSON.parse(localStorage.getItem(JV_STORE) || '[]');
    // Пазим само днешния разговор — утре е нов брифинг.
    const today = new Date().toDateString();
    _jv.msgs = Array.isArray(raw) ? raw.filter((m) => m && new Date(m.at).toDateString() === today) : [];
  } catch { _jv.msgs = []; }
  try { _jv.muted = localStorage.getItem('thepact-jarvis-muted') === '1'; } catch {}
}
function jvSave() {
  try { localStorage.setItem(JV_STORE, JSON.stringify(_jv.msgs.slice(-60))); } catch {}
}

function jvPickVoice() {
  if (!('speechSynthesis' in window)) return null;
  const vs = speechSynthesis.getVoices() || [];
  const bg = vs.filter((v) => /^bg/i.test(v.lang));
  _jv.voice = bg.find((v) => /borislav/i.test(v.name)) || bg.find((v) => /online|natural/i.test(v.name)) || bg[0] || null;
  return _jv.voice;
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { jvPickVoice(); jvRenderStatus(); };

async function renderJarvis(el) {
  el.className = 'flush-top full-width';
  setBreadcrumb([]);
  jvLoad();
  jvPickVoice();
  el.innerHTML = `
  <style>
    .jv-wrap{max-width:1100px;margin:0 auto;padding:24px 20px 40px;display:flex;flex-direction:column;gap:16px;min-height:calc(100vh - 80px)}
    .jv-head{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
    .jv-orb{width:64px;height:64px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#7fe3b0,#2f7d59 60%,#16352a);box-shadow:0 0 0 0 rgba(70,163,116,.6);flex:none}
    .jv-orb.speaking{animation:jvPulse 1.2s infinite}
    .jv-orb.thinking{animation:jvSpin 1.6s linear infinite;background:conic-gradient(#46a374,#16352a,#46a374)}
    .jv-orb.listening{background:radial-gradient(circle at 35% 35%,#ff9b9b,#a33c3c 60%,#3a1515);animation:jvPulse .9s infinite}
    @keyframes jvPulse{0%{box-shadow:0 0 0 0 rgba(70,163,116,.55)}70%{box-shadow:0 0 0 18px rgba(70,163,116,0)}100%{box-shadow:0 0 0 0 rgba(70,163,116,0)}}
    @keyframes jvSpin{to{transform:rotate(360deg)}}
    .jv-title{font-size:26px;font-weight:700;margin:0}
    .jv-status{font-size:14px;opacity:.75}
    .jv-ctrls{display:flex;gap:8px;flex-wrap:wrap;margin-left:auto}
    .jv-btn{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);color:#e6e6e6;border-radius:20px;padding:9px 16px;font-size:14px;font-weight:600;cursor:pointer}
    .jv-btn:hover{background:rgba(255,255,255,.13)}
    .jv-btn.primary{background:#46a374;border-color:#46a374;color:#fff}
    .jv-btn.on{background:#8c4b4b;border-color:#8c4b4b}
    .jv-btn:disabled{opacity:.45;cursor:default}
    .jv-log{flex:1;display:flex;flex-direction:column;gap:12px;background:rgba(255,255,255,.03);border-radius:15px;padding:20px;overflow-y:auto;max-height:calc(100vh - 290px);min-height:260px}
    .jv-msg{max-width:88%;padding:12px 16px;border-radius:14px;line-height:1.55;font-size:16px;white-space:pre-wrap;position:relative}
    .jv-msg.assistant{background:rgba(70,163,116,.13);border:1px solid rgba(70,163,116,.25);align-self:flex-start}
    .jv-msg.user{background:rgba(255,255,255,.08);align-self:flex-end}
    .jv-msg.speaking{border-color:#7fe3b0;box-shadow:0 0 0 1px #7fe3b0}
    .jv-meta{font-size:12px;opacity:.55;margin-top:6px;display:flex;gap:10px;align-items:center}
    .jv-meta button{background:none;border:none;color:inherit;cursor:pointer;font-size:12px;padding:0;text-decoration:underline}
    .jv-empty{opacity:.6;text-align:center;margin:auto}
    .jv-input{display:flex;gap:8px}
    .jv-input textarea{flex:1;resize:none;height:52px;border-radius:14px;background:rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.14);color:#e6e6e6;padding:12px 14px;font-size:15px;font-family:inherit}
    .jv-mic{width:52px;height:52px;border-radius:50%;font-size:22px;padding:0}
    .jv-note{font-size:12px;opacity:.6}
  </style>
  <div class="jv-wrap">
    <div class="jv-head">
      <div class="jv-orb" id="jvOrb"></div>
      <div>
        <h1 class="jv-title">Jarvis</h1>
        <div class="jv-status" id="jvStatus"></div>
      </div>
      <div class="jv-ctrls">
        <button class="jv-btn primary" id="jvBriefBtn" onclick="jvBriefing()">🔄 Нов анализ</button>
        <button class="jv-btn" id="jvStopBtn" onclick="jvStop()">⏹ Спри</button>
        <button class="jv-btn" id="jvMuteBtn" onclick="jvToggleMute()"></button>
        <button class="jv-btn" onclick="jvClear()" title="Изчисти разговора на този компютър">🗑 Изчисти</button>
      </div>
    </div>
    <div class="jv-log" id="jvLog"></div>
    <div class="jv-input">
      <button class="jv-btn jv-mic" id="jvMicBtn" onclick="jvToggleMic()" title="Говори (клик за старт, клик за край)">🎤</button>
      <textarea id="jvText" placeholder="Питай или дай задача… (Enter — изпрати, Shift+Enter — нов ред)"></textarea>
      <button class="jv-btn primary" onclick="jvSendText()">Изпрати</button>
    </div>
    <div class="jv-note" id="jvNote"></div>
  </div>`;
  const ta = document.getElementById('jvText');
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); jvSendText(); }
  });
  jvRenderLog();
  jvRenderStatus();
  // Отварям го сутрин → сам прави брифинга (веднъж на ден, ако още няма отговор днес).
  if (!_jv.msgs.some((m) => m.role === 'assistant') && !_jv.busy) jvBriefing();
}

function jvRenderStatus(text) {
  const st = document.getElementById('jvStatus');
  if (!st) return;
  const speaking = 'speechSynthesis' in window && speechSynthesis.speaking;
  const orb = document.getElementById('jvOrb');
  if (orb) {
    orb.className = 'jv-orb' + (_jv.rec ? ' listening' : _jv.busy ? ' thinking' : speaking ? ' speaking' : '');
  }
  st.textContent = text || (_jv.rec ? 'Слушам… (клик на 🎤 за край)' : _jv.busy ? 'Мисля… (до около минута)' : speaking ? 'Говоря…' : 'Готов');
  const mb = document.getElementById('jvMuteBtn');
  if (mb) { mb.textContent = _jv.muted ? '🔇 Без звук' : '🔊 Със звук'; mb.classList.toggle('on', _jv.muted); }
  const bb = document.getElementById('jvBriefBtn');
  if (bb) bb.disabled = _jv.busy;
  const mic = document.getElementById('jvMicBtn');
  if (mic) mic.classList.toggle('on', !!_jv.rec);
  const note = document.getElementById('jvNote');
  if (note) {
    note.textContent = !('speechSynthesis' in window)
      ? 'Този браузър не може да говори — текстът остава.'
      : _jv.voice ? 'Глас: ' + _jv.voice.name
      : 'Няма български глас в този браузър — отвори Jarvis в Microsoft Edge за глас (Borislav). Текстът работи навсякъде.';
  }
}

function jvRenderLog() {
  const log = document.getElementById('jvLog');
  if (!log) return;
  if (!_jv.msgs.length) {
    log.innerHTML = `<div class="jv-empty">${_jv.busy ? 'Правя анализ на Basecamp…' : 'Още няма разговор днес.'}</div>`;
    return;
  }
  log.innerHTML = _jv.msgs.map((m, i) => `
    <div class="jv-msg ${m.role}${i === _jv.speakingIdx ? ' speaking' : ''}">${esc(m.text)}
      <div class="jv-meta">${new Date(m.at).toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' })}
        ${m.role === 'assistant' ? `<button onclick="jvSpeak(${i}, true)">🔊 Пусни пак</button>` : ''}</div>
    </div>`).join('') + (_jv.busy ? '<div class="jv-msg assistant" style="opacity:.6">Мисля…</div>' : '');
  log.scrollTop = log.scrollHeight;
}

function jvPush(role, text) {
  _jv.msgs.push({ role, text, at: new Date().toISOString() });
  jvSave();
  jvRenderLog();
  return _jv.msgs.length - 1;
}

// ---------- Говорене ----------
function jvSpeak(idx, force) {
  if (!('speechSynthesis' in window)) return;
  if (_jv.muted && !force) return;
  const m = _jv.msgs[idx];
  if (!m) return;
  speechSynthesis.cancel();
  // На парчета (по ред/изречение) — дълъг текст наведнъж го реже Chrome след ~15 сек.
  const parts = String(m.text).split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  _jv.speakingIdx = idx;
  jvRenderLog();
  parts.forEach((p, k) => {
    const u = new SpeechSynthesisUtterance(p);
    u.lang = 'bg-BG';
    if (_jv.voice) u.voice = _jv.voice;
    u.rate = 1.05;
    if (k === 0) u.onstart = () => jvRenderStatus();
    if (k === parts.length - 1) u.onend = u.onerror = () => { _jv.speakingIdx = -1; jvRenderLog(); jvRenderStatus(); };
    speechSynthesis.speak(u);
  });
  jvRenderStatus();
}

function jvStop() {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  _jv.speakingIdx = -1;
  jvRenderLog();
  jvRenderStatus();
}

function jvToggleMute() {
  _jv.muted = !_jv.muted;
  try { localStorage.setItem('thepact-jarvis-muted', _jv.muted ? '1' : '0'); } catch {}
  if (_jv.muted) jvStop(); else jvRenderStatus();
}

function jvClear() {
  if (!confirm('Да изчистя ли разговора на този компютър?')) return;
  jvStop();
  _jv.msgs = [];
  jvSave();
  jvRenderLog();
}

// ---------- Мозъкът ----------
async function jvCall(path, body) {
  const r = await fetch('/api/agent/jarvis/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
  return d;
}

async function jvBriefing() {
  if (_jv.busy) return;
  _jv.busy = true; jvRenderLog(); jvRenderStatus();
  try {
    const d = await jvCall('analyze');
    _jv.busy = false;
    jvSpeak(jvPush('assistant', d.text));
  } catch (e) {
    _jv.busy = false;
    jvPush('assistant', '⚠️ Не успях да направя анализа: ' + e.message);
  } finally { _jv.busy = false; jvRenderLog(); jvRenderStatus(); }
}

async function jvAsk(text) {
  text = String(text || '').trim();
  if (!text || _jv.busy) return;
  jvStop();
  const history = _jv.msgs.slice(-12).map((m) => ({ role: m.role, text: m.text }));
  jvPush('user', text);
  _jv.busy = true; jvRenderLog(); jvRenderStatus();
  try {
    const d = await jvCall('ask', { text, history });
    _jv.busy = false;
    jvSpeak(jvPush('assistant', d.text));
  } catch (e) {
    _jv.busy = false;
    jvPush('assistant', '⚠️ Грешка: ' + e.message);
  } finally { _jv.busy = false; jvRenderLog(); jvRenderStatus(); }
}

function jvSendText() {
  const ta = document.getElementById('jvText');
  if (!ta || !ta.value.trim()) return;
  if (_jv.busy) { showToast && showToast('Изчакай — още мисля по предишното.', 'error', 3000); return; }
  const t = ta.value; ta.value = '';
  jvAsk(t);
}

// ---------- Микрофон → Whisper ----------
async function jvToggleMic() {
  if (_jv.rec) { _jv.rec.stop(); return; }
  if (_jv.busy) { showToast && showToast('Изчакай — още мисля по предишното.', 'error', 3000); return; }
  jvStop(); // говори ли — млъква, щом започнеш ти
  try {
    _jv.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    showToast && showToast('Няма достъп до микрофона: ' + e.message, 'error', 5000);
    return;
  }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
  _jv.chunks = [];
  const rec = new MediaRecorder(_jv.stream, mime ? { mimeType: mime } : undefined);
  rec.ondataavailable = (e) => { if (e.data && e.data.size) _jv.chunks.push(e.data); };
  rec.onstop = async () => {
    _jv.stream.getTracks().forEach((t) => t.stop());
    _jv.rec = null;
    const type = rec.mimeType || mime || 'audio/webm';
    const blob = new Blob(_jv.chunks, { type });
    if (blob.size < 2000) { jvRenderStatus(); return; }
    jvRenderStatus('Разпознавам речта…');
    try {
      const fd = new FormData();
      const ext = type.indexOf('mp4') > -1 ? 'm4a' : (type.indexOf('ogg') > -1 ? 'ogg' : 'webm');
      fd.append('audio', blob, 'jarvis.' + ext);
      const r = await fetch('/api/transcribe', { method: 'POST', body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      const t = String(d.text || '').trim();
      if (!t) { jvRenderStatus('Не чух нищо — опитай пак.'); return; }
      jvAsk(t);
    } catch (e) {
      showToast && showToast('Разпознаването не стана: ' + e.message, 'error', 5000);
      jvRenderStatus();
    }
  };
  _jv.rec = rec;
  rec.start();
  jvRenderStatus();
}
