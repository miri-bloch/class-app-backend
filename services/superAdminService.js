// מנהלת-על — זיהוי לפי מייל בלבד.
//
// למה כך ולא סיסמה: הסיסמה הקודמת של פאנל הניהול הייתה קבועה בקוד הלקוח
// (frontend/app.js) ונשלחה מהדפדפן בכל בקשה. כל מי שפותחת את קובץ ה-JS
// או את כלי הפיתוח רואה אותה. המייל של מנהלת-העל, לעומת זאת, נטען מהמסד
// של הכיתה של הבקשה לפי מזהה המשתמשת שבטוקן החתום — כלומר מהתחברות אמיתית
// לחשבון, ולא ממה שהלקוח טוען.
//
// הרשימה עצמה יושבת ב-app_meta.super_admins (כללית, לא של כיתה) ומשמשת
// גם את routes/admin.js — ראו את כל הכיתות. השירות הזה מטפל רק בשאלה
// "האם המייל הזה הוא מנהלת-על".

const pool = require('../db');
const { ensureAppMeta, APP_META_SCHEMA } = require('../database/app-meta');
const { assertSafeSchemaName } = require('../database/schema');

// שם הסכימה הוא קבוע בקוד, אבל עובר את אותה בדיקה כמו כל שם אחר —
// כדי שלא ייווצר מסלול שבו שיזור שם לשאילתה נשען על "בטוח כי זה קבוע".
const META = assertSafeSchemaName(APP_META_SCHEMA);

// עותק מקומי עם תוקף קצר, כדי שכל בקשה לא תפתח שאילתה נוספת רק כדי
// לדעת אם המייל ברשימה. שינוי ברשימה נראה תוך TTL_MS לכל היותר.
const TTL_MS = 30 * 1000;
let cache = { emails: new Set(), loadedAt: 0 };
let loading = null;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

// טעינה מהמסד — עם הגנה מפני "רעידת עדר": במקביל לטעינה אחת בלבד.
async function load() {
  if (Date.now() - cache.loadedAt < TTL_MS) return cache.emails;
  if (loading) return loading;
  loading = (async () => {
    try {
      await ensureAppMeta(pool);
      const r = await pool.query(`SELECT email FROM ${META}.super_admins`);
      cache = {
        emails: new Set(r.rows.map((row) => normalizeEmail(row.email))),
        loadedAt: Date.now()
      };
      return cache.emails;
    } catch (err) {
      // כשל קריאה לא מפיל את השרת; פשוט לא מאשרים — ברירת המחדל היא "לא".
      console.error('שגיאה בטעינת מנהלות-על:', err.message);
      cache = { emails: new Set(), loadedAt: Date.now() };
      return cache.emails;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

async function isSuperAdmin(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const emails = cache.loadedAt && Date.now() - cache.loadedAt < TTL_MS
    ? cache.emails
    : await load();
  return emails.has(normalized);
}

async function listSuperAdmins() {
  await ensureAppMeta(pool);
  const r = await pool.query(
    `SELECT id, email, created_at FROM ${META}.super_admins ORDER BY id`
  );
  return r.rows;
}

// מוסיפה (או מחזירה את הקיימת). מחזירה את הרשומה.
async function addSuperAdmin(email) {
  const normalized = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new Error('כתובת המייל אינה תקינה');
  }
  await ensureAppMeta(pool);
  const r = await pool.query(
    `INSERT INTO ${META}.super_admins (email) VALUES ($1)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
     RETURNING id, email, created_at`,
    [normalized]
  );
  cache.loadedAt = 0;
  return r.rows[0];
}

// מוחקת רק אם אחרי המחיקה נשארת לפחות מנהלת-על אחת — כדי שלא ניתן
// "לנעול את עצמך בחוץ" בטעות.
async function removeSuperAdmin(email) {
  const normalized = normalizeEmail(email);
  await ensureAppMeta(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM ${META}.super_admins FOR UPDATE`);
    const count = await client.query(`SELECT COUNT(*)::int AS n FROM ${META}.super_admins`);
    if (count.rows[0].n <= 1) {
      throw new Error('לא ניתן להסיר את מנהלת-העל האחרונה');
    }
    const r = await client.query(
      `DELETE FROM ${META}.super_admins WHERE email = $1 RETURNING id`,
      [normalized]
    );
    await client.query('COMMIT');
    cache.loadedAt = 0;
    return r.rowCount > 0;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  normalizeEmail,
  isSuperAdmin,
  listSuperAdmins,
  addSuperAdmin,
  removeSuperAdmin
};
