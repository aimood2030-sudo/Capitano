#!/usr/bin/env node
/* ============================================================
   Capitano Sync Server v2 — تخزين SQLite + سجل تعديلات + نسخ احتياطية
   تشغيل:  node server/index.js   (أو PORT=80 node server/index.js)
   متطلبات: Node 22.13 أو أحدث (لدعم node:sqlite المدمجة — بدون أي مكتبات)
   ------------------------------------------------------------
   - بيخدم تطبيق PWA + REST API + بث لحظي SSE من نفس المنفذ
   - التخزين: SQLite (WAL) في server/data/capitano.db — كتابة ذرية بمعاملات
     * الحضور مخزّن صف-بصف مفهرس (date, locId, playerId) — أسرع جدول وأكثرهم نمواً
     * باقي الكيانات في جداول بعمود JSON (توافق كامل مع حقول المستقبل)
   - سجل تعديلات (audit): كل دفعة بيتم تسجيلها (مين، امتى، عدد السجلات)
   - نسخ احتياطية تلقائية دوّارة: كل 6 ساعات كحد أقصى، يبقى آخر 30 نسخة
   - حسابات: مالك + مدربين مساعدين (scrypt + توكنات HMAC 90 يوم)
   - بوابة أهل لكل لاعب بلينك سري /parent/<token>
   - ترحيل تلقائي من النسخة القديمة (gym.json/accounts.json) أول تشغيل
   ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); }
catch (e) {
  console.error('❌ محتاج Node 22.13 أو أحدث عشان node:sqlite — النسخة الحالية: ' + process.version);
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'capitano.db');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const OLD_GYM = path.join(DATA_DIR, 'gym.json');
const OLD_ACCOUNTS = path.join(DATA_DIR, 'accounts.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.txt');
/* ---------- إعدادات السيرفر من .env (من غير مكتبات) ---------- */
function loadEnvFile() {
  [path.join(__dirname, '.env'), path.join(ROOT, '.env')].forEach(f => {
    try {
      fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach(line => {
        if (line.trim().startsWith('#')) return;
        const m = line.match(/^\s*([\w.]+)\s*=\s*(.*)\s*$/);
        if (!m) return;
        let v = m[2].trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        if (process.env[m[1]] === undefined) process.env[m[1]] = v;
      });
    } catch (e) {}
  });
}
loadEnvFile();
const PORT = +(process.env.PORT || 8000);
const OWNER_USER = process.env.OWNER_USER || '';
const OWNER_PASS = process.env.OWNER_PASS || '';
const TOKEN_DAYS = 90;
const BACKUP_INTERVAL = 6 * 3600e3;   // أقصى فترة بين نسختين
const BACKUP_KEEP = 30;

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------- مفتاح توقيع الجلسات ---------- */
const secret = (() => {
  try { return fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, s);
    return s;
  }
})();

/* ---------- قاعدة البيانات ---------- */
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec(`
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS accounts (username TEXT PRIMARY KEY, salt TEXT, hash TEXT, role TEXT, createdAt TEXT);
CREATE TABLE IF NOT EXISTS audit (rev INTEGER PRIMARY KEY, by TEXT, at TEXT, players INTEGER, subs INTEGER, att INTEGER, expenses INTEGER);
CREATE TABLE IF NOT EXISTS locations (id TEXT PRIMARY KEY, data TEXT);
CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, locId TEXT, name TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS subs (id TEXT PRIMARY KEY, playerId TEXT, start TEXT, end TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS attendance (date TEXT, locId TEXT, playerId TEXT, state TEXT, PRIMARY KEY (date, locId, playerId));
CREATE INDEX IF NOT EXISTS att_by_date ON attendance (date);
CREATE INDEX IF NOT EXISTS att_by_player ON attendance (playerId);
CREATE TABLE IF NOT EXISTS expenses (id TEXT PRIMARY KEY, month TEXT, locId TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS parent_links (playerId TEXT PRIMARY KEY, token TEXT UNIQUE);
`);
function getMeta(k) { const r = db.prepare('SELECT v FROM meta WHERE k=?').get(k); return r ? r.v : null; }
function setMeta(k, v) { db.prepare('INSERT INTO meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, v); }

/* ---------- التحويل: جداول ⇄ مستند التطبيق ---------- */
function docFromDB() {
  const rev = +(getMeta('rev') || 0);
  // سيرفر لسه فاضي: نفس عقد النسخة القديمة — data null عشان العملاء تعرف تدفع نسختها
  if (rev === 0) return { rev: 0, updatedAt: null, data: null };
  const data = {
    locations: db.prepare('SELECT data FROM locations').all().map(r => JSON.parse(r.data)),
    players: db.prepare('SELECT data FROM players').all().map(r => JSON.parse(r.data)),
    subs: db.prepare('SELECT data FROM subs').all().map(r => JSON.parse(r.data)),
    attendance: {},
    expenses: db.prepare('SELECT data FROM expenses').all().map(r => JSON.parse(r.data)),
    parentLinks: {}
  };
  db.prepare('SELECT * FROM attendance ORDER BY date').all().forEach(r => {
    data.attendance[r.date] = data.attendance[r.date] || {};
    data.attendance[r.date][r.locId] = data.attendance[r.date][r.locId] || {};
    data.attendance[r.date][r.locId][r.playerId] = r.state;
  });
  db.prepare('SELECT * FROM parent_links').all().forEach(r => { data.parentLinks[r.playerId] = r.token; });
  return {
    rev,
    updatedAt: getMeta('updatedAt'),
    data
  };
}

function validDoc(d) {
  return d && typeof d === 'object' && !Array.isArray(d)
    && Array.isArray(d.locations)
    && Array.isArray(d.players) && d.players.every(x => x && typeof x.id === 'string' && typeof x.name === 'string')
    && Array.isArray(d.subs) && d.subs.every(x => x && typeof x.id === 'string')
    && d.attendance && typeof d.attendance === 'object' && !Array.isArray(d.attendance)
    && Array.isArray(d.expenses)
    && (d.parentLinks === undefined || (d.parentLinks && typeof d.parentLinks === 'object' && !Array.isArray(d.parentLinks)));
}

function docToDB(data, username, rev) {
  const counts = {
    players: data.players.length,
    subs: data.subs.length,
    att: 0,
    expenses: data.expenses.length
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM locations').run();
    db.prepare('DELETE FROM players').run();
    db.prepare('DELETE FROM subs').run();
    db.prepare('DELETE FROM attendance').run();
    db.prepare('DELETE FROM expenses').run();
    db.prepare('DELETE FROM parent_links').run();
    const insLoc = db.prepare('INSERT INTO locations (id, data) VALUES (?, ?)');
    data.locations.forEach(l => insLoc.run(String(l.id || ''), JSON.stringify(l)));
    const insPlayer = db.prepare('INSERT INTO players (id, locId, name, data) VALUES (?, ?, ?, ?)');
    data.players.forEach(p => insPlayer.run(String(p.id), String(p.locId || ''), String(p.name || ''), JSON.stringify(p)));
    const insSub = db.prepare('INSERT INTO subs (id, playerId, start, end, data) VALUES (?, ?, ?, ?, ?)');
    data.subs.forEach(s => insSub.run(String(s.id), String(s.playerId || ''), String(s.start || ''), String(s.end || ''), JSON.stringify(s)));
    const insAtt = db.prepare('INSERT INTO attendance (date, locId, playerId, state) VALUES (?, ?, ?, ?)');
    Object.keys(data.attendance).forEach(date => {
      Object.keys(data.attendance[date]).forEach(locId => {
        Object.keys(data.attendance[date][locId]).forEach(pid => {
          insAtt.run(String(date), String(locId), String(pid), String(data.attendance[date][locId][pid]));
          counts.att++;
        });
      });
    });
    const insExp = db.prepare('INSERT INTO expenses (id, month, locId, data) VALUES (?, ?, ?, ?)');
    data.expenses.forEach(x => insExp.run(String(x.id || ''), String(x.month || ''), String(x.locId || ''), JSON.stringify(x)));
    const insPl = db.prepare('INSERT INTO parent_links (playerId, token) VALUES (?, ?)');
    Object.keys(data.parentLinks || {}).forEach(pid => insPl.run(String(pid), String(data.parentLinks[pid])));
    setMeta('rev', String(rev));
    setMeta('updatedAt', new Date().toISOString());
    db.prepare('INSERT OR REPLACE INTO audit (rev, by, at, players, subs, att, expenses) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(rev, username, new Date().toISOString(), counts.players, counts.subs, counts.att, counts.expenses);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return counts;
}

/* ---------- المستند في الذاكرة (بيتخدم من الجداول) ---------- */
let doc = docFromDB();
function reloadDoc() { doc = docFromDB(); }

/* ---------- النسخ الاحتياطية الدوّارة ---------- */
function maybeBackup(force) {
  const last = +(getMeta('lastBackupAt') || 0);
  if (!force && Date.now() - last < BACKUP_INTERVAL) return false;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  // checkpoint عشان ملفات WAL تتكتب داخل الملف قبل النسخ
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  fs.copyFileSync(DB_FILE, path.join(BACKUP_DIR, 'capitano-' + stamp + '.db'));
  setMeta('lastBackupAt', String(Date.now()));
  const files = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).sort();
  while (files.length > BACKUP_KEEP) { fs.unlinkSync(path.join(BACKUP_DIR, files.shift())); }
  return true;
}

/* ---------- الترحيل من النظام القديم (JSON) ---------- */
function migrateFromJSON() {
  const hasOldDoc = +(getMeta('rev') || 0) === 0;
  if (!hasOldDoc || !fs.existsSync(OLD_GYM)) return false;
  try {
    const oldDoc = JSON.parse(fs.readFileSync(OLD_GYM, 'utf8'));
    if (oldDoc.data && validDoc(oldDoc.data)) {
      docToDB(oldDoc.data, 'migration', oldDoc.rev || 1);
      if (fs.existsSync(OLD_ACCOUNTS)) {
        const oldAccs = JSON.parse(fs.readFileSync(OLD_ACCOUNTS, 'utf8'));
        const ins = db.prepare('INSERT OR IGNORE INTO accounts (username, salt, hash, role, createdAt) VALUES (?, ?, ?, ?, ?)');
        oldAccs.forEach(a => ins.run(a.username, a.salt, a.hash, a.role, a.createdAt || new Date().toISOString()));
      }
      reloadDoc();
      const stamp = new Date().toISOString().slice(0, 10);
      fs.renameSync(OLD_GYM, OLD_GYM + '.imported-' + stamp);
      if (fs.existsSync(OLD_ACCOUNTS)) fs.renameSync(OLD_ACCOUNTS, OLD_ACCOUNTS + '.imported-' + stamp);
      console.log('✅ اترحّلت البيانات القديمة لـ SQLite — مراجعة ' + doc.rev);
      return true;
    }
  } catch (e) { console.warn('ترحيل فشل:', e.message); }
  return false;
}

/* ---------- الحسابات ---------- */
function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}
function createAccount(username, password, role) {
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO accounts (username, salt, hash, role, createdAt) VALUES (?, ?, ?, ?, ?)')
    .run(String(username), salt, hashPassword(password, salt), role, new Date().toISOString());
}
function findAccount(username) {
  return db.prepare('SELECT * FROM accounts WHERE username=?').get(String(username));
}
function verifyAccount(username, password) {
  const acc = findAccount(username);
  if (!acc) return null;
  const ok = crypto.timingSafeEqual(Buffer.from(acc.hash), Buffer.from(hashPassword(password, acc.salt)));
  return ok ? acc : null;
}

/* ---------- المالك من .env ---------- */
function ensureOwnerFromEnv() {
  const owner = db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE role='owner'").get().n;
  if (owner > 0) { console.log('👑 حساب المالك موجود'); return; }
  if (!OWNER_USER || !OWNER_PASS) {
    console.log('⚠️ السيرفر لسه من غير حساب مالك — اعمل ملف server/.env فيه:');
    console.log('   OWNER_USER=اسم-المستخدم');
    console.log('   OWNER_PASS=كلمة-سر-قوية (8 حروف على الأقل)');
    console.log('وبعدها أعد تشغيل السيرفر.');
    return;
  }
  if (String(OWNER_PASS).length < 8) {
    console.error('❌ OWNER_PASS لازم 8 حروف على الأقل — عدّل server/.env وشغّل من جديد');
    process.exit(1);
  }
  createAccount(OWNER_USER, OWNER_PASS, 'owner');
  console.log('👑 اتعمل حساب المالك "' + OWNER_USER + '" من إعدادات السيرفر (.env)');
}

/* ---------- توكنات ---------- */
function signToken(username, issuedAt) {
  const sig = crypto.createHmac('sha256', secret).update(username + '.' + issuedAt).digest('hex');
  return Buffer.from(username).toString('base64url') + '.' + issuedAt + '.' + sig;
}
function verifyToken(token) {
  try {
    const [u, t, sig] = String(token).split('.');
    if (!u || !t || !sig) return null;
    const username = Buffer.from(u, 'base64url').toString('utf8');
    const expect = crypto.createHmac('sha256', secret).update(username + '.' + t).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    if (Date.now() - +t > TOKEN_DAYS * 86400e3) return null;
    const acc = findAccount(username);
    return acc ? { username: acc.username, role: acc.role } : null;
  } catch { return null; }
}
function authUser(req) {
  const h = req.headers['authorization'] || '';
  const m = h.match(/^Bearer (.+)$/);
  return m ? verifyToken(m[1]) : null;
}

/* ---------- بث لحظي (SSE) ---------- */
const sseClients = new Set();
const loginFails = new Map(); // تخمين كلمات السر: username → أوقات المحاولات الغلط

/* ---------- جلسة الموقع (Cookie): بوابة الدخول للتطبيق ---------- */
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) {} }
  });
  return out;
}
function gateUser(req) {
  const t = parseCookies(req)['cap_session'];
  return t ? verifyToken(t) : null;
}
function cookieSecure(req) {
  if (process.env.COOKIE_SECURE === '1') return true;
  if (process.env.COOKIE_SECURE === '0') return false;
  return req.headers['x-forwarded-proto'] === 'https';
}
function setSessionCookie(res, req, token, keep) {
  const parts = ['cap_session=' + encodeURIComponent(token), 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (keep) parts.push('Max-Age=' + (30 * 86400));
  if (cookieSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function clearSessionCookie(res, req) {
  const parts = ['cap_session=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (cookieSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function broadcast(json) {
  const line = 'data: ' + JSON.stringify(json) + '\n\n';
  sseClients.forEach(res => { try { res.write(line); } catch {} });
}

/* ---------- صفحة الأهل ---------- */
function escHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function fmtDate(s) {
  if (!s) return '—';
  const [y, m, d] = s.split('-');
  return d + '/' + m + '/' + y;
}
function parentPageHTML(token) {
  const data = doc.data;
  if (!data) return null;
  const pid = Object.keys(data.parentLinks || {}).find(k => data.parentLinks[k] === token);
  const p = pid && (data.players || []).find(x => x.id === pid);
  if (!p) return null;
  const loc = (data.locations || []).find(l => l.id === p.locId);
  const subs = (data.subs || []).filter(s => s.playerId === p.id).sort((a, b) => b.start.localeCompare(a.start));
  const sub = subs[0] || null;
  const today = new Date();
  const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400e3);
  const remaining = sub ? Math.max(0, (+sub.price || 0) - (+sub.paidAmount || (sub.paid ? +sub.price : 0))) : 0;
  const active = sub && daysBetween(todayStr, sub.end) >= 0;
  const subLine = !sub ? 'لسه من غير اشتراك'
    : active
      ? 'شغال لحد ' + fmtDate(sub.end) + (remaining > 0 ? ' — متبقي ' + remaining.toLocaleString('en') + ' ج' : ' ✅ مدفوع')
      : 'منتهي من ' + fmtDate(sub.end);
  const from30 = new Date(today); from30.setDate(from30.getDate() - 29);
  const from30Str = from30.getFullYear() + '-' + String(from30.getMonth() + 1).padStart(2, '0') + '-' + String(from30.getDate()).padStart(2, '0');
  // الحضور من جدوله مباشرة (مفهرس بالتاريخ)
  let pres = 0, tot = 0;
  const recent = [];
  db.prepare("SELECT date, state FROM attendance WHERE playerId = ? AND date >= ? ORDER BY date DESC")
    .all(p.id, from30Str)
    .forEach(r => {
      tot++;
      if (r.state === 'present') { pres++; recent.push({ date: r.date, ok: true }); }
      else recent.push({ date: r.date, ok: false });
    });
  const lastBelt = (p.belts && p.belts.length) ? p.belts[p.belts.length - 1] : null;
  const pct = tot ? Math.round(pres * 100 / tot) : 0;
  const rows = recent.slice(0, 8).map(r =>
    `<div class="row"><span>${r.ok ? '✅ حضر' : '❌ غاب'}</span><span>${fmtDate(r.date)}</span></div>`
  ).join('');
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>تقرير ${escHtml(p.name)}</title><style>
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,'Segoe UI',sans-serif;background:#101418;color:#f4f5f7;padding:18px}
.card{background:#1a2028;border-radius:16px;padding:16px;margin-bottom:12px;border:1px solid #2a3038}
h1{font-size:1.25rem;margin:0 0 4px}h2{font-size:.95rem;color:#ff5a3c;margin:0 0 10px}
.meta{color:#8b93a1;font-size:.85rem}.big{font-size:1.6rem;font-weight:800;color:#ffb020}
.row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #2a3038;font-size:.9rem}
.row:last-child{border:none}.badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:.8rem;font-weight:700}
.ok{background:rgba(46,204,113,.15);color:#2ecc71}.no{background:rgba(255,71,87,.15);color:#ff4757}
.foot{color:#8b93a1;font-size:.75rem;text-align:center;margin-top:14px}
</style></head><body>
<div class="card"><h1>🥊 ${escHtml(p.name)}</h1>
<div class="meta">${loc ? '📍 ' + escHtml(loc.name) : ''} ${p.category === 'kids' ? '• طفل' : '• كبار'} ${p.age ? '• ' + p.age + ' سنة' : ''}</div></div>
<div class="card"><h2>💳 الاشتراك</h2><div class="big">${subLine}</div></div>
<div class="card"><h2>🏋️ الحضور — آخر 30 يوم</h2>
<div class="big">${pres} <span style="font-size:.9rem;color:#8b93a1">حاضر من ${tot} (${pct}%)</span></div>
<div style="margin-top:10px">${rows || '<div class="meta">لسه مفيش حضور مسجل</div>'}</div></div>
${lastBelt ? `<div class="card"><h2>🥋 الحزام</h2><div class="big">${escHtml(lastBelt.belt)}</div><div class="meta">من ${fmtDate(lastBelt.date)}</div></div>` : ''}
<div class="foot">Capitano — بوابة الأهل 🔒 لينك خاص بيكم</div>
</body></html>`;
}

/* ---------- صفحة بوابة الموقع: يوزر وباسورد قبل التطبيق ---------- */
function gatePageHTML() {
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Capitano — تسجيل الدخول</title>
<link rel="stylesheet" href="/css/style.css">
<style>
body.gate-page { position: relative; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; overflow: hidden; background: linear-gradient(160deg, #0b0e13 0%, #141922 55%, #1a1216 100%); }
body.gate-page label input { text-align: left !important; letter-spacing: normal !important; font-size: 1rem !important; }
</style></head><body class="gate-page">
<div class="gate-glow g1" aria-hidden="true"></div>
<div class="gate-glow g2" aria-hidden="true"></div>
<div class="gate-ropes" aria-hidden="true"><span></span><span></span><span></span></div>
<div class="login-box" data-server-gate="1">
  <div class="login-logo-wrap"><img src="/icons/icon.png" class="login-logo" alt="Capitano"></div>
  <h1>Capitano</h1>
  <p class="login-sub">النظام خاص بالكابتن — الدخول بحسابك</p>
  <div class="login-ropes" aria-hidden="true"><span></span><span></span><span></span></div>
  <label>اسم المستخدم<input id="gUser" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" dir="ltr" style="text-align:left"></label>
  <label>كلمة السر<input id="gPass" type="password" autocomplete="current-password" dir="ltr" style="text-align:left"></label>
  <label class="check-row"><input type="checkbox" id="gKeep" checked><span>افضلني داخل 30 يوم</span></label>
  <button class="btn btn-primary btn-block" id="gateLoginBtn">🔐 تسجيل الدخول</button>
  <p class="login-error" id="gateMsg"></p>
  <p class="login-foot">🥊 Capitano — إدارة لعيبة الكيك بوكسينج</p>
</div>
<script>
(async () => {
  try {
    const h = await fetch('/api/health').then(r => r.json());
    if (h && h.hasOwner === false) document.getElementById('gateMsg').textContent = '⚠️ السيرفر لسه من غير حساب مالك — جهّز server/.env على السيرفر وأعد تشغيله';
  } catch (e) {}
  const doLogin = async () => {
    const u = document.getElementById('gUser').value.trim();
    const p = document.getElementById('gPass').value;
    const msg = document.getElementById('gateMsg');
    if (!u || !p) { msg.textContent = 'اكتب اسم المستخدم وكلمة السر'; return; }
    msg.textContent = 'جاري الدخول...';
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p, keepLogin: document.getElementById('gKeep').checked }) });
      const j = await r.json();
      if (!r.ok) {
        msg.textContent = j.error || 'حصلت مشكلة';
        const box = document.querySelector('.login-box');
        box.classList.add('shake'); setTimeout(() => box.classList.remove('shake'), 400);
        return;
      }
      localStorage.setItem('capitano_gate_login', JSON.stringify({ username: j.username, token: j.token, role: j.role }));
      location.reload();
    } catch (e) { msg.textContent = 'مشكلة اتصال — جرب تاني'; }
  };
  document.getElementById('gateLoginBtn').addEventListener('click', doLogin);
  document.getElementById('gPass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
})();
</script>
</body></html>`;
}

/* ---------- ثابتات الملفات ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon'
};
function serveStatic(req, res, urlPath, extraHeaders) {
  const safe = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
  const file = path.join(ROOT, safe);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('مش موجود'); }
    const ext = path.extname(file).toLowerCase();
    const noCache = safe === 'index.html' || safe === 'sw.js' || safe === 'manifest.webmanifest' || safe.endsWith('.js') || safe.endsWith('.css');
    res.writeHead(200, Object.assign({
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=86400'
    }, extraHeaders || {}));
    res.end(buf);
  });
}

function sendJSON(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 5e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;

  if (req.method === 'OPTIONS') return sendJSON(res, 204, {});

  /* ---------- API ---------- */
  if (p === '/api/health') {
    const owner = db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE role='owner'").get().n;
    return sendJSON(res, 200, { ok: true, hasOwner: owner > 0, rev: doc.rev, devices: sseClients.size, storage: 'sqlite' });
  }

  // ملاحظة أمنية: مفيش أي endpoint ينتج حساب مالك — الحساب بيتعمل من server/.env على السيرفر نفسه بس

  if (p === '/api/login' && req.method === 'POST') {
    const b = await readBody(req);
    // حماية تخمين كلمة السر: 5 محاولات غلط في الدقيقة لكل اسم مستخدم
    const key = String(b.username || '');
    const now = Date.now();
    const fails = (loginFails.get(key) || []).filter(t => now - t < 60000);
    if (fails.length >= 5) return sendJSON(res, 429, { error: 'محاولات كتير غلط — استنى دقيقة وجرب تاني' });
    const acc = verifyAccount(b.username, b.password);
    if (!acc) {
      fails.push(now);
      loginFails.set(key, fails);
      // لو الاسم موجود بس بحروف مختلفة (الآيفون بيحرف الاسم بالكابيتاليز) — نقول للنفس الاسم الصح بدل «غلط»
      const near = db.prepare('SELECT username FROM accounts WHERE lower(username)=lower(?)').get(String(b.username || ''));
      if (near && near.username !== String(b.username || '')) return sendJSON(res, 401, { error: 'الاسم موجود بس بحروف مختلفة — جرّب بالظبط: «' + near.username + '»' });
      return sendJSON(res, 401, { error: 'اسم المستخدم أو كلمة السر غلط' });
    }
    loginFails.delete(key);
    const token = signToken(acc.username, Date.now());
    setSessionCookie(res, req, token, b.keepLogin !== false);
    return sendJSON(res, 200, { token, role: acc.role, username: acc.username });
  }

  if (p === '/api/me') {
    const user = authUser(req);
    if (!user) return sendJSON(res, 401, { error: 'جلسة منتهية' });
    return sendJSON(res, 200, { ...user, rev: doc.rev });
  }

  if (p === '/api/password' && req.method === 'POST') {
    const user = authUser(req);
    if (!user) return sendJSON(res, 401, { error: 'جلسة منتهية' });
    const b = await readBody(req);
    if (!b.oldPass || !b.newPass || String(b.newPass).length < 4) return sendJSON(res, 400, { error: 'كلمة السر الجديدة 4 حروف على الأقل' });
    const acc = findAccount(user.username);
    if (!acc || !crypto.timingSafeEqual(Buffer.from(acc.hash), Buffer.from(hashPassword(b.oldPass, acc.salt)))) return sendJSON(res, 400, { error: 'كلمة السر الحالية غلط' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE accounts SET salt=?, hash=? WHERE username=?').run(salt, hashPassword(b.newPass, salt), user.username);
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/logout' && req.method === 'POST') {
    clearSessionCookie(res, req);
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/db' && req.method === 'GET') {
    const user = authUser(req);
    if (!user) return sendJSON(res, 401, { error: 'جلسة منتهية' });
    return sendJSON(res, 200, { rev: doc.rev, updatedAt: doc.updatedAt, data: doc.data });
  }

  if (p === '/api/db' && req.method === 'POST') {
    const user = authUser(req);
    if (!user || user.role === 'parent') return sendJSON(res, 401, { error: 'مش مسموح' });
    const b = await readBody(req);
    if (!b.data || !validDoc(b.data)) return sendJSON(res, 400, { error: 'بيانات ناقصة أو شكلها مش صح' });
    // جهاز الكابتن هو المرجع: بيقبل لو متطابق أو السيرفر لسه فاضي، وإلا 409 والعميل يعيد الدفع
    if (doc.rev > 0 && b.baseRev !== doc.rev) return sendJSON(res, 409, { error: 'نسخة أحدث على السيرفر', currentRev: doc.rev });
    const newRev = doc.rev + 1;
    const counts = docToDB(b.data, user.username, newRev);
    reloadDoc();
    maybeBackup(false);
    broadcast({ type: 'changed', rev: doc.rev, by: user.username });
    return sendJSON(res, 200, { ok: true, rev: doc.rev, counts });
  }

  if (p === '/api/audit') {
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    const rows = db.prepare('SELECT * FROM audit ORDER BY rev DESC LIMIT 10').all();
    return sendJSON(res, 200, { audit: rows });
  }

  if (p === '/api/accounts' && req.method === 'GET') {
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    const accounts = db.prepare('SELECT username, role, createdAt FROM accounts ORDER BY createdAt').all();
    return sendJSON(res, 200, { accounts });
  }

  if (p === '/api/accounts' && req.method === 'POST') {
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    const b = await readBody(req);
    if (!b.username || !b.password || String(b.password).length < 4) return sendJSON(res, 400, { error: 'اسم مستخدم وكلمة سر (4 حروف على الأقل)' });
    if (findAccount(b.username)) return sendJSON(res, 400, { error: 'الاسم مستخدم من قبل' });
    createAccount(b.username, b.password, 'coach');
    return sendJSON(res, 200, { ok: true, username: String(b.username), role: 'coach' });
  }

  if (p === '/api/accounts/reset' && req.method === 'POST') {
    // المالك بس: تصفير كلمة سر مدرب نسيها (المالك نفسه بيغيرها من 🔑 أو من .env)
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    const b = await readBody(req);
    const acc = findAccount(b.username);
    if (!acc) return sendJSON(res, 404, { error: 'الحساب مش موجود' });
    if (acc.role === 'owner') return sendJSON(res, 400, { error: 'كلمة سر المالك من ملف .env أو من 🔑 تغيير كلمة السر' });
    if (!b.newPass || String(b.newPass).length < 4) return sendJSON(res, 400, { error: 'كلمة السر الجديدة 4 حروف على الأقل' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE accounts SET salt=?, hash=? WHERE username=?').run(salt, hashPassword(b.newPass, salt), String(b.username));
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/accounts' && req.method === 'DELETE') {
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    const username = u.searchParams.get('username');
    if (username === user.username) return sendJSON(res, 400, { error: 'مش هتعرف تمسح حسابك 😄' });
    const info = db.prepare('DELETE FROM accounts WHERE username=?').run(String(username));
    if (!info.changes) return sendJSON(res, 404, { error: 'الحساب مش موجود' });
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write('data: ' + JSON.stringify({ type: 'hello', rev: doc.rev }) + '\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  /* ---------- بوابة الأهل ---------- */
  if (p.startsWith('/parent/')) {
    const html = parentPageHTML(p.slice('/parent/'.length));
    if (!html) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('اللينك مش صح'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(html);
  }

  /* ---------- بوابة الموقع: يوزر وباسورد قبل فتح التطبيق ---------- */
  if (p === '/' || p === '/index.html') {
    if (gateUser(req)) return serveStatic(req, res, 'index.html', { 'X-Capitano-Auth': 'app', 'Cache-Control': 'no-cache' });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Capitano-Auth': 'login' });
    return res.end(gatePageHTML());
  }
  /* ---------- الملفات ---------- */
  return serveStatic(req, res, p.slice(1));
}

const server = http.createServer((req, res) => {
  // مقاومة الانهيار: أي خطأ غير متوقع بيرد 500 ومش بيقفل السيرفر
  handle(req, res).catch(err => {
    console.error('خطأ في الطلب:', err && err.message);
    try { sendJSON(res, 500, { error: 'حصل خطأ داخلي — جرب تاني' }); } catch (e) {}
  });
});

/* ---------- إيقاف نظيف (systemctl stop/restart) ---------- */
function shutdown() {
  console.log('إيقاف نظيف — حفظ وأقفل...');
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch (e) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

/* ---------- التشغيل ---------- */
migrateFromJSON();
ensureOwnerFromEnv();
maybeBackup(true);
server.listen(PORT, '0.0.0.0', () => {
  const owner = db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE role='owner'").get().n;
  console.log('🥊 Capitano server على المنفذ ' + PORT + ' — تخزين SQLite');
  console.log('   حسابات: ' + db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n + ' | مالك: ' + (owner ? '✅' : 'لسه') + ' | المراجعة: ' + doc.rev);
});
