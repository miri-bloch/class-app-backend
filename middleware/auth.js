// תוכנת ביניים (Middleware) לאימות משתמשות.
//
// הזהות נקבעת כך:
//   1. טוקן חתום בכותרת Authorization — הוא הסמכות היחידה.
//      בטוקן יש מזהה משתמשת ומזהה כיתה בלבד (ראו services/tokenService.js).
//   2. השרת קורא את הרשומה מהמסד *של הכיתה הזו* (req.db) לפי המזהה:
//      השם, המייל ודגל התלמידה אינם מגיעים מהטוקן אלא מהמסד, ולכן אינם
//      ניתנים לזיוף מצד הדפדפן, ותמיד עדכניים (כולל אחרי שינוי שם).
//   3. אין רשומה כזו בסכימה — אין זהות. טוקן של כיתה אחת לא מוצא משתמשת
//      בכיתה שנייה, גם אם יש לה שם משתמשת עם אותו id, כי id הוא פר-סכימה
//      והכיתה בטוקן נבדקה מול הרישום המאומת עוד לפני כן.
//
// מודל תאימות (Legacy): userId מהלקוח (גוף/שאילתא/נתיב) מתקבל *רק*
// אם הוא שייך לכיתה של הבקשה ורק אם זו הכיתה הוותיקה — כך שמשתמשת
// שכבר התחברה ממשיכה לעבוד בלי שינוי, ולא נפתחת זהות בכיתות החדשות.

const { verifyToken } = require('../services/tokenService');
const tenantRegistry = require('../services/tenantRegistry');

function extractToken(req) {
  const header = req.headers['authorization'] || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return header.trim() || null;
}

// האם הטוקן שייך לכיתה של הבקשה.
//   - טוקן עם cls: ה-slug שבטוקן מול ה-slug שאליו הניתוב הצביע.
//     (verifyToken מחזיר cls בלבד — אין בטוקן classId או version.)
//   - טוקן ותיק (בלי cls, הונפק לפני פיצול הכיתות): רק הכיתה הוותיקה.
//   - בקשה שלא עברה ניתוב כיתה (מסלול ימות / נתיב ציבורי) — אין עם מה
//     להשוות, והכיתה בטוקן עצמו כבר אומתה מול הרישום.
function tokenBelongsToRequest(req, tokenUser) {
  if (!req.tenant) return true;
  if (!tokenUser.cls) {
    return tenantRegistry.getLegacyDefault()?.slug === req.tenant.slug;
  }
  return tokenUser.cls === req.tenant.slug;
}

// טוען את המשתמשת מהמסד של הכיתה של הבקשה. null אם אין כזו.
async function loadUser(req, tokenUser) {
  if (!req.db) return null;
  const result = await req.db.query(
    'SELECT id, full_name, email, is_student FROM users WHERE id = $1',
    [tokenUser.id]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    full_name: row.full_name || null,
    email: String(row.email || '').toLowerCase(),
    is_student: Boolean(row.is_student),
    cls: req.tenant ? req.tenant.slug : null,
    fromToken: true
  };
}

// אימות חובה: ללא טוקן חוקי הבקשה נדחית עם 401.
async function auth(req, res, next) {
  try {
    const user = await resolveUser(req);
    if (!user) {
      return res.status(401).json({ error: 'נדרשת התחברות לביצוע פעולה זו' });
    }
    req.user = user;
    next();
  } catch (err) {
    console.error('שגיאה באימות המשתמשת:', err.message);
    return res.status(500).json({ error: 'שגיאה באימות ההתחברות' });
  }
}

// אימות עם תאימות לאחור (Backward Compatible)
// - אם קיים טוקן חוקי של הכיתה הזו — הוא סמכותי.
// - אם אין טוקן כלל — נשען על userId מהלקוח (מדור ישן, בכיתה הוותיקה בלבד).
//   הנתיבים עצמם אינם קוראים userId מהבקשה — הזהות מגיעה מהשכבה
//   הזו בלבד.
// - טוקן *תקף* של כיתה אחרת — 403 CLASS_MISMATCH. לא ממשיכים "בלי
//   משתמשת": אחרת הנתיב ממשיך עם req.db של הכיתה הזרה ומציג/כותב את
//   הנתונים שלה. זה היה אחד משני מסלולי הדליפה בין כיתות.
async function optionalAuth(req, res, next) {
  try {
    const result = await resolveUserResult(req);
    if (result.mismatch) return sendClassMismatch(res);
    req.user = result.user;
    next();
  } catch (err) {
    console.error('שגיאה באימות המשתמשת:', err.message);
    req.user = null;
    next();
  }
}

// 403 אחיד לכל בקשה עם טוקן של כיתה אחרת.
function sendClassMismatch(res) {
  return res.status(403).json({
    error: 'ההתחברות שייכת לכיתה אחרת — יש להתחבר מחדש בכיתה הזו',
    code: 'CLASS_MISMATCH'
  });
}

async function resolveUser(req) {
  const result = await resolveUserResult(req);
  return result.mismatch ? null : result.user;
}

// חולץ את הזהות: טוקן קודם כל, אחרת userId מצורת הבקשה (לגאסי).
// מחזיר { user } או { mismatch: true } כשיש טוקן תקף מכיתה אחרת.
async function resolveUserResult(req) {
  const token = extractToken(req);
  if (token) {
    const tokenUser = verifyToken(token);
    // טוקן תקף (חתימה + תוקף) אבל מכיתה אחרת — לא "אין משתמשת" אלא
    // אי-התאמה מפורשת. טוקן פגום/פג-תוקף נשאר "אין משתמשת".
    if (tokenUser && !tokenBelongsToRequest(req, tokenUser)) {
      return { mismatch: true };
    }
    if (tokenUser) {
      return { user: await loadUser(req, tokenUser) };
    }
    // טוקן קיים אבל לא תקין — לא נופלים מיד ל-userId: זה בדיוק המצב
    // שבו דפדפן עם טוקן ישן "מחליף" זהות בשקט. מחזירים "אין משתמשת".
    return { user: null };
  }

  const legacyId = Number(req.body?.userId ?? req.query?.userId ?? req.params?.userId ?? 0);
  if (!Number.isInteger(legacyId) || legacyId <= 0) return { user: null };
  // לגאסי — רק בכיתה הוותיקה. בכיתה חדשה אין זהות בלי טוקן.
  if (!req.tenant || req.tenant.slug !== tenantRegistry.LEGACY_DEFAULT_SLUG) return { user: null };
  return { user: { id: legacyId, fromToken: false } };
}

module.exports = { auth, optionalAuth, extractToken };
