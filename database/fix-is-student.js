// סקריפט חד-פעמי: הפיכת משתמשות שנרשמו בכיתה לתלמידות פעילות (is_student = TRUE).
//
// שימוש:  node database/fix-is-student.js --schema class_2 [--ids 2,3] [--apply]
//
// למה זה נדרש:
//   מסלול ההרשמה (POST /register) הכניס משתמשות בלי is_student, ולכן
//   ברירת המחדל FALSE השאירה אותן מחוץ לרשימת המשתתפות בכיתה. התיקון
//   בקוד כבר קיים — הסקריפט משלים את הנתונים הקיימים.
//
// מה הסקריפט עושה (בתוך טרנזקציה אחת):
//   1. בוחר את המשתמשות הרלוונטיות (כולן, או רק ה-IDs שצוינו) בנעילת FOR UPDATE.
//   2. מייצא גיבוי JSON למצבן הנוכחי ל-database/backups/.
//   3. מעדכן is_student = TRUE.
//
// בלי --apply — הרצת בדיקה בלבד: הכל מתבצע ואז מבוטל (ROLLBACK).

const fs = require('fs');
const path = require('path');
const pool = require('../db');
const { init: initRegistry, ready: registryReady, bySlug } = require('../services/tenantRegistry');

const APPLY = process.argv.includes('--apply');
const SCHEMA_ARG = readArg('schema');
const IDS_ARG = readArg('ids');

function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

async function main() {
  if (!SCHEMA_ARG) {
    console.error('שימוש: node database/fix-is-student.js --schema class_2 [--ids 2,3] [--apply]');
    process.exitCode = 1;
    return;
  }

  // הסכימה חייבת לעבור דרך רישום הכיתות — אין שזירת קלט גולמי ל-SQL.
  initRegistry();
  await registryReady();

  const tenant = bySlug(SCHEMA_ARG);
  if (!tenant) {
    console.error(`סכימה לא רשומה ברישום הכיתות: "${SCHEMA_ARG}"`);
    process.exitCode = 1;
    return;
  }
  const schema = tenant.schemaName;

  let ids = null;
  if (IDS_ARG) {
    ids = IDS_ARG.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
    if (ids.length === 0 || ids.some((n) => !Number.isInteger(n) || n <= 0)) {
      console.error(`רשימת IDs לא תקינה: "${IDS_ARG}"`);
      process.exitCode = 1;
      return;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const where = ids ? 'WHERE id = ANY($1::int[])' : '';
    const params = ids ? [ids] : [];
    const found = await client.query(
      `SELECT id, full_name, email, is_student, created_at
         FROM ${schema}.users
         ${where}
        ORDER BY id ASC
        FOR UPDATE`,
      params
    );

    if (found.rows.length === 0) {
      console.log(`לא נמצאו משתמשות בסכימה ${schema}${ids ? ` עם ה-IDs ${ids.join(', ')}` : ''}.`);
      await client.query('ROLLBACK');
      return;
    }

    const pending = found.rows.filter((r) => r.is_student !== true);
    console.log(`נמצאו ${found.rows.length} משתמשות, מתוכן ${pending.length} שאינן מסומנות כתלמידה:`);
    for (const r of found.rows) {
      console.log(`  id=${r.id}  ${r.full_name} (${r.email})  is_student=${r.is_student}${r.is_student === true ? '' : '  ← יעודכן'}`);
    }

    if (pending.length === 0) {
      console.log('אין מה לעדכן.');
      await client.query('ROLLBACK');
      return;
    }

    // גיבוי מצב קודם לפני כל שינוי.
    const backupDir = path.join(__dirname, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(backupDir, `fix-is-student-${schema}-${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify({ schema, rows: found.rows }, null, 2), 'utf8');
    console.log(`גיבוי נשמר: ${file}`);

    const pendingIds = pending.map((r) => r.id);
    const updated = await client.query(
      `UPDATE ${schema}.users
          SET is_student = TRUE
        WHERE id = ANY($1::int[]) AND is_student IS NOT TRUE
        RETURNING id, full_name, is_student`,
      [pendingIds]
    );
    console.log(`עודכנו ${updated.rowCount} משתמשות: ${updated.rows.map((r) => `${r.id} (${r.full_name})`).join(', ')}`);

    if (APPLY) {
      await client.query('COMMIT');
      console.log('\n✅ השינוי נשמר.');
    } else {
      await client.query('ROLLBACK');
      console.log('\nהרצת בדיקה בלבד — לא נשמר שום שינוי. להוספת --apply לביצוע.');
    }
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('שגיאה בעדכון:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
