// ניתוב לפי כיתה — הצומת היחיד שבו נקבעת הסכימה של הבקשה.
//
// איך זה עובד:
//   1. כל בקשה מקבלת חיבור אחד מהמאגר (pool.connect), ונקבע עליו
//      `SET LOCAL search_path TO <class_N>, public`. מאותו רגע כל שאילתה
//      לא-מסומנת (users, assignments...) נופלת על הטבלאות של הכיתה.
//      `public` נשאר שני, כי פונקציות מובנות ואינדקסים על ביטויים
//      (כמו LOWER(email)) מחפשים אחריהן שם.
//   2. בתום הבקשה — COMMIT (בהצלחה) / ROLLBACK (בשגיאה), ושחרור החיבור.
//      SET LOCAL חי עד סוף הטרנזקציה, ולכן חיבור שחוזר למאגר לא "נשאר"
//      של כיתה מסוימת. אין דליפה בין בקשות.
//
// מאיזו כיתה הבקשה?
//   - טוקן חתום שיש בו claim ‏cls — מזהה מספרי של הכיתה, שנבדק מול
//     רישום הכיתות. משתמשת שהתחברה לכיתה אחת לא "תזלוג" לשנייה גם אם
//     תשנה משהו בדפדפן, כי הטוקן חתום.
//   - אחרת, אם הבקשה נושאת בחירת כיתה (גוף/שאלתא/כותרת X-Class-Slug) —
//     רק לנתיבים ציבוריים: הרשמה/כניסה/רשימת כיתות.
//   - אחרת, לנתיבים ציבוריים בלבד — הכיתה הקיימת (class_1), כדי שמסך
//     הכניסה ימשיך לעבוד כמו עד היום.
//   - נתיב של ימות (api/sleep/yemot*) עם User-Agent של ימות — גם הוא
//     ציבורי באותה משמעות: class_1, או בחירת כיתה מפורשת.
//
// מה לא עובר כאן:
//   - נתיב שמחייב התחברות ולא הגיעה כיתה ⇒ 400. אין נפילה שקטה ל-public.
//   - /yemot (קו הטלפון) עם User-Agent של ימות לא עובר ב-middleware הזה —
//     הוא מסלול נפרד ומטופל בתוך routes/sleep.js על החיבור הכללי.
//
// הערה על מאגר החיבורים: max=5, וכל בקשה תופסת חיבור לכל אורכה. הבקשות
// שלנו קצרות, וזה בדיוק מה שמאפשר את ה-SET LOCAL הבטוח.

const pool = require('../db');
const tenantRegistry = require('../services/tenantRegistry');
const { verifyToken } = require('../services/tokenService');

// הנתיבים שאחריהם מכריעים *רק* הזהות.
// כל מה שמתחת ל-/api/auth ציבורי (הרשמה/כניסה), וכך גם בדיקת הבריאות
// ו-/_echo — אלה אינם נוגעים בנתונים של אף כיתה.
function isPublicPath(path) {
  return path.startsWith('/api/auth/') || path === '/api/auth' || path === '/api/health' || path === '/_echo';
}

function isYemotPath(path) {
  return path.startsWith('/api/sleep/yemot');
}

// בקשה של שרת הטלפון מזוהה רק לפי User-Agent של ימות (אותו זיהוי
// שב-routes/sleep.js). דפדפן לא יכול להציג את הכותרת הזו.
function isYemotRequest(req) {
  return String(req.headers['user-agent'] || '').toLowerCase().includes('yemot');
}

function extractToken(req) {
  const header = req.headers['authorization'] || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return header.trim() || null;
}

// בכיתה החדשה אולי יש משתמשת אחרת עם אותו id? לא — id הוא פר-סכימה,
// ולכן ה-claim של הכיתה הוא החלק שמבטיח על איזו סכימה מדובר.
//
// הכיתה בטוקן היא *מזהה* מהרישום המאומת, ולא שם סכימה: משתמשת אינה
// יכולה "לבחור" כיתה אחרת, גם אם המזהה הזה כבר שייך לסכימה אחרת.
function tokenTenant(req) {
  const token = extractToken(req);
  if (!token) return { tenant: null, tokenUser: null };
  const user = verifyToken(token);
  if (!user) return { tenant: null, tokenUser: null };
  // טוקן ותיק (בלי מזהה כיתה) — הכיתה הוותיקה בלבד.
  const tenant = user.classId
    ? tenantRegistry.byId(user.classId)
    : (user.version === 1 ? tenantRegistry.getLegacyDefault() : null);
  return { tenant, tokenUser: user };
}

function requestedTenant(req) {
  const raw = req.body?.classSlug ?? req.query?.classSlug ?? req.get('x-class-slug');
  if (!tenantRegistry.isValidSlug(raw)) return null;
  return tenantRegistry.bySlug(raw);
}

// מחזיר { tenant, tokenUser, source } — source לצורך לוגים ואבחון בלבד.
function resolveTenant(req) {
  const { tenant, tokenUser } = tokenTenant(req);
  if (tenant) return { tenant, tokenUser, source: 'token' };

  if (isPublicPath(req.path)) {
    const chosen = requestedTenant(req);
    if (chosen) return { tenant: chosen, tokenUser: null, source: 'requested' };
    return { tenant: tenantRegistry.getLegacyDefault(), tokenUser: null, source: 'legacy' };
  }

  // נתיב של ימות: הטלפון אינו שולח טוקן ואין בו בחירת כיתה. הזיהוי לפי
  // User-Agent של ימות, בדיוק כמו ב-routes/sleep.js — ולכן בקשה ללא טוקן
  // שמגיעה מדפדפן לא "תיפול" על כיתה כלשהי.
  if (isYemotPath(req.path) && isYemotRequest(req)) {
    const chosen = requestedTenant(req);
    if (chosen) return { tenant: chosen, tokenUser: null, source: 'yemot' };
    return { tenant: tenantRegistry.getLegacyDefault(), tokenUser: null, source: 'yemot' };
  }

  // נתיב לא ציבורי בלי טוקן חתום: privilegedOnly יכריע. אין כיתה ⇒ 400.
  // טוקן חתום עם Claim של כיתה שאינה רשומה ⇒ גם כאן 400 (ואין נפילה ל-class_1).
  return { tenant: null, tokenUser: null, source: 'none' };
}

// privilegedOnly=true: הנתיב יכול לרוץ גם בלי טוקן (למשל /api/health).
// privilegedOnly=false (ברירת מחדל): בלי כיתה ⇒ 400 לפני כל שאילתה.
function tenantAttach({ privilegedOnly = false } = {}) {
  return async function tenantMiddleware(req, res, next) {
    // הנתיב של ימות מטפל במסד בעצמו, על החיבור הכללי.
    // בקשה לנתיב הזה מדפדפן (בלי User-Agent של ימות) אינה מדלגת כאן:
    // היא מגיעה ל-route, שם היא נדחית ב-403 לפני כל שאילתה.
    if (isYemotPath(req.path) && isYemotRequest(req)) return next();

    let resolved;
    try {
      await tenantRegistry.ready();
      resolved = resolveTenant(req);
    } catch (err) {
      console.error('שגיאה באיתור הכיתה של הבקשה:', err.message);
      return res.status(503).json({ error: 'המערכת לא הצליחה לאתר כיתה — נסי שוב בעוד רגע' });
    }

    // (הנתיבים הציבוריים תמיד מקבלים כיתה — class_1 כברירת מחדל.)
    if (!resolved.tenant) {
      if (privilegedOnly) return next();
      return res.status(400).json({ error: 'נא לבחור כיתה לפני ההמשך' });
    }

    let client;
    try {
      client = await pool.connect();
    } catch (err) {
      console.error('שגיאה בפתיחת חיבור למסד:', err.message);
      return res.status(503).json({ error: 'המסד לא זמין כרגע — נסי שוב בעוד רגע' });
    }

    const schemaName = resolved.tenant.schemaName;
    if (!tenantRegistry.isValidSlug(schemaName)) {
      client.release();
      return res.status(500).json({ error: 'שם סכימה לא תקין' });
    }

    let finished = false;
    const finish = async (commit) => {
      if (finished) return;
      finished = true;
      try {
        await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      } catch (err) {
        console.error('שגיאה בסגירת טרנזקציית הבקשה:', err.message);
        // אם ה-COMMIT נכשל — ממילא לא נשמר כלום.
      } finally {
        client.release();
      }
    };

    try {
      await client.query('BEGIN');
      // השם נלקח ממפת הכיתות המאומתת בלבד (CLASS_SLUG_RE + schema_name === slug).
      // SET LOCAL — חל עד סוף הטרנזקציה, לא נשאר על החיבור.
      await client.query(`SET LOCAL search_path TO ${schemaName}, public`);
    } catch (err) {
      console.error('שגיאה בהכנת הטרנזקציה:', err.message);
      await finish(false);
      return res.status(500).json({ error: 'שגיאה בהכנת החיבור למסד' });
    }

    // req.db — החיבור של הבקשה. כל data-layer משתמש בו, לא במאגר הכללי.
    req.db = client;
    req.classSlug = schemaName;
    req.tenant = resolved.tenant;

    // טוקן חוקי שהכיתה שלו אינה תואמת את הסכימה שנבחרה בפועל: ממשיכים,
    // אבל מודיעים בכותרת — ה-frontend מציג הודעה ומבקש התחברות מחדש.
    if (resolved.source === 'token' && resolved.tenant.slug !== schemaName) {
      res.set('X-Class-Changed', '1');
    }

    // סיום הבקשה תמיד דרך finish, גם אם ה-route לא קרא ל-next,
    // וגם אם הלקוח ניתק. אירוע 'close' על res מסמן שהתגובה נשלחה —
    // על ידי הראוט או על ידי timeout.
    let responded = false;
    res.once('finish', () => {
      responded = true;
      finish(res.statusCode < 400);
    });
    res.once('close', () => {
      if (!responded) finish(false);
    });

    next();
  };
}

module.exports = { tenantAttach, resolveTenant, extractToken };
