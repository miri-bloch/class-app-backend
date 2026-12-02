// הרצה חד-פעמית של ניקוי הנתונים — לאותם כללים שהמתזמן מריץ כל יום.
//
// שימוש:
//   node database/run-cleanup.js            # הצגה בלבד (dry-run)
//   node database/run-cleanup.js --apply    # מחיקה בפועל
//   node database/run-cleanup.js --apply --schema=class_1
//
// ברירת המחדל היא public — הסכימה של הכיתה הקיימת. ברגע שהמעבר לריבוי
// כיתות יסתיים, מריצים סקריפט אחד לכל סכימה (או שהמתזמן עושה זאת לבד).

const pool = require('../db');
const { runCleanup, summarize, RETENTION } = require('../services/cleanupService');

function parseArgs(argv) {
  const apply = argv.includes('--apply');
  let schema = 'public';
  for (const arg of argv) {
    const m = /^--schema=(.+)$/.exec(arg);
    if (m) schema = m[1];
  }
  return { apply, schema };
}

async function main() {
  const { apply, schema } = parseArgs(process.argv.slice(2));

  console.log(`סכימה: ${schema}`);
  console.log(`תקופות שמירה: הסתרות ${RETENTION.hiddenHistoryDays} ימים, תוכן אמיתי ${RETENTION.factDays} ימים`);
  console.log(`מצב: ${apply ? 'מחיקה בפועל' : 'הצגה בלבד (dry-run)'}`);

  if (apply) {
    const result = await runCleanup(pool, schema);
    console.log('נמחקו:', summarize(result));
    console.log(result);
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await runCleanup(client, schema);
      console.log('יימחקו:', summarize(result));
      console.log(result);
      await client.query('ROLLBACK');
      console.log('בוטל (dry-run) — לא נמחק דבר.');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

main()
  .catch((err) => {
    console.error('הניקוי נכשל:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
