// שירות חתימת ואימות טוקנים מאובטחים (JWT-סגנון) באמצעות crypto מקורי של Node -
// ללא תלות בספריות חיצוניות, כך שהמערכת עובדת גם בסביבות מסוננות ללא התקנות חדשות.
//
// מה יש בטוקן — ומה במכוון אין:
//   הטוקן אינו מוצפן, רק חתום. כל מי שמחזיק בו יכול לקרוא את תוכנו, ולכן
//   אין בו שם ולא מייל של תלמידה. יש בו רק מה שהשרת צריך כדי לדעת *למי*
//   לפנות: מזהה, כיתה, והאם החשבון של תלמידה. את השם והמייל השרת קורא
//   מהמסד בכל בקשה (middleware/auth.js) — וממילא הם תמיד עדכניים.
//   יוצא מן הכלל: חשבון שאינו של תלמידה (מנהלת/בעלת כיתה) — רק לו נכנסים
//   השם והמייל, כי בדיקת הרשאת הניהול נעשית לפי המייל.

const crypto = require('crypto');

const SECRET = process.env.JWT_SECRET || 'dev-insecure-secret-change-me';
const TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 ימים — תואם למשך הסשן השמור ב-frontend

// גרסת התוכן של הטוקן. טוקן בלי v (שהונפק לפני פיצול הכיתות) מטופל
// בנפרד ב-verifyToken — ראו שם.
const TOKEN_VERSION = 2;

// קידוד Base64url (בטוח לכתובות / כותרות)
function toBase64Url(str) {
  return Buffer.from(str).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

// חותם ומחזיר טוקן המכיל את זיהוי המשתמשת, הכיתה ותאריך תפוגה.
//
// tenant — רשומת הכיתה (מ-services/tenantRegistry.js). בלעדיה אין טוקן:
// טוקן בלי כיתה היה "שייך" לכל כיתה שתרצה, וזו בדיוק הדליפה שהפצנו נגדה.
function signToken(user, tenant) {
  if (!tenant || !tenant.slug || !tenant.id) {
    throw new Error('לא ניתן לחתום טוקן בלי כיתה');
  }
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = {
    v: TOKEN_VERSION,
    sub: user.id,
    // מזהה הכיתה המספרי — נבדק מול הרישום המאומת בכל בקשה.
    cls: tenant.id,
    st: Boolean(user.is_student),
    iat: Date.now(),
    exp: Date.now() + TTL_MS
  };
  // רק למי שאינה תלמידה: בדיקת ההרשאה באזור הניהול נעשית לפי המייל.
  if (!body.st) {
    body.nm = user.full_name || null;
    body.ad = String(user.email || '').toLowerCase();
  }
  const payload = toBase64Url(JSON.stringify(body));
  const signature = crypto.createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

// מאמת את החתימה והתפוגה.
// מחזיר:
//   null — טוקן לא חתום נכון / פג / אינו ניתן לקריאה
//   { version, id, classId, isStudent, fullName, email } — version=2, תקין
//   { version: 1, ... } — טוקן ותיק מלפני פיצול הכיתות (כולל שם ומייל).
//       הקורא מחליט מה מותר לעשות בו; middleware/auth.js מתייחס אליו
//       כאל "משתמשת בכיתה הוותיקה" בלבד, ואינו מושך ממנו את השם להצגה.
function verifyToken(token) {
  try {
    const [header, payload, signature] = String(token).split('.');
    if (!header || !payload || !signature) return null;

    const expected = crypto.createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url');
    // השוואה בקבוע זמן למניעת תזמון (Timing Attack)
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const data = JSON.parse(fromBase64Url(payload));
    if (typeof data.exp !== 'number' || Date.now() > data.exp) return null;

    // טוקן ותיק: מזהה משתמשת בלבד, בלי מזהה כיתה — ולכן הוא נחשב
    // שייך לכיתה הוותיקה (class_1). לא מושך ממנו שום פרט אחר.
    if (data.v !== TOKEN_VERSION) {
      const legacyId = Number(data.sub);
      if (!Number.isInteger(legacyId)) return null;
      return {
        version: 1,
        id: legacyId,
        classId: null,
        isStudent: true,
        fullName: null,
        email: null
      };
    }

    const id = Number(data.sub);
    const classId = Number(data.cls);
    if (!Number.isInteger(id) || !Number.isInteger(classId)) return null;

    const isStudent = Boolean(data.st);
    return {
      version: TOKEN_VERSION,
      id,
      classId,
      isStudent,
      fullName: isStudent ? null : (typeof data.nm === 'string' ? data.nm : null),
      email: isStudent ? null : (typeof data.ad === 'string' ? data.ad : null)
    };
  } catch (err) {
    return null;
  }
}

module.exports = { signToken, verifyToken, TOKEN_VERSION };
