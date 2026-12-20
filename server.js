const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const helmet = require('helmet');
const pool = require('./db');
const path = require('path');
const initScheduler = require('./services/scheduler');
const tenantRegistry = require('./services/tenantRegistry');
const { startPoolWarmup } = require('./services/sleepService');
const { bootstrapSchema } = require('./database/schema');
const { APP_META_DDL } = require('./database/app-meta');
// השם המיוצא הוא attachTenant. ייבוא של שם שאינו קיים לא נופל כאן אלא
// מחזיר undefined, ולכן הטעות מתגלה רק ב-app.use() למטה — בעליית השרת.
const { attachTenant } = require('./middleware/tenant');
dotenv.config();

const app = express();
// ב-Render (ומאחורי כל פרוקסי אחר) הבקשה מגיעה כ-HTTP פנימי. בלי זה
// req.protocol מחזיר "http" וכתובת ההחזרה של גוגל יוצאת "http://..." — מה שלא
// מתאים ל-"https://..." שרשום ב-Google Cloud Console (redirect_uri_mismatch).
app.set('trust proxy', 1);

// כותרות אבטחה. ברירת המחדל של helmet מספיקה לרוב, אבל לא לממשק הזה:
// ה-HTML והמזהים שנוצרים ב-JS כוללים style="" (154 מופעים ב-index.html)
// ו-onclick="" (25 ב-app.js). לכן CSP עם 'unsafe-inline' ולא
// script-src-attr 'none' — אחרת כל הכפתורים הדינמיים מפסיקים לעבוד.
//
// חדש כאן בפועל: X-Frame-Options (אין הטמעת האתר בחלון זר), nosniff,
// Referrer-Policy, HSTS, ו-X-Powered-By מוסר.
//
// connect-src 'self' — הדפדפן פונה רק ל-API של אותו מקור, גם כשהאתר נטען
// מעל כיתה אחרת. font-src 'self' + Google — הפונט Heebo; img-src כולל
// data: כי הקבצים מגיעים גם כ-base64. 'unsafe-inline' ב-style-src נדרש
// בגלל ה-style="" המוטבע; אם העיצוב יעבור למחלקות — אפשר להצר.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://drive.google.com', 'https://*.googleusercontent.com'],
      connectSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
    },
  },
  // COEP נדלק ב-helmet כברירת מחדל, והוא חוסם טעינת משאבים חוצי-מקור
  // (כמו קובץ Drive שנפתח בדף חיצוני) בלי כותרות CORP בצד השני. לאתר הזה
  // הוא רק מפריע — מכבים. COOP נופל יחד איתו; ההגנה על החלון הזר נשארת
  // מכוח frameAncestors 'none'.
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  // X-Frame-Options: ברירת המחדל של helmet היא SAMEORIGIN. ה-CSP כבר מחמיר
  // ל-frame-ancestors 'none'; כדי ששני הכיוונים יגידו את אותו דבר (וחד-פעמי
  // לגבי כיתה B שמטמיעה אתר של כיתה A בחלון) — deny.
  frameguard: { action: 'deny' },
}));

// CORS: בייצור אין צורך בפתיחת מקורות — הממשק והשרת יושבים באותו מקור
// (frontend/ מוגש מאותה אפליקציה), ולכן דפדפן של אותו מקור עובר גם בלי
// כותרת CORS. פתיחה מלאה (cors()) נותנת לכל אתר להריץ בקשות מול ה-API.
// בפיתוח המקומי — נשארת הפתיחה, כדי שכלים חיצוניים ימשיכו לעבוד.
// ALLOW_ORIGINS (רשימה מופרדת בפסיקים, למשל בדמו) מרחיבה במידת הצורך.
const allowedOrigins = String(process.env.ALLOW_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const isProduction = process.env.NODE_ENV === 'production';
app.use(cors(isProduction && allowedOrigins.length === 0
  ? { origin: false }
  : {
      origin(origin, callback) {
        // בקשות בלי Origin (ימות, curl, ניווט רגיל) — נפתחות, כמו היום.
        if (!origin || !isProduction) return callback(null, true);
        callback(null, allowedOrigins.includes(origin));
      },
    }));
// ברירת המחדל של express.json() היא 100kb — קטן מדי לצילום מסך ב-base64.
app.use(express.json({ limit: '8mb' }));
// ימות המשיח (api_url_post=yes) שולחת פרמטרים כ-form-urlencoded, לא כ-JSON.
// בלי זה קו השינה היה מקבל בקשה עם גוף ריק ומאבד את הספרות/מזהה השיחה.
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

// הקבצים הסטטיים וה-index יושבים לפני attachTenant בכוונה — הם לא נוגעים
// במסד, ואין טעם לתפוס להם חיבור מהמאגר. (הם חייבים להיות *לפניו* בפועל:
// attachTenant דורש טוקן/כיתה מכל נתיב לא-ציבורי ומחזיר 400 לעמודים.)

// הגדרת תיקיית ה-frontend כתיקייה סטטית
app.use(express.static(path.join(__dirname, 'frontend')));

// הגדרת נתיב ברירת מחדל שמציג את קובץ ה-index.html בכניסה לאתר
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'index.html'));
});

// אזור הניהול — עמוד נפרד (frontend/admin.html). הוא לא מחליף את
// ה-index ולא מופיע בתפריט של הבנות; מגיעים אליו ישירות בכתובת /admin.
// הגנת הנתונים היא בשרת (requireSuperAdmin) — העמוד עצמו מציג מסך
// "אין הרשאה" למי שאינה מנהלת-על.
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'admin.html'));
});

// ניתוב לפי כיתה — מקום אחד לכל בקשה: הבוחר את הסכימה, פותח עבורה
// טרנזקציה ושם את החיבור שלה על req.db. חייב להיות אחרי קריאת הגוף
// (יש נתיבים שמבקשים כיתה בגוף) ולפני כל ראוט של API.
//
// מעבירים את הפונקציה עצמה, בלי קריאה. attachTenant הוא ה-middleware
// (req, res, next) ולא מפעל שמחזיר middleware — attachTenant() מחזיר
// undefined, ו-express נופל בעלייה עם "app.use() requires a middleware function".
app.use(attachTenant);

// שליחת מייל דרך Brevo — מיוצגת במקום אחד בלבד: services/emailService.js
// (כאן רק עטיפה דקה עבור מסלולים שניגשים דרך req.app.locals.sendEmail)
const { sendEmail } = require('./services/emailService');
app.locals.sendEmail = sendEmail;

// הפעלת מתזמן המיילים האוטומטי
initScheduler();

// בדיקת חיבור למסד הנתונים
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('שגיאה בהתחברות למסד הנתונים:', err);
  } else {
    console.log('התחברות למסד הנתונים הצליחה! השעה במסד:', res.rows[0].now);
  }
});

// ייבוא כל קבצי הראוטרים
const authRoutes = require('./routes/auth');
const assignmentRoutes = require('./routes/assignments');
const milkRoutes = require('./routes/milk');
const noticeRoutes = require('./routes/noticeBoard');
const summaryRoutes = require('./routes/summaries');
const eventRoutes = require('./routes/events');
const personalFileRoutes = require('./routes/personalFiles');
const feedbackRoutes = require('./routes/feedback');
const sleepRoutes = require('./routes/sleep');
const adminRoutes = require('./routes/admin');

// חיבור כל הנתיבים (Routes) לקידומת ה-API שלהם
app.use('/api/auth', authRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/milk', milkRoutes);
app.use('/api/notices', noticeRoutes);
app.use('/api/summaries', summaryRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/personal-files', personalFileRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/sleep', sleepRoutes);
app.use('/api/admin', adminRoutes);
// לראות בפועל מה ימות שולחת: פותחים בימות שלוחת api עם api_link ל-/_echo
// (במקום /yemot), מתקשרים, ובודקים בלוג את רשימת הפרמטרים שהגיעו.
// אבחון בלבד — לא נוגע במסד, אך הוא עדיין עובר ב-middleware שמעל, ומקבל
// את class_1 כמו כל נתיב ציבורי. לא הוזז לפניו, כדי לא לפתוח מסלול בלי כיתה.
//
// נפתח רק מחוץ לייצור: בייצור הוא מתחבר כמו כל נתיב אחר אבל מחזיר 404 —
// גם בלי לחשוף במקרה את שם המשתנה שמדליק אותו. הנתונים עצמם לא נחשפים
// גם כך (רק מהלוג), אבל אין סיבה להשאיר API אבחון פתוח לפרודקשן.
const echoEnabled = process.env.NODE_ENV !== 'production';
app.post('/_echo', (req, res) => {
  if (!echoEnabled) return res.status(404).type('text/plain; charset=utf-8').send('not found');
  const params = { ...(req.body || {}), ...(req.query || {}) };
  const redacted = {};
  for (const [key, value] of Object.entries(params)) {
    redacted[key] = key === 'secret' ? '***' : String(value).slice(0, 200);
  }
  console.log('_echo — User-Agent:', req.headers['user-agent']);
  console.log('_echo — Content-Type:', req.headers['content-type']);
  console.log('_echo — פרמטרים:', JSON.stringify(redacted));
  res.type('text/plain; charset=utf-8').send('noop');
});

// בדיקת בריאות השרת. נתיב ציבורי ב-middleware, אבל בכל מקרה אינו נוגע במסד.
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'השרת עובד מצוין!' });
});

const PORT = process.env.PORT || 3000;
// הפעלת הסכימה: המקור היחיד ל-DDL הוא database/schema.js.
//
// רץ על public מפורשות, ולא לפי search_path — זה קוד שרץ בעליית השרת,
// לפני שיש בכלל בקשה, ואסור לו לנחות בטעות על הסכימה של כיתה אחרת.
//
// החיבור נשלף ב-connect() ולא ב-query() כי bootstrapSchema חייב חיבור
// אחד שמריץ את כל ה-DDL בטרנזקציה אחת.
(async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await bootstrapSchema(client, 'public');
    await client.query('COMMIT');
    console.log('סכימת המסד עודכנה בהצלחה');

    // טבלאות התור הגלובליות (למשל sleep_tzintuk_claims) — DDL שלם עם
    // IF NOT EXISTS, ולכן בטוח להריץ בכל עלייה. כך הן קיימות תמיד, ולא רק
    // אם הרצנו בעבר סקריפט חד-פעמי (create-class / add-super-admin).
    // אחרי ה-COMMIT של bootstrapSchema — לחילוץ ב-DDL לא ישאיר את השרת
    // בלי רישום הכיתות.
    await pool.query(APP_META_DDL);
    console.log('סכימת הרישום (app_meta) עודכנה בהצלחה');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('שגיאה בעדכון סכימת המסד:', err.message);
  } finally {
    client.release();
  }
})();

// רישום הכיתות — ה-allowlist היחיד לאילו סכימות מותר לגעת בהן.
// רץ ברקע ואינו מעכב את עליית השרת: הרשימה עצמה מתחילה להיטען כאן, וכל
// בקשה שצריכה כיתה ממתינה ל-ready() עד שהיא מוכנה (ר' middleware/tenant.js).
// הטעות עצמה נרשמת; אם הטעינה תיכשל שוב ושוב — ראוטים יחזירו 503 ולא יניחו כיתה.
tenantRegistry.init().catch((err) => {
  console.error('שגיאה בטעינת רישום הכיתות:', err.message);
});

// שומר על חיבור חם למסד, כדי שהקו הטלפוני לא ימתין לחיבור מחדש בין שיחות.
startPoolWarmup();

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});