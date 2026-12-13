// בדיקת מהירות של מערכת ימות: האם מודול הצינתוקים החינמיים זמין.
//
// הרצה (משתני הסביבה כבר מוגדרים ב-setx):
//   node scripts/yemot-probe.js
//
// הקריאה היא קריאה בלבד: GetSession מחזיר פרטי מערכת, ו-TzintukimListManagement
// עם getlists מחזיר את רשימות הצינתוקים. שום דבר לא נשלח ולא משתנה.

const API_BASE = process.env.YEMOT_API_BASE || 'https://www.call2all.co.il/ym/api';
const TIMEOUT_MS = 20000;

async function call(command, body, token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE}/${command}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: token },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    try {
      return { http: response.status, data: JSON.parse(text) };
    } catch {
      return { http: response.status, data: null, raw: text.slice(0, 200) };
    }
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const token = `${process.env.YEMOT_NUMBER || ''}:${process.env.YEMOT_PASSWORD || ''}`.trim();
  if (!process.env.YEMOT_NUMBER || !process.env.YEMOT_PASSWORD) {
    console.error('חסרים YEMOT_NUMBER / YEMOT_PASSWORD במשתני הסביבה.');
    process.exitCode = 1;
    return;
  }

  console.log('=== GetSession ===');
  const session = await call('GetSession', { token }, token);
  console.log('HTTP:', session.http);
  if (!session.data) {
    console.log('תשובה לא-JSON:', session.raw);
  } else {
    console.log('responseStatus:', session.data.responseStatus);
    // שדות מזהים בלבד — לא מדפיסים סיסמאות או טוקנים גם אם ימות מחזירים אותם.
    const safe = ['username', 'systemNumber', 'customerName', 'email', 'extension', 'customerId', 'isActive', 'totalUnits', 'balance'];
    for (const key of safe) {
      if (session.data[key] !== undefined) console.log(`  ${key}:`, session.data[key]);
    }
    console.log('  שאר השדות:', Object.keys(session.data).filter((k) => !safe.includes(k) && !/pass|token/i.test(k)).join(', '));
  }

  console.log('');
  console.log('=== TzintukimListManagement / getlists ===');
  const lists = await call('TzintukimListManagement', { token, action: 'getlists' }, token);
  console.log('HTTP:', lists.http);
  if (!lists.data) {
    console.log('תשובה לא-JSON:', lists.raw);
  } else {
    console.log('responseStatus:', lists.data.responseStatus);
    if (lists.data.responseStatus === 'OK') {
      const arr = Array.isArray(lists.data.lists) ? lists.data.lists : [];
      console.log('מספר רשימות:', arr.length);
      for (const item of arr) console.log(`  ${item.listName} — ${item.subscribers} מנויים`);
    } else {
      console.log('message:', lists.data.message);
    }
  }
}

main().catch((err) => {
  console.error('שגיאה כללית:', err.message);
  process.exitCode = 1;
});
