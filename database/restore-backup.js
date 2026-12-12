// סקריפט שחזור גיבוי — יוצר את כל הטבלאות ומחדיר את כל הנתונים למסד חדש (למשל Neon).
// שימוש:  node database/restore-backup.js "postgresql://..."
// אם לא מעבירים URL, נלקח מ-DATABASE_URL שבקובץ .env.

const fs = require('fs');
const path = require('path');
require('dotenv').config();
const { Pool } = require('pg');

const BACKUP_FILE = path.join(__dirname, '..', 'database-backup-full.json');

// סכמת הטבלאות.
//
// כאן היה בעבר נוסח DDL שלישי משל עצמו — 12 טבלאות בלבד. היו חסרים בו
// oauth_states, personal_files, feedback_reports, assignment_files,
// notice_files, sleep_logs ו-sleep_phone_calls, כלומר הוא *לא היה מסוגל*
// לשחזר את האפליקציה במלואה. מעכשיו הסכימה מגיעה מהמקור היחיד:
// database/schema.js.
const { bootstrapSchema } = require('./schema');

// הסכימה שאליה יוצרו הטבלאות. ברירת מחדל public — אותו מסד קיים.
const TARGET_SCHEMA = process.env.RESTORE_SCHEMA || 'public';

async function main() {
  const targetUrl = process.argv[2] || process.env.DATABASE_URL;
  if (!targetUrl) {
    console.error('לא נמצאה כתובת מסד. העבר URL כארגומנט או הגדר DATABASE_URL.');
    process.exit(1);
  }

  if (!fs.existsSync(BACKUP_FILE)) {
    console.error('לא נמצא קובץ גיבוי:', BACKUP_FILE);
    process.exit(1);
  }

  const backup = JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf8'));
  const pool = new Pool({ connectionString: targetUrl, ssl: { rejectUnauthorized: false } });

  try {
    console.log('מחבר למסד היעד...');
    await pool.query('SELECT 1');

    console.log('יוצר טבלאות...');
    // DDL על חיבור אחד בתוך טרנזקציה — כדי ש-CREATE SCHEMA וכל הטבלאות
    // שאחריו ייפלו יחד או לא ייפלו בכלל.
    const ddlClient = await pool.connect();
    try {
      await ddlClient.query('BEGIN');
      await bootstrapSchema(ddlClient, TARGET_SCHEMA);
      await ddlClient.query('COMMIT');
      console.log(`הסכימה "${TARGET_SCHEMA}" מוכנה`);
    } catch (err) {
      await ddlClient.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      ddlClient.release();
    }

    // מחדיר את כל הנתונים לפי סדר שהמפתחות הזרים מאפשרים.
    // הרשימה חייבת לכסות *כל* טבלה שבגיבוי — טבלה שנשמטת כאן פשוט
    // לא משוחזרת, בלי אף שגיאה, וזו הדרך השקטה לאבד נתונים.
    const order = [
      'users',
      'assignments',
      'private_notes',
      'milk_duty',
      'milk_rotation',
      'notice_board',
      'summaries',
      'shared_events',
      'event_confirmations',
      'personal_events',
      'personal_files',
      'assignment_files',
      'notice_files',
      'feedback_reports',
      'oauth_states',
      'sleep_logs',
      'sleep_phone_calls',
      'class_settings',
    ];

    // הייבוא עצמו רץ על חיבור *אחד* שמוגדר עליו search_path של סכימת היעד.
    //
    // למה זה קריטי: כאן היה קודם pool.query(). ה-SET LOCAL של ה-DDL בוטל
    // ב-COMMIT, ולכן ההוספות היו נוחתות לפי ברירת המחדל — public. הבדל שאינו
    // מורגש בשחזור ל-public, אבל RESTORE_SCHEMA=class_2 היה מחדיר את *כל*
    // הגיבוי לתוך public בלי שום שגיאה ובלי שום סימן. בדיוק הנפילה השקטה
    // שכל שאר הפרויקט בנוי להימנע ממנה.
    const insertClient = await pool.connect();
    try {
      await insertClient.query('BEGIN');
      await insertClient.query(`SET LOCAL search_path TO ${TARGET_SCHEMA}, public`);

      for (const table of order) {
        const rows = backup.tables[table] || [];
        if (rows.length === 0) {
          console.log(`- ${table}: אין שורות לדלג`);
          continue;
        }
        const cols = Object.keys(rows[0]);
        const colList = cols.join(', ');
        for (const row of rows) {
          const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
          const values = cols.map(c => row[c]);
          // null ב-JSON הפך ל-null תקין; התאריכים בתבנית כולם תקינים.
          await insertClient.query(
            `INSERT INTO ${table} (${colList}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
            values
          );
        }
        console.log(`- ${table}: ${rows.length} שורות יובאו`);
      }

      // הרצפים אחרי הייבוא. ההוספות נכתבו עם id מפורש, ו-SERIAL *אינו*
      // מתקדם כשמספקים id בעצמך — כלומר הרצף נשאר על 1 וההוספה הראשונה
      // של האפליקציה תתנגש במפתח קיים. setval סוגר את זה.
      //
      // איך מזהים אילו טבלאות בכלל רלוונטיות: לפי התלות בקטלוג, ולא לפי שם.
      // כל טבלה סריאלית מחזיקה רצף בבעלותה (pg_depend deptype 'a'). טבלאות
      // בלי id — event_confirmations (מפתח ראשי מורכב), class_settings
      // (מפתח ראשי key), oauth_states — פשוט אינן ברשימה, ואין צורך לחרוג
      // מהן. ניסיון לקרוא להן MAX(id) היה מפיל את השחזור בסופו, אחרי שכל
      // הנתונים כבר יובאו.
      //
      // למה בלולאת node ולא ב-DO block: pg_get_serial_sequence, setval
      // ו-format דורשים שמות כ*מחרוזת מפורשת*. עם פרמטר קשירה ($1) הם
      // זורקים "column id does not exist" לפני שהפונקציה בכלל רצה.
      // כאן שם הטבלה והרצף מגיעים מהקטלוג — כלומר מהמסד עצמו, לא מקלט.
      const serialTables = await insertClient.query(
        `SELECT c.relname AS tbl, s.relname AS seq
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_depend d ON d.refobjid = c.oid AND d.deptype = 'a'
           JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
          WHERE n.nspname = $1 AND c.relkind = 'r'
          ORDER BY c.relname`,
        [TARGET_SCHEMA]
      );

      for (const { tbl, seq } of serialTables.rows) {
        // tbl ו-seq הוחזרו מקטלוג pg עבור הסכימה הזו — מזהים של המסד עצמו.
        await insertClient.query(
          `SELECT setval(
             '${TARGET_SCHEMA}.${seq}',
             COALESCE((SELECT MAX(id) FROM ${tbl}), 0) + 1,
             false)`
        );
      }
      console.log(`- הרצפים עודכנו לפי MAX(id) (${serialTables.rowCount} טבלאות)`);

      await insertClient.query('COMMIT');
    } catch (err) {
      await insertClient.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      insertClient.release();
    }

    console.log('\n✅ השחזור הושלם בהצלחה!');
  } catch (err) {
    console.error('שגיאה בשחזור:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
