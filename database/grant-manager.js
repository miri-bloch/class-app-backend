// סימון משתמשת כמנהלת (ואופציונלית כמנהלת-על) לפי משתני סביבה.
//
// למה דרך .env ולא דרך רשימה בקוד: פרטי אנשים אמיתיים לא נכתבים לקוד
// ולגיט. הרשימה יושבת ב-.env (מוחרג) וב-Render, והסקריפט רק קורא ומחיל.
//
// שימוש:
//   node database/grant-manager.js --slug class_2 [--apply]
//   node database/grant-manager.js --slug class_2 --super [--apply]
//
// מה הסקריפט עושה:
//   1. ensureAppMeta — טבלת app_meta.super_admins קיימת (אידמפוטנטי).
//   2. לכל כתובת ב-MANAGER_EMAILS (מופרדות בפסיקים):
//      - מוודא שהיא קיימת בטבלת users של הכיתה שסופקה (אחרת עצירה).
//      - UPDATE users SET is_student = FALSE — מנהלת הכיתה.
//      - עם --super: INSERT INTO app_meta.super_admins ... ON CONFLICT DO NOTHING.
//   3. ללא --apply: הכול בתוך טרנזקציה ומבוטל בסוף (ROLLBACK). שום שינוי.
//
// אידמפוטנטי: הרצה חוזרת לא משנה דבר ולא נכשלת.
//
// אין כאן שום הפרדה לפי "שכבת גיל" — המודל הוא is_student / מנהלת-על בלבד.

require('dotenv').config();
const pool = require('../db');
const { assertSafeSchemaName } = require('./schema');
const { ensureAppMeta, APP_META_SCHEMA } = require('./app-meta');
const { CLASS_SLUG_RE } = require('../services/tenantRegistry');

const META = assertSafeSchemaName(APP_META_SCHEMA);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

const slug = readArg('slug');
const apply = process.argv.includes('--apply');
const makeSuper = process.argv.includes('--super');

// הרשימה מגיעה מהסביבה בלבד. לא מגוף הבקשה, לא מארגומנט, לא מקובץ בגיט.
const emails = String(process.env.MANAGER_EMAILS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

async function main() {
  if (!slug) {
    console.error('שימוש: node database/grant-manager.js --slug class_2 [--super] [--apply]');
    process.exitCode = 1;
    return;
  }
  if (!CLASS_SLUG_RE.test(slug)) {
    console.error(`slug לא חוקי: "${slug}". התבנית הנדרשת: class_ ואחריה ספרות (למשל class_2).`);
    process.exitCode = 1;
    return;
  }
  const schema = assertSafeSchemaName(slug);

  if (emails.length === 0) {
    console.error('לא הוגדר MANAGER_EMAILS ב-.env. פורמט: כתובת1@example.com,כתובת2@example.com');
    process.exitCode = 1;
    return;
  }
  const bad = emails.filter((e) => !EMAIL_RE.test(e));
  if (bad.length > 0) {
    console.error(`כתובות לא תקינות ב-MANAGER_EMAILS: ${bad.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  await ensureAppMeta(pool);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // search_path מפורש — הסקריפט עצמאי, לא חלק מבקשת HTTP.
    await client.query(`SET LOCAL search_path TO ${schema}, public`);

    const reg = await client.query(
      'SELECT slug, display_name FROM app_meta.classes WHERE slug = $1 AND is_active = TRUE',
      [slug]
    );
    if (reg.rowCount === 0) {
      throw new Error(`הכיתה "${slug}" אינה רשומה ב-app_meta.classes או שאינה פעילה.`);
    }
    console.log(`כיתה: ${reg.rows[0].display_name} (${slug})`);

    for (const email of emails) {
      const found = await client.query(
        'SELECT id FROM users WHERE LOWER(email) = $1',
        [email]
      );
      if (found.rowCount === 0) {
        // עצירה ולא המשך: כתובת שלא קיימת בכיתה הזו כמעט תמיד מעידה על
        // שגיאת הקלדה — עדיף לגלות עכשיו מאשר לגלות שאין הרשאה בפועל.
        throw new Error(`הכתובת ${email} אינה קיימת בטבלת users של ${slug}. לא בוצע שינוי.`);
      }
      const userId = found.rows[0].id;

      const updated = await client.query(
        'UPDATE users SET is_student = FALSE WHERE id = $1 AND is_student = TRUE RETURNING id',
        [userId]
      );
      console.log(
        updated.rowCount > 0
          ? `  ${email} — סומנה כמנהלת הכיתה (מזהה ${userId})`
          : `  ${email} — כבר אינה מסומנת כתלמידה (מזהה ${userId})`
      );

      if (makeSuper) {
        const sa = await client.query(
          `INSERT INTO ${META}.super_admins (email) VALUES ($1)
           ON CONFLICT (email) DO NOTHING RETURNING id`,
          [email]
        );
        console.log(
          sa.rowCount > 0
            ? `  ${email} — נוספה כמנהלת-על (מזהה ${sa.rows[0].id})`
            : `  ${email} — כבר רשומה כמנהלת-על`
        );
      }
    }

    if (apply) {
      await client.query('COMMIT');
      console.log('\nהשינויים נשמרו.');
    } else {
      await client.query('ROLLBACK');
      console.log('\nהרצת בדיקה בלבד — לא נשמר שום שינוי. להוספת --apply לביצוע.');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`\n❌ ${err.message}`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
