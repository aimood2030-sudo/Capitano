'use strict';

/* ================= Capitano — منطق التطبيق ================= */

const DB_KEY = 'capitano_db_v1';
const KIDS_MAX_AGE = 15; // 15 وأقل = طفل، 16 وأكثر = كبار
const CAT_LABEL = { kids: 'طفل', adults: 'كبار' };
const MONTHS_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const DAYS_AR = ['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];
const WEEK_ORDER = ['السبت','الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة'];
const BELTS = ['أبيض','أصفر','برتقالي','أخضر','أزرق','بني','أسود'];
const BELT_COLORS = { 'أبيض': '#f5f5f5', 'أصفر': '#f1c40f', 'برتقالي': '#f39c12', 'أخضر': '#2ecc71', 'أزرق': '#3498db', 'بني': '#8d6e63', 'أسود': '#1a1a1a' };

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
      d.expenses = d.expenses || [];
      d.parentLinks = d.parentLinks || {};
      if (migrateDB(d)) localStorage.setItem(DB_KEY, JSON.stringify(d));
      return d;
    }
  } catch (e) { console.warn('DB load failed', e); }
  return { locations: [], players: [], subs: [], attendance: {}, expenses: [], parentLinks: {} };
}
let db = loadDB();
function saveDB(opts) {
  localStorage.setItem(DB_KEY, JSON.stringify(db));
  if (!(opts && opts.skipSync)) scheduleSync();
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
function fmtTime(t) { if (!t) return ''; const p = t.split(':'); const h = +p[0], m = +p[1]; const h12 = h % 12 || 12; return h12 + ':' + pad2(m) + (h < 12 ? ' ص' : ' م'); }

/* ---------- مساعدات ---------- */
function locById(id) { return db.locations.find(l => l.id === id); }
function locName(id) { const l = locById(id); return l ? l.name : '—'; }
function playerById(id) { return db.players.find(p => p.id === id); }

function playerCat(p) {
  if (p && p.category) return p.category;
  if (p && p.age !== '' && p.age != null) return +p.age < 16 ? 'kids' : 'adults';
  return 'adults';
}
function locPriceFor(locId, cat) {
  const l = locById(locId);
  if (!l) return 0;
  return +(cat === 'kids' ? l.priceKids : l.priceAdults) || 0;
}

function playerSubs(pid) { return db.subs.filter(s => s.playerId === pid).sort((a, b) => b.start.localeCompare(a.start)); }
function activeSubOf(pid) {
  const ss = playerSubs(pid).filter(s => daysBetween(todayStr(), s.end) >= 0);
  // الأذكى: أطول تغطية، ولو النهاية متساوية — الأكبر مديونية (الأأمن للتحصيل)
  return ss.length ? ss.reduce((a, b) =>
    (b.end > a.end || (b.end === a.end && subRemaining(b) > subRemaining(a))) ? b : a
  ) : null;
}

function subStatus(s) {
  const d = daysBetween(todayStr(), s.end);
  if (d < 0) return { key: 'expired', label: 'منتهي', cls: 'red' };
  if (d <= 7) return { key: 'soon', label: d === 0 ? 'بينتهي النهارده' : 'بينتهي بعد ' + d + ' يوم', cls: 'orange' };
  return { key: 'active', label: 'شغال', cls: 'green' };
}

// المدفوع والمتبقي من الاشتراك (دفعات جزئية)
function subPaidAmount(s) {
  if (s.paidAmount != null && s.paidAmount > 0) return +s.paidAmount;
  if (s.paid) return +s.price || 0;
  return 0;
}
function subRemaining(s) {
  return Math.max(0, (+s.price || 0) - subPaidAmount(s));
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
const TAB_RENDER = { home: renderHome, players: renderPlayers, subs: renderSubs, att: renderAtt, locs: renderLocs, reports: renderReports, settings: () => renderSyncCard() };
function switchTab(name) {
  currentTab = name;
  document.querySelectorAll('.tab').forEach(s => s.classList.remove('active'));
  $('tab-' + name).classList.add('active');
  document.querySelectorAll('.bottom-nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $('fab').style.display = (name === 'reports' || name === 'settings') ? 'none' : 'flex';
  if (TAB_RENDER[name]) TAB_RENDER[name]();
  window.scrollTo({ top: 0 });
}

/* ---------- الحالة ---------- */
let playerSearchQ = '';
let playerLocFilter = 'all';
let subFilter = 'all';

/* ---------- البريفينج الذكي: مهامك النهارده ---------- */
function renderBriefing() {
  const el = $('briefCard');
  if (!el) return;
  const today = todayStr();
  const rows = [];
  const trainings = db.locations.filter(l => Array.isArray(l.days) && l.days.includes(dayNameAr(today)));
  if (trainings.length) rows.push({ icon: '🥊', txt: 'النهارده تدريب: ' + trainings.map(l => esc(l.name)).join('، '), act: 'att', btn: 'يلا حضور' });
  const expired = db.subs.filter(s => daysBetween(today, s.end) < 0).length;
  if (expired) rows.push({ icon: '🔄', txt: expired + ' اشتراك خلص ومحتاج تجديد', act: 'expired', btn: 'شوفهم' });
  const soon3 = db.subs.filter(s => { const d = daysBetween(today, s.end); return d >= 0 && d <= 3; }).length;
  if (soon3) rows.push({ icon: '⏳', txt: soon3 + ' اشتراك بينتهي خلال 3 أيام', act: 'soon', btn: 'ذكّرهم' });
  // ذكاء: متأخرات آخر اشتراك لكل لاعب
  let debt = 0, debtors = 0;
  db.players.forEach(p => {
    const s = activeSubOf(p.id) || playerSubs(p.id)[0];
    if (s && subRemaining(s) > 0) { debt += subRemaining(s); debtors++; }
  });
  if (debtors) rows.push({ icon: '💵', txt: 'متأخرات ' + debt.toLocaleString('en') + ' ج على ' + debtors + ' لاعب', act: 'debt', btn: 'تحصيل' });
  el.innerHTML = rows.length
    ? `<h2 class="section-title">مهامك النهارده</h2><div class="card brief-box">` +
      rows.map(r => `<div class="brief-row"><span class="b-ic">${r.icon}</span><span class="b-txt">${r.txt}</span><button class="btn btn-ghost btn-sm" data-brief="${r.act}">${r.btn}</button></div>`).join('') +
      `</div>`
    : '';
  el.querySelectorAll('[data-brief]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.brief === 'att') { switchTab('att'); return; }
    switchTab('subs');
    subFilter = b.dataset.brief;
    renderSubs();
  }));
}

/* ================= الرئيسية ================= */
function renderHome() {
  renderBackupRemind();
  if ($('helloSub')) $('helloSub').textContent = DAYS_AR[new Date().getDay()] + ' ' + new Date().getDate() + ' ' + MONTHS_AR[new Date().getMonth()] + ' — ده وضع شغلك النهارده';
  renderBriefing();
  const today = todayStr(), m = monthStr();
  const active = db.subs.filter(s => daysBetween(today, s.end) >= 0 && daysBetween(today, s.end) > 7).length;
  const soon = db.subs.filter(s => { const d = daysBetween(today, s.end); return d >= 0 && d <= 7; }).length;
  const expired = db.subs.filter(s => daysBetween(today, s.end) < 0).length;
  const monthRev = db.subs.filter(s => s.start.startsWith(m)).reduce((a, s) => a + Math.min(subPaidAmount(s), +s.price || 0), 0);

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

  renderWeekSchedule();
  renderTodayTrainings();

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
        ${wa ? `<div class="sub-actions"><a class="btn btn-ghost btn-sm" href="${wa}" target="_blank" rel="noopener">💬 فكره للتجديد</a></div>` : ''}
      </div>`;
    }).join('');
  }
}

/* ---------- جدول الأسبوع ---------- */
function renderWeekSchedule() {
  if (!$('weekSchedule')) return;
  const withDays = db.locations.filter(l => Array.isArray(l.days) && l.days.length);
  if (!withDays.length) {
    $('weekSchedule').innerHTML = emptyBox('🗓️', 'حدد أيام ووقت التدريب لكل مكان (من تعديل المكان) وهنا بيتجمع جدول أسبوعك.');
    return;
  }
  const today = dayNameAr(todayStr());
  const idx = WEEK_ORDER.indexOf(today);
  const ordered = WEEK_ORDER.slice(idx).concat(WEEK_ORDER.slice(0, idx));
  let html = '';
  ordered.forEach(day => {
    const locs = withDays.filter(l => l.days.includes(day));
    if (!locs.length) return;
    const isToday = day === today;
    html += `<div class="week-row ${isToday ? 'today' : ''}">
      <div class="week-day">${day} ${isToday ? '<span class="badge blue">النهارده</span>' : ''}</div>
      <div class="week-items">${locs.map(l =>
        `<div class="pc-meta">📍 <b>${esc(l.name)}</b>${l.time ? ' • 🕐 ' + fmtTime(l.time) : ''}${l.address ? ' • ' + esc(l.address) : ''}</div>`
      ).join('')}</div>
    </div>`;
  });
  $('weekSchedule').innerHTML = html || emptyBox('🗓️', 'مفيش أيام تدريب متسجلة.');
}

/* ---------- تدريبات النهارده ---------- */
function renderTodayTrainings() {
  if (!$('todayTrainings')) return;
  const box = $('todayTrainings');
  const today = dayNameAr(todayStr());
  const locs = db.locations.filter(l => Array.isArray(l.days) && l.days.includes(today));
  if (!locs.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<h2 class="section-title">تدريبات النهارده (${today})</h2>` + locs.map(l => {
    const expected = db.players.filter(p => p.locId === l.id).length;
    const rec = (db.attendance[todayStr()] && db.attendance[todayStr()][l.id]) || {};
    const marked = Object.keys(rec).length;
    const pres = Object.values(rec).filter(v => v === 'present').length;
    const status = marked ? `مسجل: ${pres} حاضر من ${marked}` : 'لسه ما سجلش حضور';
    return `<div class="card loc-card">
      <div class="loc-icon">🥊</div>
      <div class="loc-main">
        <h3>${esc(l.name)}</h3>
        <div class="pc-meta">${l.time ? '🕐 ' + fmtTime(l.time) + ' • ' : ''}متوقع ${expected} لاعب • ${status}</div>
      </div>
      <div class="pc-actions"><button class="btn btn-primary btn-sm" data-attgo="${l.id}">حضور</button></div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-attgo]').forEach(b => b.addEventListener('click', () => {
    switchTab('att');
    $('attLoc').value = b.dataset.attgo;
    renderAttBody();
  }));
}

/* ---------- تذكير النسخة الاحتياطية ---------- */
function renderBackupRemind() {
  const el = $('backupRemind');
  if (!el) return;
  const last = localStorage.getItem('capitano_last_backup');
  const dismissed = localStorage.getItem('capitano_backup_dismissed');
  const days = last ? daysBetween(last, todayStr()) : null;
  const need = !last || days >= 7;
  if (need && dismissed !== todayStr()) {
    $('backupMsg').textContent = last
      ? '🔒 آخر نسخة احتياطية كانت من ' + days + ' يوم. نزّل نسخة دلوقتي عشان بياناتك تبقى في أمان.'
      : '🔒 بياناتك على الجهاز ده بس — نزّل نسخة احتياطية دلوقتي عشان متضيعش.';
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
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
    const streak = attStreak(p.id);
    const streakBadge = streak >= 3 ? `<span class="badge green">🔥 ${streak}</span>` : '';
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
        <div class="pc-top"><h3>${esc(p.name)}</h3>${genderIcon ? `<span class="badge ${genderCls}">${genderIcon} ${esc(p.gender)}</span>` : ''}${catBadge}${streakBadge}${badge}</div>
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

$('pAge').addEventListener('input', () => {
  const a = +$('pAge').value;
  if (a) $('pCategory').value = a <= KIDS_MAX_AGE ? 'kids' : 'adults';
  updateAutoSubHint();
});
['pCategory', 'pLoc', 'pAutoSub'].forEach(id => $(id).addEventListener('change', updateAutoSubHint));
// ذكاء: السن بيحدد الفئة لوحده (طفل/كبار) والسعر بيتحدث في التلميح
$('pAge').addEventListener('input', () => {
  const a = +$('pAge').value;
  if (!a) return;
  const cat = a <= KIDS_MAX_AGE ? 'kids' : 'adults';
  if ($('pCategory').value !== cat) {
    $('pCategory').value = cat;
    updateAutoSubHint();
  }
});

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
  if (!$('pName').value.trim()) { toast('اكتب اسم اللاعب الأول'); return; }
  const editId = $('pId').value;
  // كشف التكرار: نفس الهاتف أو نفس الرقم القومي عند لاعب تاني
  if (!editId) {
    const phone = normPhone($('pPhone').value);
    const dups = db.players.filter(p =>
      (nid && p.nationalId === nid) ||
      (phone && normPhone(p.phone) === phone)
    ).map(p => p.name + (p.locId ? ' (' + locName(p.locId) + ')' : ''));
    if (dups.length) {
      askConfirm('تكرار محتمل ⚠️', 'فيه لاعب مسجل بنفس البيانات: ' + dups.join('، ') + '. لو ده مش نفس الشخص دوس تأكيد، ولو نفس الشخص عدّله من قايمة اللعيبة بدل التكرار.', () => savePlayerData());
      return;
    }
  }
  savePlayerData();
});

function savePlayerData() {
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
    guardian: normPhone($('pGuardian').value),
    locId: $('pLoc').value,
    notes: $('pNotes').value.trim()
  };
  data.phone = normPhone(data.phone);
  if (!data.name) { toast('اكتب اسم اللاعب الأول'); return; }
  if (id) {
    Object.assign(playerById(id), data);
    toast('اتعدل ✅');
  } else {
    const p = Object.assign({ id: uid(), createdAt: todayStr() }, data);
    // أول تسجيل وزن يبقى بداية سجل الوزن
    if (data.weight) p.weights = [{ date: todayStr(), kg: data.weight }];
    db.players.push(p);
    let autoSub = false;
    if ($('pAutoSub').checked && data.locId) {
      const price = locPriceFor(data.locId, data.category);
      if (price) {
        const today = todayStr();
        db.subs.push({ id: uid(), playerId: p.id, months: 1, start: today, end: addMonths(today, 1), price, paid: false, paidAmount: 0 });
        autoSub = true;
      }
    }
    toast(autoSub ? 'اتسجل اللاعب واشتراك الشهر 🥊' : 'اتسجل اللاعب 🥊');
  }
  saveDB();
  closeModal('playerModal');
  renderAll();
}

/* ---------- سجل الوزن والحزام وسلسلة الحضور ---------- */
function weightsOf(p) {
  return Array.isArray(p.weights) ? p.weights.slice().sort((a, b) => a.date.localeCompare(b.date)) : [];
}
function beltsOf(p) {
  return Array.isArray(p.belts) ? p.belts.slice().sort((a, b) => a.date.localeCompare(b.date)) : [];
}
function beltOf(p) {
  const arr = beltsOf(p);
  return arr.length ? arr[arr.length - 1].belt : '';
}
function beltChip(belt) {
  if (!belt) return '';
  const c = BELT_COLORS[belt] || '#999';
  const dark = belt === 'أبيض';
  return `<span class="belt-chip" style="background:${c};color:${dark ? '#111' : '#fff'}">🥋 ${esc(belt)}</span>`;
}
function attStreak(pid) {
  const dates = Object.keys(db.attendance).sort((a, b) => b.localeCompare(a));
  let streak = 0;
  for (const date of dates) {
    const statuses = [];
    Object.values(db.attendance[date]).forEach(rec => { if (rec[pid] !== undefined) statuses.push(rec[pid]); });
    if (!statuses.length) continue;
    if (statuses.includes('absent')) break;
    if (statuses.includes('present')) streak++;
  }
  return streak;
}
function sparkSVG(weights) {
  if (!weights || weights.length < 2) return '';
  const W = 240, H = 44, P = 5;
  const kg = weights.map(w => +w.kg);
  const min = Math.min(...kg), max = Math.max(...kg);
  const span = (max - min) || 1;
  const pts = kg.map((v, i) => {
    const x = P + (W - 2 * P) * (i / (kg.length - 1));
    const y = P + (H - 2 * P) * (1 - (v - min) / span);
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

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
  const wts = weightsOf(p);
  const blts = beltsOf(p);
  const streak = attStreak(pid);
  const delta = wts.length >= 2 ? +(wts[wts.length - 1].kg - wts[0].kg).toFixed(1) : null;

  const cell = (k, v) => `<div class="detail-cell"><div class="k">${k}</div><div class="v">${v || '—'}</div></div>`;

  $('detailTitle').textContent = p.name || 'تفاصيل';
  $('detailBody').innerHTML = `
    <div class="detail-head">
      <div class="avatar">${esc((p.name || '؟').charAt(0))}</div>
      <div>
        ${st ? `<span class="badge ${st.cls}">${st.label}</span>` : `<span class="badge gray">من غير اشتراك</span>`}
        ${p.gender ? `<span class="badge ${p.gender === 'ذكر' ? 'blue' : 'orange'}">${p.gender === 'ذكر' ? '♂ ذكر' : '♀ أنثى'}</span>` : ''}
        <span class="badge gray">${playerCat(p) === 'kids' ? '🧒 طفل' : '🧑 كبار'}</span>
        ${streak >= 3 ? `<span class="badge green">🔥 ${streak} تدريبات ورا بعض</span>` : ''}
        ${beltChip(beltOf(p))}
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
      ${cell('السلسلة', streak ? '🔥 ' + streak + ' تدريبات ورا بعض' : '')}
      ${cell('تغير الوزن', delta === null ? '' : (delta > 0 ? '+' : '') + delta + ' كجم')}
      ${cell('ملاحظات', esc(p.notes))}
    </div>
    ${wts.length ? `<h3 style="margin-bottom:4px">تطور الوزن</h3>
      ${sparkSVG(wts)}
      ${wts.slice(-6).reverse().map(w => `<div class="wt-row"><span>⚖️ <b>${w.kg}</b> كجم</span><span class="muted small" style="margin-right:auto">${fmtDate(w.date)}</span></div>`).join('')}` : ''}
    ${blts.length ? `<h3 style="margin:12px 0 4px">ترقيات الأحزمة</h3>
      ${blts.slice().reverse().map(b => `<div class="wt-row">${beltChip(b.belt)}<span class="muted small" style="margin-right:auto">${fmtDate(b.date)}${b.note ? ' • ' + esc(b.note) : ''}</span></div>`).join('')}` : ''}
    ${syncIsOwner() && parentTokenOf(p.id) ? `<div class="pc-meta" style="margin-top:8px">🔗 لينك الأهل: <span dir="ltr" style="word-break:break-all">${esc(parentURL(p.id))}</span></div>` : ''}
    <h3 style="margin:12px 0 8px">الاشتراكات</h3>
    ${subs.length ? subs.map(s => {
      const ss = subStatus(s);
      const rem = subRemaining(s);
      return `<div class="card" style="padding:10px 14px">
        <div class="row between">
          <span>${fmtDate(s.start)} ← ${fmtDate(s.end)}</span>
          <span class="badge ${ss.cls}">${ss.label}</span>
        </div>
        <div class="pc-meta">${(+s.price || 0).toLocaleString('en')} جنيه • ${s.paid ? '✅ مدفوع' : rem ? '⚠️ مدفوع ' + subPaidAmount(s).toLocaleString('en') + ' من ' + (+s.price || 0).toLocaleString('en') : '⚠️ مش مدفوع'}</div>
      </div>`;
    }).join('') : `<p class="muted small">لسه مفيش اشتراكات.</p>`}
    <div class="detail-actions">
      ${tel ? `<a class="btn btn-ghost" href="${tel}">📞 اتصال</a>` : ''}
      ${waP ? `<a class="btn btn-ghost" href="${waP}" target="_blank" rel="noopener">💬 واتساب</a>` : ''}
      ${gTel ? `<a class="btn btn-ghost" href="${gTel}">👨‍👦 ولي الأمر</a>` : ''}
      ${waG ? `<a class="btn btn-ghost" href="${waG}" target="_blank" rel="noopener">💬 واتساب ولي الأمر</a>` : ''}
      <button class="btn btn-ghost" data-wbtn>⚖️ وزن</button>
      <button class="btn btn-ghost" data-bbtn>🥋 ترقية</button>
      <button class="btn btn-ghost" data-edit="${p.id}">✏️ تعديل</button>
      ${syncIsOwner() ? `<button class="btn btn-ghost" data-plink="1">🔗 لينك الأهل</button>` : ''}
      <button class="btn btn-primary" data-addsub="${p.id}">+ اشتراك</button>
      <button class="btn btn-danger-ghost" data-delp="${p.id}">حذف اللاعب</button>
    </div>`;

  const body = $('detailBody');
  body.querySelector('[data-edit]').addEventListener('click', () => { closeModal('detailModal'); openPlayerModal(p.id); });
  body.querySelector('[data-addsub]').addEventListener('click', () => { closeModal('detailModal'); openSubModal(null, p.id); });
  body.querySelector('[data-wbtn]').addEventListener('click', () => {
    $('wPid').value = p.id;
    $('wKg').value = p.weight || '';
    $('wDate').value = todayStr();
    openModal('weightModal');
  });
  const plinkBtn = body.querySelector('[data-plink]');
  if (plinkBtn) plinkBtn.addEventListener('click', () => {
    if (!parentTokenOf(p.id)) {
      db.parentLinks[p.id] = makeParentToken();
      saveDB();
      toast('اتعمل لينك الأهل — انسخه وابعته 💬');
    } else {
      toast('اللينك موجود تحت — انسخه وابعته 💬');
    }
    openDetail(p.id);
  });
  body.querySelector('[data-bbtn]').addEventListener('click', () => {
    $('bPid').value = p.id;
    $('bBelt').value = beltOf(p) || 'أبيض';
    $('bDate').value = todayStr();
    $('bNote').value = '';
    openModal('beltModal');
  });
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

if ($('weightForm')) $('weightForm').addEventListener('submit', e => {
  e.preventDefault();
  const p = playerById($('wPid').value);
  if (!p) return;
  const kg = +$('wKg').value, date = $('wDate').value;
  if (!kg || !date) { toast('اكتب الوزن والتاريخ'); return; }
  p.weights = weightsOf(p).filter(w => w.date !== date);
  p.weights.push({ date, kg });
  p.weights.sort((a, b) => a.date.localeCompare(b.date));
  p.weight = kg;
  saveDB();
  closeModal('weightModal');
  renderAll();
  if ($('detailModal').classList.contains('open')) openDetail(p.id);
  toast('اتسجل الوزن ⚖️');
});

if ($('beltForm')) $('beltForm').addEventListener('submit', e => {
  e.preventDefault();
  const p = playerById($('bPid').value);
  if (!p) return;
  const belt = $('bBelt').value, date = $('bDate').value;
  if (!date) { toast('اختار تاريخ الترقية'); return; }
  p.belts = beltsOf(p).filter(b => b.date !== date);
  p.belts.push({ belt, date, note: $('bNote').value.trim() });
  p.belts.sort((a, b) => a.date.localeCompare(b.date));
  saveDB();
  closeModal('beltModal');
  renderAll();
  if ($('detailModal').classList.contains('open')) openDetail(p.id);
  toast('مبروك! الترقية اتسجلت 🥋');
});

/* ================= الاشتراكات ================= */
function renderSubs() {
  const filters = [
    { key: 'all', lbl: 'الكل' },
    { key: 'active', lbl: 'شغالة' },
    { key: 'soon', lbl: 'بينتهوا قريب' },
    { key: 'expired', lbl: 'منتهية' },
    { key: 'unpaid', lbl: 'مش مدفوعة' },
    { key: 'debt', lbl: 'المديونيات' }
  ];
  $('subChips').innerHTML = filters.map(f => `<button class="chip ${subFilter === f.key ? 'active' : ''}" data-f="${f.key}">${f.lbl}</button>`).join('');
  $('subChips').querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => { subFilter = c.dataset.f; renderSubs(); }));

  let list = db.subs.slice().sort((a, b) => b.start.localeCompare(a.start));
  if (subFilter === 'unpaid') list = list.filter(s => !s.paid);
  else if (subFilter === 'debt') list = list.filter(s => subRemaining(s) > 0).sort((a, b) => subRemaining(b) - subRemaining(a));
  else if (subFilter !== 'all') list = list.filter(s => subStatus(s).key === subFilter);

  if (!list.length) {
    $('subsList').innerHTML = emptyBox('💳', subFilter === 'debt' ? 'مفيش مديونيات — كله متحصّل 💪' : 'مفيش اشتراكات هنا. دوس على + عشان تضيف اشتراك.');
    return;
  }

  $('subsList').innerHTML = list.map(s => {
    const p = playerById(s.playerId);
    if (!p) return '';
    const st = subStatus(s);
    const rem = subRemaining(s);
    const paidBadge = s.paid
      ? `<span class="badge green">✅ مدفوع</span>`
      : rem && subPaidAmount(s) > 0
        ? `<span class="badge orange">مدفوع ${subPaidAmount(s).toLocaleString('en')} من ${( +s.price||0).toLocaleString('en')} ج</span>`
        : `<span class="badge red">⚠️ ${( +s.price||0).toLocaleString('en')} ج لسه مدفعوش</span>`;
    const remBadge = rem > 0 ? `<span class="badge red">المتبقي ${rem.toLocaleString('en')} ج</span>` : '';
    const catBadge = playerCat(p) === 'kids' ? `<span class="badge gray">🧒 طفل</span>` : '';
    const waRem = rem > 0 ? waLink(p.phone, `أهلاً ${p.name} 🥊 فضلك بتذكير بالمتبقي من اشتراك ${locName(p.locId)} — ${rem.toLocaleString('en')} جنيه. ممكن نتساكن في أقرب تدريب؟ 🙏`) : null;
    return `<div class="card sub-card">
      <div class="row between">
        <div class="pc-top"><h3>${esc(p.name)}</h3>${catBadge}<span class="badge ${st.cls}">${st.label}</span></div>
        <span class="muted small">📍 ${esc(locName(p.locId))}</span>
      </div>
      <div class="sub-line">${fmtDate(s.start)} ← ${fmtDate(s.end)} • ${s.months} ${s.months === 1 ? 'شهر' : s.months === 2 ? 'شهرين' : 'شهور'}</div>
      <div class="sub-line">${paidBadge} ${remBadge}</div>
      <div class="sub-actions">
        <button class="btn btn-ghost btn-sm" data-renew="${s.id}">🔄 تجديد</button>
        ${rem > 0 ? `<button class="btn btn-ghost btn-sm" data-pay="${s.id}">💵 دفعة</button>` : ''}
        ${waRem ? `<a class="btn btn-ghost btn-sm" href="${waRem}" target="_blank" rel="noopener">💬 تحصيل</a>` : ''}
        <button class="btn btn-danger-ghost btn-sm" data-delsub="${s.id}">حذف</button>
      </div>
    </div>`;
  }).join('');

  $('subsList').querySelectorAll('[data-renew]').forEach(b => b.addEventListener('click', () => renewSub(b.dataset.renew)));
  $('subsList').querySelectorAll('[data-pay]').forEach(b => b.addEventListener('click', () => openPayModal(b.dataset.pay)));
  $('subsList').querySelectorAll('[data-delsub]').forEach(b => b.addEventListener('click', () => {
    askConfirm('حذف الاشتراك', 'متأكد من حذف الاشتراك ده؟', () => {
      db.subs = db.subs.filter(x => x.id !== b.dataset.delsub);
      saveDB(); renderSubs(); renderHome();
      toast('اتحذف الاشتراك');
    });
  }));
}

/* ---------- مودال الدفعة ---------- */
function openPayModal(sid) {
  const s = db.subs.find(x => x.id === sid);
  if (!s) return;
  const p = playerById(s.playerId);
  const rem = subRemaining(s);
  $('paySubId').value = sid;
  $('payInfo').textContent = (p ? p.name + ' — ' : '') + 'الإجمالي ' + (+s.price || 0).toLocaleString('en') + ' ج • المدفوع ' + subPaidAmount(s).toLocaleString('en') + ' ج • المتبقي ' + rem.toLocaleString('en') + ' ج';
  $('payAmount').value = rem || '';
  $('payDate').value = todayStr();
  openModal('payModal');
}

if ($('payForm')) $('payForm').addEventListener('submit', e => {
  e.preventDefault();
  const s = db.subs.find(x => x.id === $('paySubId').value);
  if (!s) return;
  const amt = +$('payAmount').value;
  if (!amt || amt <= 0) { toast('اكتب مبلغ الدفعة'); return; }
  const date = $('payDate').value || todayStr();
  s.payments = (s.payments || []).concat([{ date, amount: amt }]);
  s.paidAmount = subPaidAmount(s) + amt;
  if (s.paidAmount >= (+s.price || 0)) s.paid = true;
  saveDB();
  closeModal('payModal');
  renderAll();
  toast('اتسجلت الدفعة 💵');
});

/* ---------- مودال الاشتراك ---------- */
let sPriceManual = false;
$('sPrice').addEventListener('input', () => { sPriceManual = true; });

// ذكاء: آخر باقة اللاعب (عدد الشهور اللي بيشتريها عادة) — بنختار أحدث بداية ولو تعادلت أطول تغطية
function lastSubMonths(pid) {
  const ss = playerSubs(pid);
  if (!ss.length) return null;
  const best = ss.reduce((a, b) => ((b.start + b.end) > (a.start + a.end) ? b : a));
  return Math.max(1, Math.min(12, +best.months || 1));
}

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
    sPriceManual = true;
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
      const lm = lastSubMonths(presetPid);
      if (lm) $('sMonths').value = lm; // نفس الباقة اللي بيشتريها عادة
      autoPrice();
    }
  }
  openModal('subModal');
}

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
$('sPlayer').addEventListener('change', () => {
  sPriceManual = false;
  const lm = lastSubMonths($('sPlayer').value);
  if (lm) $('sMonths').value = lm;
  autoPrice();
});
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
    db.subs.push(Object.assign({ id: uid(), paidAmount: 0 }, data));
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
    start, end: addMonths(start, s.months), price, paid: false, paidAmount: 0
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
      // ذكاء: حالة اشتراك اللاعب تظهر عندك وقت الحضور
      const sub = activeSubOf(p.id) || playerSubs(p.id)[0] || null;
      let smart = '';
      if (sub) {
        const rem = subRemaining(sub);
        const st = subStatus(sub);
        if (st.key === 'expired') smart = `<button class="att-badge red" data-smartsub="${p.id}">اشتراك منتهي • جدّد</button>`;
        else if (rem > 0) smart = `<button class="att-badge orange" data-smartsub="${p.id}">متبقي ${rem.toLocaleString('en')} ج</button>`;
        else if (st.key === 'soon') smart = `<span class="att-badge yellow">${st.label}</span>`;
      }
      return `<div class="att-row">
        <div class="avatar">${esc((p.name || '؟').charAt(0))}</div>
        <div class="att-name"><h3>${esc(p.name)}</h3>${smart}</div>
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

  box.querySelectorAll('[data-smartsub]').forEach(b => b.addEventListener('click', () => {
    // ذكاء: ضغطة على الشارة = اشتراك جديد جاهز بنفس الباقة والسعر
    openSubModal(null, b.dataset.smartsub);
  }));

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
let locDaysSel = [];
function renderLocDaysChips() {
  $('lDays').innerHTML = WEEK_ORDER.map(d =>
    `<button type="button" class="chip ${locDaysSel.includes(d) ? 'active' : ''}" data-day="${d}">${d}</button>`
  ).join('');
  $('lDays').querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => {
    const d = c.dataset.day;
    locDaysSel = locDaysSel.includes(d) ? locDaysSel.filter(x => x !== d) : locDaysSel.concat([d]);
    renderLocDaysChips();
  }));
}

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
        ${(Array.isArray(l.days) && l.days.length) ? `<div class="pc-meta">🗓️ ${l.days.join('، ')}${l.time ? ' • ' + fmtTime(l.time) : ''}</div>` : (l.notes ? `<div class="pc-meta">🕒 ${esc(l.notes)}</div>` : '')}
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
  locDaysSel = [];
  if (lid) {
    const l = locById(lid);
    if (!l) return;
    $('locModalTitle').textContent = 'تعديل المكان';
    $('lId').value = l.id;
    $('lName').value = l.name || '';
    $('lAddress').value = l.address || '';
    $('lPriceKids').value = l.priceKids || '';
    $('lPriceAdults').value = l.priceAdults || '';
    $('lTime').value = l.time || '';
    $('lNotes').value = l.notes || '';
    locDaysSel = Array.isArray(l.days) ? l.days.slice() : [];
  } else {
    $('locModalTitle').textContent = 'مكان جديد';
    $('lId').value = '';
  }
  renderLocDaysChips();
  openModal('locModal');
}

$('locForm').addEventListener('submit', e => {
  e.preventDefault();
  const id = $('lId').value;
  const data = {
    name: $('lName').value.trim(),
    address: $('lAddress').value.trim(),
    days: locDaysSel.slice(),
    time: $('lTime').value || '',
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

/* ================= المصاريف ================= */
function openExpModal() {
  $('expForm').reset();
  $('eLoc').innerHTML = `<option value="">عام (مش لمكان معين)</option>` +
    db.locations.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
  $('eMonth').value = $('reportMonth').value || monthStr();
  openModal('expModal');
}

if ($('expForm')) $('expForm').addEventListener('submit', e => {
  e.preventDefault();
  const amount = +$('eAmount').value;
  const label = $('eLabel').value.trim();
  const month = $('eMonth').value;
  if (!amount || !label || !month) { toast('كمّل بيانات المصروف'); return; }
  db.expenses.push({ id: uid(), locId: $('eLoc').value, month, amount, label, date: month + '-01' });
  saveDB();
  closeModal('expModal');
  renderAll();
  toast('اتسجل المصروف 🧾');
});

/* ================= التقارير ================= */
function revenueTrendSVG() {
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i);
    months.push(d.getFullYear() + '-' + pad2(d.getMonth() + 1));
  }
  const data = months.map(m => {
    const subs = db.subs.filter(s => s.start.startsWith(m));
    return { m, total: subs.reduce((a, s) => a + (+s.price || 0), 0) };
  });
  const max = Math.max(...data.map(x => x.total), 1);
  const W = 330, H = 130, P = 22, bw = (W - P * 2) / 6;
  let bars = '';
  data.forEach((x, i) => {
    const h = Math.round((H - P * 2 - 10) * x.total / max);
    const x0 = P + i * bw + 5;
    const y = H - P - h;
    const cur = i === 5;
    bars += `<rect x="${x0}" y="${y}" width="${bw - 10}" height="${Math.max(h, 2)}" rx="4" fill="${cur ? '#ff5a3c' : 'rgba(255,90,60,.35)'}"/>`;
    if (x.total) bars += `<text x="${x0 + (bw - 10) / 2}" y="${y - 4}" font-size="9" text-anchor="middle" fill="currentColor">${x.total.toLocaleString('en')}</text>`;
    bars += `<text x="${x0 + (bw - 10) / 2}" y="${H - 8}" font-size="9" text-anchor="middle" fill="currentColor" opacity=".65">${MONTHS_AR[+x.m.slice(5) - 1].slice(0, 4)}</text>`;
  });
  return `<svg class="trend-svg" viewBox="0 0 ${W} ${H}">${bars}</svg>`;
}

function renderReports() {
  const m = $('reportMonth').value || monthStr();
  const body = $('reportsBody');
  const catOf = s => { const p = playerById(s.playerId); return p ? playerCat(p) : 'adults'; };

  const monthSubs = db.subs.filter(s => s.start.startsWith(m));
  const rev = monthSubs.reduce((a, s) => a + (+s.price || 0), 0);
  const collected = monthSubs.reduce((a, s) => a + Math.min(subPaidAmount(s), +s.price || 0), 0);
  const uncollected = rev - collected;
  const kidsRev = monthSubs.filter(s => catOf(s) === 'kids').reduce((a, s) => a + (+s.price || 0), 0);
  const adultsRev = rev - kidsRev;

  const monthExp = db.expenses.filter(e => e.month === m);
  const expTotal = monthExp.reduce((a, e) => a + (+e.amount || 0), 0);
  const net = collected - expTotal;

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
      ${syncIsOwner() ? `
      <div class="stat-card green"><div class="num">${rev.toLocaleString('en')}</div><div class="lbl">إجمالي الإيراد (ج)</div></div>
      <div class="stat-card green"><div class="num">${collected.toLocaleString('en')}</div><div class="lbl">المحصّل (ج)</div></div>
      <div class="stat-card red"><div class="num">${uncollected.toLocaleString('en')}</div><div class="lbl">لسه محصّلش (ج)</div></div>
      <div class="stat-card orange"><div class="num">${expTotal.toLocaleString('en')}</div><div class="lbl">المصاريف (ج)</div></div>
      <div class="stat-card ${net >= 0 ? 'green' : 'red'}"><div class="num">${net.toLocaleString('en')}</div><div class="lbl">صافي الربح (ج)</div></div>
      <div class="stat-card orange"><div class="num">${kidsRev.toLocaleString('en')}</div><div class="lbl">إيراد الأطفال (ج)</div></div>
      <div class="stat-card accent"><div class="num">${adultsRev.toLocaleString('en')}</div><div class="lbl">إيراد الكبار (ج)</div></div>
      ` : ''}
      <div class="stat-card accent"><div class="num">${attRate === null ? '—' : attRate + '%'}</div><div class="lbl">نسبة الحضور</div></div>
      <div class="stat-card"><div class="num">${pres}<span class="muted" style="font-size:1rem">/${tot}</span></div><div class="lbl">حضور من إجمالي</div></div>
    </div>

    ${syncIsOwner() ? `<h2 class="section-title">اتجاه الإيراد — آخر 6 شهور</h2>
    <div class="card">${revenueTrendSVG()}</div>` : ''}

    <div class="title-row">
      <h2 class="section-title">الإيراد والمصاريف لكل مكان</h2>
      <button class="btn btn-ghost btn-sm" id="expAddBtn">➕ مصروف</button>
    </div>
    ${db.locations.length ? db.locations.map(l => {
      const ls = monthSubs.filter(s => { const p = playerById(s.playerId); return p && p.locId === l.id; });
      const lr = ls.reduce((a, s) => a + (+s.price || 0), 0);
      const lc = ls.reduce((a, s) => a + Math.min(subPaidAmount(s), +s.price || 0), 0);
      const lrKids = ls.filter(s => catOf(s) === 'kids').reduce((a, s) => a + (+s.price || 0), 0);
      const lrAdults = lr - lrKids;
      const lexp = monthExp.filter(e => e.locId === l.id).reduce((a, e) => a + (+e.amount || 0), 0);
      const lnet = lc - lexp;
      const pct = rev ? Math.round(lr / rev * 100) : 0;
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
        <div class="pc-meta" style="margin-top:8px">🧾 مصاريف: <b>${lexp.toLocaleString('en')} ج</b> • ${lnet >= 0 ? '💰 صافي: <b style="color:var(--green)">' + lnet.toLocaleString('en') + ' ج</b>' : '📉 صافي: <b style="color:var(--red)">' + lnet.toLocaleString('en') + ' ج</b>'}</div>
      </div>`;
    }).join('') : emptyBox('📍', 'مفيش أماكن مسجلة.')}

    <h2 class="section-title">مصاريف ${fmtMonth(m)}</h2>
    ${monthExp.length ? monthExp.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')).map(e =>
      `<div class="card" style="padding:10px 14px">
        <div class="hist-row">
          <div class="hist-main">
            <h3 style="font-size:.9rem">${esc(e.label)}</h3>
            <div class="pc-meta">📍 ${e.locId ? esc(locName(e.locId)) : 'عام'}</div>
          </div>
          <span class="badge red">${(+e.amount || 0).toLocaleString('en')} ج</span>
          <button class="icon-btn" data-delexp="${e.id}">🗑️</button>
        </div>
      </div>`
    ).join('') : `<p class="muted small" style="padding:0 4px">مفيش مصاريف مسجلة في الشهر ده.</p>`}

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

  if ($('printMonthLabel')) $('printMonthLabel').textContent = 'تقرير ' + fmtMonth(m) + ' — اتولد ' + fmtDate(todayStr());
  if ($('expAddBtn')) $('expAddBtn').addEventListener('click', openExpModal);
  body.querySelectorAll('[data-delexp]').forEach(b => b.addEventListener('click', () => {    askConfirm('حذف المصروف', 'متأكد من حذف المصروف ده؟', () => {
      db.expenses = db.expenses.filter(x => x.id !== b.dataset.delexp);
      saveDB();
      renderReports(); renderHome();
      toast('اتحذف المصروف');
    });
  }));
}
$('reportMonth').addEventListener('change', renderReports);
if ($('printReportBtn')) $('printReportBtn').addEventListener('click', () => window.print());
if ($('waParentsBtn')) $('waParentsBtn').addEventListener('click', () => openWaModal('parents'));

/* ================= الواتساب الجماعي ================= */
let waFilter = 'soon';
let waRecipients = [];

const WA_FILTERS = [
  { key: 'soon', lbl: 'بينتهوا قريب' },
  { key: 'expired', lbl: 'منتهية' },
  { key: 'unpaid', lbl: 'مش مدفوعة' },
  { key: 'debt', lbl: 'المديونيات' },
  { key: 'parents', lbl: 'تقرير الأهالي' },
  { key: 'all', lbl: 'كل اللعيبة' }
];

const WA_TEMPLATES = {
  soon: 'أهلاً {الاسم} 🥊 اشتراكك في {المكان} بينتهي يوم {التاريخ}. المبلغ {المبلغ} جنيه. ياريت تجدد عشان نكمل مع بعض 💪',
  expired: 'أهلاً {الاسم} 🥊 اشتراكك في {المكان} انتهى يوم {التاريخ}. اجهز نفسك وارجع كمّل معانا — التجديد {المبلغ} جنيه 💪',
  unpaid: 'أهلاً {الاسم} 🥊 فضلك بتذكير بمبلغ اشتراك {المكان} — {المبلغ} جنيه. ممكن نتساكن في أقرب تدريب؟ 🙏',
  debt: 'أهلاً {الاسم} 🥊 فضلك بتذكير بالمتبقي من اشتراك {المكان} — {المبلغ} جنيه. ممكن نتساكن في أقرب تدريب؟ 🙏',
  parents: 'أهلاً 👋 تقرير {الاسم} للأسبوع الماضي:\n🏋️ الحضور: {الحضور}\n🔥 السلسلة: {السلسلة}\n💳 الاشتراك: {الاشتراك}\nشكراً لمتابعتكم ودعمكم 💪 — Capitano',
  all: 'أهلاً {الاسم} 🥊 منتظرينك في تدريب {المكان}. نورت 💪'
};

function waBuildRecipients() {
  const today = todayStr();
  const map = new Map();
  db.players.forEach(p => map.set(p.id, { p, sub: null }));
  db.subs.forEach(s => {
    const e = map.get(s.playerId);
    if (!e) return;
    if (waFilter === 'unpaid') {
      if (!s.paid && (!e.sub || s.end > e.sub.end)) e.sub = s;
    } else if (waFilter === 'debt') {
      if (subRemaining(s) > 0 && (!e.sub || s.end > e.sub.end)) e.sub = s;
    } else if (waFilter === 'expired') {
      if (daysBetween(today, s.end) < 0 && (!e.sub || s.end > e.sub.end)) e.sub = s;
    } else if (waFilter === 'soon') {
      const d = daysBetween(today, s.end);
      if (d >= 0 && d <= 7 && (!e.sub || s.end < e.sub.end)) e.sub = s;
    } else {
      if (!e.sub || s.end > e.sub.end) e.sub = s;
    }
  });
  let list = [...map.values()];
  if (waFilter === 'parents') {
    // تقرير الأهالي: كل اللعيبة — الرقم يفضل يكون ولي الأمر
    list.sort((a, b) => (a.p.name || '').localeCompare(b.p.name || '', 'ar'));
    return list;
  }
  if (waFilter !== 'all') list = list.filter(e => e.sub && (waFilter !== 'debt' || subRemaining(e.sub) > 0));
  if (waFilter === 'all') list.sort((a, b) => (a.p.name || '').localeCompare(b.p.name || '', 'ar'));
  else list.sort((a, b) => (a.sub.end || '9999').localeCompare(b.sub.end || '9999'));
  return list;
}

// حضور آخر 7 أيام للاعب
function attend7(pid) {
  const from = addDays(todayStr(), -6);
  let pres = 0, tot = 0;
  Object.keys(db.attendance).forEach(date => {
    if (date < from) return;
    Object.values(db.attendance[date]).forEach(rec => {
      if (rec[pid] !== undefined) { tot++; if (rec[pid] === 'present') pres++; }
    });
  });
  return { pres, tot };
}

function subLineForWA(p) {
  const sub = activeSubOf(p.id);
  const rem = sub ? subRemaining(sub) : 0;
  if (sub) return 'شغال لحد ' + fmtDate(sub.end) + (rem > 0 ? ' — متبقي ' + rem.toLocaleString('en') + ' ج' : ' ✅');
  const last = playerSubs(p.id)[0];
  return last ? 'منتهي من ' + fmtDate(last.end) : 'لسه من غير اشتراك';
}

function waFillTemplate(tpl, p, sub) {
  let price = sub ? (+sub.price || 0) : locPriceFor(p.locId, playerCat(p));
  if (sub && waFilter === 'debt') price = subRemaining(sub);
  const a7 = attend7(p.id);
  const streak = attStreak(p.id);
  return String(tpl || '')
    .split('{الاسم}').join(p.name || '')
    .split('{المكان}').join(locName(p.locId))
    .split('{التاريخ}').join(sub ? fmtDate(sub.end) : '—')
    .split('{المبلغ}').join(price.toLocaleString('en'))
    .split('{الحضور}').join(a7.tot ? a7.pres + ' حاضر من ' + a7.tot + ' تدريبات' : 'مفيش تدريبات مسجلة الأسبوع ده')
    .split('{السلسلة}').join(streak ? '🔥 ' + streak + ' تدريبات ورا بعض' : '—')
    .split('{الاشتراك}').join(subLineForWA(p));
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
    // تقرير الأهالي: الرقم لولي الأمر لو متسجل
    const ph = waFilter === 'parents' && normPhone(e.p.guardian) ? e.p.guardian : e.p.phone;
    const wa = waLink(ph, msg);
    const st = e.sub ? subStatus(e.sub) : null;
    return `<div class="card wa-row">
      <div class="row between">
        <div class="pc-top"><h3>${esc(e.p.name)}</h3>${st ? `<span class="badge ${st.cls}">${st.label}</span>` : ''}</div>
        <span class="muted small" dir="ltr">${ph ? esc(ph) : 'من غير رقم'}</span>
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

if ($('waTemplate')) $('waTemplate').addEventListener('input', waRenderList);
if ($('waBulkBtn')) $('waBulkBtn').addEventListener('click', () => openWaModal('soon'));
if ($('waBulkBtn2')) $('waBulkBtn2').addEventListener('click', () => openWaModal('soon'));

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

/* ================= زر الإضافة ================= */
$('fab').addEventListener('click', () => {
  switch (currentTab) {
    case 'subs': openSubModal(); break;
    case 'locs': openLocModal(); break;
    default: openPlayerModal();
  }
});

/* ================= النسخ الاحتياطي ================= */
function exportData() {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'capitano-backup-' + todayStr() + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
  localStorage.setItem('capitano_last_backup', todayStr());
  renderBackupRemind();
  toast('اتنزلت النسخة الاحتياطية ⬇️');
}

$('exportBtn').addEventListener('click', exportData);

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
          attendance: d.attendance || {},
          expenses: d.expenses || []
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
  askConfirm('مسح كل البيانات', 'هيتمسح كل حاجة: اللعيبة والاشتراكات والأماكن والحضور والمصاريف. متأكد؟', () => {
    db = { locations: [], players: [], subs: [], attendance: {}, expenses: [] };
    saveDB();
    renderAll();
    toast('اتمسحت كل البيانات');
  });
});

/* ================= بيانات تجريبية ================= */
$('sampleBtn').addEventListener('click', () => {
  askConfirm('بيانات تجريبية', 'هتتضاف أماكن ولعيبة واشتراكات وحضور ومصاريف تجريبية للتجربة (وهتفضل مع بياناتك). متأكد؟', () => {
    const l1 = uid(), l2 = uid();
    const today = todayStr();
    db.locations.push(
      { id: l1, name: 'صالة النجوم', address: 'شارع الشهيد', priceKids: 250, priceAdults: 350, days: ['السبت', 'الثلاثاء'], time: '18:00', notes: '' },
      { id: l2, name: 'نادي الشباب', address: 'كورنيش دمياط', priceKids: 200, priceAdults: 300, days: ['الأحد', 'الأربعاء'], time: '19:00', notes: '' }
    );
    const mkP = (name, phone, g, age, w, nid, guard, loc, extra) => {
      const p = Object.assign({ id: uid(), name, phone, gender: g, age, weight: w, nationalId: nid, guardian: guard, locId: loc, category: +age <= KIDS_MAX_AGE ? 'kids' : 'adults', notes: '', createdAt: today }, extra || {});
      if (w) p.weights = [{ date: today, kg: w }];
      db.players.push(p);
      return p;
    };
    const p1 = mkP('أحمد سامي', '01012345678', 'ذكر', 17, 58, '30201012301543', '01098765432', l1, {
      belts: [{ belt: 'أخضر', date: addDays(today, -90), note: '' }],
      weights: [{ date: addDays(today, -60), kg: 57 }, { date: addDays(today, -30), kg: 57.5 }, { date: addDays(today, -7), kg: 58 }]
    });
    const p2 = mkP('محمود عادل', '01123456789', 'ذكر', 21, 70, '30005122301687', '01234567890', l1);
    const p3 = mkP('يوسف النجار', '01234567890', 'ذكر', 15, 48, '', '01055544433', l2, {
      belts: [{ belt: 'أصفر', date: addDays(today, -30), note: 'امتحان النادي' }]
    });
    const p4 = mkP('سلمى حسن', '01098761234', 'أنثى', 14, 52, '', '01144455566', l2);
    const p5 = mkP('كريم مصطفى', '01555667788', 'ذكر', 25, 75, '29903052301998', '', l1);
    const mkS = (p, months, start, price, paid, paidAmount) => {
      const s = { id: uid(), playerId: p.id, months, start, end: addMonths(start, months), price, paid, paidAmount: paidAmount || 0, payments: paidAmount ? [{ date: start, amount: paidAmount }] : [] };
      db.subs.push(s);
      return s;
    };
    mkS(p1, 1, addDays(today, -25), 350, true);
    mkS(p2, 3, addDays(today, -5), 1050, false, 300); // دفعة جزئية → مديونية 750
    mkS(p3, 1, addDays(today, -3), 200, true);
    mkS(p4, 1, addDays(today, -2), 200, true);
    mkS(p5, 1, addDays(today, -80), 350, true); // منتهي
    db.expenses.push(
      { id: uid(), locId: l1, month: monthStr(), amount: 1500, label: 'إيجار صالة النجوم', date: monthStr() + '-01' },
      { id: uid(), locId: l2, month: monthStr(), amount: 1200, label: 'إيجار نادي الشباب', date: monthStr() + '-01' }
    );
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
  cleanupLegacyCloud();
  if ($('setupBtn') && $('loginGate')) {
    initAuthUI();
    applyGate();
  }
  applyRoleUI();
  renderAll();
  switchTab('home');
  // إلغاء وضع "الشغل المحلي": كل الأجهزة بتتصل بالسيرفر — الأجهزة القديمة اللي كانت متخطاة بتترحّل هنا
  try { localStorage.removeItem('capitano_gate_optout'); } catch (e) {}
  // ربط تلقائي بعد بوابة السيرفر: تسجيل دخول الموقع بيجهز الجهاز للمزامنة فوراً
  try {
    const g = JSON.parse(localStorage.getItem('capitano_gate_login') || 'null');
    if (g && g.token && !syncOn()) {
      syncCfg = { url: location.protocol.startsWith('http') ? location.origin : '', username: g.username, token: g.token, role: g.role, lastSync: null };
      syncSaveCfg();
      localStorage.removeItem('capitano_gate_login');
      applyRoleUI();
    }
  } catch (e) {}
  if (syncOn()) {
    syncPull(true).then(() => { syncListen(); renderSyncCard(); });
  } else if (location.protocol.startsWith('http')) {
    // أي جهاز مش متصل: لو السيرفر موجود نطلب الاتصال — البيانات مشتركة بين كل الأجهزة (مفيش شغل محلي)
    probeServer().then(h => { if (h) showConnectGate(''); });
  }
  bindConnectGate();
  // رجوع للتطبيق = سحب أي جديد + دفع أي معلق فوراً (حتى التطبيق المثبت يفضل محدث)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !syncOn()) return;
    // رجوع للتطبيق: التعديل المعلق يندفع الأول وبعدها نسحب — الترتيب ده بيمنع ضياع البيانات
    if (syncPushTimer) { clearTimeout(syncPushTimer); syncPushTimer = null; syncPush().then(() => syncPull(true)); }
    else syncPull(true);
  });
  window.addEventListener('pagehide', () => {
    if (syncOn() && syncPushTimer) { clearTimeout(syncPushTimer); syncPushTimer = null; syncPush(); }
  });
}

/* ================= المزامنة بين الأجهزة ☁️ ================= */
/* الجهاز بتاع الكابتن هو المرجع: أي تعديل عنده بيدفع للسيرفر، وباقي الأجهزة بتسحب. */
const SYNC_KEY = 'capitano_sync_v1';
let syncCfg = null;
try { syncCfg = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null'); } catch (e) { syncCfg = null; }
let syncPushTimer = null;
let syncEs = null;
let syncPulling = false;
/* طابور واحد يرقّم السحب والدفع — التشابك بينهم هو اللي كان ممكن يضيّع بيانات */
let syncChain = Promise.resolve();
function syncQueue(fn) {
  const p = syncChain.then(fn, fn);
  syncChain = p.then(() => {}, () => {});
  return p;
}

function syncSaveCfg() {
  if (syncCfg) localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
  else localStorage.removeItem(SYNC_KEY);
}
function syncOn() { return !!(syncCfg && syncCfg.url && syncCfg.token); }
function syncCanWrite() { return syncOn() && (syncCfg.role === 'owner' || syncCfg.role === 'coach'); }
function syncIsOwner() { return !syncOn() || syncCfg.role === 'owner'; }
function syncBase() {
  if (syncCfg && syncCfg.url) return String(syncCfg.url).replace(/\/+$/, '');
  return location.protocol.startsWith('http') ? location.origin.replace(/\/+$/, '') : '';
}
function syncApi(path, opts) {
  opts = opts || {};
  opts.headers = Object.assign({}, opts.headers, syncOn() ? { Authorization: 'Bearer ' + syncCfg.token } : {});
  return fetch(syncBase() + path, opts);
}

/* صلاحيات المالك: المدرب المساعد مش بيشوف الفلوس ولا الإعدادات */
function applyRoleUI() {
  const coach = syncOn() && syncCfg.role !== 'owner';
  document.querySelectorAll('[data-tab="settings"], [data-tab="reports"]').forEach(b => {
    if (b) b.style.display = coach ? 'none' : '';
  });
}

function syncPush() {
  if (!syncCanWrite()) return Promise.resolve();
  return syncQueue(async () => {
  try {
    const r = await syncApi('/api/db', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRev: db._rev || 0, data: db })
    });
    if (r.status === 409) {
      // السيرفر شايف نسخة أحدث — جهاز الكابتن هو المرجع: ناخد رقم المراجعة وندفع تاني
      const j = await r.json().catch(() => ({}));
      db._rev = j.currentRev || ((db._rev || 0) + 1);
      syncPush(); // إعادة الدفع في الطابور — من غير استدعاء متداخل يجمّد السلسلة
      return;
    }
    if (r.ok) {
      const j = await r.json();
      db._rev = j.rev;
      syncCfg.lastSync = new Date().toISOString();
      syncSaveCfg();
      renderSyncCard();
    }
  } catch (e) { /* أوفلاين — هنجرب مع أول تعديل جاي */ }
  });
}

function scheduleSync() {
  if (!syncCanWrite()) return;
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(() => { syncPushTimer = null; syncPush(); }, 1200);
}

function mergeLocalIntoServer(srv) {
  // أول اتصال لجهاز عليه شغل محلي: ندمج اللي هنا ومش موجود على السيرفر — مفيش حاجة بتضيع
  srv.parentLinks = srv.parentLinks || {};
  srv.attendance = srv.attendance || {};
  const locIds = new Set(srv.locations.map(l => l.id));
  (db.locations || []).forEach(l => { if (!locIds.has(l.id)) { srv.locations.push(l); locIds.add(l.id); } });
  const playerIds = new Set(srv.players.map(p => p.id));
  (db.players || []).forEach(p => {
    if (playerIds.has(p.id)) return;
    if (p.locId && !locIds.has(p.locId) && srv.locations.length) p.locId = srv.locations[0].id;
    srv.players.push(p);
    playerIds.add(p.id);
    if (db.parentLinks && db.parentLinks[p.id] && !srv.parentLinks[p.id]) srv.parentLinks[p.id] = db.parentLinks[p.id];
  });
  const subIds = new Set(srv.subs.map(s => s.id));
  (db.subs || []).forEach(s => { if (!subIds.has(s.id) && playerIds.has(s.playerId)) { srv.subs.push(s); subIds.add(s.id); } });
  const expIds = new Set(srv.expenses.map(x => x.id));
  (db.expenses || []).forEach(x => { if (!expIds.has(x.id)) { srv.expenses.push(x); expIds.add(x.id); } });
  Object.keys(db.attendance || {}).forEach(d => { srv.attendance[d] = Object.assign(srv.attendance[d] || {}, db.attendance[d]); });
  return srv;
}

function syncPull(silent) {
  if (!syncOn() || syncPulling) return Promise.resolve();
  syncPulling = true;
  return syncQueue(async () => {
  try {
    const r = await syncApi('/api/db');
    if (r.status === 401) {
      try { if (syncEs) syncEs.close(); } catch (e) {}
      syncEs = null;
      syncCfg = null;
      syncSaveCfg();
      applyRoleUI();
      renderSyncCard();
      showConnectGate('جلسة انتهت — سجل دخول تاني');
      return;
    }
    const j = await r.json();
    if (j.data && (j.rev > 0 || (j.data.players && j.data.players.length))) {
      if ((db._rev || 0) < j.rev && syncPushTimer) {
        // فيه تعديلات محلية لسه ما اندفعتش — نpushها الأول وبعدها نسحب تاني (مفيش حاجة بتضيع)
        clearTimeout(syncPushTimer); syncPushTimer = null;
        syncPush().then(() => syncPull(true));
        return;
      }
      if ((db._rev || 0) < j.rev) {
        if (!db._rev && (db.players || []).length && (j.data.players || []).length) {
          // أول اتصال لجهاز عليه شغل محلي — ندمج بدل ما نطمس، وبعدها ندفع الدمج للسيرفر
          j.data.parentLinks = j.data.parentLinks || {};
          db = mergeLocalIntoServer(j.data);
          db._rev = j.rev;
          saveDB({ skipSync: true });
          renderAll();
          syncPush();
        } else {
          db = j.data;
          db.parentLinks = db.parentLinks || {};
          db._rev = j.rev;
          saveDB({ skipSync: true });
          renderAll();
          if (!silent) toast('اتحدّثت البيانات من السحابة ☁️');
        }
      } else if ((db._rev || 0) > j.rev) {
        syncPush(); return; // الجهاز ده أحدث — يدفع نسخته
      }
    } else if (syncCanWrite() && db.players.length) {
      syncPush(); return; // السيرفر لسه فاضي — أول جهاز يدفع نسخته
    }
    if (syncCfg) { syncCfg.lastSync = new Date().toISOString(); syncSaveCfg(); }
    renderSyncCard();
  } catch (e) {
    if (!silent) toast('مش قادر أوصل للسيرفر');
  } finally {
    syncPulling = false;
  }
  });
}

function syncListen() {
  if (!syncOn() || syncEs) return;
  try {
    syncEs = new EventSource(syncBase() + '/api/events');
    syncEs.onmessage = m => {
      try {
        const j = JSON.parse(m.data);
        if (j.type === 'changed' && j.rev > (db._rev || 0)) syncPull(true);
      } catch (e) {}
    };
  } catch (e) { syncEs = null; }
}

/* لينك الأهل */
function parentTokenOf(pid) { return (db.parentLinks || {})[pid] || null; }
function makeParentToken() {
  try {
    const a = new Uint8Array(10);
    crypto.getRandomValues(a);
    return Array.from(a).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) { return 'p' + uid() + Math.random().toString(36).slice(2, 8); }
}
function parentURL(pid) {
  const t = parentTokenOf(pid);
  if (!t) return null;
  return syncBase() + '/parent/' + t;
}

/* لوحة المستخدمين (للمالك) */
function openUsersPanel() {
  $('uMsg').textContent = '';
  $('uResetArea').style.display = 'none';
  $('uNewUser').value = '';
  $('uNewPass').value = '';
  renderUsersPanel();
  openModal('usersModal');
}

function renderUsersPanel() {
  const box = $('usersList');
  if (!box) return;
  box.innerHTML = '<p class="muted small">جاري التحميل...</p>';
  fetch(syncBase() + '/api/accounts', { headers: { Authorization: 'Bearer ' + syncCfg.token } })
    .then(r => r.json())
    .then(j => {
      const list = j.accounts || [];
      if (!box.isConnected) return;
      box.innerHTML = list.map(a => {
        const when = a.createdAt ? new Date(a.createdAt).toLocaleDateString('ar-EG') : '';
        const owner = a.role === 'owner';
        return `<div class="user-row">
          <div class="avatar">${esc((a.username || '؟').charAt(0))}</div>
          <div class="user-main">
            <h3>${esc(a.username)} ${owner ? '<span class="badge orange">👑 المالك</span>' : '<span class="badge blue">🥊 مدرب</span>'}</h3>
            <div class="pc-meta">${owner ? 'حسابك — بتدخل بيه من بوابة الموقع' : 'اتضاف ' + when}</div>
          </div>
          ${owner ? '' : `<div class="pc-actions">
            <button class="btn btn-ghost btn-sm" data-ureset="${esc(a.username)}">🔑</button>
            <button class="btn btn-danger-ghost btn-sm" data-udel="${esc(a.username)}">🗑️</button>
          </div>`}
        </div>`;
      }).join('');
      box.querySelectorAll('[data-udel]').forEach(b => b.addEventListener('click', () => {
        askConfirm('حذف الحساب', 'متأكد من حذف حساب "' + b.dataset.udel + '"؟ مش هيعرف يدخل الموقع أو التطبيق تاني.', () => {
          fetch(syncBase() + '/api/accounts?username=' + encodeURIComponent(b.dataset.udel), {
            method: 'DELETE', headers: { Authorization: 'Bearer ' + syncCfg.token }
          }).then(r => r.json()).then(j => {
            if (j.ok) { toast('اتشال الحساب'); renderUsersPanel(); }
            else { $('uMsg').textContent = j.error || 'حصلت مشكلة'; }
          }).catch(() => { $('uMsg').textContent = 'مش قادر أوصل للسيرفر'; });
        });
      }));
      box.querySelectorAll('[data-ureset]').forEach(b => b.addEventListener('click', () => {
        $('uResetArea').style.display = 'block';
        $('uResetName').textContent = b.dataset.ureset;
        $('uResetPass').value = '';
        $('uResetPass').focus();
      }));
    })
    .catch(() => { box.innerHTML = '<p class="muted small">مش قادر يجيب القايمة من السيرفر.</p>'; });
}

if ($('uAddBtn')) $('uAddBtn').addEventListener('click', () => {
  const u = $('uNewUser').value.trim(), p = $('uNewPass').value;
  if (!u || !p) { $('uMsg').textContent = 'كمّل الاسم وكلمة السر'; return; }
  if (p.length < 4) { $('uMsg').textContent = 'كلمة السر 4 حروف على الأقل'; return; }
  fetch(syncBase() + '/api/accounts', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + syncCfg.token },
    body: JSON.stringify({ username: u, password: p })
  }).then(r => r.json()).then(j => {
    if (j.ok) { toast('اتضاف الحساب 🥊'); $('uNewUser').value = ''; $('uNewPass').value = ''; $('uMsg').textContent = 'اتضاف ✅ — ابعت للمدرب: اسم المستخدم «' + u + '» والكلمة اللي كتبتها (هيسجل بيهم أول ما يفتح الموقع في شاشة الاتصال)'; renderUsersPanel(); }
    else $('uMsg').textContent = j.error || 'حصلت مشكلة';
  }).catch(() => { $('uMsg').textContent = 'مش قادر أوصل للسيرفر'; });
});

if ($('uResetBtn')) $('uResetBtn').addEventListener('click', () => {
  const u = $('uResetName').textContent, np = $('uResetPass').value;
  if (!np || np.length < 4) { $('uMsg').textContent = 'الكلمة الجديدة 4 حروف على الأقل'; return; }
  fetch(syncBase() + '/api/accounts/reset', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + syncCfg.token },
    body: JSON.stringify({ username: u, newPass: np })
  }).then(r => r.json()).then(j => {
    if (j.ok) { toast('اتصفرت كلمة السر 🔑'); $('uResetArea').style.display = 'none'; $('uMsg').textContent = ''; }
    else $('uMsg').textContent = j.error || 'حصلت مشكلة';
  }).catch(() => { $('uMsg').textContent = 'مش قادر أوصل للسيرفر'; });
});

if ($('uResetCancel')) $('uResetCancel').addEventListener('click', () => { $('uResetArea').style.display = 'none'; });

/* كارت المزامنة في الإعدادات */
/* شاشة الاتصال داخل التطبيق: كل جهاز بيتصل بنفسه (يوزر + باسورد بس) */
function showConnectGate(msg) {
  const g = $('connectGate');
  if (!g) return;
  $('connectMsg').textContent = msg || '';
  $('cUser').value = '';
  $('cPass').value = '';
  g.classList.add('show');
  setTimeout(() => { try { $('cUser').focus(); } catch (e) {} }, 150);
}

function hideConnectGate() {
  const g = $('connectGate');
  if (g) g.classList.remove('show');
}

async function probeServer() {
  // السيرفر موجود؟ (مع مهلة قصيرة — لو أوف لاين يكمل محلي عادي)
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1800);
    const h = await fetch(location.origin + '/api/health', { signal: ctl.signal }).then(r => r.json());
    clearTimeout(t);
    return h;
  } catch (e) { return null; }
}

function bindConnectGate() {
  if (!$('connectGate')) return;
  $('cConnectBtn').addEventListener('click', async () => {
    const u = $('cUser').value.trim(), p = $('cPass').value, msg = $('connectMsg');
    if (!u || !p) { msg.textContent = 'اكتب اسم المستخدم وكلمة السر'; return; }
    msg.textContent = 'جاري الاتصال...';
    try {
      const r = await fetch(location.origin + '/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p })
      });
      const j = await r.json();
      if (!r.ok) {
        msg.textContent = j.error || 'حصلت مشكلة';
        const box = $('connectBox');
        box.classList.add('shake'); setTimeout(() => box.classList.remove('shake'), 400);
        return;
      }
      syncCfg = { url: location.origin, username: j.username, token: j.token, role: j.role, lastSync: null };
      syncSaveCfg();
      localStorage.removeItem('capitano_gate_optout');
      applyRoleUI();
      hideConnectGate();
      renderAll();
      await syncPull(false);
      syncListen();
      toast('اتصلت ☁️ بياناتك على السيرفر من دلوقتي');
    } catch (e) {
      msg.textContent = 'مش قادر أوصل للسيرفر — جرب تاني';
    }
  });
  $('cPass').addEventListener('keydown', e => { if (e.key === 'Enter') $('cConnectBtn').click(); });
}

function logoutFromSite() {
  fetch(location.origin + '/api/logout', { method: 'POST' }).catch(() => {});
  try { if (syncEs) syncEs.close(); } catch (e) {}
  syncEs = null;
  syncCfg = null;
  syncSaveCfg();
  toast('بتخرج من الموقع...');
  setTimeout(() => location.reload(), 300);
}

function renderSyncCard() {
  const body = $('syncBody');
  if (!body) return;
  if (syncOn()) {
    const roleLbl = syncCfg.role === 'owner' ? 'مالك 👑' : 'مدرب مساعد 🥊';
    const last = syncCfg.lastSync ? new Date(syncCfg.lastSync).toLocaleString('ar-EG') : 'لسه';
    body.innerHTML = `
      <div class="sync-status"><span class="sync-dot on"></span> متصل — ${esc(syncCfg.username)} (${roleLbl})</div>
      <p class="muted small">بياناتك متخزنة على السيرفر وبتتزامن تلقائياً • آخر مزامنة: ${esc(last)}</p>
      ${syncCfg.role === 'owner' ? '<button class="btn btn-ghost btn-block" id="usersOpenBtn">👥 لوحة المستخدمين</button>' : ''}
      <button class="btn-link" id="pwToggle">🔑 تغيير كلمة سر الحساب</button>
      <div id="pwArea" style="display:none">
        <label>كلمة السر الحالية<input id="pwOld" type="password" dir="ltr" style="text-align:left" autocomplete="current-password"></label>
        <label>الجديدة<input id="pwNew" type="password" dir="ltr" style="text-align:left" autocomplete="new-password"></label>
        <label>تأكيد الجديدة<input id="pwNew2" type="password" dir="ltr" style="text-align:left" autocomplete="new-password"></label>
        <button class="btn btn-primary btn-sm" id="pwSaveBtn">احفظ</button>
        <p class="muted small" id="pwMsg"></p>
      </div>
      <button class="btn btn-danger-ghost btn-block" id="gateLogoutBtn">🚪 خروج من الموقع</button>`;
    if ($('usersOpenBtn')) $('usersOpenBtn').addEventListener('click', openUsersPanel);
    $('pwToggle').addEventListener('click', () => {
      const a = $('pwArea');
      a.style.display = a.style.display === 'none' ? 'block' : 'none';
    });
    $('pwSaveBtn').addEventListener('click', () => {
      const m = $('pwMsg');
      const o = $('pwOld').value, n1 = $('pwNew').value, n2 = $('pwNew2').value;
      if (!o || !n1) { m.textContent = 'كمّل كلمة السر الحالية والجديدة'; return; }
      if (n1 !== n2) { m.textContent = 'التأكيد مش مطابق للجديدة'; return; }
      if (n1.length < 4) { m.textContent = 'الجديدة لازم 4 حروف على الأقل'; return; }
      fetch(syncBase() + '/api/password', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + syncCfg.token },
        body: JSON.stringify({ oldPass: o, newPass: n1 })
      }).then(r => r.json()).then(j => {
        if (j.ok) { toast('اتغيرت كلمة السر 🔑'); $('pwOld').value = ''; $('pwNew').value = ''; $('pwNew2').value = ''; $('pwArea').style.display = 'none'; }
        else m.textContent = j.error || 'حصلت مشكلة';
      }).catch(() => { m.textContent = 'مش قادر أوصل للسيرفر'; });
    });
    $('gateLogoutBtn').addEventListener('click', logoutFromSite);
    return;
  }
  body.innerHTML = `
    <div class="sync-status"><span class="sync-dot"></span> الجهاز مش متصل بالسيرفر</div>
    <p class="muted small">البيانات هنا على الجهاز ده بس ومش هتتشاف من تليفوناتك التانية. اتصل بالسيرفر عشان بياناتك تتخزن هناك وتتشاف من كل الأجهزة.</p>
    <button class="btn btn-primary btn-block" id="reloginBtn">🔗 اتصال بالسيرفر</button>`;
  $('reloginBtn').addEventListener('click', () => showConnectGate(''));
}

/* ================= قفل التطبيق برمز دخول ================= */
const AUTH_KEY = 'capitano_auth_v1';
const KEEP_KEY = 'capitano_keep_login';
const SESSION_KEY = 'capitano_unlocked';
// القفل التلقائي بعد 5 دقايق من عدم الاستخدام (قابل للضبط للاختبار)
const AUTO_LOCK_MS = +(localStorage.getItem('capitano_auto_lock_ms')) || 5 * 60 * 1000;
const AUTO_LOCK_TICK = +(localStorage.getItem('capitano_auto_lock_tick')) || 30000;
let lastActivity = Date.now();
let autoLocked = false;

function authCfg() { try { return JSON.parse(localStorage.getItem(AUTH_KEY)); } catch (e) { return null; } }
function isUnlocked() {
  try { return localStorage.getItem(KEEP_KEY) === '1' || sessionStorage.getItem(SESSION_KEY) === '1'; }
  catch (e) { return false; }
}

const te = new TextEncoder();
function b64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function u8(str) { return Uint8Array.from(atob(str), c => c.charCodeAt(0)); }

async function pinHash(pin, saltB64, algo) {
  const salt = u8(saltB64);
  if (typeof crypto !== 'undefined' && crypto.subtle && algo !== 'weak') {
    const km = await crypto.subtle.importKey('raw', te.encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 60000, hash: 'SHA-256' }, km, 256);
    return { algo: 'pbkdf2', hash: b64(new Uint8Array(bits)) };
  }
  let h1 = 5381, h2 = 52711;
  const str = saltB64 + ':' + pin;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = ((h1 * 33) ^ c) >>> 0;
    h2 = ((h2 * 31) ^ c) >>> 0;
  }
  return { algo: 'weak', hash: 'w' + h1.toString(36) + h2.toString(36) };
}

let resetArm = false;
function authErr(msg) {
  $('loginError').textContent = msg;
  const box = $('loginBox');
  box.classList.remove('shake');
  void box.offsetWidth;
  box.classList.add('shake');
}

function applyGate() {
  const auth = authCfg();
  const gate = $('loginGate');
  $('loginError').textContent = '';
  $('forgotArea').style.display = 'none';
  resetArm = false;
  $('resetBtn').textContent = 'مسح كل البيانات وإعادة التعيين';
  if (auth && (!isUnlocked() || autoLocked)) {
    $('loginSetup').style.display = 'none';
    $('loginUnlock').style.display = 'block';
    $('hintShow').textContent = auth.hint ? 'تلميح: ' + auth.hint : '';
    $('pinInput').value = '';
    gate.classList.add('show');
    return true;
  }
  if (!auth) {
    $('loginUnlock').style.display = 'none';
    $('loginSetup').style.display = 'block';
    $('newPin').value = '';
    $('newPin2').value = '';
    $('pinHint').value = '';
    gate.classList.add('show');
    return true;
  }
  gate.classList.remove('show');
  return false;
}

async function doSetup() {
  const p1 = $('newPin').value, p2 = $('newPin2').value;
  if (!p1 || p1.length < 4) return authErr('الرمز لازم 4 حروف على الأقل');
  if (p1 !== p2) return authErr('الرمزين مش متطابقين');
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const { algo, hash } = await pinHash(p1, salt);
  const keep = $('keepLogin').checked;
  localStorage.setItem(AUTH_KEY, JSON.stringify({ salt, algo, hash, hint: $('pinHint').value.trim() }));
  if (keep) localStorage.setItem(KEEP_KEY, '1'); else localStorage.removeItem(KEEP_KEY);
  sessionStorage.setItem(SESSION_KEY, '1');
  autoLocked = false;
  applyGate();
  toast('اتفعّل رمز الدخول 🔒');
}

async function doUnlock() {
  const auth = authCfg();
  if (!auth) return applyGate();
  const pin = $('pinInput').value;
  if (!pin) return authErr('اكتب رمز الدخول الأول');
  const { algo, hash } = await pinHash(pin, auth.salt, auth.algo);
  if (hash !== auth.hash) { authErr('الرمز غلط — جرب تاني أو استخدم التلميح'); return; }
  if ($('keepLogin2').checked) localStorage.setItem(KEEP_KEY, '1'); else localStorage.removeItem(KEEP_KEY);
  sessionStorage.setItem(SESSION_KEY, '1');
  autoLocked = false;
  applyGate();
}

function lockNow() {
  if (!authCfg()) return;
  sessionStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(KEEP_KEY);
  autoLocked = false;
  applyGate();
}

function autoLockNow() {
  // قفل تلقائي: بيسيب خيار "افضلني مسجل" زي ما هو، بس بيقفل الجلسة الحالية
  autoLocked = true;
  applyGate();
}

function doReset() {
  if (!resetArm) {
    resetArm = true;
    $('resetBtn').textContent = '⚠️ متأكد؟ اضغط تاني للمسح النهائي';
    return;
  }
  localStorage.removeItem(DB_KEY);
  localStorage.removeItem(AUTH_KEY);
  localStorage.removeItem(KEEP_KEY);
  sessionStorage.removeItem(SESSION_KEY);
  db = { locations: [], players: [], subs: [], attendance: {}, expenses: [] };
  saveDB();
  renderAll();
  applyGate();
  toast('اتعاد التعيين — اعمل رمز جديد');
}

async function doChangePin() {
  const auth = authCfg();
  if (!auth) return;
  const cur = $('curPin').value, n1 = $('newPinC').value, n2 = $('newPinC2').value;
  if (!cur) { toast('اكتب الرمز الحالي الأول'); return; }
  const curH = await pinHash(cur, auth.salt, auth.algo);
  if (curH.hash !== auth.hash) { toast('الرمز الحالي غلط ⚠️'); return; }
  if (!n1 || n1.length < 4) { toast('الرمز الجديد لازم 4 حروف على الأقل'); return; }
  if (n1 !== n2) { toast('الرمزين الجداد مش متطابقين'); return; }
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const { algo, hash } = await pinHash(n1, salt);
  localStorage.setItem(AUTH_KEY, JSON.stringify({ salt, algo, hash, hint: auth.hint }));
  $('curPin').value = '';
  $('newPinC').value = '';
  $('newPinC2').value = '';
  toast('اتغير رمز الدخول ✅');
}

function cleanupLegacyCloud() {
  ['capitano_sync_v1', 'capitano_last_sync', 'capitano_last_change'].forEach(k => {
    try { localStorage.removeItem(k); } catch (e) {}
  });
}

function initAuthUI() {
  $('setupBtn').addEventListener('click', doSetup);
  $('unlockBtn').addEventListener('click', doUnlock);
  $('pinInput').addEventListener('keydown', e => { if (e.key === 'Enter') doUnlock(); });
  $('newPin').addEventListener('keydown', e => { if (e.key === 'Enter') doSetup(); });
  $('newPin2').addEventListener('keydown', e => { if (e.key === 'Enter') doSetup(); });
  $('forgotBtn').addEventListener('click', () => {
    const a = $('forgotArea');
    a.style.display = a.style.display === 'none' ? 'block' : 'none';
  });
  $('resetBtn').addEventListener('click', doReset);
  $('lockBtn').addEventListener('click', lockNow);
  $('lockNowBtn').addEventListener('click', lockNow);
  $('changePinBtn').addEventListener('click', doChangePin);
  // تذكير النسخة الاحتياطية
  if ($('backupNowBtn')) $('backupNowBtn').addEventListener('click', exportData);
  if ($('backupDismissBtn')) $('backupDismissBtn').addEventListener('click', () => {
    localStorage.setItem('capitano_backup_dismissed', todayStr());
    $('backupRemind').style.display = 'none';
  });
  // القفل التلقائي: نشاط المستخدم بيحدّث العدّاد
  ['click', 'touchstart', 'keydown'].forEach(evt =>
    document.addEventListener(evt, () => { lastActivity = Date.now(); }, { passive: true })
  );
  setInterval(() => {
    if (!authCfg()) return;
    if ($('loginGate').classList.contains('show')) return;
    if (Date.now() - lastActivity > AUTO_LOCK_MS) autoLockNow();
  }, AUTO_LOCK_TICK);
}

init();
