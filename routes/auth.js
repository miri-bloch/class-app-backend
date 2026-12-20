const express = require('express');
const crypto = require('crypto');
const router = express.Router();
// המאגר הכללי משמש כאן רק לקריאה/כתיבה בסכימה מפורשת (כניסה, גוגל,
// שחזור סיסמה) — כלומר כשהיא עלולה להיות שונה מזו של הבקשה.
// כל השאר עובר על req.db (ר' middleware/tenant.js).
const pool = require('../db');
const { sendPasswordResetEmail, sendBrandedEmail } = require('../services/emailService');
const { signToken } = require('../services/tokenService');
const { hashPassword, comparePassword } = require('../services/passwordService');
const { optionalAuth } = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/superAdmin');
const googleAuth = require('../services/googleAuthService');
const tenantRegistry = require('../services/tenantRegistry');

// ניהול משתמשות מחוברות בזמן אמת (Heartbeat)
const activeUsers = new Map();

// (הסיסמה הקבועה 'MIRI' הוסרה — היא הייתה גלויה בקוד הלקוח. הרשאת הניהול
// נקבעת עכשיו לפי המייל של מנהלת-העל בטוקן החתום — middleware/superAdmin.js.)

router.post('/heartbeat', optionalAuth, async (req, res) => {
  // הזהות מ-optionalAuth בלבד (טוקן, או לגאסי בכיתה הוותיקה).
  const userId = req.user?.id ?? null;
  const classKey = req.tenant ? req.tenant.slug : 'general';
  if (userId) {
    // מפתח לפי כיתה + מזהה: המזהה הוא פר-סכימה, ולכן "משתמשת 3" בכיתה אחת
    // ומשתמשת 3 בכיתה שנייה הן שתי נשים שונות — בלי הקידומת הן היו נספרות כאחת.
    activeUsers.set(`${classKey}:${userId}`, Date.now());
    // עדכון "החיבור/פעילות האחרונה" במסד (גם למי ששומרת סשן בלי להתחבר מחדש).
    // על req.db — הסכימה של הכיתה שלה (ר' middleware/tenant.js).
    if (req.db) {
      req.db.query('UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE id = $1', [userId]).catch(() => {});
    }
  }
  const now = Date.now();
  const prefix = `${classKey}:`;
  let onlineInClass = 0;
  for (const [key, time] of activeUsers.entries()) {
    if (now - time > 60000) {
      activeUsers.delete(key);
    } else if (key.startsWith(prefix)) {
      // הספירה מוצגת למשתמשת של הכיתה — היא רואה רק את הבנות שלה,
      // ולא גם משתמשות מחוברות מהכיתה השנייה.
      onlineInClass += 1;
    }
  }
  res.json({ onlineCount: onlineInClass });
});

router.get('/notification-settings/:userId', optionalAuth, async (req, res) => {
  try {
    // הזהות מ-optionalAuth בלבד (טוקן, או לגאסי בכיתה הוותיקה).
    const targetId = req.user?.id ?? null;
    const result = await req.db.query(
      'SELECT email_notifications, notification_time FROM users WHERE id = $1',
      [targetId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'המשתמשת לא נמצאה' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error('שגיאה בטעינת הגדרות מייל:', err);
    res.status(500).json({ error: 'שגיאה בטעינת הגדרות המייל' });
  }
});

router.patch('/notification-settings/:userId', optionalAuth, async (req, res) => {
  const { email_notifications, notification_time } = req.body;
  const updates = [];
  const values = [];

  if (typeof email_notifications === 'boolean') {
    values.push(email_notifications);
    updates.push(`email_notifications = $${values.length}`);
  }

  if (notification_time !== undefined) {
    if (typeof notification_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(notification_time)) {
      return res.status(400).json({ error: 'שעת התראה לא תקינה' });
    }
    values.push(notification_time);
    updates.push(`notification_time = $${values.length}::time`);
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'לא נשלחו הגדרות לעדכון' });
  }

  try {
    // הזהות מ-optionalAuth בלבד (טוקן, או לגאסי בכיתה הוותיקה).
    const targetId = req.user?.id ?? null;
    values.push(targetId);
    const result = await req.db.query(
      `UPDATE users SET ${updates.join(', ')}
       WHERE id = $${values.length}
       RETURNING email_notifications, notification_time`,
      values
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'המשתמשת לא נמצאה' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error('שגיאה בעדכון הגדרות מייל:', err);
    res.status(500).json({ error: 'שגיאה בעדכון הגדרות המייל' });
  }
});

// הרשמה למערכת
// ================= בחירת כיתה (לפני התחברות) =================

// רשימת הכיתות שמוצגות במסך הכניסה. slug ותצוגה בלבד —
// בלי תיקיית דרייב ובלי שם שולח, שאינם עניינה של בנות הכיתה.
router.get('/public-classes', (req, res) => {
  if (!tenantRegistry.isLoaded()) {
    return res.status(503).json({ error: 'רשימת הכיתות עוד לא נטענה — נסי שוב בעוד רגע' });
  }
  res.json({ classes: tenantRegistry.publicList() });
});

// ה-slug שהגיע מהלקוח (classSlug בגוף/בשאילתא, או הכותרת X-Class-Slug).
// מחזיר רשומת כיתה או null. הערך עצמו הוא רק מפתח לחיפוש ברישום —
// אין כאן שום שימוש בו כטקסט SQL.
function requestedTenant(req) {
  const raw = req.body?.classSlug ?? req.query?.classSlug ?? req.get('x-class-slug');
  if (!tenantRegistry.isValidSlug(raw)) return null;
  return tenantRegistry.bySlug(raw);
}

function classSlugMissing(res) {
  res.status(400).json({ error: 'נא לבחור כיתה לפני ההמשך' });
}

// מסלולי הכניסה הם היחידים שעובדים לפני שיש טוקן עם כיתה, ולכן הכיתה
// נבחרת כאן במפורש — או לפי בחירת המשתמשת, או כברירת מחדל לכיתה הוותיקה.
function resolveLoginTenant(req) {
  return requestedTenant(req) || tenantRegistry.getLegacyDefault();
}

router.post('/register', async (req, res) => {
  const { full_name, password } = req.body;
  // כתובות מייל נשמרות ומשוותות באותיות קטנות — התחברות אינה רגישה לאותיות
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!email) {
    return res.status(400).json({ error: 'נא למלא כתובת מייל' });
  }
  const tenant = resolveLoginTenant(req);
  if (!tenant) return classSlugMissing(res);

  try {
    // ההרשמה כותבת לכיתה שנבחרה במסך הכניסה, וזו בדיוק הכיתה שעליה
    // החיבור של הבקשה מוגדר (resolveLoginTenant) — ולכן req.db מספיק כאן.
    const existing = await req.db.query(
      'SELECT id FROM users WHERE LOWER(email) = $1',
      [email]
    );
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'כתובת המייל כבר קיימת במערכת' });
    }

    // גיבוב הסיסמה לפני שמירה — לעולם לא נאחסן סיסמה בשפה ברורה
    const hashedPassword = await hashPassword(password);

    // הרשמה עצמית היא של תלמידה בכיתה שנבחרה, ולכן היא נרשמת כתלמידה
    // פעילה מיד (is_student = TRUE). בלי זה ברירת המחדל FALSE משאירה
    // אותה מחוץ לרשימת המשתתפות עד עדכון ידני.
    const newUser = await req.db.query(
      `INSERT INTO users (full_name, email, password_hash, is_student)
       VALUES ($1, $2, $3, TRUE) RETURNING id, full_name, email, is_student`,
      [full_name, email, hashedPassword]
    );

    const savedUser = newUser.rows[0];
    const token = signToken(savedUser, tenant);
    res.status(201).json({
      message: 'ההרשמה בוצעה בהצלחה',
      token,
      user: { ...savedUser, cls: tenant.slug }
    });
  } catch (err) {
    console.error('שגיאה בהרשמה:', err);
    res.status(500).json({ error: 'שגיאת שרת בהרשמה' });
  }
});

// התחברות למערכת — בכיתה שנבחרה בלבד.
// הכיתות מופרדות לגמרי: אותה כתובת מייל יכולה להיות חשבון נפרד בכל כיתה,
// ולכן החיפוש נעשה רק בסכימה של הכיתה שנבחרה במסך הכניסה. כניסה עם הבחירה
// השגויה לא "תיפול" לכיתה אחרת — היא מקבלת את אותה הודעה כמו סיסמה שגויה.
//
// בכיתה חדשה אין עדיין שום משתמשת, ולכן הבעלים של הכיתה (מי שרשמה אותה
// ב-app_meta.classes — owner_email) יכול להירשם שם לראשונה גם בלי חשבון
// קודם. רק בכניסה הראשונה הזו מותר ליצור את החשבון.
router.post('/login', async (req, res) => {
  const { password } = req.body;
  const email = String(req.body.email || '').trim().toLowerCase();
  const tenant = resolveLoginTenant(req);
  if (!tenant) return classSlugMissing(res);
  if (!tenantRegistry.isValidSlug(tenant.schemaName)) {
    return res.status(500).json({ error: 'סכימת כיתה לא תקינה' });
  }

  try {
    const found = await pool.query(
      `SELECT id, full_name, email, password_hash, google_id, is_student
         FROM ${tenant.schemaName}.users
        WHERE LOWER(email) = $1`,
      [email]
    );

    let user = found.rows[0] || null;

    if (!user) {
      // הבעלת נכנסת לראשונה לכיתה חדשה, בשתי דרכים:
      //   • הכיתה ריקה לגמרי — נוצר לה חשבון חדש;
      //   • בכיתה יש רק את החשבון של הבעלת עצמה (למשל נוצר בגוגל) —
      //     אבל המייל הזה אינו רשום, ולכן המייל בטופס שונה משל הבעלת.
      const usersCount = await pool.query(
        `SELECT COUNT(*)::int AS n,
                COUNT(*) FILTER (WHERE LOWER(email) = $1)::int AS owner_rows
           FROM ${tenant.schemaName}.users`,
        [tenant.ownerEmail || '']
      );
      const totalUsers = usersCount.rows[0].n;
      const ownerRows = usersCount.rows[0].owner_rows;
      const ownerOnly = totalUsers === ownerRows && ownerRows > 0;
      const emptyClass = totalUsers === 0;
      if ((!emptyClass && !ownerOnly) || !tenant.ownerEmail || tenant.ownerEmail !== email) {
        return res.status(400).json({ error: 'שם משתמש או סיסמה שגויים' });
      }
      if (String(password || '').length < 4) {
        return res.status(400).json({ error: 'נא לבחור סיסמה של 4 תווים לפחות' });
      }
      const hashedPassword = await hashPassword(password);

      if (ownerOnly) {
        // הבעלת קיימת עם חשבון אחר במייל אחר — לא מנסים לפתוח "חשבון שלה"
        // בלי לדעת שהוא שלה. הדלת פתוחה רק אם היא בחרה את המייל הזה
        // לחשבון שלה, דרך owner_email (שם הבעלים מוגדר בשרת).
        if (ownerRows > 0 && totalUsers > 1) {
          return res.status(403).json({ error: 'כבר קיים חשבון בעלת הכיתה — יש להתחבר איתו' });
        }
        if (!tenant.ownerName) {
          return res.status(400).json({ error: 'חסר שם לחשבון הבעלים של הכיתה — יש להגדירו בשרת' });
        }
        const created = await pool.query(
          `INSERT INTO ${tenant.schemaName}.users (full_name, email, password_hash, is_student)
           VALUES ($1, $2, $3, FALSE)
           RETURNING id, full_name, email, password_hash, google_id, is_student`,
          [tenant.ownerName, email, hashedPassword]
        );
        user = created.rows[0];
      } else {
        // שם התצוגה של הבעלים — מן המשתנה התואם של הכיתה, כי בטופס הכניסה
        // אין שדה שם. אפשר לשנותו אחר כך דרך ההגדרות.
        if (!tenant.ownerName) {
          return res.status(400).json({ error: 'חסר שם לחשבון הבעלים של הכיתה — יש להגדירו בשרת' });
        }
        const created = await pool.query(
          `INSERT INTO ${tenant.schemaName}.users (full_name, email, password_hash)
           VALUES ($1, $2, $3)
           RETURNING id, full_name, email, password_hash, google_id, is_student`,
          [tenant.ownerName, email, hashedPassword]
        );
        user = created.rows[0];
      }
    } else {
      const ok = await comparePassword(password, user.password_hash);
      if (!ok) {
        return res.status(400).json({ error: 'שם משתמש או סיסמה שגויים' });
      }
    }

    const safeUser = { id: user.id, full_name: user.full_name, email: user.email, cls: tenant.slug };
    // לחתימה עובר האובייקט המלא מהמסד (כולל is_student): לפי הדגל הזה
    // הטוקן נושא שם ומייל או לא. safeUser הוא לתשובה בלבד.
    const token = signToken(user, tenant);
    // רישום החיבור האחרון. השם נכתב במלואו ולא נסמך על search_path של
    // הבקשה, כדי שהכניסה תמיד תרשום בכיתה שאליה היא באמת נכנסת.
    if (!tenantRegistry.isValidSlug(tenant.schemaName)) {
      throw new Error('סכימת כיתה לא תקינה');
    }
    await pool.query(
      `UPDATE ${tenant.schemaName}.users SET last_seen = CURRENT_TIMESTAMP WHERE id = $1`,
      [user.id]
    );
    res.json({ message: 'התחברת בהצלחה', token, user: safeUser });
  } catch (err) {
    console.error('שגיאה בהתחברות:', err);
    res.status(500).json({ error: 'שגיאת שרת בהתחברות' });
  }
});

// שליפת כל המשתמשות עבור פאנל הניהול. הפאנל מציג את הכיתה של המשתמשת
// המחוברת בלבד — החיבור של הבקשה מוגדר עליה, ולכן אין סימון סכימה כאן.
router.get('/users', requireSuperAdmin, async (req, res) => {
  try {
    const result = await req.db.query('SELECT id, full_name, email, last_seen, is_student FROM users ORDER BY id ASC');
    res.json(result.rows);
  } catch (err) {
    console.error('שגיאה בשליפת משתמשות:', err);
    res.status(500).json({ error: 'שגיאה בשליפת רשימת המשתמשות' });
  }
});

// מחיקת משתמשת לפי ID מתוך פאנל הניהול
router.delete('/users/:id', requireSuperAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    // גם המחיקה בכיתה של הבקשה בלבד — id הוא פר-סכימה, ולא "כל מי שיש לה id כזה".
    await req.db.query('DELETE FROM users WHERE id = $1', [id]);
    res.json({ message: 'המשתמשת הוסרה בהצלחה' });
  } catch (err) {
    console.error('שגיאה במחיקת משתמשת:', err);
    res.status(500).json({ error: 'שגיאה במחיקת המשתמשת' });
  }
});

// תוקף קוד האיפוס ומספר הניסיונות המקסימלי לפני שהוא נשרף.
const RESET_CODE_TTL_MINUTES = 15;
const RESET_MAX_ATTEMPTS = 5;

// שכחתי סיסמה - יצירת קוד אימות ושליחתו במייל
router.post('/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  // הכיתה שנבחרה במסך הכניסה היא היחידה שנבדקת — בדיוק כמו בהתחברות.
  // אותה כתובת מייל בכיתה אחרת היא חשבון אחר, ואין לשנות לה את הסיסמה מכאן.
  const tenant = resolveLoginTenant(req);
  if (!tenant) return classSlugMissing(res);
  if (!tenantRegistry.isValidSlug(tenant.schemaName)) {
    return res.status(500).json({ error: 'סכימת כיתה לא תקינה' });
  }
  try {
    const found = await pool.query(
      `SELECT id, full_name, email FROM ${tenant.schemaName}.users WHERE LOWER(email) = $1`,
      [email]
    );
    const user = found.rows[0] || null;
    if (!user) {
      return res.status(404).json({ error: 'כתובת המייל אינה קיימת במערכת' });
    }

    // יצירת קוד אימות חד-פעמי (6 ספרות). הקוד נשלח במייל, ורק הגיבוב שלו
    // נשמר. הסיסמה הקיימת לא משתנה כאן — היא מוחלפת רק אחרי שהקוד אומת
    // ב-/reset-password. בקשת איפוס חדשה מבטלת את הקודים הקודמים.
    const resetCode = String(crypto.randomInt(0, 1000000)).padStart(6, '0');

    await pool.query(
      `UPDATE ${tenant.schemaName}.password_reset_codes
          SET used_at = NOW()
        WHERE user_id = $1 AND used_at IS NULL`,
      [user.id]
    );
    const codeHash = await hashPassword(resetCode);
    await pool.query(
      `INSERT INTO ${tenant.schemaName}.password_reset_codes (user_id, code_hash, expires_at)
       VALUES ($1, $2, NOW() + ($3 || ' minutes')::interval)`,
      [user.id, codeHash, String(RESET_CODE_TTL_MINUTES)]
    );

    await sendPasswordResetEmail(user.email, user.full_name, resetCode, RESET_CODE_TTL_MINUTES);

    res.json({
      message: 'קוד איפוס נשלח בהצלחה לכתובת המייל שלך!',
      expiresInMinutes: RESET_CODE_TTL_MINUTES,
    });
  } catch (err) {
    console.error('שגיאה בשחזור סיסמה:', err);
    res.status(500).json({ error: 'שגיאת שרת בתהליך שחזור הסיסמה' });
  }
});

// השלמת איפוס הסיסמה: אימות הקוד ובחירת סיסמה חדשה.
// הקוד נבדק רק בכיתה שנבחרה במסך הכניסה (כמו בהתחברות), ואין דרך להעביר
// כיתה אחרת — גם אם המייל והקוד נכונים בכיתה אחרת.
router.post('/reset-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const newPassword = String(req.body.newPassword || '');
  const tenant = resolveLoginTenant(req);
  if (!tenant) return classSlugMissing(res);
  if (!tenantRegistry.isValidSlug(tenant.schemaName)) {
    return res.status(500).json({ error: 'סכימת כיתה לא תקינה' });
  }
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'קוד האיפוס חייב להיות 6 ספרות' });
  }
  if (newPassword.length < 4) {
    return res.status(400).json({ error: 'נא לבחור סיסמה של 4 תווים לפחות' });
  }

  try {
    const found = await pool.query(
      `SELECT id, full_name, email, is_student FROM ${tenant.schemaName}.users WHERE LOWER(email) = $1`,
      [email]
    );
    const user = found.rows[0];
    if (!user) {
      return res.status(400).json({ error: 'קוד האיפוס אינו תקין או שפג תוקפו' });
    }

    // הקוד הפעיל האחרון בלבד (בקשה חדשה מבטלת קודמות), אחרי אותו ניסיון
    // הקוד מסומן כמנוצל. השורה ננעלת כדי ששתי בקשות במקביל לא יאמתו פעמיים.
    const active = await pool.query(
      `SELECT id, code_hash, attempts
         FROM ${tenant.schemaName}.password_reset_codes
        WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()
        ORDER BY id DESC
        LIMIT 1
        FOR UPDATE`,
      [user.id]
    );
    const row = active.rows[0];
    if (!row || row.attempts >= RESET_MAX_ATTEMPTS) {
      return res.status(400).json({ error: 'קוד האיפוס אינו תקין או שפג תוקפו' });
    }

    const ok = await comparePassword(code, row.code_hash);
    if (!ok) {
      // ניסיון כושל נספר. כשהמכסה מלאה — הקוד נשרף ויש לבקש קוד חדש.
      const burned = row.attempts + 1 >= RESET_MAX_ATTEMPTS;
      await pool.query(
        `UPDATE ${tenant.schemaName}.password_reset_codes
            SET attempts = attempts + 1,
                used_at = CASE WHEN $2 THEN NOW() ELSE used_at END
          WHERE id = $1`,
        [row.id, burned]
      );
      return res.status(400).json({ error: 'קוד האיפוס שגוי' });
    }

    const hashedPassword = await hashPassword(newPassword);
    await pool.query(
      `UPDATE ${tenant.schemaName}.users SET password_hash = $1 WHERE id = $2`,
      [hashedPassword, user.id]
    );
    await pool.query(
      `UPDATE ${tenant.schemaName}.password_reset_codes SET used_at = NOW() WHERE id = $1`,
      [row.id]
    );

    // נותנים טוקן מיד — המשתמשת לא צריכה להקליד את הסיסמה החדשה שוב.
    const safeUser = { id: user.id, full_name: user.full_name, email: user.email, cls: tenant.slug };
    const token = signToken(user, tenant);
    res.json({ message: 'הסיסמה הוחלפה בהצלחה', token, user: safeUser });
  } catch (err) {
    console.error('שגיאה באיפוס סיסמה:', err);
    res.status(500).json({ error: 'שגיאת שרת בתהליך איפוס הסיסמה' });
  }
});

// ================= התחברות באמצעות גוגל =================

// האם ההתחברות עם גוגל מוגדרת — ה-frontend משתמש בזה כדי להציג את הכפתור
router.get('/google/status', (req, res) => {
  res.json({ enabled: googleAuth.isConfigured() });
});

// צעד 1: הפניה למסך ההסכמה של גוגל
router.get('/google', async (req, res) => {
  if (!googleAuth.isConfigured()) {
    return res.status(503).send('התחברות עם גוגל אינה מוגדרת בשרת');
  }
  try {
    // הכיתה נכנסת לתוך ה-state, כי זו הדרך היחידה להעביר אותה
    // דרך גוגל ובחזרה. בחירה חסרה — לא מניחשים: שולחים לבחור.
    const tenant = requestedTenant(req);
    if (!tenant) return classSlugMissing(res);
    const authRequest = await googleAuth.createAuthRequest({ classSlug: tenant.slug });
    res.redirect(googleAuth.buildAuthUrl(req, authRequest));
  } catch (err) {
    console.error('שגיאה בפתיחת התחברות גוגל:', err);
    res.status(500).send('שגיאה בפתיחת התחברות עם גוגל');
  }
});

// צעד 2: חזרה מגוגל. מזהה את המשתמשת לפי המייל,
// ואם אין כזו — יוצרת חשבון חדש בלי סיסמה (password_hash ריק).
router.get('/google/callback', async (req, res) => {
  const frontendError = (message) =>
    res.redirect(`/?auth_error=${encodeURIComponent(message)}`);

  try {
    if (req.query.error) {
      return frontendError('ההתחברות עם גוגל בוטלה');
    }
    const { code, state } = req.query;
    if (typeof code !== 'string' || typeof state !== 'string') {
      return frontendError('תשובה לא תקינה מגוגל');
    }

    const stateInfo = await googleAuth.consumeState(state);
    if (!stateInfo || !stateInfo.codeVerifier) {
      return frontendError('פג תוקף ניסיון ההתחברות — נסי שוב');
    }
    // הכיתה שנבחרה לפני היציאה לגוגל. ה-state חתום על ידי גוגל, חד-פעמי
    // ופג אחרי 10 דקות — אבל גם אם היה מזויף, הוא רק מפתח לרישום הכיתות.
    const chosenTenant = stateInfo.classSlug ? tenantRegistry.bySlug(stateInfo.classSlug) : null;
    if (!chosenTenant) {
      return frontendError('הכיתה שנבחרה אינה זמינה — יש לבחור כיתה ולנסות שוב');
    }

    const googleUser = await googleAuth.exchangeCodeForUser(req, code, stateInfo.codeVerifier);
    const googleEmail = String(googleUser.email || '').trim().toLowerCase();
    if (!googleEmail) {
      throw new Error('גוגל לא החזירה כתובת מייל');
    }

    // הכיתה שנבחרה היא היחידה שנבדקת, בדיוק כמו בהתחברות עם סיסמה:
    // מייל שקיים בכיתה אחרת הוא חשבון אחר, ואינו "מזמין" לכאן.
    const tenant = chosenTenant;

    // הסכימה נכתבת במלואה ולא נסמכת על search_path של הבקשה.
    // UPDATE ולא INSERT ... ON CONFLICT: הכתיבה היחידה כאן היא חידוש
    // last_seen. השם הקיים לא נדרס, וגם לא מזהה גוגל — חשבון שהבעלת
    // פתחה בסיסמה נשאר שלה גם כשנכנסת בגוגל.
    let result = await pool.query(
      `UPDATE ${tenant.schemaName}.users
          SET last_seen = CURRENT_TIMESTAMP
        WHERE LOWER(email) = $1
        RETURNING id, full_name, email, is_student`,
      [googleEmail]
    );

    // מייל שאינו רשום בכיתה הזו — נכנס רק אם זו הכיתה הריקה של הבעלים
    // (אותה דלת כמו בהתחברות הראשונה עם סיסמה), או אם יש כבר רשומה.
    if (result.rows.length === 0) {
      const usersCount = await pool.query(
        `SELECT COUNT(*)::int AS n FROM ${tenant.schemaName}.users`
      );
      const emptyClass = usersCount.rows[0].n === 0;
      if (!emptyClass) {
        return frontendError('החשבון הזה אינו רשום בכיתה שנבחרה — יש לבחור את הכיתה הנכונה');
      }
      if (!tenant.ownerEmail || tenant.ownerEmail !== googleEmail) {
        return frontendError('החשבון הזה אינו רשום בכיתה הזו');
      }
      if (!tenant.ownerName) {
        return frontendError('חסר שם לחשבון הבעלים של הכיתה — יש להגדירו בשרת');
      }
      // משתמשת חדשה — נוצרת עם סיסמה ריקה: ניתן להתחבר רק דרך גוגל
      // (comparePassword של ערך ריק לעולם לא יתאים לסיסמה אמיתית)
      const inserted = await pool.query(
        `INSERT INTO ${tenant.schemaName}.users (full_name, email, password_hash, google_id, is_student)
         VALUES ($1, $2, '', $3, FALSE)
         ON CONFLICT (email) DO NOTHING
         RETURNING id, full_name, email, is_student`,
        [tenant.ownerName, googleEmail, googleUser.sub]
      );
      // אם מישהי נרשמה בדרך הרגילה בין השורות — משתמשים ברשומה שלה
      result = inserted.rows.length > 0
        ? inserted
        : await pool.query(
            `SELECT id, full_name, email, is_student FROM ${tenant.schemaName}.users WHERE LOWER(email) = $1`,
            [googleEmail]
          );
    }

    if (result.rows.length === 0) {
      throw new Error('לא הצלחנו ליצור את החשבון');
    }

    const savedUser = { ...result.rows[0], cls: tenant.slug };
    const token = signToken(savedUser, tenant);

    // הטוקן מועבר ל-frontend בפרמטר של הכתובת, שם הוא נשמר ב-localStorage
    // ואז מוסר מהכתובת. אין כאן סוד נוסף מלבד הטוקן עצמו.
    const params = new URLSearchParams({
      google_token: token,
      google_user: JSON.stringify(savedUser)
    });
    res.redirect(`/?${params.toString()}`);
  } catch (err) {
    console.error('שגיאה בהתחברות עם גוגל:', err);
    frontendError('התחברות עם גוגל נכשלה — נסי שוב');
  }
});

// בריחת תווים של HTML — לתוכן שנכנס לגוף המייל.
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// שליחת מייל מעוצב לכתובת אחת מאזור המנהלת
router.post('/admin/send-email', requireSuperAdmin, async (req, res) => {
  const { toEmail, subject, content } = req.body;

  const recipients = typeof toEmail === 'string'
    ? toEmail.split(/[\s,;]+/).map(email => email.trim()).filter(Boolean)
    : Array.isArray(toEmail) ? toEmail.filter(Boolean) : [];

  if (recipients.length === 0 || !subject || !content) {
    return res.status(400).json({ error: 'יש למלא כתובת, נושא ותוכן' });
  }

  const invalidEmail = recipients.some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  if (invalidEmail) {
    return res.status(400).json({ error: 'אחת מכתובות המייל אינה תקינה' });
  }

  try {
    // הנושא והתוכן הם טקסט שהמנהלת הקלידה, ולכן מוצגים כמו שהוא ולא כ-HTML.
    // בריחה של < > & מבטיחה שהתוכן יוצג כטקסט, ולא יפרש כתגיות.
    const contentHtml = `
      <div style="font-size: 20px; font-weight: bold; color: #22d3ee; margin-bottom: 15px;">${escapeHtml(subject)}</div>
      <div style="font-size: 15px; color: #d1d5db; line-height: 1.7; white-space: pre-line;">${escapeHtml(content)}</div>
    `;

    await sendBrandedEmail(recipients, subject, 'PERSONAL MESSAGE', contentHtml);
    res.json({ message: `המייל נשלח בהצלחה ל-${recipients.length} נמענות` });
  } catch (err) {
    console.error('שגיאה בשליחת מייל מנהלת:', err);
    res.status(500).json({ error: 'שגיאה בשליחת המייל' });
  }
});

module.exports = router;