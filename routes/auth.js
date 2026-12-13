const express = require('express');
const router = express.Router();
const pool = require('../db');
const { sendPasswordResetEmail, sendBrandedEmail } = require('../services/emailService');
const { signToken } = require('../services/tokenService');
const { hashPassword, comparePassword } = require('../services/passwordService');
const { optionalAuth } = require('../middleware/auth');
const googleAuth = require('../services/googleAuthService');
const tenantRegistry = require('../services/tenantRegistry');

// ניהול משתמשות מחוברות בזמן אמת (Heartbeat)
const activeUsers = new Map();

const ADMIN_PASSWORD = 'MIRI';

router.post('/heartbeat', optionalAuth, async (req, res) => {
  const userId = req.user?.id ?? req.body.userId;
  if (userId) {
    activeUsers.set(userId, Date.now());
    // עדכון "החיבור/פעילות האחרונה" במסד (גם למי ששומרת סשן בלי להתחבר מחדש)
    pool.query('UPDATE users SET last_seen = CURRENT_TIMESTAMP WHERE id = $1', [userId]).catch(() => {});
  }
  const now = Date.now();
  for (const [id, time] of activeUsers.entries()) {
    if (now - time > 60000) activeUsers.delete(id);
  }
  res.json({ onlineCount: activeUsers.size });
});

router.get('/notification-settings/:userId', optionalAuth, async (req, res) => {
  try {
    // זהות סמכותית מהטוקן אם קיים, אחרת (לגאסי) מהנתיב
    const targetId = req.user?.id ?? req.params.userId;
    const result = await pool.query(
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
    // זהות סמכותית מהטוקן אם קיים, אחרת (לגאסי) מהנתיב
    const targetId = req.user?.id ?? req.params.userId;
    values.push(targetId);
    const result = await pool.query(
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
    const existing = await pool.query(
      `SELECT id FROM ${tenant.schemaName}.users WHERE LOWER(email) = $1`,
      [email]
    );
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'כתובת המייל כבר קיימת במערכת' });
    }

    // גיבוב הסיסמה לפני שמירה — לעולם לא נאחסן סיסמה בשפה ברורה
    const hashedPassword = await hashPassword(password);

    // הרשמה עצמית היא של תלמידה בכיתה שנבחרה, ולכן היא נרשמת כתלמידה
    // פעילה מיד (is_student = TRUE). עד כה ההרשמה השאירה FALSE — כלומר
    // כל מי שנרשמה נשארה מחוץ לרשימת המשתתפות עד שעדכנו אותה ידנית.
    const newUser = await pool.query(
      `INSERT INTO ${tenant.schemaName}.users (full_name, email, password_hash, is_student)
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

// התחברות למערכת.
// המייל מחפש בכל הכיתות (זו הזהות היחידה שחוצה כיתות), והסיסמה נבדקת
// מול כל מקום שבו המייל נמצא. בחירת הכיתה במסך הכניסה היא לא "חיפוש",
// אלא מיון: אם המייל קיים בכיתה שבחרה — נכנסים לשם; אחרת נכנסים
// למקום היחיד שבו המייל אכן נמצא. כך גם בחירה שגויה לא נועלת אף אחת החוצה,
// והסיסמה אותו דבר. מייל שקיים ביותר מכיתה אחת ללא סיסמה זהה — לא מנחשים.
router.post('/login', async (req, res) => {
  const { password } = req.body;
  const email = String(req.body.email || '').trim().toLowerCase();
  try {
    const candidates = await tenantRegistry.findClassesByEmail(email);
    if (candidates.length === 0) {
      return res.status(400).json({ error: 'שם משתמש או סיסמה שגויים' });
    }

    const preferred = requestedTenant(req);
    const ordered = preferred
      ? [...candidates.filter((c) => c.tenant.slug === preferred.slug),
         ...candidates.filter((c) => c.tenant.slug !== preferred.slug)]
      : candidates;

    const matches = [];
    for (const candidate of ordered) {
      if (await comparePassword(password, candidate.user.password_hash)) {
        matches.push(candidate);
      }
    }

    if (matches.length === 0) {
      return res.status(400).json({ error: 'שם משתמש או סיסמה שגויים' });
    }
    if (matches.length > 1) {
      return res.status(409).json({
        error: 'החשבון הזה קיים ביותר מכיתה אחת — יש לפנות למנהלת המערכת'
      });
    }

    const { tenant, user } = matches[0];
    const safeUser = { id: user.id, full_name: user.full_name, email: user.email, cls: tenant.slug };
    const token = signToken(safeUser, tenant);
    // רישום החיבור האחרון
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

// שליפת כל המשתמשות עבור פאנל הניהול
router.get('/users', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, full_name, email, last_seen, is_student FROM users ORDER BY id ASC');
    res.json(result.rows);
  } catch (err) {
    console.error('שגיאה בשליפת משתמשות:', err);
    res.status(500).json({ error: 'שגיאה בשליפת רשימת המשתמשות' });
  }
});

// מחיקת משתמשת לפי ID מתוך פאנל הניהול
router.delete('/users/:id', async (req, res) => {
  const { id } = req.params;
  try {
    await pool.query('DELETE FROM users WHERE id = $1', [id]);
    res.json({ message: 'המשתמשת הוסרה בהצלחה' });
  } catch (err) {
    console.error('שגיאה במחיקת משתמשת:', err);
    res.status(500).json({ error: 'שגיאה במחיקת המשתמשת' });
  }
});

// שכחתי סיסמה - שליחת המייל המעוצב
router.post('/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  try {
    const candidates = await tenantRegistry.findClassesByEmail(email);
    if (candidates.length === 0) {
      return res.status(404).json({ error: 'כתובת המייל אינה קיימת במערכת' });
    }

    // הכיתה שנבחרה במסך הכניסה משמשת רק למיון; אחרת הראשונה בסדר ה-id.
    // קוד האיפוס נכתב לכל מקום שבו המייל נמצא — אותו מייל, אותה משתמשת.
    const preferred = requestedTenant(req);
    const target = (preferred && candidates.find((c) => c.tenant.slug === preferred.slug)) || candidates[0];
    const user = target.user;

    // יצירת קוד איפוס חדש בן 4 ספרות. הקוד נשלח במייל, ורק הגיבוב שלו נשמר במסד.
    const resetCode = String(Math.floor(1000 + Math.random() * 9000));
    const hashedCode = await hashPassword(resetCode);

    // עדכון הסיסמה בגיבוב החדש — כך גם משתמשות חדשות וגם ישנות יקבלו קוד שימושי
    for (const candidate of candidates) {
      await pool.query(
        `UPDATE ${candidate.tenant.schemaName}.users SET password_hash = $1 WHERE id = $2`,
        [hashedCode, candidate.user.id]
      );
    }

    // שליחת הקוד (4 ספרות) במייל האיפוס החדש
    await sendPasswordResetEmail(user.email, user.full_name, resetCode);

    res.json({ message: 'קוד איפוס חדש נשלח בהצלחה לכתובת המייל שלך!' });
  } catch (err) {
    console.error('שגיאה בשחזור סיסמה:', err);
    res.status(500).json({ error: 'שגיאת שרת בתהליך שחזור הסיסמה' });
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

    // מייל קיים בכיתה אחרת — נכנסים לשם ולא יוצרים כפילות. הכיתה שנבחרה
    // היא הראשונה לבדיקה; הפירוט זהה לזה של ההתחברות עם סיסמה.
    const others = (await tenantRegistry.findClassesByEmail(googleEmail))
      .filter((c) => c.tenant.slug !== chosenTenant.slug);
    let tenant = chosenTenant;
    if (others.length > 1) {
      return frontendError('החשבון הזה קיים ביותר מכיתה אחת — יש לפנות למנהלת המערכת');
    }
    if (others.length === 1) tenant = others[0].tenant;

    // גוגל מחזירה "sub" — מזהה חשבון קבוע, גם אם המייל משתנה
    let result = await pool.query(
      `UPDATE ${tenant.schemaName}.users
          SET last_seen = CURRENT_TIMESTAMP
        WHERE LOWER(email) = $1
        RETURNING id, full_name, email`,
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
      const inserted = await pool.query(
        `INSERT INTO ${tenant.schemaName}.users (full_name, email, password_hash, google_id, is_student)
         VALUES ($1, $2, '', $3, FALSE)
         ON CONFLICT (email) DO NOTHING
         RETURNING id, full_name, email`,
        [tenant.ownerName, googleEmail, googleUser.sub]
      );
      // אם מישהי נרשמה בדרך הרגילה בין השורות — משתמשים ברשומה שלה
      result = inserted.rows.length > 0
        ? inserted
        : await pool.query(
            `SELECT id, full_name, email FROM ${tenant.schemaName}.users WHERE LOWER(email) = $1`,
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

// שליחת מייל מעוצב לכתובת אחת מאזור המנהלת
router.post('/admin/send-email', async (req, res) => {
  const { adminPassword, toEmail, subject, content } = req.body;

  if (adminPassword !== ADMIN_PASSWORD) {
    return res.status(403).json({ error: 'אין הרשאה לשליחת מייל' });
  }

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
    const contentHtml = `
      <div style="font-size: 20px; font-weight: bold; color: #22d3ee; margin-bottom: 15px;">${subject}</div>
      <div style="font-size: 15px; color: #d1d5db; line-height: 1.7; white-space: pre-line;">${content}</div>
    `;

    await sendBrandedEmail(recipients, subject, 'PERSONAL MESSAGE', contentHtml);
    res.json({ message: `המייל נשלח בהצלחה ל-${recipients.length} נמענות` });
  } catch (err) {
    console.error('שגיאה בשליחת מייל מנהלת:', err);
    res.status(500).json({ error: 'שגיאה בשליחת המייל' });
  }
});

module.exports = router;