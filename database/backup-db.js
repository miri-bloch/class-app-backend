// גיבוי מלא של המסד לקובץ JSON מקומי.
//
// שימוש:  node database/backup-db.js
//
// למה סקריפט ולא ייצוא מ-Neon: הגיבוי חייב להיות זמין בלי תלות בגישה
// לקונסולה של ספק המסד. הסקריפט קורא את כל הטבלאות דרך אותו DATABASE_URL
// שהאתר עצמו משתמש בו, וכותב קובץ אחד לתיקיית database/backups/ — אותה
// תיקייה שכבר מוחרגת מ-git (ראו .gitignore), כי היא מכילה נתוני בנות אמיתיים.
//
// הפלט תואם לפורמט שצורך database/restore-backup.js:  { tables: { <table>: [...] } }
// (restore-backup.js קורא backup.tables[table]), ולכן אפשר לשחזר ממנו ישירות.

const fs = require('fs');
const path = require('path');
require('dotenv').config();
const { Pool } = require('pg');

// תיקיית הפלט. מוחרגת מ-git — אין סיכון לדחוף נתוני בנות.
const BACKUP_DIR = path.join(__dirname, 'backups');

// סדר הטבלאות: לפי תלויות מפתח-זר, כך שגם אם בעתיד ייכתב שחזור אמיתי
// (שמכניס שורות בפועל ולא רק קורא) הסדר יהיה נכון.
// טבלה שלא קיימת במסד פשוט תדולג בהודעה — אין כאן כשל.
const TABLES = [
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
];

// שם קובץ עם חותמת זמן שאי אפשר להתבלבל בה: שנה-חודש-יום ואז שעה.
// הנקודתיים מוחלפות במקף כי Windows אוסר אותן בשמות קבצים.
function buildFileName(now) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return `full-backup-${stamp}.json`;
}

// מוודא ששם טבלה בטוח לשזור ל-SQL. הרשימה למעלה קבועה בקוד, אבל הבדיקה
// מבטיחה שגם עריכה עתידית של הרשימה לא תהפוך לפרצת הזרקה.
function assertSafeTableName(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`שם טבלה לא חוקי בגיבוי: ${name}`);
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('לא נמצא DATABASE_URL. ודאי שקיים קובץ .env עם החיבור למסד.');
    process.exitCode = 1;
    return;
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  try {
    console.log('מתחבר למסד...');
    await pool.query('SELECT 1');

    const tables = {};
    let totalRows = 0;

    for (const table of TABLES) {
      assertSafeTableName(table);

      // טבלה חסרה היא מצב לגיטימי — למשל אם עוד לא הורצה אף פעם גרסה
      // שיצרה אותה. לא מפילים את הגיבוי בגלל זה.
      const exists = await pool.query('SELECT to_regclass($1) AS name', [table]);
      if (!exists.rows[0].name) {
        console.log(`- ${table}: הטבלה לא קיימת במסד, מדלגת`);
        continue;
      }

      // ORDER BY id נותן פלט יציב, כדי שאפשר יהיה להשוות שני גיבויים בעין.
      // המיון מתאים רק לטבלאות שיש להן עמודת id — event_confirmations
      // בעלת מפתח מורכב בלי id — ולכן בודקים קודם.
      const hasId = await pool.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = $1 AND column_name = 'id'`,
        [table]
      );
      const orderBy = hasId.rows.length > 0 ? ' ORDER BY id' : '';

      const result = await pool.query(`SELECT * FROM ${table}${orderBy}`);
      tables[table] = result.rows;
      totalRows += result.rows.length;
      console.log(`- ${table}: ${result.rows.length} שורות`);
    }

    const payload = {
      // מטא-דאטה עזר: מתי נוצר הגיבוי ומול איזו סכימה.
      createdAt: new Date().toISOString(),
      schema: 'public',
      tables,
    };

    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }

    const filePath = path.join(BACKUP_DIR, buildFileName(new Date()));
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');

    const sizeKb = Math.round(fs.statSync(filePath).size / 1024);
    console.log('\n✅ הגיבוי הושלם בהצלחה!');
    console.log(`   קובץ: ${filePath}`);
    console.log(`   ${totalRows} שורות ב-${Object.keys(tables).length} טבלאות, ${sizeKb}KB`);
  } catch (err) {
    console.error('שגיאה בגיבוי:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
