// ניקוי תקופתי של נתונים שאין להם ערך אחרי זמן מה.
//
// המטרה: המסד לא יתמלא בשורות "מתות" שממשיכות לצבור נפח לנצח.
// רוב הנפח של האתר היה private_notes — רשומה לכל (משתמשת, מטלה) עם סימון
// "בוצע/הוסתר/הוסר", בעוד שרק מעט מהן מכילות הערה אמיתית.
//
// סמנטיקת השורה (כפי שמתועדת ב-routes/assignments.js):
//   • vanished_at — נקבע כשמועד ההעלמה של הסתרה עבר.
//   • is_dismissed — המשתמשת הסירה את המטלה אצלה.
//   • שאר השורות "רטובות" ממילא: אם אפשר לנקות אותן, הן אינן משפיעות
//     על שום מסך — הן רק מסמנות ביצוע/הסתרה.
//
// כללי הניקוי (כולם מוגנים מלערער על מה שמשתמשת רואה כרגע):
//   1. היתומים: רשומות של מטלות שאינן קיימות יותר. מפתח זר עם
//      ON DELETE CASCADE אמור למנוע אותן, אבל מחיקה ידנית או שחזור
//      יכול להשאיר אותן — והן תופסות מקום בלי שום תועלת.
//   2. "הסתרה היסטורית": שורה שהגיעה מועדה ועברה ל-vanished_at, או
//      שורה שהוסרה (is_dismissed) — בלי טקסט, ולא סימון "בוצע" של
//      מטלה קיימת. לשתי אלה אין תפקיד אחר. שורה *בלי* vanished_at
//      ו*בלי* is_dismissed אינה נגיעה: היא מוצגת/מוסתרת היום.
//   3. "היסטוריה ותיקה": גם הערה אמיתית וגם סימון "בוצע" של מטלה
//      שעדיין קיימת הם תוכן אמיתי, אבל אחרי שנים אינם בשימוש —
//      נשמרים FACT_GRACE_DAYS ימים.
//   4. שיחה טלפונית של מבצע השינה (ימות המשיח) — גדלה עם כל שיחה.
//   5. דיווחי שינה ישנים.
//
// הקובץ הזה אינו "מחליט" מתי לרוץ — את זה עושה services/scheduler.js.
// הוא כן ניתן להרצה חד-פעמית: node database/run-cleanup.js.

// --- תקופות שמירה ---
// יום אחד להסתרה שהגיעה מועדה. די כדי לא להתנגש עם אזורי
// זמן ועם "הצג מוסתרות" בזמן שהמשתמשת עדיין על המסך.
const HIDDEN_HISTORY_GRACE_DAYS = 1;
// 90 יום = שנה עברית גסה. כל מה שמעבר — תוכן אמיתי שאין בו עוד שימוש.
const FACT_GRACE_DAYS = 90;

const RETENTION = {
  hiddenHistoryDays: HIDDEN_HISTORY_GRACE_DAYS,
  factDays: FACT_GRACE_DAYS,
};

// שם סכימה מאומת (ראו tenantRegistry). יש כאן בדיקה נוספת, זולה,
// מפני שסוטה — אין שום סיכוי שמשתקע SQL יעבור דרכה.
function schemaPrefix(sch) {
  if (typeof sch === 'string' && /^[a-z_][a-z0-9_]*$/.test(sch)) {
    return `${sch}.`;
  }
  return '';
}

async function runCleanup(db, schemaName) {
  const p = schemaPrefix(schemaName);
  const notes = p + 'private_notes';

  // 1. היתומים — קבצי מטלות ומטלות שאינן קיימות.
  const orphanFiles = await db.query(`
    DELETE FROM ${p}assignment_files af
     WHERE NOT EXISTS (SELECT 1 FROM ${p}assignments a WHERE a.id = af.assignment_id)
  `);

  const orphanNotes = await db.query(`
    DELETE FROM ${notes} pn
     WHERE NOT EXISTS (SELECT 1 FROM ${p}assignments a WHERE a.id = pn.assignment_id)
  `);

  // 2. הסתרה היסטורית — vanished_at או is_dismissed, בלי טקסט,
  //    ולא סימון "בוצע" של מטלה קיימת (שמזין את אחוזי הביצוע הכיתתיים).
  //    השורות ה"נוכחיות" (vanished_at IS NULL AND is_dismissed = FALSE)
  //    לעולם אינן נגיעות כאן.
  const vanished = await db.query(`
    DELETE FROM ${notes} pn
     WHERE pn.vanished_at IS NOT NULL
       AND pn.vanished_at < NOW() - INTERVAL '${HIDDEN_HISTORY_GRACE_DAYS} days'
       AND COALESCE(pn.note_text, '') = ''
       AND NOT (pn.is_completed = TRUE AND EXISTS (
         SELECT 1 FROM ${p}assignments a WHERE a.id = pn.assignment_id
       ))
  `);

  const dismissed = await db.query(`
    DELETE FROM ${notes} pn
     WHERE pn.is_dismissed = TRUE
       AND COALESCE(pn.note_text, '') = ''
       AND COALESCE(pn.updated_at, NOW()) < NOW() - INTERVAL '${HIDDEN_HISTORY_GRACE_DAYS} days'
       AND NOT (pn.is_completed = TRUE AND EXISTS (
         SELECT 1 FROM ${p}assignments a WHERE a.id = pn.assignment_id
       ))
  `);

  // 3. היסטוריה ותיקה של תוכן אמיתי.
  const oldFacts = await db.query(`
    DELETE FROM ${notes} pn
     WHERE COALESCE(pn.updated_at, NOW()) < NOW() - INTERVAL '${FACT_GRACE_DAYS} days'
       AND NOT EXISTS (
         SELECT 1 FROM ${p}assignments a
          WHERE a.id = pn.assignment_id
            AND a.due_date >= (NOW() - INTERVAL '${FACT_GRACE_DAYS} days')::date
       )
  `);

  // 4. שיחות טלפון של מבצע השינה.
  const phoneCalls = await db.query(`
    DELETE FROM ${p}sleep_phone_calls
     WHERE created_at < NOW() - INTERVAL '${FACT_GRACE_DAYS} days'
  `);

  // 5. דיווחי שינה ישנים.
  const sleepLogs = await db.query(`
    DELETE FROM ${p}sleep_logs
     WHERE sleep_date < (NOW() - INTERVAL '${FACT_GRACE_DAYS} days')::date
  `);

  return {
    orphanFiles: orphanFiles.rowCount,
    orphanNotes: orphanNotes.rowCount,
    vanishedNotes: vanished.rowCount,
    dismissedNotes: dismissed.rowCount,
    oldFacts: oldFacts.rowCount,
    sleepPhoneCalls: phoneCalls.rowCount,
    sleepLogs: sleepLogs.rowCount,
  };
}

// סיכום קריא של מה שנמחק (או שהצטבר ל-0).
function summarize(result) {
  const parts = [];
  if (result.orphanFiles) parts.push(`${result.orphanFiles} קבצים יתומים`);
  if (result.orphanNotes) parts.push(`${result.orphanNotes} רשומות יתומות`);
  if (result.vanishedNotes) parts.push(`${result.vanishedNotes} הסתרות שהגיעו מועדן`);
  if (result.dismissedNotes) parts.push(`${result.dismissedNotes} הסרות אישיות`);
  if (result.oldFacts) parts.push(`${result.oldFacts} רשומות היסטוריות ותיקות`);
  if (result.sleepPhoneCalls) parts.push(`${result.sleepPhoneCalls} שיחות טלפון ישנות`);
  if (result.sleepLogs) parts.push(`${result.sleepLogs} דיווחי שינה ישנים`);
  return parts.length ? parts.join(' · ') : 'לא היה מה לנקות';
}

module.exports = {
  runCleanup,
  summarize,
  RETENTION,
};
