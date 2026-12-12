// רישום הכיתה הקיימת כ-class_1.
//
// שימוש:  node database/register-class1.js --name "[שם לתצוגה]"
//         [--drive-folder <id>] [--sender-name "[שם שולח]"]
//
// חשוב להבין מה הסקריפט הזה *לא* עושה:
//   הוא לא מזיז שום נתון. הכיתה הקיימת ממשיכה לשבת ב-public בדיוק כמו היום,
//   וכל עוד middleware/tenant.js לא מופעל — שום בקשה לא משנה התנהגות.
//
// ה-slug שנרשם הוא class_1, אבל ה-schema_name של הרשומה הזו הוא... class_1
// גם כן, לפי הכלל שאין מיפוי נסתר. הנתונים עצמם יגיעו לשם בשלב ההעברה
// (database/migrate-to-class1.js), ואז public נשאר כנקודת חזרה.
//
// עד אז הרשומה משמשת רק כדי שרישום הכיתות יכיר את הכיתה הקיימת,
// כדי שמסך הכניסה יציג אותה, וכדי שטוקנים ותיקים בלי claim של כיתה
// ידעו לאן לנחות.
//
// אידמפוטנטי: הרצה שנייה לא יוצרת כפילות אלא מעדכנת את הפרטים.

require('dotenv').config();
const pool = require('../db');
const { ensureAppMeta } = require('./app-meta');

function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

const SLUG = 'class_1';

async function main() {
  const displayName = readArg('name');
  const driveFolderId = readArg('drive-folder');
  const senderName = readArg('sender-name');

  if (!displayName) {
    console.error('שימוש: node database/register-class1.js --name "[שם לתצוגה]"');
    console.error('       [--drive-folder <id>] [--sender-name "[שם שולח]"]');
    process.exitCode = 1;
    return;
  }

  await ensureAppMeta(pool);

  // ON CONFLICT על slug: הרצה חוזרת מעדכנת את הפרטים במקום להיכשל.
  // drive_folder_id ו-email_sender_name נשארים NULL אם לא נמסרו —
  // כלומר "להשתמש בברירת המחדל הגלובלית", בדיוק כמו היום.
  const result = await pool.query(
    `INSERT INTO app_meta.classes (slug, display_name, schema_name, drive_folder_id, email_sender_name)
     VALUES ($1, $2, $1, $3, $4)
     ON CONFLICT (slug) DO UPDATE
       SET display_name      = EXCLUDED.display_name,
           drive_folder_id   = COALESCE(EXCLUDED.drive_folder_id, app_meta.classes.drive_folder_id),
           email_sender_name = COALESCE(EXCLUDED.email_sender_name, app_meta.classes.email_sender_name)
     RETURNING id, slug, display_name, schema_name, is_active`,
    [SLUG, displayName, driveFolderId, senderName]
  );

  const row = result.rows[0];
  console.log('\n✅ הכיתה הקיימת נרשמה כ-' + row.slug);
  console.log(`   מזהה:      ${row.id}`);
  console.log(`   שם לתצוגה: ${row.display_name}`);
  console.log(`   סכימה:     ${row.schema_name}`);
  console.log(`   פעילה:     ${row.is_active ? 'כן' : 'לא'}`);
  console.log('\nהנתונים עוד יושבים ב-public. ההעברה לסכימה class_1 תיעשה בנפרד.');
}

main()
  .catch((err) => {
    console.error('שגיאה:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
