// סקריפט חד-פעמי: מעדכן את יעד השכיבה של כל התלמידות הקיימות.
// שימוש:  node database/update-sleep-target.js [HH:MM]
// ברירת מחדל: 00:30. גם עמודת ה-DEFAULT בטבלה מתעדכנת, כך שגם תלמידות
// שיירשמו בעתיד יקבלו את אותו יעד.
//
// הסקריפט אידמפוטנטי — הרצה חוזרת פשוט מעדכנת שוב לאותו ערך.

const pool = require('../db');

function isValidTime(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  return Number(match[1]) <= 23 && Number(match[2]) <= 59;
}

const TARGET = process.argv[2] || '00:30';

async function main() {
  if (!isValidTime(TARGET)) {
    console.error(`שעה לא תקינה: ${TARGET} (הפורמט הנדרש HH:MM)`);
    process.exitCode = 1;
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const before = await client.query(
      `SELECT to_char(sleep_target_time, 'HH24:MI') AS target, COUNT(*)::int AS count
         FROM users
        GROUP BY 1
        ORDER BY 1`
    );
    console.log('יעדים לפני השינוי:');
    for (const row of before.rows) {
      console.log(`  ${row.target || '(ריק)'} → ${row.count} תלמידות`);
    }

    const updated = await client.query(
      `UPDATE users
          SET sleep_target_time = $1::time
        WHERE sleep_target_time IS DISTINCT FROM $1::time`,
      [TARGET]
    );

    await client.query(`ALTER TABLE users ALTER COLUMN sleep_target_time SET DEFAULT '${TARGET}'`);

    await client.query('COMMIT');

    console.log(`עודכנו ${updated.rowCount} רשומות ל-${TARGET}.`);
    console.log(`ברירת המחדל של העמודה עודכנה ל-${TARGET}.`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('שגיאה בעדכון יעד השכיבה:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
