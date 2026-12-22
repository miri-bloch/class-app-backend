const cron = require('node-cron');
const pool = require('../db');
const { sendHomeworkDigest, sendSleepWeeklyEmail } = require('./emailService');
const sleepService = require('./sleepService');
const { runCleanup, summarize } = require('./cleanupService');
const yemotOutbound = require('./yemotOutbound');
const tenantRegistry = require('./tenantRegistry');
const { isPausedSchema: isHomeworkEmailPaused } = require('./emailPause');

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

// צינתוקי השינה נבדקים כל דקה — כאן דיוק הדקה כן חשוב: הצינתוק של 22:30
// אמור לצלצל ב-22:30, לא ב-22:44.
const SLEEP_REMINDER_TICK = '* * * * *';
// כמה דקות אחרי תחילת החלון עדיין מותר לשלוח אותו. אם השרת היה asleep
// בדיוק בדקה של החלון, הריצה שאחרי ההתעוררות תשלים — אבל לא תשלח צינתוק
// של 22:30 בשעה 23:20.
const SLEEP_SLOT_GRACE_MINUTES = 10;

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
    // תזכורת הבוחן במייל היא של כיתה 1 בלבד (הבוחנים של כיתה 2 שונים).
    // מפתח לפי שם הסכימה, כמו שאר הבדיקות הפר-כיתה כאן.
    const examReminderBySchema = {
      class_1: weekday === 'Sunday'
        ? 'ביום ראשון יש ללמוד לבוחן במערכות הפעלה, שיתקיים מחר.'
        : weekday === 'Monday'
          ? 'ביום שני יש ללמוד לבוחן ב-CORE, שיתקיים מחר.'
          : ''
    };

    await forEachClass('שגיאה בהרצת מתזמן המיילים', async (schema) => {
      // הכיתה מושהית ⇒ לא שולחים לה מיילי מטלות בכלל. מיילים אחרים (תורנות,
      // מודעות, קבצים) ממשיכים כרגיל — ההשהיה כאן, במקום אחד, ואינה נוגעת להם.
      if (isHomeworkEmailPaused(schema)) {
        console.log(`מיילי מטלות מושהים לכיתה ${schema} (HOMEWORK_EMAIL_PAUSE_SLUGS)`);
        return;
      }
      const examReminder = examReminderBySchema[schema] || '';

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

  // צינתוק תזכורת: צינתוק אחד לכל חלון חצי-שעה, לכל הרשומות ברשימת הצינתוק
  // החינמית של החלון. אין קריאה למספר בודד — הרשימה עצמה היא רשימת המנויות,
  // וימות מחייגת לכולן בקריאה אחת.
  //
  // ריצה כל דקה, ותנאי הפתיחה הוא שהחלון "נסגר" בשנייה הזו: 22:30 נשלח
  // ב-22:30:00–22:30:59. אם השרת היה asleep בדיוק בדקה הזו, הריצה שאחריה
  // עדיין תראה את אותו חלון כל עוד אנחנו בתוך חלון הסבילות של 10 דקות —
  // אבל לא יותר, כדי שצינתוק של 22:30 לא ייצא ב-23:15.
  //
  // app_meta.sleep_tzintuk_claims מחזיקה רשומה גלובלית לכל יום ולכל חלון,
  // ולכן ריצה כפולה (או שרת שעלה מחדש) לא תשלח את אותו צינתוק פעמיים —
  // וגם לא תישלח שוב פעם לכל כיתה, כי הצינתוק מחוץ ל-forEachClass.
  cron.schedule(SLEEP_REMINDER_TICK, async () => {
    if (!yemotOutbound.isEnabled()) return;

    const now = new Date();
    const slot = sleepService.currentSlot(now);
    if (slot === null) return;

    // חלון הסבילות: הדקות שחלפו מאז שהחלון התחיל.
    const p = sleepService.toLocalParts(now);
    const nowMinutes = p.hour * 60 + p.minute;
    const startMinutes = sleepService.bedtimeToMinutes(sleepService.slotTime(slot));
    const elapsed = (nowMinutes - startMinutes + 24 * 60) % (24 * 60);
    if (elapsed >= SLEEP_SLOT_GRACE_MINUTES) return;

    if (!yemotOutbound.listIdForSlot(slot)) {
      console.log(`צינתוק שינה לחלון ${sleepService.slotTime(slot)} לא נשלח: אין רשימה מוגדרת (YEMOT_TZINTUK_LISTS)`);
      return;
    }

    const day = sleepService.todayLocalDate();

    // הצינתוק נשלח פעם אחת בלבד, לא פעם לכל כיתה: הוא קריאה אחת לרשימת
    // מנויות אחת בימות, שאינה מפוצלת לפי סכימה. כשהתפיסה הייתה בתוך
    // forEachClass, כל כיתה תפסה את אותו חלון ושלחה שוב — צינתוק כפול לכל
    // כיתה. התפיסה והשליחה יושבות כאן, מחוץ ללולאה, על app_meta.
    const claimed = await sleepService.claimSlotCampaign(day, slot, pool);
    if (!claimed) return; // כבר נשלח היום

    const result = await yemotOutbound.sendListTzintuk(slot);
    if (result.ok) {
      console.log(`צינתוק שינה לחלון ${sleepService.slotTime(slot)} נשלח: ${result.detail}`);
    } else {
      console.error(`צינתוק שינה לחלון ${sleepService.slotTime(slot)} נכשל: ${result.detail}`);
    }
    await sleepService.setSlotCampaignResult(day, slot, result.detail, pool);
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
