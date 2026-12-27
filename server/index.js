#!/usr/bin/env node
/* ============================================================
   Capitano Sync Server — سيرفر مزامنة بسيط من غير أي مكتبات
   تشغيل:  node server/index.js   (أو PORT=80 node server/index.js)
   ------------------------------------------------------------
   - بيخدم تطبيق PWA من نفس المجلد
   - حسابات: مالك (admin) + مدربين مساعدين
   - مزامنة قاعدة البيانات بين الأجهزة (rev + بث لحظي SSE)
   - بوابة أهل لكل لاعب بلينك سري /parent/<token>
   - كل البيانات في server/data/*.json
   ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'gym.json');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.txt');
const PORT = +(process.env.PORT || 8000);
const TOKEN_DAYS = 90;

/* ---------- تخزين آمن (كتابة ذرية) ---------- */
function readJSON(f, def) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return def; }
}
function writeJSON(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const t = f + '.tmp';
  fs.writeFileSync(t, JSON.stringify(obj, null, 2));
  fs.renameSync(t, f);
}

/* ---------- المستند المشترك (قاعدة البيانات) ---------- */
let doc = readJSON(DB_FILE, { rev: 0, updatedAt: null, data: null });
function saveDoc() {
  doc.updatedAt = new Date().toISOString();
  writeJSON(DB_FILE, doc);
}

/* ---------- الحسابات ---------- */
let accounts = readJSON(ACCOUNTS_FILE, []);
const secret = (() => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try { return fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, s);
    return s;
  }
})();

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}
function createAccount(username, password, role) {
  const salt = crypto.randomBytes(16).toString('hex');
  const acc = { username: String(username), salt, hash: hashPassword(password, salt), role, createdAt: new Date().toISOString() };
  accounts.push(acc);
  writeJSON(ACCOUNTS_FILE, accounts);
  return acc;
}
function verifyAccount(username, password) {
  const acc = accounts.find(a => a.username === String(username));
  if (!acc) return null;
  const ok = crypto.timingSafeEqual(Buffer.from(acc.hash), Buffer.from(hashPassword(password, acc.salt)));
  return ok ? acc : null;
}

/* ---------- توكنات (صالحة 90 يوم، بتنجو من إعادة التشغيل) ---------- */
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
    const acc = accounts.find(a => a.username === username);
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
  // حضور آخر 30 يوم
  const from30 = new Date(today); from30.setDate(from30.getDate() - 29);
  const from30Str = from30.getFullYear() + '-' + String(from30.getMonth() + 1).padStart(2, '0') + '-' + String(from30.getDate()).padStart(2, '0');
  let pres = 0, tot = 0;
  const recent = [];
  Object.keys(data.attendance || {}).sort().reverse().forEach(date => {
    if (date < from30Str) return;
    const day = data.attendance[date];
    Object.keys(day).forEach(locId => {
      const v = day[locId][p.id];
      if (v === undefined) return;
      tot++;
      if (v === 'present') { pres++; recent.push({ date, ok: true }); } else recent.push({ date, ok: false });
    });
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

/* ---------- ثابتات الملفات ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon'
};
function serveStatic(req, res, urlPath) {
  const safe = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
  const file = path.join(ROOT, safe);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('مش موجود'); }
    const ext = path.extname(file).toLowerCase();
    const noCache = safe === 'index.html' || safe === 'sw.js' || safe === 'manifest.webmanifest';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=86400'
    });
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

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;

  if (req.method === 'OPTIONS') return sendJSON(res, 204, {});

  /* ---------- API ---------- */
  if (p === '/api/health') {
    return sendJSON(res, 200, { ok: true, hasOwner: accounts.some(a => a.role === 'owner'), rev: doc.rev, devices: sseClients.size });
  }

  if (p === '/api/setup' && req.method === 'POST') {
    if (accounts.some(a => a.role === 'owner')) return sendJSON(res, 403, { error: 'الحساب اتعمل من قبل' });
    const b = await readBody(req);
    if (!b.username || !b.password || String(b.password).length < 4) return sendJSON(res, 400, { error: 'اسم مستخدم وكلمة سر (4 حروف على الأقل)' });
    const acc = createAccount(b.username, b.password, 'owner');
    return sendJSON(res, 200, { token: signToken(acc.username, Date.now()), role: acc.role, username: acc.username });
  }

  if (p === '/api/login' && req.method === 'POST') {
    const b = await readBody(req);
    const acc = verifyAccount(b.username, b.password);
    if (!acc) return sendJSON(res, 401, { error: 'اسم المستخدم أو كلمة السر غلط' });
    return sendJSON(res, 200, { token: signToken(acc.username, Date.now()), role: acc.role, username: acc.username });
  }

  if (p === '/api/me') {
    const user = authUser(req);
    if (!user) return sendJSON(res, 401, { error: 'جلسة منتهية' });
    return sendJSON(res, 200, { ...user, rev: doc.rev });
  }

  if (p === '/api/accounts' && req.method === 'GET') {
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    return sendJSON(res, 200, { accounts: accounts.map(a => ({ username: a.username, role: a.role, createdAt: a.createdAt })) });
  }

  if (p === '/api/accounts' && req.method === 'POST') {
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    const b = await readBody(req);
    if (!b.username || !b.password || String(b.password).length < 4) return sendJSON(res, 400, { error: 'اسم مستخدم وكلمة سر (4 حروف على الأقل)' });
    if (accounts.some(a => a.username === String(b.username))) return sendJSON(res, 400, { error: 'الاسم مستخدم من قبل' });
    const acc = createAccount(b.username, b.password, 'coach');
    return sendJSON(res, 200, { ok: true, username: acc.username, role: acc.role });
  }

  if (p === '/api/accounts' && req.method === 'DELETE') {
    const user = authUser(req);
    if (!user || user.role !== 'owner') return sendJSON(res, 401, { error: 'للمالك بس' });
    const username = u.searchParams.get('username');
    if (username === user.username) return sendJSON(res, 400, { error: 'مش هتعرف تمسح حسابك 😄' });
    const before = accounts.length;
    accounts = accounts.filter(a => a.username !== username);
    if (accounts.length === before) return sendJSON(res, 404, { error: 'الحساب مش موجود' });
    writeJSON(ACCOUNTS_FILE, accounts);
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
    if (!b.data || !Array.isArray(b.data.players)) return sendJSON(res, 400, { error: 'بيانات ناقصة' });
    // جهاز الكابتن هو المرجع: بيقبل لو متطابق أو السيرفر لسه فاضي، وإلا 409 والعميل يعيد الدفع
    if (doc.data !== null && b.baseRev !== doc.rev) return sendJSON(res, 409, { error: 'نسخة أحدث على السيرفر', currentRev: doc.rev });
    doc.data = b.data;
    doc.rev++;
    saveDoc();
    broadcast({ type: 'changed', rev: doc.rev, by: user.username });
    return sendJSON(res, 200, { ok: true, rev: doc.rev });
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

  /* ---------- الملفات ---------- */
  if (p === '/' || p === '/index.html') return serveStatic(req, res, 'index.html');
  return serveStatic(req, res, p.slice(1));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('🥊 Capitano server على المنفذ ' + PORT);
  console.log('   حسابات: ' + accounts.length + ' | المراجعة: ' + doc.rev);
});
