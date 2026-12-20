// השהיית מיילים זמנית לכיתה שלמה.
//
// למה מודול נפרד: ההשהיה נחוצה בשני מקומות שונים — המתזמן (מיילי מטלות)
// והמסלול של לוח המודעות (מייל "הודעה חדשה"). שני המקומות חייבים להחליט
// לפי אותו מקור אמת, אחרת שינוי בהשהיה אחת נופל בשנייה בשקט.
//
// למה ENV ולא טבלה: ההשהיה זמנית ("עד שיסודר האזור האישי"), וצריך להפעיל
// ולהחזיר אותה מהר. ערך ב-Render + הפעלה מחדש = שנייה של עבודה, בלי מיגרציה
// ובלי לגעת בנתונים של אף כיתה.
//
// מה נשאר עובד כשיש השהיה: המודעה נשמרת ומוצגת באתר, והמשתמשת יכולה לשלוח
// לעצמה קובץ במייל מהמטלה ומהאזור האישי (פעולה יזומה, לא מייל יזום).

const tenantRegistry = require('./tenantRegistry');

// רשימת ה-slugs מהסביבה, מופרדת בפסיקים. ריק ⇒ אין השהיה. נקרא בכל קריאה
// כדי ששינוי ב-ENV ייכנס לתוקף בלי לגעת בקוד.
function pauseSlugs() {
  return String(process.env.HOMEWORK_EMAIL_PAUSE_SLUGS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// האם המצב "מושהה" עבור שם סכימה. משווים גם לשם הסכימה וגם ל-slug של
// הרישום — היום הם זהים, אבל אם פעם ייפרדו, השהיה שנרשמה כ-slug חייבת
// לחול גם על הסכימה שממנה נשאלות הטבלאות.
function isPausedSchema(schemaName) {
  if (!schemaName) return false;
  const paused = pauseSlugs();
  if (paused.length === 0) return false;
  if (paused.includes(schemaName)) return true;
  const tenant = tenantRegistry.bySlug(schemaName);
  return !!(tenant && paused.includes(tenant.slug));
}

// האם שליחת מייל יזומה מושהית עבור הבקשה הזו.
// הכיתה נלקחת אך ורק מ-req.tenant (שכבר נקבע ב-attachTenant לפי טוקן/דומיין),
// ולעולם לא מגוף הבקשה או מכותרת שהמשתמשת שלחה.
function isEmailPausedForClass(req) {
  return isPausedSchema(req?.tenant?.schemaName);
}

module.exports = { pauseSlugs, isPausedSchema, isEmailPausedForClass };
