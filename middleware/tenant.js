// זיהוי הכיתה של כל בקשה מה-API.
//
// הכיתה *אינה* נלקחת מהכותרת באופן חופשי, אלא נקבעת על ידי השרת לפי הדומיין
// שממנו נכנסו. זו הסיבה ש-middleware הזה אינו "בודק" טוקן, אלא *קובע* הקשר:
// כל מסלול שמתחתיו רשאי להשתמש ב-req.tenant.schemaName, והוא תמיד נלקח
// מהמפה המאומתת של tenantRegistry — לא מהכותרת ולא מהגוף. כותרת שמכריזה
// על דומיין של כיתה אחרת מובילה לאותה כיתה שהייתה נקבעת בלעדיה.
//
// מהיכן נלקח הדומיין, לפי סדר עדיפות:
//   1. Origin — הדפדפן שולח אותה אוטומטית בכל בקשה חוצת-מקור.
//   2. Referer — לאותן בקשות שאין בהן Origin.
//   3. X-Forwarded-Host — מה שמגיע אחרי פרוקסי (Render); הראשון בשרשרת.
//   4. Host — הבארה שעליה הגיעה הבקשה.
//
// דומיין שלא נמצא ברישום: אם הוא DEFAULT_TENANT_HOST (הדומיין שעליו רץ
// השרת) — מחובר לכיתה הוותיקה, כדי שהתקנה קיימת תמשיך לעבוד. אחרת — אין
// כיתה: attachTenant משאיר req.tenant ריק, ו-requireTenant מחזיר 404 עם
// unknownHost. אין נפילה שקטה לכיתה אחרת.
//
// אם רישום הכיתות עדיין לא עלה — 503. עדיף שהבקשה תיכשל מאשר שתנחש סכימה.

const tenantRegistry = require('../services/tenantRegistry');
const { verifyToken } = require('../services/tokenService');
const pool = require('../db');

// הדומיין נכתב במקרה אחד בלבד (אותיות קטנות) — כדי שהשוואה לא תיכשל
// בגלל "Example" מול "example".
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

// הדומיין שמתחתיו האתר רץ כברירת מחדל, למשל class-app-backend.onrender.com.
// מיושם מהסביבה ולא מהקוד — אותה התקנה רצה תחת דומיין אחד או תחת כמה.
const DEFAULT_HOST = String(process.env.DEFAULT_TENANT_HOST || '')
  .trim()
  .toLowerCase()
  .replace(/^https?:\/\//, '')
  .replace(/\/.*$/, '')
  .replace(/:\d+$/, '')
  .replace(/^www\./, '');

function parseHost(value) {
  if (!value) return null;
  try {
    const url = new URL(String(value).trim());
    const host = url.hostname.toLowerCase();
    return DOMAIN_RE.test(host) ? host : null;
  } catch (_) {
    // לא כתובת מלאה — ננסה כפי שהיא, למקרה שזה רק hostname
    const host = String(value).trim().toLowerCase().replace(/:\d+$/, '');
    return DOMAIN_RE.test(host) ? host : null;
  }
}

// הראשון שמזוהה, לפי סדר העדיפות שבכותרת הקובץ.
function resolveHost(req) {
  const fromOrigin = parseHost(req.get('origin'));
  if (fromOrigin) return fromOrigin;
  const fromReferer = parseHost(req.get('referer'));
  if (fromReferer) return fromReferer;
  const fromForwarded = parseHost(String(req.get('x-forwarded-host') || '').split(',')[0]);
  if (fromForwarded) return fromForwarded;
  return parseHost(req.get('host'));
}

// איזו כיתה שייכת לדומיין הזה. הדומיין שנמצא במסד הוא סמכותי; הדומיין
// שעליו רץ האתר (DEFAULT_TENANT_HOST) הוא רק כשלא נמצא רשומה — כך
// שהכיתה המקורית עובדת גם לפני שהדומיין שלה נרשם.
//
// קריאה מהבקשה לרישום היא *לא* בחירת כיתה: גם אם המשתמשת תשלח כותרת
// שמכריזה על דומיין של כיתה אחרת, היא מקבלת את אותה סכימה שקיבלה קודם.
function resolveTenant(host) {
  const byHost = tenantRegistry.byHost(host);
  if (byHost) return byHost;
  if (DEFAULT_HOST && host === DEFAULT_HOST) {
    return tenantRegistry.getLegacyDefault();
  }
  return null;
}

// הכיתה של הבקשה, לפי סדר עדיפות:
//   1. ה-claim cls בטוקן — הכיתה שאליה המשתמשת התחברה בפועל. טוקן חתום
//      אינו משהו שאפשר לזייף, ולכן הוא גובר על הדומיין: משתמשת שמחוברת
//      לכיתה A ו"נופלת" לאתר של כיתה B (דומיין רשום, קישור ישן) — רואה
//      את A, ולא את הנתונים של B. הכיתה מהטוקן עוברת תמיד דרך
//      isValidSlug + bySlug, כלומר מהרישום המאומת בלבד.
//   2. דומיין *שנרשם* לכיתה — סמכותי כשאין טוקן (מסך הכניסה).
//   3. כותרת X-Class-Slug — לפני התחברות, ממסך הכניסה.
//   4. הדומיין שעליו רץ האתר (DEFAULT_TENANT_HOST) — הכיתה הוותיקה.
//   5. כברירת מחדל — הכיתה הוותיקה, כדי שהתקנה קיימת לא תיפול.
//
// *שים לב:* resolveTenant() כולל בתוכו את נפילת ברירת המחדל של הדומיין.
// אם הוא נקרא מוקדם, כל בקשה שמגיעה לדומיין הראשי — וזו כל בקשה בסביבה
// הזו — מקבלת class_1 לפני שהטוקן בכלל נבדק. לכן הדומיין נבדק כאן רק
// דרך byHost (רישום מפורש), והנפילה של DEFAULT_HOST נדחקה לסוף השרשרת.
//
// בכל המקרים הערך משמש *רק* כמפתח ברישום המאומת, לא נשזר ל-SQL.
// זה אותו כלל בדיוק כמו resolveLoginTenant ב-routes/auth.js, כדי שהבקשה
// שאחרי הכניסה תגיע לאותה כיתה שאליה נכתבה בשעת הכניסה.
function resolveRequestTenant(req) {
  const host = resolveHost(req);

  // 1. הכיתה מהטוקן — לפני כל דבר אחר.
  const tokenTenant = tenantFromToken(req);
  if (tokenTenant) return tokenTenant;

  // 2. דומיין רשום בלבד — לא כולל נפילת DEFAULT_HOST.
  const byHostTenant = host ? tenantRegistry.byHost(host) : null;
  if (byHostTenant) return byHostTenant;

  // 3. כיתה מפורשת מהלקוח (לפני התחברות).
  const rawSlug = req.get('x-class-slug');
  if (tenantRegistry.isValidSlug(rawSlug)) {
    const bySlugTenant = tenantRegistry.bySlug(rawSlug);
    if (bySlugTenant) return bySlugTenant;
  }

  // 4. הדומיין הראשי, ו-5. כברירת מחדל הכיתה הוותיקה.
  //
  // הנפילה האחרונה היא *תמיד* לכיתה הוותיקה ולא null: אין עדיין דומיין
  // רשום לאף כיתה, והדומיין הראשי הוא של Render. אם DEFAULT_TENANT_HOST
  // לא הוגדר בסביבה (או לא תואם בדיוק), בקשה ללא טוקן הייתה מקבלת null,
  // ו-requireTenant היה מחזיר 404 לכל האתר. התנהגות זו זהה לקודם.
  const byDefaultHost = resolveTenant(host);
  if (byDefaultHost) return byDefaultHost;

  return tenantRegistry.getLegacyDefault();
}

// הכיתה מה-claim cls של הטוקן, או null. טוקן פגום או כזה שאין בו cls
// (שהונפק לפני פיצול הכיתות) — מחזיר null, והשרשרת ממשיכה הלאה.
function tenantFromToken(req) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;

  const tokenUser = verifyToken(match[1]);
  if (!tokenUser || !tenantRegistry.isValidSlug(tokenUser.cls)) return null;
  return tenantRegistry.bySlug(tokenUser.cls);
}

// מקצה לשרשור של הבקשה את הכיתה, או null אם אין כיתה מזוהה.
//
// כאשר יש כיתה: נפתח חיבור מהפול, נפתחת טרנזקציה, ו-search_path מוגדר
// מקומית לחיבור הזה (SET LOCAL) לסכימה של הכיתה ואחריה ל-public. כך כל
// שאילתה בקוד שמשתמשת ב-req.db פונה לטבלאות של *הכיתה הזו* בלבד, בלי
// לשנות שום דבר גלובלי בפול. בסוף הבקשה: COMMIT אם התשובה הצליחה,
// ROLLBACK אחרת, והחיבור מוחזר לפול.
//
// כשהדומיין אינו מזוהה עם כיתה — req.db נשאר ריק, וכל מסלול שנוגע במסד
// נעצר ב-404 דרך requireTenant, במקום לגעת בסכימה כלשהי.
function attachTenant(req, res, next) {
  tenantRegistry
    .ready()
    .then(async () => {
      const tenant = resolveRequestTenant(req);
      req.tenant = tenant;

      // מסלול שאינו תלוי בכיתה (למשל /api/health) — אין צורך בחיבור.
      if (!tenant) return next();

      const schemaName = tenant.schemaName;
      let client;
      try {
        client = await pool.connect();
      } catch (err) {
        console.error('שגיאה בפתיחת חיבור למסד:', err.message);
        return res.status(503).json({ error: 'המסד אינו זמין כרגע — נסי שוב בעוד רגע' });
      }

      // סגירה אחת בלבד — בין אם התשובה נשלחה ובין אם הלקוח ניתק.
      let closed = false;
      async function close(commit) {
        if (closed) return;
        closed = true;
        try {
          await client.query(commit ? 'COMMIT' : 'ROLLBACK');
        } catch (err) {
          console.error('שגיאה בסגירת הטרנזקציה:', err.message);
        } finally {
          client.release();
        }
      }

      try {
        // schemaName מגיע מהרישום המאומת בלבד (בתבנית class_N) ואינו
        // נשזר מגוף הבקשה, ולכן בטוח לצרף אותו כפי שהוא.
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO ${schemaName}, public`);
      } catch (err) {
        console.error('שגיאה בהכנת החיבור לכיתה:', err.message);
        await close(false);
        return res.status(500).json({ error: 'שגיאה בהכנת החיבור למסד' });
      }

      req.db = client;
      req.classSlug = schemaName;

      let responded = false;
      res.once('finish', () => {
        responded = true;
        close(res.statusCode < 400);
      });
      res.once('close', () => {
        if (!responded) close(false);
      });

      next();
    })
    .catch((err) => {
      console.error('שגיאה בהמתנה לרישום הכיתות:', err.message);
      res.status(503).json({ error: 'המערכת עוד עולה — נסי שוב בעוד רגע' });
    });
}

// מי שהגיע לדומיין לא רשום — מקבל רק את רשימת הכיתות, כדי שהדף יוכל
// להציע להיכנס לאתר הנכון במקום להציג לה כניסה שלא תעבוד.
function requireTenantOrClassList(req, res, next) {
  if (req.tenant) return next();
  res.status(404).json({
    error: 'הדומיין הזה אינו משויך לאף כיתה.',
    unknownHost: true,
    classes: tenantRegistry.isLoaded() ? tenantRegistry.publicList() : [],
  });
}

// עבור מסלולים שחייבים כיתה מזוהה. אחרי attachTenant.
function requireTenant(req, res, next) {
  if (!req.tenant) {
    return res.status(404).json({
      error: 'הדומיין הזה אינו משויך לאף כיתה. יש לפנות למנהלת המערכת.',
      unknownHost: true,
    });
  }
  next();
}

module.exports = {
  attachTenant,
  requireTenant,
  requireTenantOrClassList,
  resolveHost,
};
