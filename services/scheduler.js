const cron = require('node-cron');
const pool = require('../db');
const { sendHomeworkDigest, sendSleepWeeklyEmail } = require('./emailService');
const sleepService = require('./sleepService');
const { runCleanup, summarize } = require('./cleanupService');
const yemotOutbound = require('./yemotOutbound');
const tenantRegistry = require('./tenantRegistry');

// שם סכימה שאפשר לשזור ל-SQL. מקורו תמיד ברישום המאומת, והבדיקה כאן
// היא אותה רשת ביטחון שב-services/cleanupService.js: סוטה ⇒ SQL לא ייבנה.
// מחזירה null במקרה כזה, והמשימה פר-כיתה מדלגת עליה.
function safeSchema(schema) {
  return /^class_[0-9]+$/.test(String(schema)) ? schema : null;
}

// מתזמן הניקוי: 03:20 בכל יום — שעה שבה אין פעילות באתר. לא 00:00,
// כדי לא להתנגש עם מחיקת המטלות היומית. הזמן יכול להיות בכל סדר: הניקוי
// אינו תלוי בה, ומחיקה כפולה של אותה שורה פשוט לא מוצאת מה למחוק.
const CLEANUP_TICK = '20 3 * * *';

// קצב בדיקת המיילים. קבוע כדי שיהיה ברור שהחלון בשאילתה (15 דקות)
// חייב להתאים לקצב הזה — אחרת או שנפספס שעות, או שנשלח פעמיים.
const EMAIL_TICK = '*/15 * * * *';

// צינתוקי השינה נבדקים כל דקה — כאן דיוק הדקה כן חשוב (בחרה 22:00,
// והצינתוק אמור לצלצל ב-22:00 ולא ב-22:14).
const SLEEP_REMINDER_TICK = '* * * * *';
// חלון אחורה לבדיקת צינתוקים. גדול מהקצב, כדי שהרצה שנתקעה עדיין תשלים.
const SLEEP_REMINDER_LOOKBACK = 5;

// רשימת הסכימות הפעילות, לפי הרישום המאומת. כל משימה פר-כיתה עוברת
// על הרשימה הזו — כמו בקשות של משתמשות, גם כאן אין נפילה שקטה ל-public.
function activeSchemas() {
  return tenantRegistry.publicList().map((t) => tenantRegistry.bySlug(t.slug).schemaName);
}

// מריץ פונקציה פעם אחת לכל כיתה, כל אחת בתור שלה על החיבור שלה.
// כשל בכיתה אחת נרשם ואינו עוצר את שאר הכיתות.
async function forEachClass(label, fn) {
  const schemas = activeSchemas();
  if (schemas.length === 0) {
    console.error(`${label}: רישום הכיתות ריק — לא בוצע דבר`);
    return;
  }
  for (const schema of schemas) {
    const safe = safeSchema(schema);
    if (!safe) {
      console.error(`${label}: דילוג על סכימה לא תקינה (${schema})`);
      continue;
    }
    try {
      await fn(safe);
    } catch (err) {
      console.error(`${label} בכיתה ${safe}:`, err.message || err);
    }
  }
}

function initScheduler() {
  cron.schedule('5 0 * * *', async () => {
    await forEachClass('שגיאה במחיקת מטלות שפג תוקפן', async (schema) => {
      await pool.query(`
        DELETE FROM ${schema}.assignments a
        WHERE a.due_date <= CURRENT_DATE - 2
          AND EXISTS (SELECT 1 FROM ${schema}.users WHERE is_student = TRUE)
          AND NOT EXISTS (
            SELECT 1
            FROM ${schema}.users u
            LEFT JOIN ${schema}.private_notes pn
              ON pn.user_id = u.id
             AND pn.assignment_id = a.id
            WHERE u.is_student = TRUE
              AND COALESCE(pn.is_completed, FALSE) = FALSE
          )
      `);
      console.log(`מטלות שהושלמו ועברו יומיים ממועד הגשתן נמחקו בהצלחה (${schema})`);
    });
  }, { timezone: 'Asia/Jerusalem' });

  // ניקוי יומי של נתונים מתים — פעם אחת לכל כיתה.
  cron.schedule(CLEANUP_TICK, async () => {
    await forEachClass('שגיאה בניקוי היומי (לא עוצר את שאר המתזמן)',
      async (schema) => console.log(`ניקוי יומי (${schema}):`, summarize(await runCleanup(pool, schema))));
  }, { timezone: 'Asia/Jerusalem' });

  // פעם ב-15 דקות ולא כל דקה: כל הרצה פותחת חיבור למסד ומעירה את השרת,
  // ובשביל מייל מטלות אין משמעות לדיוק של דקה. החלון למטה מפצה על כך.
  cron.schedule(EMAIL_TICK, async () => {
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jerusalem',
      weekday: 'long'
    }).format(new Date());
    const examReminder = weekday === 'Sunday'
      ? 'ביום ראשון יש ללמוד לבוחן במערכות הפעלה, שיתקיים מחר.'
      : weekday === 'Monday'
        ? 'ביום שני יש ללמוד לבוחן ב-CORE, שיתקיים מחר.'
        : '';

    await forEachClass('שגיאה בהרצת מתזמן המיילים', async (schema) => {
      // חלון של 15 דקות אחורה במקום השוואה מדויקת לשעה:00.
      // כולם קובעים שעה עגולה (17:00, 20:00), ואם נשווה דקה בדיוק — כל
      // דקה שההרצה מפספסת (השרת עסוק, הרצה נכשלת) גורמת למייל לא להישלח
      // בכלל, בלי שמישהי תדע. החלון מבטיח שכל שעה שנקבעה נקלטת בסיבוב
      // הקרוב, ובדיוק פעם אחת כי השעה יוצאת מהחלון מיד אחר כך.
      const usersResult = await pool.query(
        `SELECT id, full_name, email
         FROM ${schema}.users
         WHERE email_notifications = TRUE
           AND notification_time >  (LOCALTIME AT TIME ZONE 'Asia/Jerusalem') - INTERVAL '15 minutes'
           AND notification_time <= (LOCALTIME AT TIME ZONE 'Asia/Jerusalem')`
      );

      if (usersResult.rows.length === 0) return;

      for (const user of usersResult.rows) {
        const userAssignments = await pool.query(
          `SELECT a.*
           FROM ${schema}.assignments a
           WHERE a.due_date = CURRENT_DATE + 1
             AND NOT EXISTS (
               SELECT 1
               FROM ${schema}.private_notes pn
               WHERE pn.assignment_id = a.id
                 AND pn.user_id = $1
                 AND pn.is_completed = TRUE
             )
           ORDER BY a.due_date ASC`,
          [user.id]
        );

        if (userAssignments.rows.length > 0 || examReminder) {
          await sendHomeworkDigest(user.email, user.full_name, userAssignments.rows, examReminder);
        }
      }
    });
  }, { timezone: 'Asia/Jerusalem' });

  // ===== מבצע השינה המוקדמת =====
  //
  // אין מייל יומי: הדיווח היחיד הוא בקו הטלפון והמקום האישי מוצג באתר בלבד.
  // המייל היחיד הוא סיכום שבועי כיתתי ביום שישי — בלי שמות של בנות.

  // צינתוק תזכורת: כל דקה בודקים מי ביקשה צינתוק בשעה הזו (חלון של 5 דקות
  // אחורה, כדי שהרצה שנתקעה לא תפיל את כל הלילה), ומחייגים. היומן
  // (sleep_reminder_log) מבטיח צינתוק אחד ליום ולשעה גם בהרצה כפולה.
  // הקריאה והרישום עוברים על החיבור הכללי (pool), כי כאן אין בקשה של
  // משתמשת — ולכן סכימת הכיתה ניתנת במפורש לפונקציות השירות.
  cron.schedule(SLEEP_REMINDER_TICK, async () => {
    // בלי ימות יוצא מוגדר אין מה לשלוח — אלא אם במכוון רוצים את מצב הייבוש.
    if (!yemotOutbound.isEnabled()) return;
    await forEachClass('שגיאה במתזמן צינתוקי השינה', async (schema) => {
      const due = await sleepService.getDueSleepReminders(SLEEP_REMINDER_LOOKBACK, pool, schema);
      for (const user of due) {
        // רושמים "ממתין" לפני החיוג, כדי שהרצה כפולה לא תשלח פעמיים.
        const claimed = await sleepService.logSleepReminder(user.id, user.reminder_time, 'pending', pool, schema);
        if (!claimed) continue;
        const result = await yemotOutbound.sendReminderCall(user.phone_number);
        if (!result.ok) {
          console.error(`צינתוק שינה ל-${user.full_name} (${user.reminder_time}) נכשל:`, result.detail);
        }
        await sleepService.updateSleepReminder(user.id, user.reminder_time, result.ok ? 'sent' : 'failed', result.detail, pool, schema);
      }
    });
  }, { timezone: 'Asia/Jerusalem' });

  // 07:00 ביום שישי — סיכום שבועי אחד לכל משתתפת, עם אותם מספרים לכולן
  cron.schedule('0 7 * * 5', async () => {
    await forEachClass('שגיאה בסיכום השינה השבועי', async (schema) => {
      const summary = await sleepService.getWeeklyClassSummary(7, pool, schema);
      if (!summary.reported) {
        console.log(`אין דיווחי שינה בשבוע האחרון — לא נשלח סיכום שבועי (${schema})`);
        return;
      }
      const users = await pool.query(
        `SELECT full_name, email FROM ${schema}.users
          WHERE is_student = TRUE AND COALESCE(sleep_opt_in, TRUE) = TRUE AND email IS NOT NULL`
      );
      for (const user of users.rows) {
        try {
          await sendSleepWeeklyEmail(user.email, {
            name: user.full_name.split(' ')[0],
            reported: summary.reported,
            onTime: summary.onTime,
            totalNights: 7,
            averageBedtime: summary.averageBedtime,
            bestNight: summary.bestNight,
            improvementMinutes: summary.improvementMinutes,
          });
        } catch (err) {
          console.error(`שגיאה בסיכום שינה שבועי ל-${user.email}:`, err.message);
        }
      }
    });
  }, { timezone: 'Asia/Jerusalem' });
}

module.exports = initScheduler;
