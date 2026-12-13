// צינתוק יוצא בקו ימות המשיח — "תזכורת ללכת לישון" מתוך רשימת צינתוק חינמית.
//
// למה רשימה ולא מספר: RunTzintuk עם מספר מפורש עולה 0.1 יחידה לשיחה, אבל
// קריאה מרשימת צינתוקים חינמית (tzl:XX) אינה מחייבת. לכן כל חלון חצי-שעה
// הוא רשימה בפני עצמה, והמשתתפות נרשמות לרשימה דרך הקו.
//
// משתני סביבה (כולם בצד השרת בלבד — אסור שיגיעו לדפדפן, לקובץ בריפו או ללוג):
//  YEMOT_TZINTUK_ENABLED     true/false — המתג הראשי
//  YEMOT_API_TOKEN           טוקן API קבוע מ"חומת אש", או "<מספר>:<סיסמה>"
//  YEMOT_TZINTUK_CALLER_ID   המספר שממנו יוצאת השיחה (הקו של המערכת)
//  YEMOT_TZINTUK_LISTS       מיפוי חלון→רשימה, למשל "1=101,2=102,3=103"
//  YEMOT_API_BASE            אופציונלי, ברירת מחדל https://www.call2all.co.il/ym/api

const API_BASE = (process.env.YEMOT_API_BASE || 'https://www.call2all.co.il/ym/api').replace(/\/+$/, '');
const ENABLED = String(process.env.YEMOT_TZINTUK_ENABLED || '').toLowerCase() === 'true';
const TOKEN = String(process.env.YEMOT_API_TOKEN || '').trim();
const CALLER_ID = String(process.env.YEMOT_TZINTUK_CALLER_ID || '').trim();
const REQUEST_TIMEOUT_MS = 15000;

// מספר החלונות הקבועים בתכנון: 22:30, 23:00, ... 04:00.
const SLOT_COUNT = 12;
const NO_REMINDER_SLOT = 13;

// ממיר מספר ישראלי לפורמט הבינלאומי (972...) כפי שימות מצפה לו.
function toInternational(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('972')) return digits;
  if (digits.startsWith('0')) return `972${digits.slice(1)}`;
  return digits;
}

// מיפוי "1=101,2=102" → Map. ערכים לא חוקיים מדולגים בשקט; החלון שנשאר
// בלי רשימה פשוט לא ישלח צינתוק, והמתזמן ירשום את זה ביומן.
function parseLists(spec) {
  const map = new Map();
  for (const part of String(spec || '').split(',')) {
    const [slot, list] = part.split('=').map((s) => String(s || '').trim());
    const slotNum = Number(slot);
    if (!Number.isInteger(slotNum) || slotNum < 1 || slotNum > SLOT_COUNT) continue;
    if (!/^\d+$/.test(list)) continue;
    map.set(slotNum, list);
  }
  return map;
}

const LISTS = parseLists(process.env.YEMOT_TZINTUK_LISTS);

function isEnabled() {
  return ENABLED && Boolean(TOKEN) && Boolean(CALLER_ID);
}

function isConfigured() {
  return isEnabled() && LISTS.size > 0;
}

// אילו חלונות מוכנים לשליחה — לתצוגה למנהלת ולאבחון.
function configuredSlots() {
  return [...LISTS.keys()].sort((a, b) => a - b);
}

function listIdForSlot(slot) {
  return LISTS.get(Number(slot)) || null;
}

// שולח צינתוק אחד לכל מי שרשומה ברשימה של החלון.
// מחזיר { ok, detail, skipped? } — לא זורק, כי חלון שנכשל לא אמור לעצור
// את שאר החלונות של הלילה.
async function sendListTzintuk(slot) {
  const listId = listIdForSlot(slot);
  if (!listId) return { ok: false, detail: `אין רשימת צינתוק מוגדרת לחלון ${slot}` };
  if (!isEnabled()) return { ok: false, detail: 'צינתוק יוצא אינו מוגדר בשרת (חסר טוקן או מספר שולח)' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE}/RunTzintuk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: TOKEN },
      body: JSON.stringify({
        token: TOKEN,
        phones: `tzl:${listId}`,
        callerId: CALLER_ID,
      }),
      signal: controller.signal,
    });

    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, detail: `תשובה שאינה JSON (HTTP ${response.status}): ${text.slice(0, 120)}` };
    }

    if (data.responseStatus !== 'OK') {
      const message = data.message ? ` (${data.message})` : '';
      return { ok: false, detail: `ימות השיבה ${data.responseStatus}${message}` };
    }

    // גוף התשובה כולל את היחידות ובקודי השגיאה של בשיחות בודדות — שומרים
    // אותו מקוצר, בלי הטוקן.
    const summary = [
      `verifyCode=${data.verifyCode ?? '-'}`,
      `calls=${data.callsCount ?? '-'}`,
      `biling=${data.biling ?? '-'}`,
      data.errors ? `errors=${JSON.stringify(data.errors).slice(0, 120)}` : null,
    ].filter(Boolean).join(', ');

    return { ok: true, detail: `רשימה ${listId}: ${summary}` };
  } catch (err) {
    const detail = err.name === 'AbortError' ? 'פסק זמן בבקשה לימות' : err.message;
    return { ok: false, detail };
  } finally {
    clearTimeout(timer);
  }
}

// ── תאימות לאחור ───────────────────────────────────────────────────────────
// הקוד הישן חייג למספר בודד. המסלול הזה נשאר כדי לא לשבור ייבוא קיים,
// אבל הוא עובר דרך רשימה של חלון בודד בלבד, ולכן לא משמש את מתזמן הלילה.
// TODO: להסיר אחרי המעבר המלא ל-routes/sleep.js החדש.
async function sendReminderCall(phone) {
  const to = toInternational(phone);
  if (!to) return { ok: false, detail: 'אין מספר טלפון תקין' };
  if (!isEnabled()) return { ok: false, detail: 'צינתוק יוצא אינו מוגדר בשרת' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE}/RunTzintuk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: TOKEN },
      body: JSON.stringify({ token: TOKEN, phones: to, callerId: CALLER_ID }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!data || data.responseStatus !== 'OK') {
      return { ok: false, detail: `ימות השיבה ${data ? data.responseStatus : 'לא-JSON'}` };
    }
    return { ok: true, detail: `calls=${data.callsCount ?? '-'}, biling=${data.biling ?? '-'}` };
  } catch (err) {
    const detail = err.name === 'AbortError' ? 'פסק זמן בבקשה לימות' : err.message;
    return { ok: false, detail };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  sendListTzintuk,
  sendReminderCall,
  isEnabled,
  isConfigured,
  configuredSlots,
  listIdForSlot,
  toInternational,
  SLOT_COUNT,
  NO_REMINDER_SLOT,
};
