// הגדרת בעלת הכיתה ומחיקת המשתמשת הבודדת מהכיתה החדשה.
//
// למה זה נדרש: בכיתה חדשה וריקה נפתח החשבון הראשון רק לבעלת הרשומה
// ב-owner_email (ואיתה את השם ב-owner_name). הסקריפט ממלא את שני השדות
// של הכיתה, ולכן הכניסה הראשונה של הבעלת נוצרת עם השם הנכון — במקום
// שההרשמה תעצור על "חסר שם לחשבון הבעלים".
//
// --clear-users מוחק את המשתמשות של הכיתה — פרט לבעלת עצמה (לפי
// --keep-user-id). ורק אם ספירתן אינה עולה על --max-users.
//
// למה להשאיר את הבעלת: הכניסה הראשונה של הבעלת נפתחת רק כשהכיתה ריקה
// לגמרי. אם לבעלת כבר יש חשבון שנוצר בעבר (למשל דרך גוגל), ומנקים את
// הכיתה כדי לאפשר "כניסה ראשונה", מוחקים בדיוק את החשבון הזה — ואז
// הדלת נפתחת מחדש, אבל החשבון שלה כבר איננו.
// כך אפשר "לנקות" כיתה חדשה בלי לסכן כיתה שרק החלה להתמלא. הטבלאות
// העסקיות של הכיתה חייבות להיות ריקות אף הן.
//
// שימוש:
//   node database/set-class-owner.js --slug class_2 --owner-email <email> --owner-name "[שם]"
//   ... והוספת --clear-users --max-users 3 --keep-user-id 1 --apply  כדי למחוק בפועל
//
// בלי --apply הסקריפט מדפיס מה *היה* קורה בלי לכתוב כלום.
// לפני הרצה עם --apply יש לעשות גיבוי:
//   node database/backup-db.js --schema class_2

require('dotenv').config();
const pool = require('../db');
const { assertSafeSchemaName } = require('./schema');

function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function fail(message) {
  console.error(`\n❌ ${message}`);
  process.exitCode = 1;
}

// הטבלאות שבהן "נתונים אמיתיים" של הכיתה. אם אחת מהן אינה ריקה —
// זו כבר לא כיתה חדשה, ואין למחוק בה משתמשות.
const CONTENT_TABLES = ['assignments', 'notice_board', 'shared_events', 'personal_events', 'personal_files'];

async function main() {
  const slug = readArg('slug');
  const ownerEmailRaw = readArg('owner-email');
  const ownerNameRaw = readArg('owner-name');
  const clearUsers = hasFlag('clear-users');
  const maxUsers = Number(readArg('max-users') ?? 0);
  const keepUserIdRaw = readArg('keep-user-id');
  const keepUserId = keepUserIdRaw === null ? null : Number(keepUserIdRaw);
  const apply = hasFlag('apply');

  if (keepUserIdRaw !== null && (!Number.isInteger(keepUserId) || keepUserId <= 0)) {
    fail(`--keep-user-id חייב להיות מספר חיובי: ${keepUserIdRaw}`);
    return;
  }

  if (!slug || (!ownerEmailRaw && !clearUsers)) {
    console.error('שימוש: node database/set-class-owner.js --slug class_2 --owner-email <email> [--owner-name "[שם]"]');
    console.error('       [--clear-users --max-users <n> [--keep-user-id <id>]] [--apply]');
    process.exitCode = 1;
    return;
  }

  assertSafeSchemaName(slug);

  const className = `app_meta.classes`;
  const client = await pool.connect();
  try {
    const cls = await client.query(
      `SELECT id, slug, display_name, schema_name, owner_email, owner_name
         FROM ${className} WHERE slug = $1`,
      [slug]
    );
    if (cls.rows.length === 0) {
      fail(`הכיתה "${slug}" אינה רשומה.`);
      return;
    }
    const row = cls.rows[0];
    if (row.schema_name !== slug) {
      fail(`schema_name (${row.schema_name}) שונה מה-slug — לא נוגעים.`);
      return;
    }

    const ownerEmail = ownerEmailRaw ? String(ownerEmailRaw).trim().toLowerCase() : null;
    if (ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
      fail(`כתובת מייל לא תקינה: ${ownerEmail}`);
      return;
    }
    const ownerName = ownerNameRaw ? String(ownerNameRaw).trim() : null;

    const users = await client.query(`SELECT id, is_student FROM ${slug}.users`);
    const content = {};
    for (const table of CONTENT_TABLES) {
      const q = await client.query(`SELECT COUNT(*)::int AS n FROM ${slug}.${table}`);
      content[table] = q.rows[0].n;
    }
    const contentTotal = Object.values(content).reduce((a, b) => a + b, 0);

    console.log(`כיתה: ${row.slug} (${row.display_name}), מזהה ${row.id}`);
    console.log(`owner_email נוכחי: ${row.owner_email ? '(מוגדר)' : 'ריק'}`);
    console.log(`owner_name נוכחי:  ${row.owner_name ? '(מוגדר)' : 'ריק'}`);
    console.log(`משתמשות: ${users.rows.length}`);
    console.log(`תוכן בכיתה: ${JSON.stringify(content)}`);

    if (ownerEmail) {
      console.log(`\n→ owner_email יוגדר ל: ${ownerEmail}`);
    }
    if (ownerName) {
      console.log(`→ owner_name יוגדר ל: ${ownerName}`);
    }

    let deleteIds = [];
    if (clearUsers) {
      if (contentTotal > 0) {
        fail('בכיתה יש תוכן אמיתי — מחיקת משתמשות אינה מורשית.');
        return;
      }
      if (users.rows.length > maxUsers) {
        fail(`בכיתה ${users.rows.length} משתמשות, יותר מהמקסימום שהוגדר (${maxUsers}) — עוצרים.`);
        return;
      }
      if (keepUserId !== null && !users.rows.some((u) => u.id === keepUserId)) {
        fail(`--keep-user-id ${keepUserId} אינו משתמשת בכיתה ${slug} — עוצרים בלי למחוק.`);
        return;
      }
      deleteIds = users.rows.map((u) => u.id).filter((id) => id !== keepUserId);
      console.log(`→ יימחקו ${deleteIds.length} משתמשות מהסכימה ${slug}`);
      if (keepUserId !== null) {
        console.log(`   (מזהה ${keepUserId} נשמר — הבעלת)`);
      }
    }

    if (!apply) {
      console.log('\n(הרצה יבשה — לא נכתב כלום. להוספת --apply להפעלה בפועל.)');
      return;
    }

    await client.query('BEGIN');

    if (ownerEmail || ownerName) {
      await client.query(
        `UPDATE ${className}
            SET owner_email = COALESCE($2, owner_email),
                owner_name  = COALESCE($3, owner_name)
          WHERE id = $1`,
        [row.id, ownerEmail, ownerName]
      );
      // הרישום שבזיכרון של השרת נטען בעלייתו — בלי זה owner_email החדש
      // לא יוכר עד לאתחול השרת (או עד ש-30 השניות של ה-cache יפוגו).
      console.log('\nℹ️  לטעינת הבעלת בלי אתחול: ממתינים חצי דקה או מפעילים מחדש את השרת.');
    }

    if (deleteIds.length > 0) {
      // מחיקה מפורשת לפי מזהה — לא "WHERE TRUE" על הטבלה.
      await client.query(`DELETE FROM ${slug}.users WHERE id = ANY($1::int[])`, [deleteIds]);
    }

    await client.query('COMMIT');

    const after = await client.query(`SELECT COUNT(*)::int AS n FROM ${slug}.users`);
    console.log('\n✅ הושלם.');
    console.log(`   משתמשות בכיתה כעת: ${after.rows[0].n}`);
    if (after.rows[0].n === 0 && ownerEmail) {
      console.log('   הכיתה ריקה — הבעלת יכולה להתחבר עכשיו לראשונה עם הסיסמה שתבחר.');
    } else if (keepUserId !== null && after.rows[0].n > 0) {
      console.log('   החשבון של הבעלת נשמר — מתחברים איתו כרגיל (בסיסמה או בגוגל).');
    } else if (after.rows[0].n > 0) {
      console.log('   הכניסה הראשונה לבעלת אינה זמינה כשהכיתה אינה ריקה — יש להתחבר עם החשבון הקיים.');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fail(`ההרצה נכשלה ובוטלה: ${err.message}`);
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
