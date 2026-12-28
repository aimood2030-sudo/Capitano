# 🥊 دليل نشر Capitano على سيرفر أوبنتو

من سيرفر أوبنتو فاضي → تطبيق شغال بدومين و HTTPS ونسخ احتياطي، في حوالي ساعة.
**افتراضات:** أوبنتو 22.04/24.04، عندك دومين (أو هتجيب واحد)، وبتعرف تدخل السيرفر بـ SSH.

---

## 1) تجهيز السيرفر (مرة واحدة)

```bash
# تحديث النظام
sudo apt update && sudo apt upgrade -y

# جدار ناري: مسموح بس SSH + مواقع الويب (80/443)
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
```

## 2) تثبيت Node.js 22 (إصدار 22.13 أو أحدث — إلزامي لـ SQLite)

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # لازم يطلع v22.13 أو أحدث
```

## 3) سحب الكود وتجهيز مستخدم خاص للتشغيل

```bash
# مستخدم نظام من غير صلاحيات root (أأمن لو حد اخترق التطبيق)
sudo adduser --system --group --no-create-home --home /opt/Capitano capitano

# سحب الكود
sudo git clone https://github.com/aimood2030-sudo/Capitano.git /opt/Capitano
sudo chown -R capitano:capitano /opt/Capitano
```

## 4) تشغيل التطبيق كخدمة دائمة (systemd)

```bash
sudo tee /etc/systemd/system/capitano.service > /dev/null << 'EOF'
[Unit]
Description=Capitano Sync Server
After=network.target

[Service]
Type=simple
User=capitano
WorkingDirectory=/opt/Capitano
ExecStart=/usr/bin/node server/index.js
Environment=PORT=8000
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now capitano

# اتأكد إنها شغالة
systemctl status capitano --no-pager
curl -s http://localhost:8000/api/health
```

لو الـ health رد `{"ok":true,...}` — التطبيق شغال ✅ (بيشتغل محلياً على 8000، والنت الخارجي جاي في الخطوة الجاية).

## 5) دومين + HTTPS (Caddy — شهادة تلقائية ببلاش)

1. عند مزوّد الدومين: اعمل سجل **A** يشاور على IP السيرفر (انتظر الدمج، دقايق لساعات).
2. ثبّت Caddy:

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

3. إعدادات Caddy (استبدل `gyms.example.com` بدومينك):

```bash
sudo tee /etc/caddy/Caddyfile > /dev/null << 'EOF'
gyms.example.com {
    reverse_proxy localhost:8000 {
        flush_interval -1
    }
}
EOF

sudo systemctl reload caddy
```

> ⚠️ `flush_interval -1` **مهم جداً** — ده اللي يخلي التحديث اللحظي (SSE) بين الأجهزة يعدّي. من غيره المزامنة تشتغل بس مش لحظية.

بعد دقيقة افتح `https://gyms.example.com` — لازم شاشة إنشاء رمز الدخول تظهر، والمتصفح يعرض القفل الأخضر 🔒 (Caddy بيجيب شهادة Let's Encrypt ويجدد لوحده).

> **مفيش دومين؟** للاختبار المنزلي بس: افتح `http://IP-الداخلي:8000` من نفس الشبكة — التطبيق يشتغل لكن من غير التثبت كأيقونة أوف لاين على الآيفون (بيحتاج HTTPS). للشغل الحقيقي: دومين ضروري — وممكن دومين فرعي مجاني من DuckDNS.

## 6) حساب المالك 👑 (من السيرفر نفسه — ملف .env)

حساب المالك **مش بيتعمل من النت نهائياً** — بيتعمل من ملف إعدادات على السيرفر عشان محدش يقدر يسبك:

```bash
sudo -u capitano tee /opt/Capitano/server/.env > /dev/null << 'EOF'
PORT=8000
OWNER_USER=الكابتن
OWNER_PASS=كلمة-سر-قوية-8-حروف-على-الأقل
COOKIE_SECURE=1
EOF
sudo systemctl restart capitano
```

**بوابة الموقع 🔐**: أي حد يفتح `https://gyms.example.com` أول ما يشوف **صفحة تسجيل دخول (يوزر + باسورد)** — ببيانات المالك اللي في الـ `.env`. بعد الدخول التطبيق بيفتح عادي (والكوكي بيفضل 30 يوم لو اختار "افضلني داخل"). لينكات الأهل `/parent/...` بتشتغل من غير تسجيل — فالأبابيل مش هيتقلقوا. وزرار **🚪 خروج** موجود في ⚙️ الإعدادات.

لو المالك موجود بالفعل، السيرفر بيتجاهل الإعدادات دي (بتشتغل مرة واحدة بس). لتغيير كلمة سر المالك بعدين: من التطبيق ⚙️ الإعدادات → 🔑 تغيير كلمة سر الحساب.

وبعدها من التليفون:
1. افتح `https://gyms.example.com` → اعمل **رمز دخول** للتطبيق
2. ⚙️ **الإعدادات** → **المزامنة بين الأجهزة ☁️** → العنوان هيتمل لوحده → اسم المستخدم وكلمة السر اللي في الـ `.env` → **ربط الجهاز** → هتدخل **مالك 👑**
3. من نفس الكارت تضيف **حسابات المدربين المساعدين** 🥊
4. أي تليفون تاني: نفس الموقع → ⚙️ → نفس الحساب → هيسحب كل حاجة

## 7) نسخ احتياطي خارجي يومي (بجانب النسخ الداخلية للسيرفر)

السيرفر بيعمل نسخ كل 6 ساعات ويحتفظ بآخر 30 في `server/data/backups/`. دي نسخة إضافية بره مجلد التطبيق:

```bash
sudo mkdir -p /var/backups/capitano
sudo crontab -e
# ضيف السطر ده:
0 3 * * * cp /opt/Capitano/server/data/capitano.db /var/backups/capitano/capitano-$(date +\%F).db && find /var/backups/capitano -name '*.db' -mtime +30 -delete
```

> بياناتك كلها = ملف واحد (`capitano.db`). انسخه على جهاز تاني أسبوعياً وانت مرتاح البال.

## 8) استرجاع نسخة احتياطية

```bash
sudo systemctl stop capitano
sudo cp /var/backups/capitano/capitano-2026-12-27.db /opt/Capitano/server/data/capitano.db
sudo chown capitano:capitano /opt/Capitano/server/data/capitano.db
sudo systemctl start capitano
```

## 9) تحديث التطبيق لنسخة أحدث (البيانات بتزيد زي ما هي)

```bash
cd /opt/Capitano
sudo -u capitano git pull
sudo systemctl restart capitano
```

---

## 🔧 لو حصلت مشكلة

| المشكلة | السبب المحتمل | الحل |
|---|---|---|
| `systemctl status` حمرا | Node قديم | `node -v` لازم ≥ 22.13 — راجع الخطوة 2 |
| السجل يقول "محتاج Node 22.13" | نفس السبب | حدّث Node |
| 502 من Caddy | التطبيق واقف | `sudo systemctl restart capitano` |
| الشهادة ما جتش | الدومين مش متوجّه لسه | استنى الدمج وتأكد من سجل A |
| المزامنة مش لحظية | `flush_interval -1` ناقص | راجع Caddyfile و reload |
| عايز تشوف اللوج المباشر | — | `journalctl -u capitano -f` |
| التطبيق يقول "من غير حساب مالك" | server/.env مش موجود أو فاضي | راجع الخطوة 6 و `sudo systemctl restart capitano` |
| السيرفر بيقفل فوراً: OWNER_PASS قصيرة | أقل من 8 حروف | طوّل كلمة السر في server/.env |

## 📱 تثبيت التطبيق على الآيفون (لأي موظف/مدرب)

1. افتح الرابط من **Safari**
2. زرار المشاركة ⬆️ → **Add to Home Screen**
3. بقى أيقونة زي أي تطبيق — وبيفتح من غير نت

## 🛡️ ملخص الأمان المبني جوه السيرفر

- كلمات السر مشفّرة (scrypt + salt) ومفيش أي بيانات حساسة في الكود أو Git
- جلسات موقّعة HMAC وصالحة 90 يوم
- حماية تخمين كلمة السر: 5 محاولات غلط/دقيقة لكل مستخدم
- أي خطأ غير متوقع بيرد 500 ومش بيقفل السيرفر
- المدرب المساعد مش بيشوف الفلوس ولا الإعدادات
- `server/data/` برا Git تماماً — بياناتك ما بتتسلاش لGitHub
- الإيقاف والبدء بيتعملوا بنظافة (checkpoint) — مفيش بيانات بتتضرر مع restart
