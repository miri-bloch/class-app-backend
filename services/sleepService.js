// ליבת מבצע השינה המוקדמת.
//
// הרעיון המרכזי: כל ערוץ דיווח (אתר, טופס אורח, קו טלפון, מנהלת) עובר דרך
// markBedtime() אחת. שכבת הנתונים לא יודעת ולא צריכה לדעת מאיפה הגיע הסימון —
// כך אפשר להחליף את הערוץ הראשי בעתיד בלי לגעת בסטטיסטיקות ובמיילים.
//
// "לילה לוגי": מי שמסמנת 00:30 בלילה שייכת ללילה שלפני. כל שעה לפני שעת
// ה-ROLLOVER (ברירת מחדל 04:00) נחשבת ללילה הקודם, כדי שדיווח מאוחר לא יפתח
// יום חדש עם "שעת שינה" של 00:30 שנראית כאילו נרדמה מוקדם.
//
// על איזה מסד עובדים: כל פונקציה שמגיעה לנתונים מקבלת `db` כפרמטר — ולא
// נופלת חזרה למאגר הכללי. מ-routes/sleep.js מגיע req.db (חיבור הבקשה, שכבר
// מוגדר על הסכימה של הכיתה שלה), וממסלולי ימות ומהמתזמן מגיע ה-pool במפורש.
// בפונקציות שמופעלות בלי בקשה של משתמשת אפשר להעביר גם סכימת כיתה מפורשת
// (`schema`), והשאילתות ייגשו לטבלאות שלה בשמן המלא — למשל
// class_2.sleep_logs. השם חייב לבוא מהרישום המאומת (services/tenantRegistry.js)
// ולא מכל מקור אחר.

const pool = require('../data/db');

// "class_2" ⇒ "class_2." , אחרת מחרוזת ריקה. לא משתמשים כאן ב-search_path:
// המתזמן מקבל חיבור מהמאגר, שאסור לו "לשכוח" את הסכימה בין בקשות.
function tablePrefix(schema) {
  return schema ? `${schema}.` : '';
}

const TIME_ZONE = 'Asia/Jerusalem';
const ROLLOVER_HOUR = Number(process.env.SLEEP_ROLLOVER_HOUR || 4);
const EARLIEST_MINUTES = 16 * 60; // 16:00 — לפני זה כמעט בוודאי טעות
const LATEST_MINUTES = ROLLOVER_HOUR * 60; // עד 04:00 נחשב ללילה הקודם

// ---------- חימום המסד ----------

// אחת לכמה דקות שולחים שאילתה קטנה, כדי שהחיבור למסד יישאר פתוח.
// בלי זה, בקשה ראשונה אחרי דקה של שקט משלמת חיבור מחדש מלא (SSL, אימות,
// מיקום שרת) — כ־1.5 שניות, ומורגש מיד בהקראה בטלפון. שאילתה חמה: כמה עשרות
// מילישניות. הבקשות עצמן לא משתנות — רק החיבור מחכה להן חם.
const WARM_INTERVAL_MS = 4 * 60 * 1000;

function startPoolWarmup(intervalMs = WARM_INTERVAL_MS) {
  const warm = () =>
    pool.query('SELECT 1').catch((err) => {
      console.warn('חימום המסד נכשל:', err.message);
    });
  // חימום מיידי — השרת עולה ומנצל את הדקות הראשונות לפתוח חיבור לוהט
  warm();
  const timer = setInterval(warm, intervalMs);
  timer.unref(); // לא מונע יציאה מהתהליך (למשל בסקריפטים חד־פעמיים)
  return timer;
}

// ---------- עזרי זמן ----------

// מחזיר את חלקי התאריך והשעה הנוכחיים לפי שעון ישראל,
// בלי להסתמך על אזור הזמן של השרת (Render רץ ב-UTC).
function toLocalParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type).value;
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  };
}

// ממיר "22:30" / "2230" למספר דקות מחצות. מחזיר null אם אינו שעה חוקית.
function bedtimeToMinutes(value) {
  if (value === null || value === undefined) return null;
  let hh;
  let mm;
  const text = String(value).trim();
  const colonMatch = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  const digitsMatch = text.match(/^(\d{2})(\d{2})$/);
  if (colonMatch) {
    hh = Number(colonMatch[1]);
    mm = Number(colonMatch[2]);
  } else if (digitsMatch) {
    hh = Number(digitsMatch[1]);
    mm = Number(digitsMatch[2]);
  } else {
    return null;
  }
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

function minutesToTime(minutes) {
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

// שעת שינה "מנורמלת" להשוואה: 00:30 הופך ל-1470 כדי שגם דיווח אחרי חצות
// ייחשב מאוחר יותר מ-22:30.
function comparableMinutes(minutes) {
  return minutes < EARLIEST_MINUTES ? minutes + 24 * 60 : minutes;
}

// התאריך של הלילה הלוגי: YYYY-MM-DD.
function logicalSleepDate(date = new Date()) {
  const p = toLocalParts(date);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day));
  if (p.hour < ROLLOVER_HOUR) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// שעת השיחה לפי שעון ישראל, בפורמט "HHMM" — למשל 00:07 → "0007".
// משמש את קו השינה כשמדווחים אוטומטית לפי שעת השיחה, בלי הקשת ספרות.
function currentTimeDigits(date = new Date()) {
  const p = toLocalParts(date);
  return `${String(p.hour).padStart(2, '0')}${String(p.minute).padStart(2, '0')}`;
}

// ---------- ולידציה ----------

// שעת שינה חוקית: 16:00 עד 03:59 (כלומר לפני שעת ה-ROLLOVER).
// הטווח 04:00–15:59 הוא טווח הפער בין שתי "קריאות" של אותו יום, שם כמעט בוודאי
// הוקשה בוקר במקום לילה. לפני התיקון הבדיקה השתמשה ב-`&&` בין שני תנאים
// שמתקיימים יחד רק ב-04:00 עצמו, ולכן כמעט כל שעה התקבלה (כולל 23:60 → 00:00).
function isSleepWindow(minutes) {
  return minutes >= EARLIEST_MINUTES || minutes < LATEST_MINUTES;
}

// מחזיר { ok, bedtime, minutes } או { ok:false, error }.
function validateReport(rawBedtime) {
  const minutes = bedtimeToMinutes(rawBedtime);
  if (minutes === null) {
    return { ok: false, error: 'שעת השינה אינה בפורמט תקין (למשל 00:30)' };
  }
  if (!isSleepWindow(minutes)) {
    return { ok: false, error: 'נראה שזו שעת בוקר — יש להזין שעת שינה של הערב או הלילה' };
  }
  return { ok: true, bedtime: minutesToTime(minutes), minutes };
}

function resolveStatus(bedtimeMinutes, targetMinutes) {
  if (targetMinutes === null || targetMinutes === undefined) return 'on_time';
  return comparableMinutes(bedtimeMinutes) <= comparableMinutes(targetMinutes) ? 'on_time' : 'late';
}

// ---------- כתיבה ----------

// רושם שינה. אם כבר קיים דיווח לאותו לילה — הוא נדרס (הדיווח האחרון קובע),
// אבל מקור 'phone' שנקבע בשיחה לא נדרס בשקט ע"י דיווח אחר באותו לילה, כדי
// שסימון שנעשה בטעות לא ימחק סימון טלפוני אמיתי.
//
// הערוץ הרשמי הוא הקו (source='phone'). 'web' / 'guest' / 'admin' נשמרו
// בסכמה ובבדיקות, אבל ה-API לא חושף דיווח מהאתר — ראו routes/sleep.js.
async function markBedtime({ userId, bedtime, source = 'phone', note = null, targetMinutes = null, at = new Date() }, db) {
  const check = validateReport(bedtime);
  if (!check.ok) return { ok: false, error: check.error };

  const sleepDate = logicalSleepDate(at);
  const status = resolveStatus(check.minutes, targetMinutes);

  const result = await db.query(
    `INSERT INTO sleep_logs (user_id, sleep_date, bedtime, reported_at, updated_at, source, status, note)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $4, $5, $6)
     ON CONFLICT (user_id, sleep_date) DO UPDATE
       SET bedtime = EXCLUDED.bedtime,
           reported_at = CASE
             WHEN sleep_logs.source = 'phone' AND EXCLUDED.source IN ('web','guest')
               THEN sleep_logs.reported_at
             ELSE EXCLUDED.reported_at
           END,
           updated_at = CURRENT_TIMESTAMP,
           source = CASE
             WHEN sleep_logs.source = 'phone' AND EXCLUDED.source IN ('web','guest')
               THEN sleep_logs.source
             ELSE EXCLUDED.source
           END,
           status = EXCLUDED.status,
           note = COALESCE(EXCLUDED.note, sleep_logs.note)
     RETURNING id, sleep_date, to_char(bedtime, 'HH24:MI') AS bedtime, source, status, reported_at`,
    [userId, sleepDate, check.bedtime, source, status, typeof note === 'string' ? note.slice(0, 300) : null]
  );
  return { ok: true, log: result.rows[0], sleepDate };
}

// ---------- קריאה ----------

async function getUserSettings(userId, db) {
  const result = await db.query(
    `SELECT id, full_name, phone_number, sleep_opt_in,
            to_char(sleep_target_time, 'HH24:MI') AS sleep_target_time
       FROM users WHERE id = $1`,
    [userId]
  );
  return result.rows[0] || null;
}

async function getUserByPhone(phone, db) {
  if (!phone) return null;
  const normalized = String(phone).replace(/[^\d]/g, '');
  const tail = normalized.slice(-9); // התאמה לפי 9 הספרות האחרונות (מתעלמת מקידומת 0/972)
  if (tail.length < 9) return null;
  // ההשוואה עוברת לספרות האחרונות בלי `%` בהתחלה, כדי שתשרת אינדקס
  // (RIGHT(…,9)) ולא סריקה של כל המשתמשות — הלוגיקה זהה לקודם.
  const result = await db.query(
    `SELECT id, full_name, phone_number, sleep_opt_in,
            to_char(sleep_target_time, 'HH24:MI') AS sleep_target_time
       FROM users
      WHERE RIGHT(regexp_replace(phone_number, '\\D', '', 'g'), 9) = $1
      LIMIT 1`,
    [tail]
  );
  return result.rows[0] || null;
}

// סדרת הרצף: כמה לילות רצופים (עד אתמול/היום) בדיווח שהוגדר "בזמן".
// לילה בלי דיווח שובר את הרצף; הלילה הנוכחי לא נספר אם טרם דווח.
function computeStreak(rows, today) {
  let streak = 0;
  let cursor = new Date(`${today}T00:00:00Z`);
  const map = new Map(rows.map((r) => [String(r.sleep_date).slice(0, 10), r]));

  // אם הלילה הנוכחי טרם דווח — מתחילים מאתמול, כדי שהרצף לא ייראה כאילו נשבר
  if (!map.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);

  for (let i = 0; i < 400; i += 1) {
    const key = cursor.toISOString().slice(0, 10);
    const row = map.get(key);
    if (!row || row.status !== 'on_time') break;
    streak += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}

// סטטיסטיקה אישית: אחרון, ממוצע, רצף, התפלגות שבועית והיסטוריה ל-30 יום.
async function getUserStats(userId, days, db) {
  const result = await db.query(
    `SELECT to_char(sleep_date, 'YYYY-MM-DD') AS sleep_date,
            to_char(bedtime, 'HH24:MI') AS bedtime,
            status, source, reported_at
       FROM sleep_logs
      WHERE user_id = $1
        AND sleep_date >= CURRENT_DATE - $2::int
        AND bedtime IS NOT NULL
      ORDER BY sleep_date ASC`,
    [userId, days]
  );
  const rows = result.rows;
  const today = logicalSleepDate();

  const toMin = (t) => bedtimeToMinutes(t);
  const onTimeRows = rows.filter((r) => r.status === 'on_time');
  const avgMinutes = rows.length
    ? Math.round(rows.reduce((sum, r) => sum + comparableMinutes(toMin(r.bedtime)), 0) / rows.length)
    : null;

  // ממוצע 7 הימים האחרונים מול 7 הימים שלפניהם — "משתפרת?"
  const sorted = rows.slice().sort((a, b) => a.sleep_date.localeCompare(b.sleep_date));
  const last7 = sorted.slice(-7);
  const prev7 = sorted.slice(-14, -7);
  const avgOf = (arr) =>
    arr.length ? arr.reduce((s, r) => s + comparableMinutes(toMin(r.bedtime)), 0) / arr.length : null;
  const avgLast7 = avgOf(last7);
  const avgPrev7 = avgOf(prev7);
  const improvement = avgLast7 !== null && avgPrev7 !== null ? Math.round(avgPrev7 - avgLast7) : null;

  return {
    today,
    streak: computeStreak(rows, today),
    totalNights: rows.length,
    onTimeNights: onTimeRows.length,
    onTimeRate: rows.length ? Math.round((onTimeRows.length / rows.length) * 100) : 0,
    lastNight: rows.length ? rows[rows.length - 1] : null,
    tonight: rows.find((r) => r.sleep_date === today) || null,
    averageBedtime: avgMinutes !== null ? minutesToTime(((avgMinutes % 1440) + 1440) % 1440) : null,
    avgLast7Minutes: avgLast7 !== null ? Math.round(avgLast7) : null,
    avgPrev7Minutes: avgPrev7 !== null ? Math.round(avgPrev7) : null,
    improvementMinutes: improvement,
    history: rows,
  };
}

// אתמול (הלילה הלוגי של אתמול) — ברירת המחדל לסקירה, כדי שלא לחשוף מי טרם דיווחה.
function yesterdaySleepDate() {
  const d = new Date(`${logicalSleepDate()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// סקירה כיתתית פנימית: כמה דיווחו, כמה עמדו ביעד ומי המוקדמת ביותר.
// משמשת את המייל השבועי (שם אין שמות) — לא נשלחת לדפדפן כמו שהיא.
async function getOverview(sleepDate, db) {
  const date = sleepDate || yesterdaySleepDate();

  const result = await db.query(
    `SELECT u.id, u.full_name,
            to_char(l.bedtime, 'HH24:MI') AS bedtime,
            l.status, l.source
       FROM users u
       LEFT JOIN sleep_logs l ON l.user_id = u.id AND l.sleep_date = $1
      WHERE u.is_student = TRUE AND COALESCE(u.sleep_opt_in, TRUE) = TRUE
      ORDER BY l.bedtime ASC NULLS LAST, u.full_name ASC`,
    [date]
  );

  const reported = result.rows.filter((r) => r.bedtime);
  return {
    sleepDate: date,
    earliest: reported[0] ? { name: reported[0].full_name, bedtime: reported[0].bedtime } : null,
    reportedCount: reported.length,
    // המשתתפות הן המבצע, אבל מונה המשתתפות לא יורד ממספר המדווחות —
    // כדי ש"דיווחו 3 מתוך 11" לא יהפוך ל"דיווחו 3 מתוך 2".
    participants: Math.max(result.rows.length, reported.length),
    onTimeCount: reported.filter((r) => r.status === 'on_time').length,
    participantsList: result.rows,
  };
}

// ---------- המיקום האישי (בלי שמות של בנות אחרות) ----------

// מקום 1 = מי שנרדמה הכי מוקדם. רק דיווחים שנמצאים בזמן היעד נכנסים לדירוג,
// כך שאין סיכון שמאוחרת "תקבל" מקום טוב כשאין הרבה דיווחים.
// מחזיר null אם המשתמשת לא דיווחה או שלא עמדה ביעד באותו לילה.
function personalRanking(rows, userId) {
  const mine = rows.find((r) => Number(r.id) === Number(userId));
  if (!mine || !mine.bedtime) {
    return { reported: false, counted: false, rank: null, total: 0, aheadOfMe: 0 };
  }
  // מיון לפי שעה (מוקדם קודם), ואז לפי שם — כדי שהמיקום יהיה דטרמיניסטי
  const ranked = rows
    .filter((r) => r.bedtime && r.status === 'on_time')
    .sort((a, b) => {
      const diff = comparableMinutes(bedtimeToMinutes(a.bedtime)) - comparableMinutes(bedtimeToMinutes(b.bedtime));
      return diff !== 0 ? diff : String(a.full_name).localeCompare(String(b.full_name), 'he');
    });

  const index = ranked.findIndex((r) => Number(r.id) === Number(userId));
  if (index === -1) {
    return { reported: true, counted: false, rank: null, total: ranked.length, aheadOfMe: ranked.length };
  }
  return {
    reported: true,
    counted: true,
    rank: index + 1,
    total: ranked.length,
    // כמה בנות הסתדרו מוקדם ממנה — לנוסח "מקום X מתוך Y"
    aheadOfMe: index,
  };
}

// כל מה שכותרת הלילה מציגה למשתמשת אחת: הדיווח שלה, המקום שלה והמספרים הכלליים.
// שליפת הדיווח של מתקשרת שאינה ברשימת המבצע (למשל בעלת הרשאה או מישהי
// שיצאה מהמבצע) — כדי שהקו יגיד לה את מה שכן ידוע, ולא "אין דיווח" סתם.
async function getLoggedNight(userId, date, db) {
  const result = await db.query(
    `SELECT to_char(bedtime, 'HH24:MI') AS bedtime, status, source
       FROM sleep_logs
      WHERE user_id = $1 AND sleep_date = $2
      LIMIT 1`,
    [userId, date]
  );
  return result.rows[0] || null;
}

// האם המשתמשת נספרת במבצע — רק הן נכנסות למונה המשתתפות ולדירוג.
async function isParticipant(userId, participantsList, db) {
  if (participantsList.some((r) => Number(r.id) === Number(userId))) return true;
  const result = await db.query(
    `SELECT 1 FROM users
      WHERE id = $1 AND is_student = TRUE AND COALESCE(sleep_opt_in, TRUE) = TRUE
      LIMIT 1`,
    [userId]
  );
  return result.rows.length > 0;
}

async function getPersonalNight(userId, sleepDate, db) {
  const date = sleepDate || yesterdaySleepDate();
  const overview = await getOverview(date, db);

  let mine = overview.participantsList.find((r) => Number(r.id) === Number(userId)) || null;
  // הדיווח שלה נספר לבדיקה גם אם היא לא נכללת בין המשתתפות,
  // כדי שלא יישבר הנוסח "בלילה האחרון שנרשמת, בשעה ...".
  if (!mine) mine = await getLoggedNight(userId, date, db);
  // הדירוג נחשב רק בין המשתתפות, ובשביל לא-משתתפת — בכלל לא.
  const ranking = (await isParticipant(userId, overview.participantsList, db))
    ? personalRanking(overview.participantsList, userId)
    : { reported: Boolean(mine?.bedtime), counted: false, rank: null, total: 0, aheadOfMe: 0 };

  return {
    sleepDate: date,
    myBedtime: mine?.bedtime || null,
    myStatus: mine?.status || null,
    mySource: mine?.source || null,
    ranking,
    reportedCount: overview.reportedCount,
    participants: overview.participants,
    onTimeCount: overview.onTimeCount,
  };
}

// ---------- סיכום שבועי כיתתי (למייל של יום שישי) ----------

// ממוצע שעת שינה, בניקוד "דקות מדידות" — אותו היפוך של comparableMinutes
// שמונע מ-00:30 להיראות מוקדם מ-22:30. מחזיר null כשאין דיווחים.
function averageBedtimeMinutes(rows) {
  const minutes = rows
    .filter((r) => r.bedtime)
    .map((r) => comparableMinutes(bedtimeToMinutes(r.bedtime)));
  if (!minutes.length) return null;
  return Math.round(minutes.reduce((sum, m) => sum + m, 0) / minutes.length);
}

function sleepDateDaysAgo(days) {
  const d = new Date(`${logicalSleepDate()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

// סיכום שבועי למייל של יום שישי: שבעת הלילות האחרונים מול שבעת הקודמים.
// בלי שמות ובלי מזהים — רק מספרים, כדי שנשלח לכולן את אותו מייל.
async function getWeeklyClassSummary(days, db, schema) {
  const t = tablePrefix(schema);
  const span = Math.max(1, days || 7);
  const start = sleepDateDaysAgo(span);           // כולל
  const previousStart = sleepDateDaysAgo(span * 2);
  const previousEnd = sleepDateDaysAgo(span + 1);

  const [current, previous] = await Promise.all([
    db.query(
      `SELECT l.sleep_date, l.status, to_char(l.bedtime, 'HH24:MI') AS bedtime
         FROM ${t}sleep_logs l
         JOIN ${t}users u ON u.id = l.user_id
        WHERE u.is_student = TRUE AND COALESCE(u.sleep_opt_in, TRUE) = TRUE
          AND l.sleep_date BETWEEN $1 AND $2`,
      [start, sleepDateDaysAgo(1)]
    ),
    db.query(
      `SELECT to_char(l.bedtime, 'HH24:MI') AS bedtime
         FROM ${t}sleep_logs l
         JOIN ${t}users u ON u.id = l.user_id
        WHERE u.is_student = TRUE AND COALESCE(u.sleep_opt_in, TRUE) = TRUE
          AND l.sleep_date BETWEEN $1 AND $2`,
      [previousStart, previousEnd]
    ),
  ]);

  const rows = current.rows.filter((r) => r.bedtime);
  const avgMinutes = averageBedtimeMinutes(rows);
  const prevAvgMinutes = averageBedtimeMinutes(previous.rows);
  const improvement = avgMinutes === null || prevAvgMinutes === null
    ? null
    : prevAvgMinutes - avgMinutes;

  // הלילה המוצלח: היום עם מספר הדיווחים בזמן הגבוה ביותר
  const byDate = new Map();
  for (const r of rows) {
    const entry = byDate.get(r.sleep_date) || 0;
    byDate.set(r.sleep_date, entry + (r.status === 'on_time' ? 1 : 0));
  }
  let bestNight = null;
  let bestCount = 0;
  for (const [date, count] of byDate) {
    if (count > bestCount) {
      bestNight = date;
      bestCount = count;
    }
  }

  return {
    start,
    end: sleepDateDaysAgo(1),
    reported: rows.length,
    onTime: rows.filter((r) => r.status === 'on_time').length,
    averageBedtime: avgMinutes === null ? null : minutesToTime(avgMinutes),
    bestNight,
    improvementMinutes: improvement,
  };
}

// ---------- צינתוק תזכורת ----------

// מי שמבקשת צינתוק צריכה להיות במבצע: אחרת היא מקבלת שיחה בשביל משהו
// שהיא לא לוקחת בו חלק, או — אם אין לה טלפון — לא מקבלת אותה בכלל.
function isSleepReminderCandidate(row) {
  return Boolean(
    row &&
    row.is_student &&
    row.sleep_opt_in !== false &&
    row.sleep_reminder_enabled &&
    row.phone_number
  );
}

// עדכון הגדרות הצינתוק של המשתמשת עצמה. שעה ריקה מכובה = כיבוי.
// מחזיר null אם המשתמשת אינה רשומה, או {enabled, time, error} כשקלט לא תקין.
async function setSleepReminder(userId, { enabled, time }, db) {
  const user = await db.query(
    `SELECT id, phone_number, is_student, sleep_opt_in FROM users WHERE id = $1`,
    [userId]
  );
  const row = user.rows[0];
  if (!row) return null;

  if (!enabled) {
    await db.query(
      `UPDATE users SET sleep_reminder_enabled = FALSE WHERE id = $1`,
      [userId]
    );
    return { enabled: false, time: null };
  }

  const minutes = bedtimeToMinutes(time);
  if (minutes === null) return { error: 'שעת התזכורת אינה תקינה' };
  if (!isSleepReminderCandidate({ ...row, sleep_reminder_enabled: true })) {
    return { error: 'צינתוק תזכורת זמין רק למשתתפות המבצע שיש להן מספר טלפון שמור' };
  }

  const saved = await db.query(
    `UPDATE users
        SET sleep_reminder_enabled = TRUE, sleep_reminder_time = $2::time
      WHERE id = $1
      RETURNING to_char(sleep_reminder_time, 'HH24:MI') AS time`,
    [userId, minutesToTime(minutes)]
  );
  return { enabled: true, time: saved.rows[0].time };
}

// מי שאמורה לקבל צינתוק בשעה שנפלה כעת בחלון (מהשעה עד lookback דקות אחורה).
// החלון ולא השוואה מדויקת: המתזמן רץ כל דקה, אבל הרצה אחת שנתקעה (שגיאה,
// פריסה מחדש) לא אמורה להפיל את הצינתוק של כל הלילה. היומן מונע כפילות.
async function getDueSleepReminders(lookbackMinutes, db, schema) {
  const t = tablePrefix(schema);
  const lookback = lookbackMinutes || 5;
  const now = toLocalParts(new Date());
  const nowMinutes = now.hour * 60 + now.minute;
  const result = await db.query(
    `SELECT u.id, u.full_name, u.phone_number,
            to_char(u.sleep_reminder_time, 'HH24:MI') AS reminder_time,
            EXTRACT(HOUR FROM u.sleep_reminder_time)::int * 60
              + EXTRACT(MINUTE FROM u.sleep_reminder_time)::int AS reminder_minutes
       FROM ${t}users u
      WHERE u.is_student = TRUE
        AND COALESCE(u.sleep_opt_in, TRUE) = TRUE
        AND u.sleep_reminder_enabled = TRUE
        AND u.sleep_reminder_time IS NOT NULL
        AND u.phone_number IS NOT NULL`,
    []
  );
  // ההשוואה בשעון ישראל נעשית כאן, ולא ב-SQL, כדי לא להסתמך על אזור הזמן
  // של החיבור למסד (Neon מחזיר UTC) — בדיוק כמו שאר חישובי הזמן בשירות.
  return result.rows.filter((row) => {
    const diff = nowMinutes - Number(row.reminder_minutes);
    return diff >= 0 && diff < lookback;
  });
}

// תאריך היום בשעון ישראל, בפורמט YYYY-MM-DD (בלי תלות באזור הזמן של המסד).
function todayLocalDate() {
  const now = toLocalParts(new Date());
  return `${now.year}-${String(now.month).padStart(2, '0')}-${String(now.day).padStart(2, '0')}`;
}

// "תפיסת" הצינתוק של היום והשעה: רושמים pending לפני החיוג, כדי שריצה
// מקבילה (או הפעלה מחדש של השרת) לא תשלח את אותו צינתוק פעמיים.
// מחזיר false אם כבר נרשם משהו לאותו יום ושעה.
async function logSleepReminder(userId, reminderTime, db, schema) {
  const t = tablePrefix(schema);
  const result = await db.query(
    `INSERT INTO ${t}sleep_reminder_log (user_id, reminder_date, reminder_time, status)
     VALUES ($1, $2::date, $3::time, 'pending')
     ON CONFLICT (user_id, reminder_date, reminder_time) DO NOTHING
     RETURNING id`,
    [userId, todayLocalDate(), reminderTime]
  );
  return result.rows.length > 0;
}

// עדכון תוצאת הצינתוק ש"נתפס" ב-logSleepReminder.
async function updateSleepReminder(userId, reminderTime, status, detail, db, schema) {
  const t = tablePrefix(schema);
  await db.query(
    `UPDATE ${t}sleep_reminder_log
        SET status = $4, detail = $5, updated_at = CURRENT_TIMESTAMP
      WHERE user_id = $1 AND reminder_date = $2::date AND reminder_time = $3::time
        AND status = 'pending'`,
    [userId, todayLocalDate(), reminderTime, status, detail ? String(detail).slice(0, 300) : null]
  );
}

// הגדרות הצינתוק של המשתמשת — לתצוגה באתר.
async function getSleepReminder(userId, db) {
  const result = await db.query(
    `SELECT COALESCE(sleep_reminder_enabled, FALSE) AS enabled,
            to_char(sleep_reminder_time, 'HH24:MI') AS time
       FROM users WHERE id = $1`,
    [userId]
  );
  return result.rows[0] || { enabled: false, time: null };
}

// ---------- צינתוק לפי חלון חצי-שעה ----------

// 12 החלונות: 22:30, 23:00, ... 04:00. הסדר הוא הסדר במסך, והמספר הסידורי
// (מ-1) הוא מה שנשמר ב-users.sleep_list_slot.
const SLOT_TIMES = Array.from({ length: 12 }, (_, i) => {
  const minutes = 22 * 60 + 30 + i * 30;
  // אחרי חצות יורדים שארית של יום שלם, ו-minutesToTime מציג 00:00/01:30 וכו'.
  return minutesToTime(minutes % (24 * 60));
});
const NO_REMINDER_SLOT = 13;

function slotTime(slot) {
  const n = Number(slot);
  if (!Number.isInteger(n) || n < 1 || n > SLOT_TIMES.length) return null;
  return SLOT_TIMES[n - 1];
}

// הבחירה של המשתמשת: { slot, time, enabled, requiresPhoneLine }.
// slot = null ⇒ עדיין לא בחרה. enabled = false ⇒ בחרה "לא רוצה תזכורת".
async function getSleepListChoice(userId, db) {
  const result = await db.query(
    `SELECT sleep_list_slot AS slot, phone_number
       FROM users WHERE id = $1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row) return null;
  const slot = row.slot === null || row.slot === undefined ? null : Number(row.slot);
  return {
    slot,
    time: slotTime(slot),
    enabled: slot !== null && slot !== NO_REMINDER_SLOT,
    // הרישום בפועל נעשה בקו, ולכן בלי מספר טלפון אין מה לרשום.
    hasPhone: Boolean(row.phone_number),
  };
}

// שומרת את הבחירה. slot=13 ⇒ "לא רוצה", ושעה שנבחרה קודם מוסרת.
// לא בודקים התאמה מול ימות: האתר לא יכול לשנות רשימה שם (אין API לכך),
// ולכן ההגנה היחידה מפני צינתוק מיותר היא שהמשתתפת לא תירשם בקו.
async function setSleepListChoice(userId, rawSlot, db) {
  const slot = rawSlot === null || rawSlot === '' ? null : Number(rawSlot);
  if (slot !== null && (!Number.isInteger(slot) || slot < 1 || slot > NO_REMINDER_SLOT)) {
    return { error: 'יש לבחור אחד מהחלונות או "לא רוצה תזכורת"' };
  }

  const user = await db.query(
    `SELECT id, phone_number FROM users WHERE id = $1`,
    [userId]
  );
  if (user.rows.length === 0) return null;

  const chosen = slot !== null && slot !== NO_REMINDER_SLOT;
  const saved = await db.query(
    `UPDATE users
        SET sleep_list_slot = $2,
            sleep_reminder_enabled = $3,
            sleep_reminder_time = CASE WHEN $3 THEN $4::time ELSE NULL END
      WHERE id = $1
      RETURNING sleep_list_slot AS slot, phone_number`,
    [userId, slot, chosen, chosen ? slotTime(slot) : null]
  );

  return {
    slot: saved.rows[0].slot === null ? null : Number(saved.rows[0].slot),
    time: slotTime(saved.rows[0].slot),
    enabled: chosen,
    hasPhone: Boolean(saved.rows[0].phone_number),
  };
}

// החלון שנגמר כעת, לפי שעון ישראל: "2230" ⇒ slot 1.
// מחזיר null אם אנחנו מחוץ לטווח 22:30–04:00 (כולל 04:00 עצמו).
function currentSlot(now = new Date()) {
  const p = toLocalParts(now);
  const nowMinutes = p.hour * 60 + p.minute;
  const slot = SLOT_TIMES.indexOf(minutesToTime(nowMinutes));
  return slot === -1 ? null : slot + 1;
}

// "תפיסת" החלון ליום מסוים, כדי שריצה כפולה של המתזמן לא תשלח פעמיים.
//
// התפיסה *גלובלית* ויושבת ב-app_meta — לא ב-class_settings של כיתה מסוימת.
// הסיבה: הצינתוק הוא קריאה אחת לרשימת מנויות אחת בימות, שאינה מפוצלת לפי
// כיתה. תפיסה פר-סכימה הייתה מאפשרת לכל כיתה לתפוס את אותו חלון ולשלוח
// שוב לאותה רשימה, כלומר צינתוק כפול — פעם לכל כיתה.
//
// המפתח הוא (day, slot); ה-PRIMARY KEY הוא מה שמבטיח שרק קריאה אחת "תופסת"
// את החלון, גם כשהמתזמן רץ על כמה סכימות ברצף.
async function claimSlotCampaign(day, slot, db) {
  const result = await db.query(
    `INSERT INTO app_meta.sleep_tzintuk_claims (day, slot, detail)
     VALUES ($1, $2, 'sent')
     ON CONFLICT (day, slot) DO NOTHING
     RETURNING day, slot`,
    [day, slot]
  );
  return result.rows.length > 0;
}

// מעדכנת את תוצאת השליחה. לא יוצרת רשומה — אם התפיסה לא נעשתה, אין על מה
// לעדכן, וזה בדיוק המצב שבו הריצה האחרת כבר שלחה.
async function setSlotCampaignResult(day, slot, detail, db) {
  await db.query(
    `UPDATE app_meta.sleep_tzintuk_claims
        SET detail = $3
      WHERE day = $1 AND slot = $2`,
    [day, slot, detail ? String(detail).slice(0, 300) : 'sent']
  );
}

// ---------- קו טלפון ----------

module.exports = {
  TIME_ZONE,
  toLocalParts,
  bedtimeToMinutes,
  minutesToTime,
  currentTimeDigits,
  comparableMinutes,
  logicalSleepDate,
  // גם קורא חיצוני (services/scheduler.js) צריך את התאריך הלוגי כדי למנוע
  // צינתוק כפול באותו יום.
  todayLocalDate,
  validateReport,
  resolveStatus,
  markBedtime,
  getUserSettings,
  getUserByPhone,
  getUserStats,
  getOverview,
  getPersonalNight,
  personalRanking,
  yesterdaySleepDate,
  computeStreak,
  getWeeklyClassSummary,
  startPoolWarmup,
  setSleepReminder,
  getSleepReminder,
  getDueSleepReminders,
  logSleepReminder,
  updateSleepReminder,
  SLOT_TIMES,
  NO_REMINDER_SLOT,
  slotTime,
  currentSlot,
  getSleepListChoice,
  setSleepListChoice,
  claimSlotCampaign,
  setSlotCampaignResult,
};
