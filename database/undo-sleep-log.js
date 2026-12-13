// סקריפט חד-פעמי: ביטול דיווח שינה של משתמשת אחת ללילה הנוכחי.
//
// שימוש:  node database/undo-sleep-log.js <שם-מלא> [--schema class_1] [--date YYYY-MM-DD] [--apply]
//
// "הלילה" נקבע לפי אותה לוגיקה של השירות (logicalSleepDate): לפני 04:00
// שעון ישראל — הלילה של אתמול; אחרי כן — של היום. אפשר לעקוף במפורש
// עם --date.
//
// מה הסקריפט עושה (בתוך טרנזקציה אחת):
//   1. מוצא את השורה/שורות ה-sleep_logs של המשתמשת בתאריך הזה,
//      ומשווה את שם המשתמש בטבלה לשם שהוזן (הגנה מפני החלפת אנשים).
//   2. מייצא גיבוי JSON של השורה/שורות הנמחקות ל-database/backups/.
//   3. מוחק אותן — הדיווח חוזר למצב "טרם דווחה".
//
// בלי --apply — הרצת בדיקה בלבד: הכל מתבצע ואז מבוטל (ROLLBACK).

const fs = require('fs');
const path = require('path');
const pool = require('../db');
const { logicalSleepDate } = require('../services/sleepService');
const { init: initRegistry, ready: registryReady, bySlug } = require('../services/tenantRegistry');

const NAME_ARG = process.argv.slice(2).find((a) => !a.startsWith('--'));
const APPLY = process.argv.includes('--apply');
const SCHEMA_ARG = readArg('schema');
const DATE_ARG = readArg('date');

function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

function normalizeName(s) {
  return String(s || '').trim().replace(/\s+/g, ' ');
}

const TARGET_NAME = normalizeName(NAME_ARG);

async function main() {
  if (!TARGET_NAME) {
    console.error('שימוש: node database/undo-sleep-log.js <שם-מלא> [--schema class_1] [--date YYYY-MM-DD] [--apply]');
    process.exitCode = 1;
    return;
  }

  // לאימוץ הרישום המאומת: סכימה מועברת מפורשות או נלקחת מהרישום, אף פעם לא
  // נשזרת מהקלט בלי אימות.
  initRegistry();
  await registryReady();

  const SCHEMA = SCHEMA_ARG || 'class_1';
  const tenant = bySlug(SCHEMA);
  if (!tenant) {
    console.error(`סכימה לא רשומה ברישום הכיתות: "${SCHEMA}"`);
    process.exitCode = 1;
    return;
  }
  const schema = tenant.schemaName;

  const sleepDate = DATE_ARG || logicalSleepDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sleepDate)) {
    console.error(`תאריך לא תקין: "${sleepDate}" (פורמט YYYY-MM-DD)`);
    process.exitCode = 1;
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const found = await client.query(
      `SELECT u.id AS user_id, u.full_name, u.email,
              l.id AS log_id, to_char(l.sleep_date, 'YYYY-MM-DD') AS sleep_date,
              to_char(l.bedtime, 'HH24:MI') AS bedtime,
              l.status, l.source, l.note, l.reported_at, l.updated_at
         FROM ${schema}.users u
         JOIN ${schema}.sleep_logs l ON l.user_id = u.id
        WHERE l.sleep_date = $1::date
          AND regexp_replace(trim(u.full_name), '\\s+', ' ', 'g') = $2
        FOR UPDATE OF l`,
      [sleepDate, TARGET_NAME]
    );

    if (found.rows.length === 0) {
      console.log(`לא נמצאה רשומת שינה ל"${TARGET_NAME}" בתאריך ${sleepDate} (סכימה ${schema}).`);
      await client.query('ROLLBACK');
      return;
    }
    if (found.rows.length > 1) {
      console.error(`נמצאו ${found.rows.length} רשומות — השם אינו ייחודי. יש לדייק בשם או לבטל ידנית.`);
      for (const r of found.rows) {
        console.error(`  - user_id=${r.user_id} (${r.email}): ${r.sleep_date} ${r.bedtime} ${r.status}/${r.source}`);
      }
      await client.query('ROLLBACK');
      process.exitCode = 1;
      return;
    }

    const row = found.rows[0];
    console.log(`נמצאה רשומה למחיקה:`);
    console.log(`  user_id ${row.user_id} — ${row.full_name} (${row.email})`);
    console.log(`  ${row.sleep_date}  שעה ${row.bedtime}  סטטוס ${row.status}  מקור ${row.source}  הערה: ${row.note || '—'}`);
    console.log(`  דווח: ${row.reported_at.toISOString?.() ?? row.reported_at}, עודכן: ${row.updated_at.toISOString?.() ?? row.updated_at}`);

    // גיבוי לפני כל שינוי.
    const backupDir = path.join(__dirname, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(backupDir, `undo-sleep-${schema}-${row.user_id}-${sleepDate}-${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify({ schema, sleep_date: sleepDate, row }, null, 2), 'utf8');
    console.log(`גיבוי נשמר: ${file}`);

    const deleted = await client.query(
      `DELETE FROM ${schema}.sleep_logs WHERE id = $1 AND user_id = $2`,
      [row.log_id, row.user_id]
    );
    if (deleted.rowCount !== 1) {
      throw new Error(`מחיקה לא בוצעה כמצופה (rowCount=${deleted.rowCount})`);
    }
    console.log(`🗑️  נמחקה רשומת sleep_logs (id=${row.log_id}).`);

    if (APPLY) {
      await client.query('COMMIT');
      console.log('\n✅ הביטול בוצע ונשמר.');
    } else {
      await client.query('ROLLBACK');
      console.log('\nהרצת בדיקה בלבד — לא נשמר שום שינוי. להוספת --apply לביצוע.');
    }
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('שגיאה בביטול:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
