'use strict';

/* ================= Capitano — منطق التطبيق ================= */

const DB_KEY = 'capitano_db_v1';
const KIDS_MAX_AGE = 15; // 15 وأقل = طفل، 16 وأكثر = كبار
const CAT_LABEL = { kids: 'طفل', adults: 'كبار' };
const MONTHS_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const DAYS_AR = ['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];

/* ---------- قاعدة البيانات ---------- */
// ترقية البيانات القديمة: سعر واحد → سعرين (أطفال/كبار) + فئة كل لاعب
function migrateDB(d) {
  let changed = false;
  d.locations.forEach(l => {
    if (l.priceKids === undefined) { l.priceKids = (l.price !== undefined && l.price !== '') ? +l.price : ''; changed = true; }
    if (l.priceAdults === undefined) { l.priceAdults = (l.price !== undefined && l.price !== '') ? +l.price : ''; changed = true; }
  });
  d.players.forEach(p => {
    if (!p.category) {
      p.category = (p.age !== '' && p.age != null && +p.age < 16) ? 'kids' : 'adults';
      changed = true;
    }
  });
  return changed;
}

function loadDB() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      d.locations = d.locations || [];
      d.players = d.players || [];
      d.subs = d.subs || [];
      d.attendance = d.attendance || {};
      if (migrateDB(d)) localStorage.setItem(DB_KEY, JSON.stringify(d));
      return d;
    }
  } catch (e) { console.warn('DB load failed', e); }
  return { locations: [], players: [], subs: [], attendance: {} };
}
let db = loadDB();
function saveDB() {
  localStorage.setItem(DB_KEY, JSON.stringify(db));
  try { localStorage.setItem('capitano_last_change', new Date().toISOString()); } catch (e) {}
  schedulePush();
}

/* ================= النسخة السحابية المشفّرة ================= */
const SYNC_KEY = 'capitano_sync_v1';
const SYNC_API = 'https://jsonblob.com/api/jsonBlob/';
const PUSH_DEBOUNCE = 3000;
const PBKDF2_ROUNDS = 150000;

let pushTimer = null, syncBusy = false, suppressPush = false, syncErrShown = false;

function syncCfg() {
  try { return JSON.parse(localStorage.getItem(SYNC_KEY)); } catch (e) { return null; }
}
function schedulePush() {
  if (suppressPush || !syncCfg()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncPush(false), PUSH_DEBOUNCE);
}

/* ---------- تشفير AES-GCM بمفتاح مشتق من رمز الحماية ---------- */
const te = new TextEncoder();
function b64(bytes) {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
function u8(b64str) { return Uint8Array.from(atob(b64str), c => c.charCodeAt(0)); }

async function deriveKey(pass, salt) {
  const km = await crypto.subtle.importKey('raw', te.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ROUNDS, hash: 'SHA-256' },
    km, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}
async function encryptJSON(pass, obj) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj)));
  return { salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}
async function decryptJSON(pass, payload) {
  const key = await deriveKey(pass, u8(payload.salt));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8(payload.iv) }, key, u8(payload.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

/* ---------- عمليات السحابة ---------- */
async function syncFetchBlob(code) {
  const res = await fetch(SYNC_API + code, { method: 'GET' });
  if (res.status === 404) throw new Error('404');
  if (!res.ok) throw new Error('http ' + res.status);
  return res.json();
}

function syncPayload(data) {
  if (!data || data.app !== 'capitano' || !data.payload) throw new Error('bad blob');
  return data.payload;
}

async function syncPush(manual) {
  const cfg = syncCfg();
  if (!cfg || syncBusy || suppressPush) return;
  syncBusy = true;
  try {
    const updatedAt = new Date().toISOString();
    const payload = await encryptJSON(cfg.pass, { db, updatedAt });
    const res = await fetch(SYNC_API + cfg.code, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: 'capitano', ver: 1, updatedAt, payload })
    });
    if (!res.ok) throw new Error('http ' + res.status);
    localStorage.setItem('capitano_last_sync', updatedAt);
    syncErrShown = false;
    const stale = $('cloudStale');
    if (stale) stale.style.display = 'none';
    renderCloudBox();
    if (manual) toast('اترفعت النسخة السحابية ☁️');
  } catch (e) {
    if (manual) toast('تعذر الرفع — اتأكد من النت وجرب تاني ⚠️');
    else if (!syncErrShown) { toast('تعذر الرفع التلقائي — هنجرب مع التعديل الجاي ⚠️'); syncErrShown = true; }
  }
  syncBusy = false;
}

async function syncCreate() {
  const pass = $('cloudPass').value;
  if (!pass || pass.length < 4) { toast('رمز الحماية لازم 4 حروف على الأقل'); return; }
  try {
    const updatedAt = new Date().toISOString();
    const payload = await encryptJSON(pass, { db, updatedAt });
    const res = await fetch(SYNC_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: 'capitano', ver: 1, updatedAt, payload })
    });
    if (!res.ok) throw new Error('http ' + res.status);
    const code = res.headers.get('X-jsonblob') || (res.headers.get('Location') || '').split('/').pop();
    if (!code) throw new Error('no code');
    localStorage.setItem(SYNC_KEY, JSON.stringify({ code, pass }));
    localStorage.setItem('capitano_last_sync', updatedAt);
    renderCloudBox();
    toast('اتعملت النسخة السحابية ☁️');
  } catch (e) { toast('تعذر إنشاء النسخة — اتأكد من النت وجرب تاني ⚠️'); }
}

async function syncLink() {
  const pass = $('cloudPass').value, code = $('cloudCode').value.trim();
  if (!pass || pass.length < 4) { toast('اكتب رمز الحماية'); return; }
  if (!code) { toast('اكتب رقم المزامنة بتاع النسخة'); return; }
  try {
    const data = await syncFetchBlob(code);
    const inner = await decryptJSON(pass, syncPayload(data));
    if (!inner || !inner.db || !Array.isArray(inner.db.players)) throw new Error('bad');
    askConfirm('ربط الجهاز', 'هيتم استبدال بيانات الجهاز ده ببيانات النسخة السحابية. متأكد؟', () => {
      localStorage.setItem(SYNC_KEY, JSON.stringify({ code, pass }));
      suppressPush = true;
      applySyncedDB(inner.db);
      suppressPush = false;
      localStorage.setItem('capitano_last_sync', data.updatedAt);
      $('cloudStale').style.display = 'none';
      renderCloudBox();
      toast('اتربط الجهاز بالسحابة ☁️');
    });
  } catch (e) {
    if (e && e.message === '404') toast('مفيش نسخة سحابية بالرقم ده ⚠️');
    else toast('رمز الحماية غلط أو مشكلة اتصال ⚠️');
  }
}

async function syncPull() {
  const cfg = syncCfg();
  if (!cfg) { toast('المزامنة مش مفعّلة على الجهاز ده'); return; }
  try {
    const data = await syncFetchBlob(cfg.code);
    const inner = await decryptJSON(cfg.pass, syncPayload(data));
    if (!inner || !inner.db || !Array.isArray(inner.db.players)) throw new Error('bad');
    askConfirm('استرجاع من السحابة', 'هيتم استبدال بيانات الجهاز ده بآخر نسخة على السحابة. متأكد؟', () => {
      suppressPush = true;
      applySyncedDB(inner.db);
      suppressPush = false;
      localStorage.setItem('capitano_last_sync', data.updatedAt);
      $('cloudStale').style.display = 'none';
      toast('اتسترجعت البيانات من السحابة ☁️');
    });
  } catch (e) {
    if (e && e.message === '404') toast('مفيش نسخة سحابية بالرقم ده ⚠️');
    else toast('رمز الحماية غلط أو مشكلة اتصال ⚠️');
  }
}

function applySyncedDB(d2) {
  db = {
    locations: d2.locations || [],
    players: d2.players || [],
    subs: d2.subs || [],
    attendance: d2.attendance || {}
  };
  migrateDB(db);
  saveDB();
  renderAll();
}

function renderCloudBox() {
  const cfg = syncCfg();
  $('cloudFormDiv').style.display = cfg ? 'none' : 'block';
  $('cloudLinkedDiv').style.display = cfg ? 'block' : 'none';
  if (cfg) {
    $('cloudCodeShow').textContent = cfg.code;
    const ls = localStorage.getItem('capitano_last_sync');
    $('cloudLastSync').textContent = ls
      ? 'آخر مزامنة: ' + new Date(ls).toLocaleString('en-GB')
      : 'لسه مفيش مزامنة — اعمل أي تعديل أو دوس "رفع دلوقتي".';
  }
}

async function cloudStaleCheck() {
  const cfg = syncCfg();
  if (!cfg) return;
  try {
    const data = await syncFetchBlob(cfg.code);
    const lastChange = localStorage.getItem('capitano_last_change');
    if (data && data.updatedAt && (!lastChange || data.updatedAt > lastChange)) {
      $('cloudStale').style.display = 'block';
    }
  } catch (e) { /* أوف لاين — نكتفي بالبيانات المحلية */ }
}

function initCloudUI() {
  $('cloudCreateBtn').addEventListener('click', syncCreate);
  $('cloudLinkBtn').addEventListener('click', syncLink);
  $('cloudPushBtn').addEventListener('click', () => syncPush(true));
  $('cloudPullBtn').addEventListener('click', syncPull);
  $('cloudStaleBtn').addEventListener('click', syncPull);
  $('cloudUnlinkBtn').addEventListener('click', () => {
    askConfirm('فصل المزامنة', 'النسخة اللي على السحابة هتفضل موجودة، بس الجهاز ده مش هيتزامن تاني. متأكد؟', () => {
      clearTimeout(pushTimer);
      suppressPush = true;
      localStorage.removeItem(SYNC_KEY);
      suppressPush = false;
      renderCloudBox();
      toast('اتفصلت المزامنة');
    });
  });
  $('cloudCopyCode').addEventListener('click', () => {
    const cfg = syncCfg();
    if (cfg) copyText(cfg.code);
  });
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- تواريخ ---------- */
function pad2(n) { return String(n).padStart(2, '0'); }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function monthStr() { return todayStr().slice(0, 7); }
function daysBetween(fromStr, toStr) { return Math.round((new Date(toStr + 'T00:00:00') - new Date(fromStr + 'T00:00:00')) / 86400000); }
function addMonths(dateStr, m) { const d = new Date(dateStr + 'T00:00:00'); d.setMonth(d.getMonth() + m); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function addDays(dateStr, n) { const d = new Date(dateStr + 'T00:00:00'); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function fmtDate(s) { if (!s) return '—'; const p = s.split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
function fmtMonth(ms) { if (!ms) return '—'; const p = ms.split('-'); return MONTHS_AR[+p[1] - 1] + ' ' + p[0]; }
function dayNameAr(dateStr) { return DAYS_AR[new Date(dateStr + 'T00:00:00').getDay()]; }

/* ---------- مساعدات ---------- */
function locById(id) { return db.locations.find(l => l.id === id); }
function locName(id) { const l = locById(id); return l ? l.name : '—'; }
function playerById(id) { return db.players.find(p => p.id === id); }

// فئة اللاعب: من حقل الفئة، أو من السن، والافتراضي كبار
function playerCat(p) {
  if (p && p.category) return p.category;
  if (p && p.age !== '' && p.age != null) return +p.age < 16 ? 'kids' : 'adults';
  return 'adults';
}
// سعر الشهر للمكان حسب الفئة
function locPriceFor(locId, cat) {
  const l = locById(locId);
  if (!l) return 0;
  return +(cat === 'kids' ? l.priceKids : l.priceAdults) || 0;
}

function playerSubs(pid) { return db.subs.filter(s => s.playerId === pid).sort((a, b) => b.start.localeCompare(a.start)); }
function activeSubOf(pid) { const ss = playerSubs(pid).filter(s => daysBetween(todayStr(), s.end) >= 0); return ss[0] || null; }

function subStatus(s) {
  const d = daysBetween(todayStr(), s.end);
  if (d < 0) return { key: 'expired', label: 'منتهي', cls: 'red' };
  if (d <= 7) return { key: 'soon', label: d === 0 ? 'بينتهي النهارده' : 'بينتهي بعد ' + d + ' يوم', cls: 'orange' };
  return { key: 'active', label: 'شغال', cls: 'green' };
}

function normPhone(p) {
  p = String(p || '').replace(/\D/g, '');
  if (p.startsWith('20')) p = '0' + p.slice(2);
  return p;
}
function telLink(p) { const n = normPhone(p); return n ? 'tel:+2' + n : null; }
function waLink(phone, text) {
  const n = normPhone(phone);
  if (!n) return null;
  return 'https://wa.me/2' + n + (text ? '?text=' + encodeURIComponent(text) : '');
}

let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

let confirmCb = null;
function askConfirm(title, msg, cb) {
  $('confirmTitle').textContent = title;
  $('confirmMsg').textContent = msg;
  confirmCb = cb;
  openModal('confirmModal');
}
$('confirmYes').addEventListener('click', () => {
  closeModal('confirmModal');
  if (confirmCb) { const cb = confirmCb; confirmCb = null; cb(); }
});

/* ---------- المودالات ---------- */
function openModal(id) { $(id).classList.add('open'); }
function closeModal(id) { $(id).classList.remove('open'); }
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => closeModal(b.dataset.close)));
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.classList.remove('open'); }));

/* ---------- التبويبات ---------- */
let currentTab = 'home';
const TAB_RENDER = { home: renderHome, players: renderPlayers, subs: renderSubs, att: renderAtt, locs: renderLocs, reports: renderReports };
function switchTab(name) {
  currentTab = name;
  document.querySelectorAll('.tab').forEach(s => s.classList.remove('active'));
  $('tab-' + name).classList.add('active');
  document.querySelectorAll('.bottom-nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $('fab').style.display = name === 'reports' ? 'none' : 'flex';
  if (TAB_RENDER[name]) TAB_RENDER[name]();
  window.scrollTo({ top: 0 });
}

/* ---------- الحالة ---------- */
let playerSearchQ = '';
let playerLocFilter = 'all';
let subFilter = 'all';

/* ================= الرئيسية ================= */
function renderHome() {
  const today = todayStr(), m = monthStr();
  const active = db.subs.filter(s => daysBetween(today, s.end) >= 0 && daysBetween(today, s.end) > 7).length;
  const soon = db.subs.filter(s => { const d = daysBetween(today, s.end); return d >= 0 && d <= 7; }).length;
  const expired = db.subs.filter(s => daysBetween(today, s.end) < 0).length;
  const monthRev = db.subs.filter(s => s.start.startsWith(m) && s.paid).reduce((a, s) => a + (+s.price || 0), 0);

  // نسبة حضور الشهر
  let pres = 0, tot = 0;
  Object.keys(db.attendance).forEach(date => {
    if (!date.startsWith(m)) return;
    Object.values(db.attendance[date]).forEach(locRec => {
      Object.values(locRec).forEach(v => { tot++; if (v === 'present') pres++; });
    });
  });
  const attRate = tot ? Math.round(pres / tot * 100) : null;

  $('statsGrid').innerHTML = [
    { num: db.players.length, lbl: 'إجمالي اللعيبة', cls: 'accent' },
    { num: active, lbl: 'اشتراكات شغالة', cls: 'green' },
    { num: soon, lbl: 'بينتهوا قريب', cls: 'orange' },
    { num: expired, lbl: 'اشتراكات منتهية', cls: 'red' },
    { num: monthRev.toLocaleString('en'), lbl: 'محصّل ' + fmtMonth(m) + ' (ج)', cls: 'green' },
    { num: attRate === null ? '—' : attRate + '%', lbl: 'نسبة الحضور الشهر ده', cls: 'accent' }
  ].map(c => `<div class="stat-card ${c.cls}"><div class="num">${c.num}</div><div class="lbl">${c.lbl}</div></div>`).join('');

  // اللعيبة حسب المكان
  if (!db.locations.length) {
    $('locCounts').innerHTML = emptyBox('📍', 'لسه مسجلتش أماكن. دوس على + وابدأ بمكان التدريب.');
  } else {
    $('locCounts').innerHTML = db.locations.map(l => {
      const n = db.players.filter(p => p.locId === l.id).length;
      return `<div class="card loc-card">
        <div class="loc-icon">📍</div>
        <div class="loc-main">
          <h3>${esc(l.name)}</h3>
          <div class="pc-meta">${l.notes ? esc(l.notes) : ''}</div>
          ${locPriceLine(l) ? `<div class="loc-price">${locPriceLine(l)}</div>` : ''}
        </div>
        <div class="loc-count"><div class="n">${n}</div><div class="t">لاعب</div></div>
      </div>`;
    }).join('');
  }

  // اشتراكات بينتهوا قريب
  const soonSubs = db.subs
    .filter(s => { const d = daysBetween(today, s.end); return d >= 0 && d <= 7; })
    .sort((a, b) => a.end.localeCompare(b.end));
  if (!soonSubs.length) {
    $('soonList').innerHTML = emptyBox('✅', 'مفيش اشتراكات بينتهوا خلال 7 أيام. كل حاجة تمام!');
  } else {
    $('soonList').innerHTML = soonSubs.map(s => {
      const p = playerById(s.playerId);
      if (!p) return '';
      const st = subStatus(s);
      const wa = waLink(p.phone, `أهلاً ${p.name} 🥊 اشتراكك في ${locName(p.locId)} بينتهي يوم ${fmtDate(s.end)}. ياريت تجدد عشان نكمل مع بعض!`);
      return `<div class="card sub-card">
        <div class="row between">
          <div class="pc-top"><h3>${esc(p.name)}</h3><span class="badge ${st.cls}">${st.label}</span></div>
          <span class="muted small">${fmtDate(s.end)}</span>
        </div>
        <div class="sub-line muted small">📍 ${esc(locName(p.locId))} • ${(+s.price || 0).toLocaleString('en')} جنيه ${s.paid ? '✅ متدفقيش' : '⚠️ لسه مدفعش'}</div>
        ${wa ? `<div class="sub-actions"><a class="btn btn-ghost btn-sm" href="${wa}" target="_blank">💬 فكره للتجديد</a></div>` : ''}
      </div>`;
    }).join('');
  }
}

function locPriceLine(l) {
  return [
    +l.priceKids ? 'أطفال: ' + (+l.priceKids).toLocaleString('en') + ' ج' : '',
    +l.priceAdults ? 'كبار: ' + (+l.priceAdults).toLocaleString('en') + ' ج' : ''
  ].filter(Boolean).join(' • ');
}

function emptyBox(icon, text) {
  return `<div class="empty"><div class="big">${icon}</div><p>${esc(text)}</p></div>`;
}

/* ================= اللعيبة ================= */
function renderPlayers() {
  // شريط الأماكن
  const chips = [`<button class="chip ${playerLocFilter === 'all' ? 'active' : ''}" data-loc="all">الكل (${db.players.length})</button>`]
    .concat(db.locations.map(l => {
      const n = db.players.filter(p => p.locId === l.id).length;
      return `<button class="chip ${playerLocFilter === l.id ? 'active' : ''}" data-loc="${l.id}">${esc(l.name)} (${n})</button>`;
    }));
  $('playerChips').innerHTML = chips.join('');
  $('playerChips').querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => { playerLocFilter = c.dataset.loc; renderPlayers(); }));

  const q = playerSearchQ.trim().toLowerCase();
  let list = db.players.slice();
  if (playerLocFilter !== 'all') list = list.filter(p => p.locId === playerLocFilter);
  if (q) list = list.filter(p =>
    (p.name || '').toLowerCase().includes(q) ||
    (p.phone || '').includes(q) ||
    (p.nationalId || '').includes(q)
  );
  list.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));

  if (!list.length) {
    $('playersList').innerHTML = emptyBox('🥊', q || playerLocFilter !== 'all' ? 'مفيش نتايج للبحث ده.' : 'لسه مفيش لعيبة. دوس على + عشان تسجل أول لاعب.');
    return;
  }

  $('playersList').innerHTML = list.map(p => {
    const sub = activeSubOf(p.id);
    const st = sub ? subStatus(sub) : null;
    const badge = st
      ? `<span class="badge ${st.cls}">${st.label}</span>`
      : `<span class="badge gray">من غير اشتراك</span>`;
    const genderIcon = p.gender === 'ذكر' ? '♂' : p.gender === 'أنثى' ? '♀' : '';
    const genderCls = p.gender === 'ذكر' ? 'blue' : p.gender === 'أنثى' ? 'orange' : 'gray';
    const catBadge = playerCat(p) === 'kids' ? `<span class="badge gray">🧒 طفل</span>` : '';
    const meta = [
      p.weight ? p.weight + ' كجم' : '',
      p.age ? p.age + ' سنة' : '',
      p.phone ? esc(p.phone) : ''
    ].filter(Boolean).join(' • ');
    const tel = telLink(p.phone);
    const wa = waLink(p.phone);
    const letter = (p.name || '؟').trim().charAt(0);
    return `<div class="card player-card" data-pid="${p.id}">
      <div class="avatar">${esc(letter)}</div>
      <div class="pc-main">
        <div class="pc-top"><h3>${esc(p.name)}</h3>${genderIcon ? `<span class="badge ${genderCls}">${genderIcon} ${esc(p.gender)}</span>` : ''}${catBadge}${badge}</div>
        <div class="pc-meta">${meta || '—'}${p.locId ? ' • 📍 ' + esc(locName(p.locId)) : ''}</div>
      </div>
      <div class="pc-actions">
        ${tel ? `<a href="${tel}" data-stop>📞</a>` : ''}
        ${wa ? `<a href="${wa}" target="_blank" data-stop>💬</a>` : ''}
      </div>
    </div>`;
  }).join('');

  $('playersList').querySelectorAll('.player-card').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.closest('[data-stop]')) return;
      openDetail(card.dataset.pid);
    });
  });
}
$('playerSearch').addEventListener('input', e => { playerSearchQ = e.target.value; renderPlayers(); });

/* ---------- مودال اللاعب ---------- */
function fillLocSelect(sel, val) {
  sel.innerHTML = `<option value="">بدون مكان</option>` +
    db.locations.map(l => `<option value="${l.id}" ${l.id === val ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
}
function openPlayerModal(pid) {
  $('playerForm').reset();
  fillLocSelect($('pLoc'), '');
  if (pid) {
    const p = playerById(pid);
    if (!p) return;
    $('playerModalTitle').textContent = 'تعديل اللاعب';
    $('pId').value = p.id;
    $('pName').value = p.name || '';
    $('pNationalId').value = p.nationalId || '';
    $('pPhone').value = p.phone || '';
    $('pGender').value = p.gender || '';
    $('pCategory').value = p.category || playerCat(p);
    $('pAge').value = p.age || '';
    $('pWeight').value = p.weight || '';
    $('pGuardian').value = p.guardian || '';
    fillLocSelect($('pLoc'), p.locId);
    $('pNotes').value = p.notes || '';
  } else {
    $('playerModalTitle').textContent = 'لاعب جديد';
    $('pId').value = '';
    $('pCategory').value = 'adults';
  }
  updateAutoSubHint();
  openModal('playerModal');
}

// السن يحدد الفئة تلقائياً (وبيتفضل قابلة للتعديل يدوي)
$('pAge').addEventListener('input', () => {
  const a = +$('pAge').value;
  if (a) $('pCategory').value = a <= KIDS_MAX_AGE ? 'kids' : 'adults';
  updateAutoSubHint();
});
['pCategory', 'pLoc', 'pAutoSub'].forEach(id => $(id).addEventListener('change', updateAutoSubHint));

function updateAutoSubHint() {
  const isNew = !$('pId').value;
  $('pAutoSubRow').style.display = isNew ? 'flex' : 'none';
  const hint = $('pAutoSubHint');
  if (!isNew) { hint.textContent = ''; return; }
  const locId = $('pLoc').value;
  const cat = $('pCategory').value || 'adults';
  if (!locId) { hint.textContent = 'لما تختار المكان هيتسجل له اشتراك شهر تلقائي بسعر المكان (لو متسجل).'; return; }
  const price = locPriceFor(locId, cat);
  if (price) hint.textContent = 'هيتسجل له اشتراك شهر تلقائي بـ ' + price.toLocaleString('en') + ' جنيه (' + CAT_LABEL[cat] + ' — ' + locName(locId) + ').';
  else hint.textContent = 'مكان "' + locName(locId) + '" مفيش سعر لفئة ' + CAT_LABEL[cat] + ' — عدّل المكان أو سجل الاشتراك يدوي.';
}

$('playerForm').addEventListener('submit', e => {
  e.preventDefault();
  const nid = $('pNationalId').value.trim();
  if (nid && !/^\d{14}$/.test(nid)) { toast('الرقم القومي لازم يكون 14 رقم'); return; }
  const id = $('pId').value;
  const data = {
    name: $('pName').value.trim(),
    nationalId: nid,
    phone: $('pPhone').value.trim(),
    gender: $('pGender').value,
    category: $('pCategory').value || 'adults',
    age: $('pAge').value ? +$('pAge').value : '',
    weight: $('pWeight').value ? +$('pWeight').value : '',
    guardian: $('pGuardian').value.trim(),
    locId: $('pLoc').value,
    notes: $('pNotes').value.trim()
  };
  if (!data.name) { toast('اكتب اسم اللاعب الأول'); return; }
  if (id) {
    Object.assign(playerById(id), data);
    toast('اتعدل ✅');
  } else {
    const p = Object.assign({ id: uid(), createdAt: todayStr() }, data);
    db.players.push(p);
    // اشتراك شهر تلقائي حسب سعر المكان وفئة اللاعب
    let autoSub = false;
    if ($('pAutoSub').checked && data.locId) {
      const price = locPriceFor(data.locId, data.category);
      if (price) {
        const today = todayStr();
        db.subs.push({ id: uid(), playerId: p.id, months: 1, start: today, end: addMonths(today, 1), price, paid: false });
        autoSub = true;
      }
    }
    toast(autoSub ? 'اتسجل اللاعب واشتراك الشهر 🥊' : 'اتسجل اللاعب 🥊');
  }
  saveDB();
  closeModal('playerModal');
  renderAll();
});

/* ---------- تفاصيل اللاعب ---------- */
function attStatsOf(pid) {
  let pres = 0, tot = 0;
  Object.values(db.attendance).forEach(locs => {
    Object.values(locs).forEach(rec => {
      if (rec[pid] !== undefined) { tot++; if (rec[pid] === 'present') pres++; }
    });
  });
  return { pres, tot, rate: tot ? Math.round(pres / tot * 100) : null };
}

function openDetail(pid) {
  const p = playerById(pid);
  if (!p) return;
  const sub = activeSubOf(pid);
  const st = sub ? subStatus(sub) : null;
  const att = attStatsOf(pid);
  const subs = playerSubs(pid);
  const tel = telLink(p.phone);
  const gTel = telLink(p.guardian);
  const waP = waLink(p.phone);
  const waG = waLink(p.guardian);

  const cell = (k, v) => `<div class="detail-cell"><div class="k">${k}</div><div class="v">${v || '—'}</div></div>`;

  $('detailTitle').textContent = p.name || 'تفاصيل';
  $('detailBody').innerHTML = `
    <div class="detail-head">
      <div class="avatar">${esc((p.name || '؟').charAt(0))}</div>
      <div>
        ${st ? `<span class="badge ${st.cls}">${st.label}</span>` : `<span class="badge gray">من غير اشتراك</span>`}
        ${p.gender ? `<span class="badge ${p.gender === 'ذكر' ? 'blue' : 'orange'}">${p.gender === 'ذكر' ? '♂ ذكر' : '♀ أنثى'}</span>` : ''}
        <span class="badge gray">${playerCat(p) === 'kids' ? '🧒 طفل' : '🧑 كبار'}</span>
        <div class="pc-meta">مسجل من ${fmtDate(p.createdAt)}</div>
      </div>
    </div>
    <div class="detail-grid">
      ${cell('الرقم القومي', esc(p.nationalId))}
      ${cell('رقم الهاتف', esc(p.phone))}
      ${cell('رقم ولي الأمر', esc(p.guardian))}
      ${cell('الميزان', p.weight ? p.weight + ' كجم' : '')}
      ${cell('السن', p.age ? p.age + ' سنة' : '')}
      ${cell('الفئة', CAT_LABEL[playerCat(p)])}
      ${cell('المكان', esc(locName(p.locId)))}
      ${cell('الحضور', att.rate === null ? '—' : att.pres + ' حضور من ' + att.tot + ' (' + att.rate + '%)')}
      ${cell('ملاحظات', esc(p.notes))}
    </div>
    <h3 style="margin-bottom:8px">الاشتراكات</h3>
    ${subs.length ? subs.map(s => {
      const ss = subStatus(s);
      return `<div class="card" style="padding:10px 14px">
        <div class="row between">
          <span>${fmtDate(s.start)} ← ${fmtDate(s.end)}</span>
          <span class="badge ${ss.cls}">${ss.label}</span>
        </div>
        <div class="pc-meta">${(+s.price || 0).toLocaleString('en')} جنيه • ${s.paid ? '✅ مدفوع' : '⚠️ مش مدفوع'}</div>
      </div>`;
    }).join('') : `<p class="muted small">لسه مفيش اشتراكات.</p>`}
    <div class="detail-actions">
      ${tel ? `<a class="btn btn-ghost" href="${tel}">📞 اتصال</a>` : ''}
      ${waP ? `<a class="btn btn-ghost" href="${waP}" target="_blank">💬 واتساب</a>` : ''}
      ${gTel ? `<a class="btn btn-ghost" href="${gTel}">👨‍👦 ولي الأمر</a>` : ''}
      ${waG ? `<a class="btn btn-ghost" href="${waG}" target="_blank">💬 واتساب ولي الأمر</a>` : ''}
      <button class="btn btn-ghost" data-edit="${p.id}">✏️ تعديل</button>
      <button class="btn btn-primary" data-addsub="${p.id}">+ اشتراك</button>
      <button class="btn btn-danger-ghost" data-delp="${p.id}">حذف اللاعب</button>
    </div>`;

  const body = $('detailBody');
  body.querySelector('[data-edit]').addEventListener('click', () => { closeModal('detailModal'); openPlayerModal(p.id); });
  body.querySelector('[data-addsub]').addEventListener('click', () => { closeModal('detailModal'); openSubModal(null, p.id); });
  body.querySelector('[data-delp]').addEventListener('click', () => {
    askConfirm('حذف اللاعب', 'متأكد إنك عايز تحذف ' + p.name + '؟ هيتحذف معاه كل اشتراكات وسجل حضوره.', () => {
      db.players = db.players.filter(x => x.id !== p.id);
      db.subs = db.subs.filter(s => s.playerId !== p.id);
      Object.keys(db.attendance).forEach(d => {
        Object.keys(db.attendance[d]).forEach(loc => { delete db.attendance[d][loc][p.id]; });
      });
      saveDB();
      closeModal('detailModal');
      renderAll();
      toast('اتحذف اللاعب');
    });
  });
  openModal('detailModal');
}

/* ================= الاشتراكات ================= */
function renderSubs() {
  const today = todayStr();
  const filters = [
    { key: 'all', lbl: 'الكل' },
    { key: 'active', lbl: 'شغالة' },
    { key: 'soon', lbl: 'بينتهوا قريب' },
    { key: 'expired', lbl: 'منتهية' },
    { key: 'unpaid', lbl: 'مش مدفوعة' }
  ];
  $('subChips').innerHTML = filters.map(f => `<button class="chip ${subFilter === f.key ? 'active' : ''}" data-f="${f.key}">${f.lbl}</button>`).join('');
  $('subChips').querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => { subFilter = c.dataset.f; renderSubs(); }));

  let list = db.subs.slice().sort((a, b) => b.start.localeCompare(a.start));
  if (subFilter === 'unpaid') list = list.filter(s => !s.paid);
  else if (subFilter !== 'all') list = list.filter(s => subStatus(s).key === subFilter);

  if (!list.length) {
    $('subsList').innerHTML = emptyBox('💳', 'مفيش اشتراكات هنا. دوس على + عشان تضيف اشتراك.');
    return;
  }

  $('subsList').innerHTML = list.map(s => {
    const p = playerById(s.playerId);
    if (!p) return '';
    const st = subStatus(s);
    const paidBadge = s.paid
      ? `<span class="badge green">✅ مدفوع</span>`
      : `<span class="badge red">⚠️ ${(+s.price || 0).toLocaleString('en')} ج لسه مدفعوش</span>`;
    const catBadge = playerCat(p) === 'kids' ? `<span class="badge gray">🧒 طفل</span>` : '';
    return `<div class="card sub-card">
      <div class="row between">
        <div class="pc-top"><h3>${esc(p.name)}</h3>${catBadge}<span class="badge ${st.cls}">${st.label}</span></div>
        <span class="muted small">📍 ${esc(locName(p.locId))}</span>
      </div>
      <div class="sub-line">${fmtDate(s.start)} ← ${fmtDate(s.end)} • ${s.months} ${s.months === 1 ? 'شهر' : s.months === 2 ? 'شهرين' : 'شهور'}</div>
      <div class="sub-line">${paidBadge}</div>
      <div class="sub-actions">
        <button class="btn btn-ghost btn-sm" data-renew="${s.id}">🔄 تجديد</button>
        ${!s.paid ? `<button class="btn btn-ghost btn-sm" data-paid="${s.id}">✅ اتدفع</button>` : ''}
        <button class="btn btn-danger-ghost btn-sm" data-delsub="${s.id}">حذف</button>
      </div>
    </div>`;
  }).join('');

  $('subsList').querySelectorAll('[data-renew]').forEach(b => b.addEventListener('click', () => renewSub(b.dataset.renew)));
  $('subsList').querySelectorAll('[data-paid]').forEach(b => b.addEventListener('click', () => {
    const s = db.subs.find(x => x.id === b.dataset.paid);
    if (s) { s.paid = true; saveDB(); renderSubs(); renderHome(); toast('تم التسجيل إنه دفع ✅'); }
  }));
  $('subsList').querySelectorAll('[data-delsub]').forEach(b => b.addEventListener('click', () => {
    askConfirm('حذف الاشتراك', 'متأكد من حذف الاشتراك ده؟', () => {
      db.subs = db.subs.filter(x => x.id !== b.dataset.delsub);
      saveDB(); renderSubs(); renderHome();
      toast('اتحذف الاشتراك');
    });
  }));
}

/* ---------- مودال الاشتراك ---------- */
let sPriceManual = false;
$('sPrice').addEventListener('input', () => { sPriceManual = true; });

function openSubModal(sid, presetPid) {
  $('subForm').reset();
  sPriceManual = false;
  $('sEndPreview').textContent = '';
  $('sCatHint').textContent = '';
  const sorted = db.players.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
  $('sPlayer').innerHTML = sorted.length
    ? sorted.map(p => `<option value="${p.id}">${esc(p.name)}${p.locId ? ' — ' + esc(locName(p.locId)) : ''}</option>`).join('')
    : `<option value="">مفيش لعيبة مسجلين</option>`;
  $('sStart').value = todayStr();
  if (sid) {
    const s = db.subs.find(x => x.id === sid);
    if (!s) return;
    $('subModalTitle').textContent = 'تعديل الاشتراك';
    sPriceManual = true; // متغيرش السعر المحفوظ
    $('sId').value = s.id;
    $('sPlayer').value = s.playerId;
    $('sMonths').value = s.months;
    $('sStart').value = s.start;
    $('sPrice').value = s.price || '';
    $('sPaid').checked = !!s.paid;
    autoPrice();
    updateEndPreview();
  } else {
    $('subModalTitle').textContent = 'اشتراك جديد';
    $('sId').value = '';
    if (presetPid) {
      $('sPlayer').value = presetPid;
      autoPrice();
    }
  }
  openModal('subModal');
}

// السعر التلقائي: سعر المكان حسب فئة اللاعب × عدد الشهور
function autoPrice() {
  const p = playerById($('sPlayer').value);
  const hint = $('sCatHint');
  if (!p) { hint.textContent = ''; return; }
  const cat = playerCat(p);
  const monthly = p.locId ? locPriceFor(p.locId, cat) : 0;
  const m = +$('sMonths').value || 1;
  if (!sPriceManual && monthly) $('sPrice').value = monthly * m;
  hint.textContent = 'فئة: ' + CAT_LABEL[cat] +
    (p.locId
      ? (monthly
        ? ' • 📍 ' + locName(p.locId) + ' — سعر الشهر: ' + monthly.toLocaleString('en') + ' ج'
        : ' • 📍 ' + locName(p.locId) + ' — مفيش سعر مسجل للفئة دي')
      : ' • من غير مكان — اكتب السعر يدوياً');
}
$('sPlayer').addEventListener('change', () => { sPriceManual = false; autoPrice(); });
$('sStart').addEventListener('change', updateEndPreview);
$('sMonths').addEventListener('change', autoPrice);

function updateEndPreview() {
  const start = $('sStart').value, m = +$('sMonths').value || 1;
  if (start) $('sEndPreview').textContent = 'بينتهي يوم: ' + fmtDate(addMonths(start, m));
}

$('subForm').addEventListener('submit', e => {
  e.preventDefault();
  const pid = $('sPlayer').value;
  if (!pid) { toast('اختار اللاعب الأول'); return; }
  const id = $('sId').value;
  const data = {
    playerId: pid,
    months: +$('sMonths').value,
    start: $('sStart').value,
    end: addMonths($('sStart').value, +$('sMonths').value),
    price: +$('sPrice').value || 0,
    paid: $('sPaid').checked
  };
  if (!data.start) { toast('اختار تاريخ البداية'); return; }
  if (id) {
    Object.assign(db.subs.find(x => x.id === id), data);
    toast('اتعدل الاشتراك ✅');
  } else {
    db.subs.push(Object.assign({ id: uid() }, data));
    toast('اتسجل الاشتراك 💳');
  }
  saveDB();
  closeModal('subModal');
  renderAll();
});

function renewSub(sid) {
  const s = db.subs.find(x => x.id === sid);
  if (!s) return;
  const p = playerById(s.playerId);
  const monthly = p && p.locId ? locPriceFor(p.locId, playerCat(p)) : 0;
  const price = monthly || +s.price || 0;
  const today = todayStr();
  const start = s.end >= today ? addDays(s.end, 1) : today;
  db.subs.push({
    id: uid(), playerId: s.playerId, months: s.months,
    start, end: addMonths(start, s.months), price, paid: false
  });
  saveDB();
  renderSubs(); renderHome();
  toast('اتجدد لحد ' + fmtDate(addMonths(start, s.months)) + ' 🔄');
}

/* ================= الحضور ================= */
function renderAtt() {
  const sel = $('attLoc');
  const prev = sel.value;
  sel.innerHTML = db.locations.length
    ? db.locations.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')
    : `<option value="">مفيش أماكن</option>`;
  if (prev && db.locations.some(l => l.id === prev)) sel.value = prev;
  if (!$('attDate').value) $('attDate').value = todayStr();
  renderAttBody();
  renderAttHistory();
}

function renderAttBody() {
  const locId = $('attLoc').value, date = $('attDate').value;
  const box = $('attBody');
  if (!locId) { box.innerHTML = emptyBox('📍', 'ضيف مكان الأول من تبويب الأماكن.'); return; }
  if (!date) { box.innerHTML = emptyBox('📅', 'اختار التاريخ.'); return; }

  const players = db.players.filter(p => p.locId === locId).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
  if (!players.length) { box.innerHTML = emptyBox('🥊', 'مفيش لعيبة مسجلين في المكان ده.'); return; }

  const rec = (db.attendance[date] && db.attendance[date][locId]) || {};
  const pres = players.filter(p => rec[p.id] === 'present').length;
  const abs = players.filter(p => rec[p.id] === 'absent').length;

  box.innerHTML = `
    <div class="att-summary">
      <div class="sum-box green"><div class="n">${pres}</div><div class="t">حاضر</div></div>
      <div class="sum-box red"><div class="n">${abs}</div><div class="t">غايب</div></div>
      <div class="sum-box accent"><div class="n">${players.length - pres - abs}</div><div class="t">لسه متسجلش</div></div>
    </div>
    <div class="btn-row att-bulk">
      <button class="btn btn-ghost btn-sm" id="attAllBtn">✅ حاضر الكل</button>
      <button class="btn btn-ghost btn-sm" id="attClearBtn">🗑️ مسح تسجيل اليوم</button>
    </div>
    ${players.map(p => {
      const v = rec[p.id] || '';
      return `<div class="att-row">
        <div class="avatar">${esc((p.name || '؟').charAt(0))}</div>
        <div class="att-name"><h3>${esc(p.name)}</h3></div>
        <div class="att-toggle" data-att="${p.id}">
          <button class="${v === 'present' ? 'on-present' : ''}" data-v="present">حاضر</button>
          <button class="${v === 'absent' ? 'on-absent' : ''}" data-v="absent">غايب</button>
        </div>
      </div>`;
    }).join('')}
    ${(() => {
      // تبليغ أهالي الغايبين
      const absWithPhone = players.filter(p => rec[p.id] === 'absent' && normPhone(p.guardian || p.phone));
      if (!absWithPhone.length) return '';
      return `<h2 class="section-title">تبليغ أهالي الغايبين (${absWithPhone.length})</h2>` +
        absWithPhone.map(p => {
          const phone = p.guardian || p.phone;
          const who = p.guardian ? 'ولي الأمر' : 'اللاعب';
          const msg = `أهلاً 👋 نبّهكم إن ${p.name} كان غايب عن تدريب النهارده في ${locName(locId)} (${dayNameAr(date)} ${fmtDate(date)}). ياريت نلتزم الحضور 💪`;
          const wa = waLink(phone, msg);
          return `<div class="card" style="padding:10px 14px">
            <div class="hist-row">
              <div class="avatar">${esc((p.name || '؟').charAt(0))}</div>
              <div class="hist-main"><h3 style="font-size:.95rem">${esc(p.name)}</h3><div class="pc-meta">${who}: ${esc(phone)}</div></div>
              <a class="btn btn-ghost btn-sm" href="${wa}" target="_blank" rel="noopener">💬 بلّغ</a>
            </div>
          </div>`;
        }).join('');
    })()}`;

  box.querySelector('#attAllBtn').addEventListener('click', () => {
    db.attendance[date] = db.attendance[date] || {};
    const recAll = db.attendance[date][locId] = db.attendance[date][locId] || {};
    players.forEach(p => recAll[p.id] = 'present');
    saveDB();
    renderAttBody(); renderAttHistory();
    toast('اتسجل حضور الكل ✅');
  });
  box.querySelector('#attClearBtn').addEventListener('click', () => {
    if (db.attendance[date]) delete db.attendance[date][locId];
    saveDB();
    renderAttBody(); renderAttHistory();
    toast('اتمسح تسجيل اليوم');
  });

  box.querySelectorAll('.att-toggle').forEach(tg => {
    tg.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => {
      const pid = tg.dataset.att, v = btn.dataset.v;
      const cur = (db.attendance[date] && db.attendance[date][locId] && db.attendance[date][locId][pid]) || '';
      const nv = cur === v ? '' : v; // دوس تاني = تلغيه
      db.attendance[date] = db.attendance[date] || {};
      db.attendance[date][locId] = db.attendance[date][locId] || {};
      if (nv) db.attendance[date][locId][pid] = nv; else delete db.attendance[date][locId][pid];
      saveDB();
      renderAttBody();
      renderAttHistory();
    }));
  });
}
$('attLoc').addEventListener('change', renderAttBody);
$('attDate').addEventListener('change', renderAttBody);

function renderAttHistory() {
  const dates = Object.keys(db.attendance).filter(d => {
    const locs = db.attendance[d];
    return locs && Object.keys(locs).length && Object.values(locs).some(r => Object.keys(r).length);
  }).sort((a, b) => b.localeCompare(a)).slice(0, 15);

  if (!dates.length) {
    $('attHistory').innerHTML = emptyBox('📋', 'لسه مفيش سجل حضور.');
    return;
  }
  $('attHistory').innerHTML = dates.map(date => {
    const locs = db.attendance[date];
    return Object.keys(locs).map(locId => {
      const rec = locs[locId] || {};
      const vals = Object.values(rec);
      if (!vals.length) return '';
      const pres = vals.filter(v => v === 'present').length;
      const pct = Math.round(pres / vals.length * 100);
      return `<div class="card" style="padding:10px 14px">
        <div class="hist-row">
          <span class="badge gray">${dayNameAr(date)} ${fmtDate(date)}</span>
          <div class="hist-main">
            <h3 style="font-size:.9rem">${esc(locName(locId))}</h3>
            <div class="pc-meta">${pres} حاضر من ${vals.length}</div>
          </div>
          <span class="badge ${pct >= 70 ? 'green' : pct >= 40 ? 'orange' : 'red'}">${pct}%</span>
        </div>
      </div>`;
    }).join('');
  }).join('');
}

/* ================= الأماكن ================= */
function renderLocs() {
  if (!db.locations.length) {
    $('locsList').innerHTML = emptyBox('📍', 'لسه مفيش أماكن. دوس على + وضيف مكان التدريب الأول.');
    return;
  }
  $('locsList').innerHTML = db.locations.map(l => {
    const n = db.players.filter(p => p.locId === l.id).length;
    return `<div class="card loc-card">
      <div class="loc-icon">📍</div>
      <div class="loc-main">
        <h3>${esc(l.name)}</h3>
        ${l.address ? `<div class="pc-meta">🏘️ ${esc(l.address)}</div>` : ''}
        ${l.notes ? `<div class="pc-meta">🕒 ${esc(l.notes)}</div>` : ''}
        ${locPriceLine(l) ? `<div class="loc-price">${locPriceLine(l)}</div>` : ''}
      </div>
      <div class="loc-count"><div class="n">${n}</div><div class="t">لاعب</div></div>
      <div class="pc-actions">
        <button class="icon-btn" data-editloc="${l.id}">✏️</button>
        <button class="icon-btn" data-delloc="${l.id}">🗑️</button>
      </div>
    </div>`;
  }).join('');

  $('locsList').querySelectorAll('[data-editloc]').forEach(b => b.addEventListener('click', () => openLocModal(b.dataset.editloc)));
  $('locsList').querySelectorAll('[data-delloc]').forEach(b => b.addEventListener('click', () => {
    const l = locById(b.dataset.delloc);
    const n = db.players.filter(p => p.locId === l.id).length;
    askConfirm('حذف المكان', `متأكد من حذف "${l.name}"؟ ${n ? n + ' لاعب هيبقوا "من غير مكان" وهيقدروا يتغيروا لما تفتحهم.' : ''}`, () => {
      db.locations = db.locations.filter(x => x.id !== l.id);
      db.players.forEach(p => { if (p.locId === l.id) p.locId = ''; });
      Object.keys(db.attendance).forEach(d => { delete db.attendance[d][l.id]; });
      saveDB(); renderAll();
      toast('اتحذف المكان');
    });
  }));
}

function openLocModal(lid) {
  $('locForm').reset();
  if (lid) {
    const l = locById(lid);
    if (!l) return;
    $('locModalTitle').textContent = 'تعديل المكان';
    $('lId').value = l.id;
    $('lName').value = l.name || '';
    $('lAddress').value = l.address || '';
    $('lPriceKids').value = l.priceKids || '';
    $('lPriceAdults').value = l.priceAdults || '';
    $('lNotes').value = l.notes || '';
  } else {
    $('locModalTitle').textContent = 'مكان جديد';
    $('lId').value = '';
  }
  openModal('locModal');
}

$('locForm').addEventListener('submit', e => {
  e.preventDefault();
  const id = $('lId').value;
  const data = {
    name: $('lName').value.trim(),
    address: $('lAddress').value.trim(),
    priceKids: $('lPriceKids').value ? +$('lPriceKids').value : '',
    priceAdults: $('lPriceAdults').value ? +$('lPriceAdults').value : '',
    notes: $('lNotes').value.trim()
  };
  if (!data.name) { toast('اكتب اسم المكان'); return; }
  if (id) {
    Object.assign(locById(id), data);
    toast('اتعدل المكان ✅');
  } else {
    db.locations.push(Object.assign({ id: uid() }, data));
    toast('اتضاف المكان 📍');
  }
  saveDB();
  closeModal('locModal');
  renderAll();
});

/* ================= التقارير ================= */
function renderReports() {
  const m = $('reportMonth').value || monthStr();
  const body = $('reportsBody');
  const catOf = s => { const p = playerById(s.playerId); return p ? playerCat(p) : 'adults'; };

  // إيرادات الشهر: اشتراكات بادئة في الشهر
  const monthSubs = db.subs.filter(s => s.start.startsWith(m));
  const rev = monthSubs.reduce((a, s) => a + (+s.price || 0), 0);
  const collected = monthSubs.filter(s => s.paid).reduce((a, s) => a + (+s.price || 0), 0);
  const uncollected = rev - collected;
  const kidsRev = monthSubs.filter(s => catOf(s) === 'kids').reduce((a, s) => a + (+s.price || 0), 0);
  const adultsRev = rev - kidsRev;

  // حضور الشهر
  let pres = 0, tot = 0;
  const presByPlayer = {};
  Object.keys(db.attendance).forEach(date => {
    if (!date.startsWith(m)) return;
    Object.values(db.attendance[date]).forEach(rec => {
      Object.keys(rec).forEach(pid => {
        tot++;
        if (rec[pid] === 'present') { pres++; presByPlayer[pid] = (presByPlayer[pid] || 0) + 1; }
      });
    });
  });
  const attRate = tot ? Math.round(pres / tot * 100) : null;

  body.innerHTML = `
    <div class="stats-grid">
      <div class="stat-card accent"><div class="num">${monthSubs.length}</div><div class="lbl">اشتراكات جديدة</div></div>
      <div class="stat-card green"><div class="num">${rev.toLocaleString('en')}</div><div class="lbl">إجمالي الإيراد (ج)</div></div>
      <div class="stat-card green"><div class="num">${collected.toLocaleString('en')}</div><div class="lbl">المحصّل (ج)</div></div>
      <div class="stat-card red"><div class="num">${uncollected.toLocaleString('en')}</div><div class="lbl">لسه محصّلش (ج)</div></div>
      <div class="stat-card orange"><div class="num">${kidsRev.toLocaleString('en')}</div><div class="lbl">إيراد الأطفال (ج)</div></div>
      <div class="stat-card accent"><div class="num">${adultsRev.toLocaleString('en')}</div><div class="lbl">إيراد الكبار (ج)</div></div>
      <div class="stat-card accent"><div class="num">${attRate === null ? '—' : attRate + '%'}</div><div class="lbl">نسبة الحضور</div></div>
      <div class="stat-card"><div class="num">${pres}<span class="muted" style="font-size:1rem">/${tot}</span></div><div class="lbl">حضور من إجمالي</div></div>
    </div>

    <h2 class="section-title">الإيراد لكل مكان</h2>
    ${db.locations.length ? db.locations.map(l => {
      const ls = monthSubs.filter(s => { const p = playerById(s.playerId); return p && p.locId === l.id; });
      const lr = ls.reduce((a, s) => a + (+s.price || 0), 0);
      const lc = ls.filter(s => s.paid).reduce((a, s) => a + (+s.price || 0), 0);
      const lrKids = ls.filter(s => catOf(s) === 'kids').reduce((a, s) => a + (+s.price || 0), 0);
      const lrAdults = lr - lrKids;
      const pct = rev ? Math.round(lr / rev * 100) : 0;
      // حضور المكان
      let lp = 0, lt = 0;
      Object.keys(db.attendance).forEach(date => {
        if (!date.startsWith(m)) return;
        const rec = db.attendance[date][l.id];
        if (!rec) return;
        Object.values(rec).forEach(v => { lt++; if (v === 'present') lp++; });
      });
      const latt = lt ? Math.round(lp / lt * 100) : null;
      return `<div class="card report-loc">
        <div class="rl-head"><h3>${esc(l.name)}</h3><span class="muted small">${ls.length} اشتراك</span></div>
        <div class="bar-row"><span class="bar-lbl">الإيراد</span><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div><span class="bar-val">${lr.toLocaleString('en')} ج</span></div>
        <div class="bar-row"><span class="bar-lbl">المحصّل</span><div class="bar-track"><div class="bar-fill green" style="width:${lr ? Math.round(lc / lr * 100) : 0}%"></div></div><span class="bar-val">${lc.toLocaleString('en')} ج</span></div>
        <div class="bar-row"><span class="bar-lbl">أطفال</span><div class="bar-track"><div class="bar-fill" style="width:${lr ? Math.round(lrKids / lr * 100) : 0}%"></div></div><span class="bar-val">${lrKids.toLocaleString('en')} ج</span></div>
        <div class="bar-row"><span class="bar-lbl">كبار</span><div class="bar-track"><div class="bar-fill" style="width:${lr ? Math.round(lrAdults / lr * 100) : 0}%"></div></div><span class="bar-val">${lrAdults.toLocaleString('en')} ج</span></div>
        <div class="bar-row"><span class="bar-lbl">الحضور</span><div class="bar-track"><div class="bar-fill" style="width:${latt || 0}%"></div></div><span class="bar-val">${latt === null ? '—' : latt + '%'}</span></div>
      </div>`;
    }).join('') : emptyBox('📍', 'مفيش أماكن مسجلة.')}

    <h2 class="section-title">أكثر اللعيبة حضوراً</h2>
    ${Object.keys(presByPlayer).length ? Object.entries(presByPlayer)
      .sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([pid, n], i) => {
        const p = playerById(pid);
        if (!p) return '';
        return `<div class="card" style="padding:10px 14px">
          <div class="rank-row">
            <span class="rank-num">${i + 1}</span>
            <div class="pc-main"><h3 style="font-size:.95rem">${esc(p.name)}</h3><div class="pc-meta">📍 ${esc(locName(p.locId))}</div></div>
            <span class="badge green">${n} حضور</span>
          </div>
        </div>`;
      }).join('') : emptyBox('🏆', 'لسه مفيش حضور مسجل في الشهر ده.')}
  `;
}
$('reportMonth').addEventListener('change', renderReports);

/* ================= زر الإضافة ================= */
$('fab').addEventListener('click', () => {
  switch (currentTab) {
    case 'subs': openSubModal(); break;
    case 'locs': openLocModal(); break;
    default: openPlayerModal();
  }
});

/* ================= الواتساب الجماعي ================= */
let waFilter = 'soon';
let waRecipients = [];

const WA_FILTERS = [
  { key: 'soon', lbl: 'بينتهوا قريب' },
  { key: 'expired', lbl: 'منتهية' },
  { key: 'unpaid', lbl: 'مش مدفوعة' },
  { key: 'all', lbl: 'كل اللعيبة' }
];

const WA_TEMPLATES = {
  soon: 'أهلاً {الاسم} 🥊 اشتراكك في {المكان} بينتهي يوم {التاريخ}. المبلغ {المبلغ} جنيه. ياريت تجدد عشان نكمل مع بعض 💪',
  expired: 'أهلاً {الاسم} 🥊 اشتراكك في {المكان} انتهى يوم {التاريخ}. اجهز نفسك وارجع كمّل معانا — التجديد {المبلغ} جنيه 💪',
  unpaid: 'أهلاً {الاسم} 🥊 فضلك بتذكير بمبلغ اشتراك {المكان} — {المبلغ} جنيه. ممكن نتساكن في أقرب تدريب؟ 🙏',
  all: 'أهلاً {الاسم} 🥊 منتظرينك في تدريب {المكان}. نورت 💪'
};

// بناء قايمة المستلمين حسب الفلتر: لكل لاعب أشتراكه الأنسب
function waBuildRecipients() {
  const today = todayStr();
  const map = new Map();
  db.players.forEach(p => map.set(p.id, { p, sub: null }));
  db.subs.forEach(s => {
    const e = map.get(s.playerId);
    if (!e) return;
    if (waFilter === 'unpaid') {
      if (!s.paid && (!e.sub || s.end > e.sub.end)) e.sub = s;
    } else if (waFilter === 'expired') {
      if (daysBetween(today, s.end) < 0 && (!e.sub || s.end > e.sub.end)) e.sub = s;
    } else if (waFilter === 'soon') {
      const d = daysBetween(today, s.end);
      if (d >= 0 && d <= 7 && (!e.sub || s.end < e.sub.end)) e.sub = s;
    } else { // الكل: أحدث اشتراك
      if (!e.sub || s.end > e.sub.end) e.sub = s;
    }
  });
  let list = [...map.values()];
  if (waFilter !== 'all') list = list.filter(e => e.sub);
  if (waFilter === 'all') list.sort((a, b) => (a.p.name || '').localeCompare(b.p.name || '', 'ar'));
  else list.sort((a, b) => (a.sub.end || '9999').localeCompare(b.sub.end || '9999'));
  return list;
}

function waFillTemplate(tpl, p, sub) {
  const price = sub ? (+sub.price || 0) : locPriceFor(p.locId, playerCat(p));
  return String(tpl || '')
    .split('{الاسم}').join(p.name || '')
    .split('{المكان}').join(locName(p.locId))
    .split('{التاريخ}').join(sub ? fmtDate(sub.end) : '—')
    .split('{المبلغ}').join(price.toLocaleString('en'));
}

function waRenderList() {
  const tpl = $('waTemplate').value;
  waRecipients = waBuildRecipients();
  if (!waRecipients.length) {
    $('waList').innerHTML = emptyBox('✅', waFilter === 'soon' ? 'مفيش اشتراكات بينتهوا قريب دلوقتي.' : 'مفيش حد في التصنيف ده.');
    return;
  }
  $('waList').innerHTML = waRecipients.map((e, i) => {
    const msg = waFillTemplate(tpl, e.p, e.sub);
    const wa = waLink(e.p.phone, msg);
    const st = e.sub ? subStatus(e.sub) : null;
    return `<div class="card wa-row">
      <div class="row between">
        <div class="pc-top"><h3>${esc(e.p.name)}</h3>${st ? `<span class="badge ${st.cls}">${st.label}</span>` : ''}</div>
        <span class="muted small" dir="ltr">${e.p.phone ? esc(e.p.phone) : 'من غير رقم'}</span>
      </div>
      <div class="wa-msg">${esc(msg)}</div>
      <div class="btn-row">
        ${wa
          ? `<a class="btn btn-primary btn-sm" href="${wa}" target="_blank" rel="noopener">💬 إرسال</a>
             <button class="btn btn-ghost btn-sm" data-wacopy="${i}">📋 نسخ</button>`
          : `<span class="badge gray">مفيش رقم تليفون</span>`}
      </div>
    </div>`;
  }).join('');

  $('waList').querySelectorAll('[data-wacopy]').forEach(b => b.addEventListener('click', () => {
    const e = waRecipients[+b.dataset.wacopy];
    copyText(waFillTemplate($('waTemplate').value, e.p, e.sub));
  }));
}

function renderWaChips() {
  $('waChips').innerHTML = WA_FILTERS.map(f =>
    `<button class="chip ${waFilter === f.key ? 'active' : ''}" data-waf="${f.key}">${f.lbl}</button>`
  ).join('');
  $('waChips').querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => {
    waFilter = c.dataset.waf;
    $('waTemplate').value = WA_TEMPLATES[waFilter];
    renderWaChips();
    waRenderList();
  }));
}

function openWaModal(filter) {
  waFilter = filter || 'soon';
  $('waTemplate').value = WA_TEMPLATES[waFilter];
  renderWaChips();
  waRenderList();
  openModal('waModal');
}

$('waTemplate').addEventListener('input', waRenderList);
$('waBulkBtn').addEventListener('click', () => openWaModal('soon'));
$('waBulkBtn2').addEventListener('click', () => openWaModal('soon'));

function copyText(t) {
  const done = () => toast('اتنسخت الرسالة 📋');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(done).catch(() => fallbackCopy(t, done));
  } else fallbackCopy(t, done);
}
function fallbackCopy(t, done) {
  const ta = document.createElement('textarea');
  ta.value = t;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); }
  catch (e) { toast('انسخ الرسالة بإيدك من نص الرسالة'); }
  ta.remove();
}

/* ================= النسخ الاحتياطي ================= */
$('exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'capitano-backup-' + todayStr() + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
  toast('اتنزلت النسخة الاحتياطية ⬇️');
});

$('importFile').addEventListener('change', e => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const d = JSON.parse(r.result);
      if (!d || !Array.isArray(d.players)) throw new Error('bad');
      askConfirm('استيراد البيانات', 'هيتم استبدال البيانات الحالية بالنسخة المستوردة. متأكد؟', () => {
        db = {
          locations: d.locations || [],
          players: d.players || [],
          subs: d.subs || [],
          attendance: d.attendance || {}
        };
        migrateDB(db);
        saveDB();
        renderAll();
        toast('اتستورد البيانات ✅');
      });
    } catch (err) { toast('الملف مش صحيح ⚠️'); }
  };
  r.readAsText(f);
  e.target.value = '';
});

$('wipeBtn').addEventListener('click', () => {
  askConfirm('مسح كل البيانات', 'هيتمسح كل حاجة: اللعيبة والاشتراكات والأماكن والحضور. متأكد؟', () => {
    db = { locations: [], players: [], subs: [], attendance: {} };
    saveDB();
    renderAll();
    toast('اتمسحت كل البيانات');
  });
});

/* ================= بيانات تجريبية ================= */
$('sampleBtn').addEventListener('click', () => {
  askConfirm('بيانات تجريبية', 'هتتضاف أماكن ولعيبة واشتراكات وحضور تجريبي للتجربة (وهتفضل مع بياناتك). متأكد؟', () => {
    const l1 = uid(), l2 = uid();
    const today = todayStr();
    db.locations.push(
      { id: l1, name: 'صالة النجوم', address: 'شارع الشهيد', priceKids: 250, priceAdults: 350, notes: 'السبت والثلاثاء 6 مساءً' },
      { id: l2, name: 'نادي الشباب', address: 'كورنيش دمياط', priceKids: 200, priceAdults: 300, notes: 'الأحد والأربعاء 7 مساءً' }
    );
    const mkP = (name, phone, g, age, w, nid, guard, loc) => {
      const p = { id: uid(), name, phone, gender: g, age, weight: w, nationalId: nid, guardian: guard, locId: loc, category: +age <= KIDS_MAX_AGE ? 'kids' : 'adults', notes: '', createdAt: today };
      db.players.push(p);
      return p;
    };
    const p1 = mkP('أحمد سامي', '01012345678', 'ذكر', 17, 58, '30201012301543', '01098765432', l1);
    const p2 = mkP('محمود عادل', '01123456789', 'ذكر', 21, 70, '30005122301687', '01234567890', l1);
    const p3 = mkP('يوسف النجار', '01234567890', 'ذكر', 15, 48, '', '01055544433', l2);
    const p4 = mkP('سلمى حسن', '01098761234', 'أنثى', 14, 52, '', '01144455566', l2);
    const p5 = mkP('كريم مصطفى', '01555667788', 'ذكر', 25, 75, '29903052301998', '', l1);
    const mkS = (p, months, start, price, paid) => {
      db.subs.push({ id: uid(), playerId: p.id, months, start, end: addMonths(start, months), price, paid });
    };
    mkS(p1, 1, addDays(today, -25), 350, true);
    mkS(p2, 3, addDays(today, -5), 1050, false);
    mkS(p3, 1, addDays(today, -3), 200, true);   // طفل — نادي الشباب
    mkS(p4, 1, addDays(today, -2), 200, true);   // طفلة — نادي الشباب
    mkS(p5, 1, addDays(today, -80), 350, true);  // منتهي
    // حضور آخر 3 تدريبات
    [1, 3, 5].forEach(back => {
      const d = addDays(today, -back);
      db.attendance[d] = {};
      db.attendance[d][l1] = { [p1.id]: 'present', [p2.id]: 'present', [p5.id]: 'absent' };
      db.attendance[d][l2] = { [p3.id]: 'present', [p4.id]: back === 3 ? 'absent' : 'present' };
    });
    saveDB();
    renderAll();
    toast('اتسجلت البيانات التجريبية 🥊');
  });
});

/* ================= عام ================= */
function renderAll() {
  renderHome();
  renderPlayers();
  renderSubs();
  renderAtt();
  renderLocs();
  renderReports();
}

function init() {
  const now = new Date();
  $('todayLabel').textContent = DAYS_AR[now.getDay()] + ' ' + now.getDate() + ' ' + MONTHS_AR[now.getMonth()];
  document.querySelectorAll('.bottom-nav button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  $('reportMonth').value = monthStr();
  $('attDate').value = todayStr();
  renderCloudBox();
  initCloudUI();
  renderAll();
  switchTab('home');
  cloudStaleCheck();
}
init();
