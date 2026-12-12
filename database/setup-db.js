// אתחול/עדכון הסכימה של סכימה בודדת.
//
// שימוש:
//   node database/setup-db.js              → על public (ברירת המחדל, הכיתה הקיימת)
//   node database/setup-db.js class_2      → על סכימה מסוימת
//
// הקובץ הזה היה בעבר מקור DDL שני ועצמאי, שלא הסכים עם server.js:
// היו בו טבלאות שחסרו ב-server.js (sleep_logs, sleep_phone_calls) ולהפך
// (oauth_states, personal_files, feedback_reports, assignment_files, notice_files),
// וגם סימון התלמידות של הכיתה הקיימת היה כתוב כאן בשנית.
//
// מעכשיו אין כאן שום DDL. המקור היחיד הוא database/schema.js, ומה שנשאר
// בקובץ הזה הוא רק קריאה ל-bootstrapSchema. אין שני נוסחים שיכולים להיפרד.
//
// הסקריפט חסר את ה-UPDATE is_student שהיה כתוב כאן. הוא עבר לסקריפט נפרד
// (database/seed-class1-roles.js) כי הוא נתוני-התחלה של כיתה אחת בלבד,
// ואסור שירוץ על סכימה שאינה שלה.

require('dotenv').config();
const pool = require('../db');
const { bootstrapSchema } = require('./schema');

const targetSchema = process.argv[2] || 'public';

async function setup() {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await bootstrapSchema(client, targetSchema);
    await client.query('COMMIT');
    console.log(`כל הטבלאות, העמודות והאינדקסים קיימים בסכימה "${targetSchema}"`);
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error(`שגיאה בהכנת הסכימה "${targetSchema}":`, err.message);
    process.exitCode = 1;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

setup();
