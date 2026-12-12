// יצירת כיתה חדשה — סכימה ריקה לחלוטין + רשומה ברישום.
//
// שימוש:
//   node database/create-class.js --slug class_2 --name "[שם לתצוגה]"
//   אפשר גם:  --drive-folder <id>  --sender-name "[שם שולח]"
//
// מה הסקריפט עושה, ובאיזה סדר:
//   1. מאמת את ה-slug מול /^class_[0-9]+$/  — שכבת ההגנה הראשונה,
//      כי השם הזה נשזר ל-SQL (CREATE SCHEMA). קלט שלא עובר — נעצר כאן.
//   2. BEGIN  →  CREATE SCHEMA  →  bootstrapSchema  →  רשומה ב-app_meta  →  COMMIT
//   3. כשל בכל שלב ⇒ ROLLBACK. Postgres תומך ב-rollback של CREATE SCHEMA,
//      ולכן לא נשארת סכימה חלקית חצי-בנויה.
//
// אידמפוטנטי: אם הסכימה או הרשומה כבר קיימות — עצירה בהודעה ברורה,
// בלי דריסה ובלי נגיעה בכלום.
//
// הסקריפט לא נוגע בטבלאות של אף כיתה אחרת. אין כאן שום העתקת נתונים:
// כיתה חדשה נולדת ריקה ונרשמת בעצמה.

require('dotenv').config();
const pool = require('../db');
const { bootstrapSchema, assertSafeSchemaName } = require('./schema');
const { CLASS_SLUG_RE } = require('../services/tenantRegistry');
const { ensureAppMeta, registerClass } = require('./app-meta');

// קורא --key value מתוך argv. מחזיר null אם המפתח לא הופיע.
function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

function fail(message) {
  console.error(`\n❌ ${message}`);
  process.exitCode = 1;
}

async function main() {
  const slug = readArg('slug');
  const displayName = readArg('name');
  const driveFolderId = readArg('drive-folder');
  const senderName = readArg('sender-name');

  if (!slug || !displayName) {
    console.error('שימוש: node database/create-class.js --slug class_2 --name "[שם לתצוגה]"');
    console.error('       [--drive-folder <id>] [--sender-name "[שם שולח]"]');
    process.exitCode = 1;
    return;
  }

  // הבדיקה הקריטית: ה-slug הזה עומד להישזר ל-CREATE SCHEMA.
  // שום דבר אחר לא נשזר — display_name עובר כפרמטר ($1).
  if (!CLASS_SLUG_RE.test(slug)) {
    fail(`slug לא חוקי: "${slug}". התבנית הנדרשת היא class_ ואחריה ספרות בלבד, למשל class_2.`);
    return;
  }
  assertSafeSchemaName(slug); // חגורה נוספת: אורך עד 63 תווים

  if (!process.env.DATABASE_URL) {
    fail('לא נמצא DATABASE_URL. ודא שקיים קובץ .env עם החיבור למסד.');
    return;
  }

  await ensureAppMeta(pool);

  const client = await pool.connect();
  try {
    // ── בדיקות מקדימות, לפני שנגענו במשהו ─────────────────────────────
    const schemaExists = await client.query(
      `SELECT 1 FROM information_schema.schemata WHERE schema_name = $1`,
      [slug]
    );
    if (schemaExists.rows.length > 0) {
      fail(`הסכימה "${slug}" כבר קיימת במסד. כדי לא לדרוס אותה — הסקריפט נעצר.`);
      return;
    }

    const rowExists = await client.query(`SELECT 1 FROM app_meta.classes WHERE slug = $1`, [slug]);
    if (rowExists.rows.length > 0) {
      fail(`הכיתה "${slug}" כבר רשומה ב-app_meta.classes. הסקריפט נעצר בלי לשנות דבר.`);
      return;
    }

    // ── היצירה עצמה, בטרנזקציה אחת ────────────────────────────────────
    await client.query('BEGIN');

    await client.query(`CREATE SCHEMA ${slug}`);
    console.log(`נוצרה סכימה: ${slug}`);

    await bootstrapSchema(client, slug);
    console.log('כל הטבלאות, העמודות והאינדקסים נוצרו');

    const record = await registerClass(client, {
      slug,
      displayName,
      driveFolderId,
      emailSenderName: senderName,
    });

    await client.query('COMMIT');

    console.log('\n✅ הכיתה נוצרה בהצלחה!');
    console.log(`   slug:        ${record.slug}`);
    console.log(`   שם לתצוגה:   ${record.display_name}`);
    console.log(`   סכימה:       ${record.schema_name}`);
    console.log('\nהסכימה ריקה לחלוטין — הבנות נרשמות בעצמן דרך מסך ההרשמה.');
    console.log('שימו לב: תוכן פר-כיתה (מערכת שעות, תזכורות בוחן, סיסמת ניהול)');
    console.log('יושב ב-class_settings של הכיתה ויש למלא אותו בנפרד.');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fail(`היצירה נכשלה ובוטלה: ${err.message}`);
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
