// מבצע השינה המוקדמת — API.
//
// שני סוגי נגישות:
//  1. משתמשת מחוברת (auth) — צפייה בלבד: הסטטיסטיקה שלה, היעד שלה, המקום שלה
//     ביחס לכיתה (בלי שמות של בנות אחרות) והמספר לשיחה.
//  2. קו ימות המשיח — POST /api/sleep/yemot. זה הערוץ היחיד לדיווח שעת שינה.
//     התשובה חייבת להיות טקסט פשוט (לא JSON!), אחרת ימות מחזיר M1607
//     "אין מענה משרת API".
//
// אין יותר דיווח מהאתר ואין טופס אורח: הדיווח מתבצע אך ורק בשיחה.

const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const sleepService = require('../services/sleepService');
const pool = require('../data/db');

const clientIp = (req) => req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';

// ---------- משתמשת מחוברת (צפייה בלבד) ----------

// כל מה שמסך השינה צריך בקריאה אחת — לצפייה בלבד, בלי דיווח
router.get('/me', auth, async (req, res) => {
  try {
    const settings = await sleepService.getUserSettings(req.user.id);
    if (!settings) return res.status(404).json({ error: 'המשתמשת לא נמצאה' });
    const [stats, night] = await Promise.all([
      sleepService.getUserStats(req.user.id, 30),
      sleepService.getPersonalNight(req.user.id),
    ]);
    res.json({
      settings: {
        full_name: settings.full_name,
        phone_number: settings.phone_number,
        sleep_opt_in: settings.sleep_opt_in,
        sleep_target_time: settings.sleep_target_time,
      },
      stats,
      night,
    });
  } catch (err) {
    console.error('שגיאה בטעינת נתוני השינה:', err);
    res.status(500).json({ error: 'שגיאה בטעינת נתוני השינה' });
  }
});

router.get('/me/stats', auth, async (req, res) => {
  try {
    res.json(await sleepService.getUserStats(req.user.id, 60));
  } catch (err) {
    console.error('שגיאה בסטטיסטיקת שינה:', err);
    res.status(500).json({ error: 'שגיאה בטעינת הסטטיסטיקה' });
  }
});

// הלילה של אתמול מנקודת המבט של המשתמשת: השעה שלה, המקום שלה והמספרים הכלליים.
// במכוון אין שמות של בנות אחרות בתשובה.
router.get('/me/night', auth, async (req, res) => {
  try {
    res.json(await sleepService.getPersonalNight(req.user.id, req.query.date || null));
  } catch (err) {
    console.error('שגיאה בטעינת הלילה האישי:', err);
    res.status(500).json({ error: 'שגיאה בטעינת נתוני הלילה' });
  }
});

// עדכון מספר הטלפון. מספר הטלפון נדרש כדי שהקו יזהה את המשתמשת, ולכן הוא
// השדה היחיד שהמשתמשת יכולה למלא בעצמה; היעד וההשתתפות נקבעים על ידי המנהלת.
router.patch('/me/settings', auth, async (req, res) => {
  const updates = [];
  const values = [];
  const { phone_number } = req.body || {};

  if (phone_number !== undefined) {
    const digits = String(phone_number).replace(/\D/g, '');
    if (digits && !/^0\d{8,9}$|^972\d{8,9}$/.test(digits)) {
      return res.status(400).json({ error: 'מספר הטלפון אינו תקין' });
    }
    values.push(digits || null);
    updates.push(`phone_number = $${values.length}`);
  }
  if (!updates.length) return res.status(400).json({ error: 'לא נשלחו שדות לעדכון' });

  try {
    values.push(req.user.id);
    await pool.query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${values.length}`, values);
    const settings = await sleepService.getUserSettings(req.user.id);
    res.json({
      message: 'ההגדרות נשמרו',
      settings: {
        sleep_target_time: settings.sleep_target_time,
        sleep_opt_in: settings.sleep_opt_in,
        phone_number: settings.phone_number,
      },
    });
  } catch (err) {
    // 23505 = ייחודיות (מספר טלפון שכבר משויך למשתמשת אחרת)
    if (err.code === '23505') return res.status(409).json({ error: 'מספר הטלפון כבר משויך למשתמשת אחרת' });
    console.error('שגיאה בעדכון הגדרות שינה:', err);
    res.status(500).json({ error: 'שגיאה בשמירת ההגדרות' });
  }
});

// ---------- קו ימות המשיח ----------
//
// המטפל תומך בשני סוגי שלוחה, ולכן אין צורך לשנות קוד אם עוברים ביניהם:
//
// א. שלוחת דיווח אוטומטי (המומלצת) — הקשה אחת בלבד, והשעה נלקחת מהשיחה:
//      type=api
//      api_link=https://<domain>/api/sleep/yemot
//      api_url_post=yes
//      api_call_id_send=yes
//      api_phone_send=yes
//      api_000=Digit,no,Time,no,yes,3,1     ← שם פרמטר Digit, הקשה אחת
//      api_000_send=yes
//      api_000_retry=0
//      api_000_time=8
//      api_hangup_send=no
//      api_end_goto=/<תיקיית סיום>
//    ההקשה מגיעה כ-ApiDigit (=1), והיא נקראת handleAutoReport.
//
// ב. שלוחת הקשה ידנית של השעה (התצורה הוותיקה):
//      api_000=Time,no,Time,4,4,10,yes,yes
//    ההקשה מגיעה כ-ApiTime (=למשל 2230).
//
// הזרימה הרצויה (שלוחה א):
//   1. שיחה נכנסת → ימות שולחת בקשה ראשונה, בלי הקשה.
//      אנחנו עונים בהנחיה "לעדכון שעת השינה לעכשיו הקישי 1" — ואיננו רושמים דבר.
//   2. הבתה מקישה 1 → ימות שולחת בקשה שנייה (ApiCallId אחר) עם ApiDigit=1.
//      אנחנו רושמים את שעת השיחה, ועונים בברכה ובנתונים האישיים שלה.
//   3. כל תשובה נשמרת לפי ApiCallId; בקשת retry מקבלת את אותה תשובה בדיוק.
//   התשובה חייבת להיות טקסט פשוט (id_list_message=...), אחרת ימות מדווחת
//   "אין מענה משרת API". הטקסט ב-t- בלי נקודה ובלי מקף.

const SLEEP_END_FOLDER = process.env.SLEEP_YEMOT_END_FOLDER || '/5/8';

function yemotText(res, text) {
  res.type('text/plain; charset=utf-8').send(text);
}

// זיהוי מקור: ימות שולחת User-Agent ייחודי (yemot-core-api/1.0). הזיהוי לפי
// ה-User-Agent בלבד, כדי שהקו לא ייחסם אם תצורת ימות אינה שולחת סוד, או
// ששולחת אותו בגוף הבקשה במקום בכתובת. לא חוסמים לפי IP — ימות עשויה לשלוח
// מכמה כתובות.
function isYemotRequest(req) {
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  return ua.includes('yemot');
}

// מבטיח רשומת שיחה קיימת ומחזיר אותה. INSERT ... ON CONFLICT כדי ששתי
// בקשות מקבילות לאותו ApiCallId לא ייכשלו זו על זו.
async function getCallRecord(callId, phone) {
  const inserted = await pool.query(
    `INSERT INTO sleep_phone_calls (call_id, phone) VALUES ($1, $2)
     ON CONFLICT (call_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP
     RETURNING call_id, phone, user_id, sleep_date, response, step`,
    [callId, phone || null]
  );
  return inserted.rows[0];
}

async function saveCallResponse(callId, userId, sleepDate, response, step, rawParams) {
  await pool.query(
    `UPDATE sleep_phone_calls
        SET user_id = COALESCE($2, user_id),
            sleep_date = COALESCE($3, sleep_date),
            response = $4,
            step = $5,
            updated_at = CURRENT_TIMESTAMP
      WHERE call_id = $1`,
    [callId, userId, sleepDate, response, step]
  );

  // אבחון: מה בדיוק ימות שלחה בכל בקשה. עוזר לדעת אם ההקשה הגיעה בשדה אחר
  // מזה שציפינו לו. נשמר בנפרד ובכפוף לקיצור, כדי לא לפגוע בזרימת השיחה.
  if (rawParams) {
    try {
      await pool.query(
        `UPDATE sleep_phone_calls SET raw_params = $2 WHERE call_id = $1`,
        [callId, JSON.stringify(rawParams).slice(0, 2000)]
      );
    } catch (diagErr) {
      console.warn('שמירת אבחון בקשת ימות נכשלה:', diagErr.message);
    }
  }
}

// ימות שולחת עם api_url_post=yes את הפרמטרים בגוף הבקשה (form-urlencoded),
// אבל המטפל נכתב במקור לקרוא אותם מ-req.query. קוראים משניהם כדי ששני
// סוגי התצורה יעבדו. req.query נשאר בעדיפות (שם גם מגיע ה-secret).
function yemotParams(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  return { ...body, ...(req.query || {}) };
}

// קריאת פרמטר בלי תלות ברישיות או בגרשיים. ימות לא מבטיחה שם שדה קבוע:
// בפועל אלה מגיעים לפעמים כ-`api_000` (כמו בכתוב בהגדרה) ולפעמים
// כ-`Api_000`, ולכן מנרמלים את המפתחות ומשווים באותיות קטנות.
function yemotGet(params, name) {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(params)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

// התשובה לקריאה הראשונה (לפני ההקשה): ההנחיה להקיש 1. אינה רושמת שינה.
function buildPromptResponse() {
  return 'id_list_message=t-לעדכון שעת השינה לעכשיו הקישי 1';
}

// API של מצב אישי — שלוחה "מה המצב שלי".
//
// כל בקשה כאן היא הקראה בלבד: אין הקשה, אין רישום, אין שינוי בנתונים.
// לכן המסלול קורא לעצמו בלבד (GET או POST) ומחזיר תשובה אחת. התשובה נבנית
// מאותו getUserStats שמזין את מסך השינה באתר — האתר והקו תמיד אומרים אותו דבר.
//
// הטלפון מגיע כ-ApiPhone, והזיהוי לפי 9 הספרות האחרונות בדיוק כמו ברישום.
// אם המספר אינו רשום — הודעה אחת ניטרלית והמשך לשלוחת הסיום; אין שמות
// של בנות אחרות ואין מידע על אף אחת אחרת.
//
// המספרים נאמרים במילים (חמישה לילות, שבעים אחוז) ולא בספרות: בקראת ימות
// ספרות מתנגשות בפורמט t-, ומקף או נקודה עלולים לחתוך את ההודעה.
const ORDINAL_WORDS = [
  'אפס', 'אחד', 'שניים', 'שלושה', 'ארבעה', 'חמישה', 'שישה', 'שבעה', 'שמונה',
  'תשעה', 'עשרה', 'אחד עשר', 'שנים עשר', 'שלושה עשר', 'ארבעה עשר', 'חמישה עשר',
];

function numberInWords(n) {
  const value = Math.max(0, Math.min(999, Math.round(Number(n) || 0)));
  if (value < ORDINAL_WORDS.length) return ORDINAL_WORDS[value];
  if (value < 100) {
    const tens = ['', '', 'עשרים', 'שלושים', 'ארבעים', 'חמישים', 'שישים', 'שבעים', 'שמונים', 'תשעים'];
    const ones = ['', 'אחד', 'שניים', 'שלושה', 'ארבעה', 'חמישה', 'שישה', 'שבעה', 'שמונה', 'תשעה'];
    const t = Math.floor(value / 10);
    const o = value % 10;
    return o ? `${tens[t]} ו ${ones[o]}` : tens[t];
  }
  const hundreds = ['', 'מאה', 'מאתיים', 'שלוש מאות', 'ארבע מאות', 'חמש מאות',
    'שש מאות', 'שבע מאות', 'שמונה מאות', 'תשע מאות'];
  const h = Math.floor(value / 100);
  const rest = value % 100;
  return rest ? `${hundreds[h]} ו ${numberInWords(rest)}` : hundreds[h];
}

// ברכה לפי שעה מקומית — "בוקר טוב" / "צהריים טובים" / "ערב טוב".
function greetingForNow() {
  const { hour } = sleepService.toLocalParts(new Date());
  if (hour < 11) return 'בוקר טוב';
  if (hour < 16) return 'צהריים טובים';
  return 'ערב טוב';
}

async function handleStatus(req, res) {
  const params = yemotParams(req);

  if (!isYemotRequest(req)) {
    console.warn('בקשת מצב אישי נדחתה — מקור לא מזוהה:', req.headers['user-agent'], clientIp(req));
    return res.status(403).type('text/plain; charset=utf-8').send('forbidden');
  }
  console.log('קו שינה — מצב אישי:', yemotKeyList(params) || '(בלי פרמטרים)');

  const phone = String(yemotGet(params, 'ApiPhone') || '').replace(/\D/g, '').slice(0, 20);
  const end = `&go_to_folder=${SLEEP_END_FOLDER}`;

  try {
    const user = await sleepService.getUserByPhone(phone);
    if (!user) {
      return yemotText(res, `id_list_message=t-המספר הזה אינו רשום במבצע${end}`);
    }

    // השם הפרטי בלבד — נוח יותר לקול, ופונה לבת כמו חברה
    const firstName = String(user.full_name || '').trim().split(/\s+/)[0] || 'החברה שלנו';
    const stats = await sleepService.getUserStats(user.id, 60);
    const parts = [`${greetingForNow()} ${firstName}`];

    if (!stats.totalNights) {
      parts.push('עוד אין לך דיווחים בקו, התקשרי שוב הלילה והקישי אחת כדי להתחיל');
    } else {
      // הלילה האחרון והרצף
      if (stats.lastNight?.bedtime) {
        parts.push(`הלילה האחרון שנרשם הוא שעה ${stats.lastNight.bedtime}`);
      }
      if (stats.streak > 0) {
        // "לילה אחד" ולא "אחד לילה"; מעל 1 — "שניים לילות", "חמישה לילות"
        const streakText = stats.streak === 1 ? 'לילה אחד' : `${numberInWords(stats.streak)} לילות`;
        parts.push(`יש לך רצף של ${streakText} בזמן`);
      } else {
        parts.push('הרצף נשבר לאחרונה, מחר מתחילים רצף חדש');
      }
      // הלילה הקרוב — האם כבר נרשמה
      if (stats.tonight?.bedtime) {
        parts.push(`הלילה כבר נרשמת, שעה ${stats.tonight.bedtime}, אפשר ללכת לישון בשקט`);
      } else {
        parts.push('עוד לא נרשמת הלילה, זכרי להקיש אחת לפני השינה');
      }
      // שעת השינה הממוצעת — תמיד כשקיים
      if (stats.averageBedtime) {
        parts.push(`שעת השינה הממוצעת שלך היא בערך ${stats.averageBedtime}`);
      }
      // אחוזי העמידה ביעד — רק כשיש באמת על מה לדבר
      if (stats.totalNights > 1) {
        parts.push(`עמדת ביעד ב ${numberInWords(stats.onTimeRate)} אחוז מהלילות`);
      }
    }

    // היעד שהוגדר במערכת — יופיע תמיד, כי היא צריכה לדעת לפני מה היא נמדדת
    const target = sleepService.minutesToTime(sleepService.bedtimeToMinutes(user.sleep_target_time));
    parts.push(`היעד שלך הוא שעה ${target}`);

    return yemotText(res, `id_list_message=t-${parts.join(', ')}${end}`);
  } catch (err) {
    console.error('שגיאה בקו השינה — מצב אישי:', err);
    return yemotText(res, `id_list_message=t-אירעה תקלה, נסי שוב בעוד רגע${end}`);
  }
}

// כל המפתחות שהגיעו מבחוץ — אך ורק כדי לתעד בלוג את התצורה של ימות.
function yemotKeyList(params) {
  return Object.entries(params)
    .filter(([key]) => key.toLowerCase() !== 'secret')
    .map(([key, value]) => `${key}=${String(value).slice(0, 40)}`)
    .join(' & ');
}

async function handleYemot(req, res) {
  const params = yemotParams(req);

  if (!isYemotRequest(req)) {
    console.warn('בקשת קו שינה נדחתה — מקור לא מזוהה:', req.headers['user-agent'], clientIp(req));
    return res.status(403).type('text/plain; charset=utf-8').send('forbidden');
  }

  // תיעוד התצורה בפועל — קריטי לאיבחון: אם ההקשה מגיעה בלי הספרות,
  // הרשימה כאן מראה בדיוק מה ימות שלחה ואיזה שם שדה השתמשה בו.
  console.log('קו שינה — בקשת ימות:', yemotKeyList(params) || '(בלי פרמטרים)');

  const callId = String(yemotGet(params, 'ApiCallId') || '').slice(0, 64);
  const phone = String(yemotGet(params, 'ApiPhone') || '').replace(/\D/g, '').slice(0, 20);
  if (!callId) {
    // בלי מזהה שיחה אין דרך למנוע כפילות — ממשיכים בלי אידמפוטנטיות
    console.warn('בקשת קו שינה ללא ApiCallId');
  }

  // אבחון בלי סודות: מה ימות שלחה בפועל בכל בקשה. מועבר לשמירת השיחה.
  const diagParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (key.toLowerCase() === 'secret') continue;
    diagParams[key] = String(value).slice(0, 60);
  }

  try {
    const existing = callId ? await getCallRecord(callId, phone) : null;

    // בקשה חוזרת אחרי שכבר ענינו — אותה תשובה בדיוק (at-least-once)
    if (existing?.response) {
      return yemotText(res, existing.response);
    }

    // הספרות מגיעות בשם שהוגדר בשדה הראשון של api_000. בפועל ימות משתמשת
    // בשם הזה כמו שהוא — לפעמים `Digit` (⇒ ApiDigit) ולפעמים `Time` (⇒ ApiTime).
    //
    // אבל בקריאה אמיתית מהשלוחה (לוג 2026-12-07) ימות שלחה:
    //   ApiExtension=1  ApiTime=1796652654
    // כלומר `ApiTime` אינו ההקשה אלא חותם זמן Unix (שניות מאז 1970), ואילו
    // `ApiExtension` הוא מספר השלוחה. בשלוחת דיווח אוטומטי יש הקשה אחת בלבד
    // והיא יכולה להיות רק "1", ולכן הגעה לשלוחה הזו = הבת הקישה 1.
    //
    // לכן: קודם פוסלים חותם זמן גס (10 ספרות ומעלה) מכל שם, ואם אין שעה
    // אמיתית אבל יש ApiExtension — זו הקשה בשלוחה הזו, והיא 1.
    let rawDigits;
    for (const name of ['ApiDigit', 'ApiTime', 'Api_000', 'api_000', 'Api000']) {
      const value = yemotGet(params, name);
      if (value === undefined || value === null) continue;
      const text = String(value).trim();
      if (!text) continue;
      // חותם זמן Unix: עשר ספרות ומעלה (בפועל ~1.7 מיליארד). הוא לא שעה.
      if (/^\d{10,}$/.test(text)) continue;
      rawDigits = text;
      break;
    }
    // אין שעה אמיתית, אבל ימות דיווחה שנכנסנו לשלוחה (השלוחה שהוגדרה כאן)
    const extension = yemotGet(params, 'ApiExtension');
    if (rawDigits === undefined && extension !== undefined && extension !== null && String(extension).trim() !== '') {
      rawDigits = '1';
    }
    const digits = rawDigits !== undefined && rawDigits !== null ? String(rawDigits).trim() : '';

    // דיווח אוטומטי: ההקשה ("1") אינה שעה חוקית — שעה מורכבת מלפחות ארבע
    // ספרות (למשל "2230") — ולכן "1" הוא אישור ההקשה, לא משנה אם ימות שלחה
    // אותו כ-ApiDigit, כ-ApiTime או בכל שם אחר. בלי זה, תצורה שבה השדה מוגדר
    // Time הייתה מקבלת "השעה שהוקשה אינה תקינה" על כל הקשה.
    if (digits === '1') {
      return handleAutoReport(req, res, callId, phone, digits, diagParams);
    }
    if (!digits) {
      // אין ספרות. זו הקריאה הראשונה: ימות שולחת אותה בכניסה לשלוחה,
      // לפני ההקשה. אסור לרשום כאן שינה — אחרת ההודעה "לילה טוב" נאמרת
      // לפני שהבתה הקישה. רק מבקשים להקיש 1. ההקשה תגיע כ-ApiDigit
      // בבקשה נפרדת (עם ApiCallId אחר), ושם השעה נרשמת.
      const response = buildPromptResponse();
      if (callId) await saveCallResponse(callId, null, null, response, 'prompt', diagParams);
      return yemotText(res, response);
    }

    const user = await sleepService.getUserByPhone(phone);
    if (!user) {
      const response = `id_list_message=t-המספר הזה אינו רשום במבצע&go_to_folder=${SLEEP_END_FOLDER}`;
      if (callId) await saveCallResponse(callId, null, null, response, 'unknown_phone', diagParams);
      return yemotText(res, response);
    }

    const result = await sleepService.markBedtime({
      userId: user.id,
      bedtime: digits,
      source: 'phone',
      targetMinutes: sleepService.bedtimeToMinutes(user.sleep_target_time),
    });

    let response;
    if (!result.ok) {
      // מסלול ההקשה: השעה עצמה הוקשה ולכן עלולה להיות מחוץ לחלון הלילה.
      response = `id_list_message=t-השעה שהוקשה אינה תקינה&go_to_folder=${SLEEP_END_FOLDER}`;
    } else {
      // הודעה קולית קצרה אחת. טקסט ב-t- חייב להיות בלי נקודה ובלי מקף.
      // פרטי הקריאה (שעה, רצף) מוצגים באתר, לא בשיחה.
      response = `id_list_message=t-נרשם, לילה טוב&go_to_folder=${SLEEP_END_FOLDER}`;
    }

    if (callId) await saveCallResponse(callId, user.id, result.sleepDate || null, response, 'done', diagParams);
    return yemotText(res, response);
  } catch (err) {
    console.error('שגיאה בקו השינה של ימות:', err);
    // תשובה קצרה ולא זורקת — כדי שהשיחה לא תיקטע בשקט
    return yemotText(res, `id_list_message=t-אירעה תקלה, נסי שוב בעוד רגע&go_to_folder=${SLEEP_END_FOLDER}`);
  }
}

// ---------- שלוחת דיווח אוטומטי: הקשה אחת מרשה את הרישום ----------

// הרעיון: השלוחה מוגדרת עם api_000 של הקשה אחת בלבד ("לחצי 1 כדי לרשום").
// הספרות שמגיעות הן '1', והיא לא שעה — לכן אין לתקף אותן כשעה, אלא לרשום
// את שעת השיחה (שעון ישראל) ולהחזיר את התשובה הקולית.
//
// שם הפונקציה הגיוני: התשלום היחיד שהתלמידה משלמת הוא הקשה אחת; השעה עצמה
// נלקחת מהשיחה. הודות למזהה השיחה (ApiCallId), חזרה נוספת לאותו לילה רק
// מעדכנת את הרשומה; הדדופליקציה עצמה נעשית ב-markBedtime לפי (user_id, sleep_date).
async function handleAutoReport(req, res, callId, phone, pressedDigit, diagParams) {
  // הערך שכבר זוהה כהקשה מועבר כפרמטר — אסור לקרוא אותו שוב בשם אחד בלבד
  // (ApiDigit), כי ימות עלולה לשלוח אותו בשם אחר (ApiTime / Api_000). הקריאה
  // השנייה הייתה מחזירה ריק ומחזירה את ההודעה במקום לרשום שינה.
  const pressed = String(
    pressedDigit !== undefined && pressedDigit !== null
      ? pressedDigit
      : yemotGet(yemotParams(req), 'ApiDigit') || ''
  ).trim();
  if (pressed !== '1') {
    const response = buildPromptResponse();
    if (callId) await saveCallResponse(callId, null, null, response, 'prompt', diagParams);
    return yemotText(res, response);
  }

  const user = await sleepService.getUserByPhone(phone);
  if (!user) {
    const response = `id_list_message=t-המספר הזה אינו רשום במבצע&go_to_folder=${SLEEP_END_FOLDER}`;
    if (callId) await saveCallResponse(callId, null, null, response, 'unknown_phone', diagParams);
    return yemotText(res, response);
  }

  const bedtime = sleepService.currentTimeDigits();
  const result = await sleepService.markBedtime({
    userId: user.id,
    bedtime,
    source: 'phone',
    targetMinutes: sleepService.bedtimeToMinutes(user.sleep_target_time),
  });

  // טקסט ב-t- חייב להיות בלי נקודה ובלי מקף (פורמט ימות)
  let response;
  if (!result.ok) {
    response = `id_list_message=t-אינו זמן דיווח שינה&go_to_folder=${SLEEP_END_FOLDER}`;
  } else {
    const stats = await getCallStats(user.id);
    response = `id_list_message=t-${stats}&go_to_folder=${SLEEP_END_FOLDER}`;
  }

  if (callId) await saveCallResponse(callId, user.id, result.sleepDate || null, response, 'done', diagParams);
  return yemotText(res, response);
}

// הנוסח אחרי ההקשה: ברכה, עידוד קצר, והנתונים האישיים שלה — השעה שנרשמה,
// ההשוואה לשבעת הימים הקודמים, הרצף ושיעור העמידה ביעד. כל המספרים מגיעים
// מהמסד ואינם מומצאים.
//
// חשוב: הטקסט נאמר בתוך פרמטר t- של ימות, ושם נקודה או מקף עלולים לחתוך
// את ההודעה. לכן סימן המינוס מוחלף תמיד במילים, ומספרים כמו "30" נכתבים
// במילים ("שלושים") — אין בו מקף.
async function getCallStats(userId) {
  const stats = await sleepService.getUserStats(userId, 60);
  const parts = ['לילה טוב'];

  // מספרים קטנים במילים — כדי שלא ייווצר מקף כמו ב-"30 הימים".
  const WORDS = ['אפס', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע', 'עשר'];
  const inWords = (n) => WORDS[n] || String(n);

  // עידוד לפי השיפור: חיובי ⇒ הקדימה, שלילי ⇒ איחרה, null ⇒ אין עדיין השוואה.
  // ההשוואה דורשת שתי תקופות של דיווחים; עד אז אין מה להשוות.
  if (stats.improvementMinutes === null) {
    parts.push('כל לילה שנרשם נחשב, ממשיכי ככה');
  } else {
    const minutes = Math.abs(stats.improvementMinutes);
    const hh = Math.floor(minutes / 60);
    const mm = minutes % 60;
    // "שעה" ביחיד, "שעתיים" בזוג, "שעות" מעבר לכך
    const hourWord = (n) => (n === 1 ? 'שעה' : n === 2 ? 'שעתיים' : `${n} שעות`);
    const amount = hh && mm ? `${hourWord(hh)} ו ${mm} דקות`
      : hh ? hourWord(hh)
        : `${mm} דקות`;
    // "ב" נחוץ לפני שם עצם ("ב שעה", "ב שעתיים") ולא לפני מספר
    // ("ב 45 דקות") — אחרת ההודעה נשמעת עילגת.
    const lead = hh ? 'ב ' : '';
    if (minutes === 0) {
      parts.push('בשבוע האחרון שמרת על אותה שעה בדיוק, כל הכבוד');
    } else if (stats.improvementMinutes > 0) {
      parts.push(`בשבוע האחרון הקדמת את שעת השינה ${lead}${amount} לעומת השבוע שלפני, כל הכבוד`);
    } else {
      parts.push(`בשבוע האחרון נרדמת ${amount} אחרי השבוע שלפני, מחר עוד תתפסי את הקצב`);
    }
  }

  // השעה של הלילה הזה — קיימת תמיד כשהדיווח הצליח
  if (stats.tonight?.bedtime) {
    parts.push(`הלילה נרשמה שעת שינה ${stats.tonight.bedtime}`);
  }
  // רצף ושיעור הצלחה נאמרים רק כשיש איתם מספר אמיתי
  if (stats.streak > 0) {
    parts.push(`יש לך רצף של ${stats.streak} ${stats.streak === 1 ? 'לילה' : 'לילות'} בזמן`);
  }
  if (stats.totalNights > 1) {
    parts.push(`ב ${inWords(30)} הימים האחרונים עמדת ביעד ב ${stats.onTimeRate} אחוז מהלילות`);
  }

  return parts.join(', ');
}

// ימות יכולה לשלוח POST (api_url_post=yes) או GET. שני המסלולים לאותו מטפל.
router.post('/yemot', handleYemot);
router.get('/yemot', handleYemot);

// שלוחת "מה המצב שלי" — הקראה בלבד, בלי הקשה ובלי רישום.
router.post('/yemot/status', handleStatus);
router.get('/yemot/status', handleStatus);

module.exports = router;
