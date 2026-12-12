// סימון התלמידות של הכיתה הקיימת — נתוני-התחלה חד-פעמיים.
//
// שימוש:  node database/seed-class1-roles.js --schema class_1
//         node database/seed-class1-roles.js --schema public    (לפני ההעברה)
//
// למה זה קובץ נפרד ולא חלק מ-bootstrapSchema:
//   השורה הזו — UPDATE users SET is_student = TRUE WHERE id IN (...) — ישבה
//   בעבר גם ב-server.js וגם ב-database/setup-db.js, כלומר רצה בכל עליית שרת.
//   היא אינה DDL אלא *נתוני התחלה של כיתה אחת*. ברגע שיש סכימות מרובות,
//   הרצה שלה על סכימה חדשה וריקה הייתה מסמנת בטעות מזהים שאינם שלה.
//   לכן היא ירדה מ-bootstrapSchema ולבשה צורה של סקריפט מפורש.
//
// אזהרה: המזהים ברשימה שלמטה הם המזהים האמיתיים של הכיתה הקיימת. אין לשנות
// אותם ואין להריץ אותם על כיתה אחרת. שינוי הרשימה משנה התנהגות בפועל —
// תפקידי הבנות, מבצע השינה, ומחיקת המטלות האוטומטית תלויים בעמודה הזו.
//
// הסקריפט מדווח מראש כמה שורות עומדות להשתנות, ומאמת שהמזהים באמת קיימים,
// כדי שטעות בהרצה על סכימה לא-נכונה תתגלה מיד ולא בשקט.

require('dotenv').config();
const pool = require('../db');
const { assertSafeSchemaName } = require('./schema');

// המזהים המקוריים — הועתקו כמות שהם מהקוד הקיים. אין לגעת.
const STUDENT_IDS = [8, 12, 14, 13, 15, 16, 11, 20, 9, 17, 10];

function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

async function main() {
  const schemaName = readArg('schema');
  if (!schemaName) {
    console.error('שימוש: node database/seed-class1-roles.js --schema class_1');
    process.exitCode = 1;
    return;
  }
  assertSafeSchemaName(schemaName);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // search_path נקרא מכאן ולא מהקונטקסט של בקשה: הסקריפט עצמאי.
    await client.query(`SET LOCAL search_path TO ${schemaName}, public`);

    // ── אימות מקדים ────────────────────────────────────────────────────
    // אם הסכימה ריקה, סימון התלמידות חסר משמעות — כנראה שהסקריפט רץ על
    // סכימה לא-נכונה. עוצרים לפני שכותבים משהו.
    const total = await client.query('SELECT COUNT(*)::int AS n FROM users');
    if (total.rows[0].n === 0) {
      await client.query('ROLLBACK');
      console.error(`בסכימה "${schemaName}" אין אף משתמשת. סימון תלמידות על סכימה ריקה`);
      console.error('אינו נכון — כנראה שהסקריפט רץ על סכימה לא-נכונה. לא בוצע שינוי.');
      process.exitCode = 1;
      return;
    }

    const found = await client.query(
      'SELECT id FROM users WHERE id = ANY($1::int[]) ORDER BY id',
      [STUDENT_IDS]
    );
    const present = found.rows.map((r) => r.id);
    const missing = STUDENT_IDS.filter((id) => !present.includes(id));

    const before = await client.query(
      'SELECT COUNT(*)::int AS n FROM users WHERE is_student = TRUE'
    );

    if (missing.length > 0) {
      console.warn(`אזהרה: מזהים שאינם קיימים ב-"${schemaName}": ${missing.join(', ')}`);
      console.warn('הם פשוט לא יעודכנו. אם זו אינה הכיתה המצופה — עצרו כאן.');
    }

    const updated = await client.query(
      'UPDATE users SET is_student = TRUE WHERE id = ANY($1::int[])',
      [STUDENT_IDS]
    );

    const after = await client.query(
      'SELECT COUNT(*)::int AS n FROM users WHERE is_student = TRUE'
    );

    await client.query('COMMIT');

    console.log(`\n✅ סימון התלמידות הושלם בסכימה "${schemaName}"`);
    console.log(`   מזהים שנכתבו בבקשה:      ${STUDENT_IDS.length}`);
    console.log(`   מזהים שנמצאו בפועל:      ${present.length}`);
    console.log(`   שורות שעודכנו:           ${updated.rowCount}`);
    console.log(`   תלמידות לפני / אחרי:     ${before.rows[0].n} → ${after.rows[0].n}`);
    console.log(`   סך המשתמשות בסכימה:      ${total.rows[0].n}`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('שגיאה בסימון התלמידות:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
  }
}

main()
  .catch((err) => {
    console.error('שגיאה לא צפויה:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
