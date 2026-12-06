// מדמה שיחה נכנסת של ימות המשיח לשלוחת השינה — בלי טלפון ובלי ימות.
//
// שימוש (השרת צריך לרוץ, והמסד צריך להיות מחובר):
//   node scripts/simulate-yemot.js <מספר טלפון>
//   node scripts/simulate-yemot.js <מספר טלפון> --typed 2230
//   node scripts/simulate-yemot.js <מספר טלפון> --url https://example.com
//
// מה זה בודק:
//   • ברירת מחדל — שלוחת דיווח אוטומטי: שולח ApiDigit=1, ומצפה שהשרת רושם
//     את שעת השיחה. מריץ פעמיים עם אותו ApiCallId ומוודא שהתשובה חזהה (אידמפוטנטיות).
//   • --typed <HHMM> — שלוחת ההקשה הידנית הוותיקה (ApiTime).
//
// Secret: נקרא מ-SLEEP_PHONE_SECRET (משתנה סביבה או .env).
// לטובת משתמשות: "מספר טלפון" — רק הספרות, למשל 0501234567.

const path = require('path');

// טוען .env בלי תלות חיצונית — כמו שהפרויקט עושה במקומות אחרים.
try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) { /* dotenv אופציונלי */ }

const PHONE_SECRET = process.env.SLEEP_PHONE_SECRET || '';
const BASE_URL = (process.env.SIMULATE_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');

function parseArgs(argv) {
  const args = { phone: '', typed: null, url: BASE_URL };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--typed') { args.typed = String(argv[++i] || ''); continue; }
    if (argv[i] === '--url') { args.url = String(argv[++i] || BASE_URL).replace(/\/$/, ''); continue; }
    rest.push(argv[i]);
  }
  args.phone = (rest[0] || '').replace(/\D/g, '');
  return args;
}

function buildForm(callId, phone, extra) {
  const form = new URLSearchParams({
    ApiCallId: callId,
    ApiPhone: phone,
    ...extra,
  });
  if (PHONE_SECRET) form.set('secret', PHONE_SECRET);
  return form;
}

async function callYemot(url, form) {
  const res = await fetch(`${url}/api/sleep/yemot`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'yemot-playground/simulator',
    },
    body: form.toString(),
  });
  const text = await res.text();
  return { status: res.status, text: text.trim() };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.phone) {
    console.error('שימוש: node scripts/simulate-yemot.js <מספר טלפון> [--typed 2230] [--url https://example.com]');
    process.exitCode = 1;
    return;
  }
  if (!PHONE_SECRET) {
    console.warn('שים לב: SLEEP_PHONE_SECRET לא מוגדר — השרת עלול לדחות את הבקשה אם הוא דורש סוד.');
  }

  // מזהה שיחה ייחודי לכל הרצה — "שיחה חדשה"
  const callId = `sim-${Date.now()}`;
  const extra = args.typed ? { ApiTime: args.typed } : { ApiDigit: '1' };

  console.log(`→ ${args.url || BASE_URL}/api/sleep/yemot  (${args.typed ? `ApiTime=${args.typed}` : 'ApiDigit=1'})`);

  const first = await callYemot(args.url, buildForm(callId, args.phone, extra));
  console.log(`סטטוס: ${first.status}`);
  console.log(`תשובה: ${first.text}`);

  // אותה שיחה שוב — ימות שולחת לפעמים את הבקשה יותר מפעם אחת
  const second = await callYemot(args.url, buildForm(callId, args.phone, extra));
  const identical = first.text === second.text && first.status === second.status;
  console.log(`בדיקת חזרה על אותה בקשה: ${identical ? 'זהה ✓' : 'שונה ✗'}`);
  if (!identical) process.exitCode = 1;

  if (first.text.startsWith('id_list_message=') === false && first.text !== 'noop') {
    console.warn('שים לב: התשובה אינה בפורמט של ימות — ימות עשויה לדווח "אין מענה משרת API".');
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('הסימולציה נכשלה:', err.message);
  process.exitCode = 1;
});
