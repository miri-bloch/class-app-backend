// צינתוק יוצא בקו ימות המשיח — "תזכורת ללכת לישון" בשעה שהמשתתפת בחרה.
//
// שני מצבי הפעלה, כדי שהפרויקט יעבוד גם לפני שנפתח חשבון ימות יוצא:
//  • YEMOT_OUTBOUND_ENABLED=true  — שיחה אמיתית דרך ה-API של ימות.
//  • כבוי (ברירת מחדל)            — "מצב יבש": נרשם ביומן לכל דבר ועניין,
//    אבל לא מחייגים. כך אפשר לבדוק את כל הזרימה בלי להוציא שיחות.
//
// משתני סביבה:
//  YEMOT_OUTBOUND_ENABLED   true/false
//  YEMOT_OUTBOUND_ENDPOINT  כתובת ה-API המלאה אצל ימות (כולל הטוקן, אם נדרש)
//  YEMOT_OUTBOUND_SOURCE    מספר השולח (השלוחה שממנה יוצאת השיחה)

const ENABLED = String(process.env.YEMOT_OUTBOUND_ENABLED || '').toLowerCase() === 'true';
const ENDPOINT = process.env.YEMOT_OUTBOUND_ENDPOINT || '';
const SOURCE = process.env.YEMOT_OUTBOUND_SOURCE || '';
const REQUEST_TIMEOUT_MS = 10000;

// ממיר מספר ישראלי לפורמט הבינלאומי (972...) כפי שימות מצפה לו.
function toInternational(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('972')) return digits;
  if (digits.startsWith('0')) return `972${digits.slice(1)}`;
  return digits;
}

// האם בכלל לנסות לחייג: כבוי לגמרי (אין הרשאה), או כבוי-אבל-מדומה.
function isEnabled() {
  return ENABLED;
}

function isDryRun() {
  return ENABLED && (!ENDPOINT || !SOURCE);
}

function isConfigured() {
  return ENABLED && Boolean(ENDPOINT) && Boolean(SOURCE);
}

// שולח צינתוק אחד. מחזיר { ok, detail } — לא זורק, כי כישלון של משתמשת
// אחת לא אמור לעצור את הצינתוקים של האחרות בלילה.
async function sendReminderCall(phone) {
  const to = toInternational(phone);
  if (!to) return { ok: false, detail: 'אין מספר טלפון תקין' };

  if (isDryRun()) {
    // מצב ייבוש: היומן מתמלא כאילו נשלח, כדי שאפשר לבדוק את כל הזרימה —
    // אבל אף שיחה לא יוצאת, והתיאור אומר זאת במפורש.
    return { ok: true, detail: 'מצב ייבוש — לא בוצעה שיחה בפועל' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const url = new URL(ENDPOINT);
    url.searchParams.set('to', to);
    url.searchParams.set('source', SOURCE);
    const response = await fetch(url, { method: 'GET', signal: controller.signal });
    const text = (await response.text()).slice(0, 200);
    if (!response.ok) {
      return { ok: false, detail: `HTTP ${response.status}: ${text}` };
    }
    return { ok: true, detail: text };
  } catch (err) {
    const detail = err.name === 'AbortError' ? 'פסק זמן בבקשה לימות' : err.message;
    return { ok: false, detail };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { sendReminderCall, isEnabled, isDryRun, isConfigured, toInternational };
