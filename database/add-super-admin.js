// הוספת / הסרת מנהלת-על.
//
// שימוש:
//   node database/add-super-admin.js list
//   node database/add-super-admin.js add <מייל> [--apply]
//   node database/add-super-admin.js remove <מייל> [--apply]
//
// בלי --apply — רק בדיקה: הפעולה מתבצעת ונמחקת מיד (ROLLBACK), כולל
// הדפסה של תוצאת הבדיקה. כך רואים מה יקרה לפני שמשנים משהו אמיתי.
//
// שים לב: המייל חייב להיות גם כתובת הכניסה של המשתמשת באחת הכיתות —
// ההרשאה נבדקת מול הטוקן שלה אחרי התחברות אמיתית.

const path = require('path');
const pool = require('../db');
const { ensureAppMeta, APP_META_SCHEMA } = require('./app-meta');
const { assertSafeSchemaName } = require('./schema');

const META = assertSafeSchemaName(APP_META_SCHEMA);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const APPLY = process.argv.includes('--apply');
const command = args[0];
const email = String(args[1] || '').trim().toLowerCase();

function usage() {
  console.error('שימוש:');
  console.error('  node database/add-super-admin.js list');
  console.error('  node database/add-super-admin.js add <מייל> [--apply]');
  console.error('  node database/add-super-admin.js remove <מייל> [--apply]');
}

async function main() {
  const client = await pool.connect();
  try {
    await ensureAppMeta(client);

    if (command === 'list') {
      const r = await client.query(
        `SELECT id, email, created_at FROM ${META}.super_admins ORDER BY id`
      );
      if (r.rows.length === 0) {
        console.log('אין מנהלות-על רשומות.');
      } else {
        for (const row of r.rows) {
          console.log(`#${row.id}  ${row.email}  (נוספה: ${new Date(row.created_at).toLocaleString('he-IL')})`);
        }
      }
      return;
    }

    if (command !== 'add' && command !== 'remove') {
      usage();
      process.exitCode = 1;
      return;
    }
    if (!EMAIL_RE.test(email)) {
      console.error('כתובת המייל חסרה או אינה תקינה.');
      usage();
      process.exitCode = 1;
      return;
    }

    await client.query('BEGIN');

    // נעילה על הטבלה — שתי הרצות במקביל לא ייצרו מצב של "אפס מנהלות".
    await client.query(`SELECT id FROM ${META}.super_admins FOR UPDATE`);

    if (command === 'add') {
      const r = await client.query(
        `INSERT INTO ${META}.super_admins (email) VALUES ($1)
         ON CONFLICT (email) DO NOTHING
         RETURNING id`,
        [email]
      );
      console.log(r.rowCount
        ? `נוספה מנהלת-על: ${email} (מזהה ${r.rows[0].id})`
        : `${email} כבר רשומה כמנהלת-על — אין שינוי.`);
    } else {
      const count = await client.query(`SELECT COUNT(*)::int AS n FROM ${META}.super_admins`);
      const exists = await client.query(
        `SELECT id FROM ${META}.super_admins WHERE email = $1`,
        [email]
      );
      if (exists.rowCount === 0) {
        console.log(`${email} אינה רשומה כמנהלת-על — אין שינוי.`);
      } else if (count.rows[0].n <= 1) {
        console.error('זו מנהלת-העל היחידה — הסרתה תותיר את אזור הניהול נעול. הפעולה נדחתה.');
        await client.query('ROLLBACK');
        process.exitCode = 1;
        return;
      } else {
        await client.query(`DELETE FROM ${META}.super_admins WHERE email = $1`, [email]);
        console.log(`הוסרה מהרשימה: ${email}`);
      }
    }

    // אזהרה בלבד — לא חוסמת. מטרתה לתפוס שגיאת הקלדה במייל.
    const known = await client.query(
      `SELECT (SELECT COUNT(*)::int FROM information_schema.schemata
                WHERE schema_name = 'public') AS pub`
    );
    if (known.rows[0].pub > 0) {
      const inPublic = await client.query(
        `SELECT 1 FROM public.users WHERE LOWER(email) = $1 LIMIT 1`,
        [email]
      ).catch(() => ({ rowCount: 0 }));
      if (inPublic.rowCount === 0) {
        console.log('שים לב: המייל לא נמצא בטבלת users של public. ודאי שהוא קיים');
        console.log('באחת מכיתות class_N — אחרת אף אחת לא תתחבר איתו.');
      }
    }

    if (APPLY) {
      await client.query('COMMIT');
      console.log('השינוי נשמר.');
    } else {
      await client.query('ROLLBACK');
      console.log('הרצת בדיקה בלבד — לא נשמר שום שינוי. להוספת --apply לביצוע.');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('שגיאה:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

// path לא בשימוש כרגע — נשאר לצורך גיבוי עתידי אם נוסיף ייצוא.
void path;

main();
