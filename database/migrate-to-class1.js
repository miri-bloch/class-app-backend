// העברת הכיתה הקיימת מ-public לסכימה class_1.
//
// שימוש:  node database/migrate-to-class1.js [--dry-run]
//
// מה הסקריפט עושה:
//   1. מוודא שהכיתה class_1 רשומה (register-class1) ושהיא ריקה —
//      אם כבר יש בה נתונים, הוא עוצר. אין כאן דריסה שקטה.
//   2. יוצר את הסכימה דרך bootstrapSchema — אותו DDL בדיוק כמו כל כיתה.
//   3. מעתיק *העתקה*, לא העברה: public נשאר שלם כמו שהוא, כנקודת חזרה.
//      כל הנתונים מועתקים עם אותם מזהים (id), כדי שכל קישור בין טבלאות
//      (user_id, assignment_id...) יישאר נכון בלי מיפוי.
//   4. מקדם את הרצפים (sequences) של טבלאות ה-SERIAL מעל המזהה הגבוה
//      שהועתק, כדי שהרשומה הבאה לא תתנגש.
//   5. בודק ספירות בכל טבלה ומדפיס טבלת השוואה.
//
// --dry-run: מריץ הכול בטרנזקציה ומבטל אותה בסוף. שום דבר לא נשמר.
//
// אין כאן מחיקה של public! אחרי שהאתר ירוץ על class_1 ויאומת —
// public נשאר כגיבוי עד החלטה מפורשת.

require('dotenv').config();
const pool = require('../db');
const {
  bootstrapSchema,
  TABLE_INSERT_ORDER,
  SERIAL_TABLES,
  assertSafeSchemaName,
} = require('./schema');
const { ensureAppMeta } = require('./app-meta');

const TARGET_SCHEMA = 'class_1';
const SOURCE_SCHEMA = 'public';

const dryRun = process.argv.includes('--dry-run');

// טבלאות שמעתיקים בפועל — TABLE_INSERT_ORDER כולל oauth_states,
// אבל מצבי התחברות גוגל הם זמניים (10 דקות) ואין טעם להעביר אותם.
// הם גם לא קשורים לשום משתמשת, ולכן לא נכללים בבדיקת שלמות.
const TABLES_TO_COPY = TABLE_INSERT_ORDER.filter((t) => t !== 'oauth_states');

function log(msg) {
  console.log(msg);
}

async function tableColumns(client, schema, table) {
  const result = await client.query(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2
      ORDER BY ordinal_position`,
    [schema, table]
  );
  return result.rows.map((r) => r.column_name);
}

async function main() {
  const target = assertSafeSchemaName(TARGET_SCHEMA);
  const source = assertSafeSchemaName(SOURCE_SCHEMA);

  await ensureAppMeta(pool);

  const registered = await pool.query(
    'SELECT id, display_name, schema_name FROM app_meta.classes WHERE slug = $1 AND is_active = TRUE',
    [target]
  );
  if (registered.rows.length === 0) {
    throw new Error(
      'הכיתה class_1 אינה רשומה. יש להריץ קודם: node database/register-class1.js --name "[שם לתצוגה]"'
    );
  }
  log(`כיתה רשומה: ${registered.rows[0].display_name} (${registered.rows[0].schema_name})`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // ---- בדיקות מוקדמות ----
    const schemaExists = await client.query(
      'SELECT 1 FROM information_schema.schemata WHERE schema_name = $1',
      [target]
    );

    if (schemaExists.rows.length > 0) {
      const usersCount = await client.query(
        `SELECT COUNT(*)::int AS n FROM ${target}.users`
      ).catch(() => ({ rows: [{ n: 0 }] }));
      if (usersCount.rows[0].n > 0) {
        throw new Error(
          `הסכימה ${target} כבר מכילה ${usersCount.rows[0].n} משתמשות. ` +
          'ההעברה לא תרוץ על סכימה לא ריקה — יש לבדוק מה כבר הועבר.'
        );
      }
    }

    const sourceUsers = await client.query(`SELECT COUNT(*)::int AS n FROM ${source}.users`);
    log(`בסכימת ${source}: ${sourceUsers.rows[0].n} משתמשות`);

    // ---- יצירת הסכימה (אותו DDL כמו כל כיתה) ----
    await bootstrapSchema(client, target);
    log(`סכימת ${target} נוצרה/אומתה`);

    // ---- העתקת הנתונים ----
    const stats = [];
    for (const table of TABLES_TO_COPY) {
      const sourceCols = await tableColumns(client, source, table);
      const targetCols = await tableColumns(client, target, table);
      // רק עמודות שקיימות בשני הצדדים — טבלה ישנה ב-public עלולה
      // להיות חסרה עמודה שנוספה לסכימה החדשה (עמודה עם ברירת מחדל תסתדר לבד)
      const cols = sourceCols.filter((c) => targetCols.includes(c));
      const colList = cols.map((c) => `"${c}"`).join(', ');

      const sourceCount = await client.query(`SELECT COUNT(*)::int AS n FROM ${source}.${table}`);
      const n = sourceCount.rows[0].n;

      if (n > 0 && colList) {
        await client.query(
          `INSERT INTO ${target}.${table} (${colList})
           SELECT ${colList} FROM ${source}.${table}`
        );
      }

      const targetCount = await client.query(`SELECT COUNT(*)::int AS n FROM ${target}.${table}`);
      stats.push({ table, source: n, target: targetCount.rows[0].n });
    }

    // ---- קידום הרצפים ----
    for (const table of SERIAL_TABLES) {
      const seq = await client.query(
        `SELECT pg_get_serial_sequence($1, 'id') AS seq`,
        [`${target}.${table}`]
      );
      const seqName = seq.rows[0]?.seq;
      if (!seqName) continue;
      const maxId = await client.query(`SELECT COALESCE(MAX(id), 0)::int AS m FROM ${target}.${table}`);
      if (maxId.rows[0].m > 0) {
        // is_called=false — המזהה הבא הוא MAX+1, לא MAX+2
        await client.query(
          `SELECT setval($1, $2, false)`,
          [seqName, maxId.rows[0].m + 1]
        );
      }
    }
    log('הרצפים קודמו');

    // ---- בדיקת שלמות ----
    let ok = true;
    log('\nטבלה                        | מקור | יעד');
    log('----------------------------|------|-----');
    for (const row of stats) {
      const mark = row.source === row.target ? '✅' : '❌';
      if (row.source !== row.target) ok = false;
      log(`${row.table.padEnd(27)} | ${String(row.source).padStart(4)} | ${String(row.target).padStart(4)} ${mark}`);
    }

    if (!ok) {
      throw new Error('ספירות הנתונים אינן תואמות — הטרנזקציה מבוטלת');
    }

    if (dryRun) {
      await client.query('ROLLBACK');
      log('\n🔎 הרצת בדיקה (--dry-run): הכול תקין, שום דבר לא נשמר.');
    } else {
      await client.query('COMMIT');
      log('\n✅ ההעברה הושלמה. public נשאר שלם כנקודת חזרה.');
      log('   השלב הבא: הפעלת הניתוב לפי כיתה (middleware/tenant.js) ואימות.');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

main()
  .catch((err) => {
    console.error('\n❌ שגיאה:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
