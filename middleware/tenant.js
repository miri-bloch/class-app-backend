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

// מקצה לשרשור של הבקשה את הכיתה של הדומיין, או null אם הדומיין
// אינו מזוהה עם כיתה.
function attachTenant(req, res, next) {
  tenantRegistry
    .ready()
    .then(() => {
      req.tenant = resolveTenant(resolveHost(req));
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
