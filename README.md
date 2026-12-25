# منصة الحصة — نسخة أون لاين (v0.2)

منصة صف تفاعلية: المعلم يفتح حصة، الطلاب يدخلون برقم الحصة واسمهم من جوالاتهم، لكل طالب سبورة،
والمعلم يشوف السبورات والإجابات لحظيًا ويصحّح ويعطي نجوم.

- **بدون أي مكتبات خارجية**: Node.js فقط + `node:sqlite` + `crypto` من Node نفسه.
- **الواجهة**: HTML/CSS/JS خالص، عربي RTL، بدون أي طلب لشبكة خارجية (الخطوط من نظام الجهاز).
- **التحديث اللحظي**: Server-Sent Events (اتجاه واحد من الخادم للمتصفح) + POST للأفعال.

## المتطلبات

- Node.js **22.5 أو أحدث** (يحتاج `node:sqlite` المدمج). تحقّق: `node -v`.
- في Node 22 قبل 22.13 لازم تشغّل بالعلم `--experimental-sqlite`، وفي 22.13+ أو 24 ما تحتاجه.

## التشغيل محليًا

```bash
node server.js          # أو: npm start
# ثم افتح http://localhost:3000
```

أول تشغيل ينشئ `data/classroom.db` تلقائيًا. لحذف كل البيانات: احذف مجلد `data/`.

### متغيرات البيئة

| المتغير | الافتراضي | الوظيفة |
|---|---|---|
| `PORT` | `3000` | منفذ التشغيل |
| `DATA_DIR` | `./data` | مكان قاعدة البيانات ومفتاح الجلسات |
| `SESSION_SECRET` | يُولَّد ويُحفظ في `DATA_DIR/session.key` | توقيع كوكي الجلسة (ضعه صريحًا في الإنتاج) |
| `COOKIE_SECURE` | `0` | اجعله `1` لما يكون الموقع على HTTPS |
| `DB_PATH` | `DATA_DIR/classroom.db` | مسار قاعدة البيانات (اختياري) |

## التدفق

1. **المعلم**: ينشئ حسابًا (اسم، بريد، كلمة مرور) → «صف جديد» → يطلع له **رقم حصة من ٥ أرقام** + QR.
2. **الطالب**: يفتح الموقع (أو يصوّر QR) → رقم الحصة + اسمه + لون صورته الرمزية → يدخل بدون تسجيل.
   الرقم السري اختياري، ويُطلب تلقائيًا إذا فعّله الطالب أول مرة.
3. **المعلم يكتب السؤال** → يظهر عند كل الطلاب فورًا.
4. **الطالب يرسم/يكتب في سبورته** → المعلم يشوفها في شبكة «السبورات» لحظيًا مع نقطة اتصال لكل طالب.
5. **التشجيع والتصحيح**: نجمة (★) و«أحسنت!» تظهر على شاشة الطالب مع نغمة، وتصحيح (صحيحة/خطأ) + ملاحظة.
6. **عرض إجابة للكل**، **قفل الكتابة للكل**، **قفل طالب واحد**، **مؤقت** مشترك.
7. **الحفظ**: الطلاب ونقاطهم وإجاباتهم ورسوماتهم في قاعدة البيانات، و**كشف الحضور** ينزل CSV يفتح في Excel.

## واجهات الـAPI (مختصر)

| المسار | الوظيفة |
|---|---|
| `POST /api/teacher/register` \| `login` \| `logout` | حساب المعلم |
| `GET /api/teacher/me` | المعلم + صفوفه |
| `POST /api/classes` · `PATCH /api/classes/:id` · `DELETE /api/classes/:id` | إدارة الصفوف |
| `GET /api/classes/:id/state` | حالة الصف كاملة (للمعلم) |
| `POST /api/classes/:id/questions` · `POST /api/questions/:id/close` | الأسئلة |
| `POST /api/classes/:id/students` · `DELETE /api/students/:id` | إدارة الطلاب |
| `POST /api/classes/:id/lock` · `POST /api/students/:id/lock` | قفل الكتابة |
| `POST /api/classes/:id/timer` | المؤقت المشترك |
| `POST /api/classes/:id/showcase` | عرض إجابة على شاشات الجميع |
| `POST /api/answers/:id/star` · `POST /api/answers/:id/review` | النجمة والتصحيح |
| `GET /api/classes/:id/attendance.csv` | كشف الحضور (Excel) |
| `POST /api/student/join` · `GET /api/student/me` | دخول الطالب |
| `POST /api/student/board` · `POST /api/student/answers` | حفظ السبورة/الإجابة |
| `GET /api/events?class=ID` | بث SSE (حالة الصف / تحديث السبورات) |

## النشر

### 1) Render (الأسهل)

1. ارفع المجلد على GitHub.
2. Render → **New → Blueprint** واختر المستودع (يقرأ `render.yaml`).
3. الخطة لازم تكون **Starter** لأن النسخة المجانية ما فيها قرص دائم، وبدون قرص تنمسح البيانات مع كل نشر.
4. بعد النشر: افتح الرابط، سجّل معلم، وابدأ.

يدويًا: New → Web Service → Build: `npm install --omit=dev` → Start: `npm start` → أضف قرصًا على `/data` و`DATA_DIR=/data` و`COOKIE_SECURE=1`.

### 2) Railway

مشروع جديد من المستودع → أضف **Volume** على `/data` → متغيرات: `DATA_DIR=/data`, `COOKIE_SECURE=1`, `SESSION_SECRET=<عشوائي ٣٢ حرف>`. Railway يكتشف Node تلقائيًا (اختر Node 22).

### 3) Fly.io

```bash
fly launch --no-deploy            # يستخدم Dockerfile الموجود
fly volumes create data --size 1
# أضف في fly.toml:  [mounts] source="data" destination="/data"
fly secrets set SESSION_SECRET=$(openssl rand -hex 32) COOKIE_SECURE=1 DATA_DIR=/data
fly deploy
```

### 4) سيرفر خاص (VPS + Nginx)

```bash
# على السيرفر
git clone <repo> /srv/classroom && cd /srv/classroom
npm install --omit=dev
sudo useradd -r -s /bin/false classroom
sudo mkdir -p /var/lib/classroom && sudo chown classroom /var/lib/classroom

sudo tee /etc/systemd/system/classroom.service >/dev/null <<'EOF'
[Unit]
Description=Classroom Live
After=network.target

[Service]
WorkingDirectory=/srv/classroom
Environment=PORT=3000 DATA_DIR=/var/lib/classroom COOKIE_SECURE=1 SESSION_SECRET=ضع-سرًا-طويلًا
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.js
User=classroom
Restart=always

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl enable --now classroom
```

Nginx (مهم: البث اللحظي يحتاج تعطيل التخزين المؤقت):

```nginx
server {
  server_name class.example.com;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;          # لازم لـ SSE
    proxy_read_timeout 1h;
  }
  # شهادة SSL عبر certbot
}
```

## النسخ الاحتياطي

كل البيانات في ملف واحد: `DATA_DIR/classroom.db` (+ `-wal`, `-shm`). للنسخ:

```bash
sqlite3 data/classroom.db ".backup 'backup-$(date +%F).db'"   # أو أوقف الخدمة وانسخ الملفات
```

> بيانات الطلاب وأسماؤهم: خلّها في استضافة/تخزين معتمد من المدرسة، وما تنشر نسخة احتياطية فيها أسماء حقيقية.

## الأمان المطبَّق

- كلمات المرور والأرقام السرية: `scrypt` مع ملح، ولا تُخزَّن أبدًا كنص.
- الجلسة: كوكي موقّع HMAC-SHA256، `HttpOnly` + `SameSite=Lax`، و`Secure` لما `COOKIE_SECURE=1`.
- كل استعلامات SQL بمعاملات (لا حقن)، وكل نص من المستخدم يُعرض كـ`textContent` (لا XSS).
- حدود حجم الطلب، وحد أقصى لعدد النقاط في الرسم، وتحديد محاولات الدخول/الانضمام لكل IP.
- الصلاحيات: المعلم لا يرى إلا صفوفه، والطالب لا يرى إلا إجاباته ولوحة الترتيب.

## الاختبار

`test/e2e.mjs` يشغّل التدفق كامل بمتصفح حقيقي (Puppeteer) على نسخة محلية:

```bash
npm i -D puppeteer-core          # مرة واحدة
node server.js &                 # على منفذ 3100
BASE=http://127.0.0.1:3100 node test/e2e.mjs
```

يغطي: تسجيل المعلم، إنشاء الصف، QR، دخول الطالب، السؤال اللحظي، الرسم والحفظ، شبكة السبورات،
النجمة والاحتفال، التصحيح، العرض للجميع، المؤقت، القفل الكلي والفردي، كشف الحضور، والحفظ بعد إعادة التحميل.

## حدود النسخة الحالية (الخطوة القادمة)

- **SQLite على قرص واحد**: تشغيل نسختين خلف موازن تحميل غير مدعوم (البث اللحظي يحتاج غرفة مشتركة مثل Redis).
  للتوسع: نقل طبقة التخزين في `src/db.js` إلى Postgres + بث عبر WebSocket/Redis.
- لا استعادة كلمة مرور بالبريد (يحتاج خدمة بريد).
- لا سجل حصص سابق (كل الأسئلة محفوظة في القاعدة، لكن الواجهة تعرض السؤال الحالي فقط).
- لا رفع صور للطلاب (الصورة الرمزية = لون + أول حرف، بدون ملفات).
- لا كشف حضور بالتاريخ (الكشف الحالي لكل صف).

## الذكاء الاصطناعي (اختياري)

ثلاث خصائص تعمل بمزوّد **Google Gemini**، وتظهر في واجهة المعلم فقط لو المتغير `GEMINI_API_KEY` مضبوط. لو المتغير غير موجود، المنصة تعمل عادي وتخفي كل أزرار الذكاء الاصطناعي (ما فيه أي كسر).

| الخاصية | وين تلقاها | إيش تسوي |
| --- | --- | --- |
| توليد أسئلة | لوحة المعلم → «سؤال جديد» | تلصق نص الدرس أو عنوانه، يجيك ٥ أسئلة جاهزة، تضغط أي سؤال يتعبّى في خانة السؤال |
| تصحيح تلقائي | لوحة المعلم → تبويب «الإجابات» | يقيّم الإجابات **المكتوبة** مقابل الإجابة النموذجية (٠–١٠٠ + ملاحظة قصيرة)، والمعلم يعتمد أو يتجاهل كل اقتراح |
| ملخص الصف | لوحة المعلم → الشريط الجانبي «ملخص الصف» | ملخص قصير لمستوى الصف + نقاط قوة + نقاط تحتاج متابعة |

### متغيرات البيئة
| المتغير | إلزامي؟ | الوصف |
| --- | --- | --- |
| `GEMINI_API_KEY` | لا | مفتاح Google AI Studio. بدونه تُخفى خصائص الذكاء الاصطناعي |
| `GEMINI_MODEL` | لا | افتراضيًا `gemini-2.5-flash` |
| `GEMINI_API_BASE` | لا | لتغيير العنوان الأساسي للمزوّد (اختبار/بوابة داخلية) |
| `GEMINI_TIMEOUT_MS` | لا | مهلة الطلب، افتراضيًا ٣٠٠٠٠ |

### الخصوصية
إجابات الطلاب **المكتوبة** تُرسل إلى مزوّد الذكاء الاصطناعي (Google) عند استخدام التصحيح التلقائي أو ملخص الصف. السبورات (الرسومات) لا تُرسل. لو المدرسة عندها سياسة بيانات، لازم يوافق المعلم/الإدارة قبل تشغيل الخاصية.
