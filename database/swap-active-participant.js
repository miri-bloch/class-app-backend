// סקריפט חד-פעמי: מפסיק את השתתפותה של משתמשת ומחליף אותה במשתמשת אחרת
// קיימת, כך שמספר המשתתפות הפעילות בכיתה אינו משתנה.
//
// שימוש:  node database/swap-active-participant.js <מייל-יוצאת> <מייל-נכנסת> [--schema class_1] [--apply]
//
// מה נחשב "פעילה": is_student = TRUE. זה גם הדגל היחיד שממנו נגזרים
// מוני ההשלמה ("הושלם על ידי X מתוך N") — אין עמודת is_active נפרדת.
//
// מה עושה הסקריפט (בתוך טרנזקציה אחת):
//   1. מייצא גיבוי JSON של שתי הרשומות ושל הנתונים המועברים ל-database/backups/.
//   2. מעביר לחשבון הנכנס את מה שאינו תלוי בעמודות אחידות:
//      private_notes (מיזוג בלי לאבד סימונים, כמו merge-user-account.js),
//      personal_files, sleep_logs, sleep_phone_calls, sleep_reminder_log.
//   3. משביתה את החשבון היוצא (is_student = FALSE).
//   4. מפעילה את החשבון הנכנס (is_student = TRUE).
//   5. משלימה שדות ריקים בחשבון הנכנס (סיסמה/גוגל/התראות) מתוך היוצא,
//      כדי שלא ייווצר מצב שבו אין לחשבון הפעיל שום דרך כניסה.
//
// לא עוברים: רשומות "בעלות" שהמערכת מתייחסת אליהן כאל יוצרת הדבר
// (personal_events, shared_events, milk_duty, milk_rotation) — הן נשארות
// על שם החשבון היוצא. העברה שלהן דורשת החלטה עסקית (למשל שיבוץ חלב כפול).
//
// בלי --apply — הרצת בדיקה בלבד: הכל מתבצע ואז מבוטל (ROLLBACK).

const fs = require('fs');
const path = require('path');
const pool = require('../db');

const [OLD_EMAIL_ARG, NEW_EMAIL_ARG] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const APPLY = process.argv.includes('--apply');
const SCHEMA = (readArg('schema') || 'class_1').trim();

function readArg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) return null;
  return value;
}

const OLD_EMAIL = String(OLD_EMAIL_ARG || '').trim().toLowerCase();
const NEW_EMAIL = String(NEW_EMAIL_ARG || '').trim().toLowerCase();

// שמות סכימה לא נשזרים ישירות — רק אחרי הבדיקה הזו.
if (!/^[a-z_][a-z0-9_]*$/.test(SCHEMA)) {
  console.error(`שם סכימה לא חוקי: "${SCHEMA}"`);
  process.exit(1);
}
if (!OLD_EMAIL || !NEW_EMAIL) {
  console.error('שימוש: node database/swap-active-participant.js <מייל-יוצאת> <מייל-נכנסת> [--schema class_1] [--apply]');
  process.exit(1);
}
if (OLD_EMAIL === NEW_EMAIL) {
  console.error('המייל היוצא והנכנס זהים — אין מה להחליף.');
  process.exit(1);
}

// טבלאות עם עמודת user_id בלבד — ההעברה בהן היא UPDATE פשוט.
const SIMPLE_USER_TABLES = ['personal_files', 'sleep_logs', 'sleep_phone_calls', 'sleep_reminder_log'];

function backupDir() {
  const dir = path.join(__dirname, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // נועל את שתי הרשומות כדי שכניסה במקביל לא תשנה אותן תחת הידיים.
    const users = await client.query(
      `SELECT * FROM ${SCHEMA}.users WHERE LOWER(email) = ANY($1::text[]) ORDER BY id FOR UPDATE`,
      [[OLD_EMAIL, NEW_EMAIL]]
    );
    const oldUser = users.rows.find((r) => r.email.toLowerCase() === OLD_EMAIL);
    const newUser = users.rows.find((r) => r.email.toLowerCase() === NEW_EMAIL);
    if (!oldUser || !newUser) {
      throw new Error(`אחת המשתמשות לא נמצאה (יוצאת: ${!!oldUser}, נכנסת: ${!!newUser}) — אין שינוי.`);
    }
    if (!oldUser.is_student) {
      console.warn(`שים לב: החשבון היוצא אינו מסומן כתלמידה פעילה — ייתכן שכבר הושבת.`);
    }
    if (newUser.is_student) {
      console.warn(`שים לב: החשבון הנכנס כבר מסומן כתלמידה פעילה.`);
    }

    const activeBefore = await client.query(
      `SELECT COUNT(*)::int AS n FROM ${SCHEMA}.users WHERE is_student = TRUE`
    );

    // גיבוי לפני כל שינוי.
    const snapshot = {};
    for (const table of SIMPLE_USER_TABLES) {
      const exists = await client.query('SELECT to_regclass($1) AS name', [`${SCHEMA}.${table}`]);
      if (!exists.rows[0].name) continue;
      const r = await client.query(`SELECT * FROM ${SCHEMA}.${table} WHERE user_id = $1`, [oldUser.id]);
      snapshot[table] = r.rows;
    }
    const notesSnap = await client.query(
      `SELECT * FROM ${SCHEMA}.private_notes WHERE user_id = ANY($1::int[])`,
      [[oldUser.id, newUser.id]]
    );
    snapshot.private_notes = notesSnap.rows;

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(backupDir(), `swap-${oldUser.id}-to-${newUser.id}-${stamp}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify({ users: [oldUser, newUser], moved_from_old_user: snapshot }, null, 2),
      'utf8'
    );
    console.log(`גיבוי נשמר: ${file}`);

    // 1. הערות — UPSERT עם מיזוג, כדי לא לאבד סימון של אחת מהשתיים.
    const movedNotes = await client.query(
      `INSERT INTO ${SCHEMA}.private_notes
         (user_id, assignment_id, note_text, is_completed, is_hidden, is_dismissed, completed_at, vanished_at, hide_until, updated_at)
       SELECT $2, assignment_id, note_text, is_completed, is_hidden, is_dismissed, completed_at, vanished_at, hide_until, updated_at
         FROM ${SCHEMA}.private_notes WHERE user_id = $1
       ON CONFLICT (user_id, assignment_id) DO UPDATE SET
         note_text    = COALESCE(private_notes.note_text, EXCLUDED.note_text),
         is_completed = private_notes.is_completed OR EXCLUDED.is_completed,
         is_hidden    = private_notes.is_hidden    OR EXCLUDED.is_hidden,
         is_dismissed = private_notes.is_dismissed OR EXCLUDED.is_dismissed,
         completed_at = COALESCE(private_notes.completed_at, EXCLUDED.completed_at),
         vanished_at  = COALESCE(private_notes.vanished_at,  EXCLUDED.vanished_at),
         hide_until   = COALESCE(private_notes.hide_until,   EXCLUDED.hide_until),
         updated_at   = GREATEST(private_notes.updated_at, EXCLUDED.updated_at)`,
      [oldUser.id, newUser.id]
    );
    console.log(`private_notes: הועברו/מוזגו ${movedNotes.rowCount} רשומות.`);

    // 2. טבלאות תלויות-משתמשת בלבד.
    for (const table of SIMPLE_USER_TABLES) {
      const exists = await client.query('SELECT to_regclass($1) AS name', [`${SCHEMA}.${table}`]);
      if (!exists.rows[0].name) {
        console.log(`- ${table}: הטבלה לא קיימת, מדלגת`);
        continue;
      }
      const r = await client.query(
        `UPDATE ${SCHEMA}.${table} SET user_id = $1 WHERE user_id = $2`,
        [newUser.id, oldUser.id]
      );
      console.log(`- ${table}: הועברו ${r.rowCount} רשומות`);
    }

    // 3+4. החלפת הדגל.
    await client.query(`UPDATE ${SCHEMA}.users SET is_student = FALSE WHERE id = $1`, [oldUser.id]);
    await client.query(`UPDATE ${SCHEMA}.users SET is_student = TRUE WHERE id = $1`, [newUser.id]);

    // 5. השלמת שדות כניסה ריקים בחשבון הנכנס — רק היכן שהוא ריק.
    await client.query(
      `UPDATE ${SCHEMA}.users
          SET password_hash       = CASE WHEN COALESCE(password_hash, '') = '' THEN $2 ELSE password_hash END,
              google_id           = COALESCE(google_id, $3),
              email_notifications = COALESCE(email_notifications, $4),
              notification_time   = COALESCE(notification_time, $5)
        WHERE id = $1`,
      [newUser.id, oldUser.password_hash || '', oldUser.google_id || null, oldUser.email_notifications, oldUser.notification_time]
    );

    const activeAfter = await client.query(
      `SELECT COUNT(*)::int AS n, ARRAY_AGG(id ORDER BY id) AS ids FROM ${SCHEMA}.users WHERE is_student = TRUE`
    );
    console.log(`\nמשתתפות פעילות: לפני ${activeBefore.rows[0].n}, אחרי ${activeAfter.rows[0].n}`);
    console.log(`מזהים פעילים: ${activeAfter.rows[0].ids.join(', ')}`);

    if (activeAfter.rows[0].n !== activeBefore.rows[0].n) {
      throw new Error('מספר המשתתפות הפעילות השתנה — השינוי מבוטל.');
    }

    if (APPLY) {
      await client.query('COMMIT');
      console.log('\n✅ ההחלפה בוצעה ונשמרה.');
    } else {
      await client.query('ROLLBACK');
      console.log('\nהרצת בדיקה בלבד — לא נשמר שום שינוי. להוספת --apply לביצוע.');
    }
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('שגיאה בהחלפה:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
