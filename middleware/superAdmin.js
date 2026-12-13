// הגנת מנהלת-על — שכבת תוכנת ביניים אחת לכל נתיב ניהולי.
//
// הזהות כאן אינה מגיעה מהלקוח: היא נטענת מהמסד של הכיתה של הבקשה
// (middleware/auth.js), וההרשאה עצמה נבדקת לפי המייל שמשם — לא לפי
// מה שכתוב בטוקן. משתמשת רגילה מקבלת 401 (לא מחוברת) או 403 (מחוברת,
// אבל אין הרשאה) — ואין כאן שום סיסמה קבועה. ראו
// services/superAdminService.js להסבר המלא.
//
// שימוש:
//   router.use(requireSuperAdmin);   // על כל הראוטר
//   router.get('/x', requireSuperAdmin, handler);

const { auth } = require('./auth');
const superAdminService = require('../services/superAdminService');

async function checkSuperAdmin(req) {
  if (!req.user || !req.user.email) return false;
  return await superAdminService.isSuperAdmin(req.user.email);
}

async function requireSuperAdmin(req, res, next) {
  try {
    const allowed = await checkSuperAdmin(req);
    if (!allowed) {
      return res.status(403).json({ error: 'אין הרשאה לצפות בנתוני הניהול' });
    }
  } catch (err) {
    console.error('שגיאה בבדיקת הרשאת מנהלת-על:', err.message);
    return res.status(503).json({ error: 'בדיקת ההרשאה נכשלה — נסי שוב בעוד רגע' });
  }
  req.isSuperAdmin = true;
  next();
}

// גרסה שאינה דורשת חיבור — מסמנת req.isSuperAdmin בלי לחסום.
// משמשת נתיבים קיימים שהמנהלת משתמשת בהם גם אחרת.
async function markSuperAdmin(req, res, next) {
  req.isSuperAdmin = false;
  try {
    req.isSuperAdmin = await checkSuperAdmin(req);
  } catch (err) {
    console.error('שגיאה בבדיקת הרשאת מנהלת-על:', err.message);
  }
  next();
}

// שני הנתיבים מחוברים דרך auth כדי ש-req.user יגיע מהמסד, ולא מהטוקן.
module.exports = {
  requireSuperAdmin: [auth, requireSuperAdmin],
  markSuperAdmin
};
