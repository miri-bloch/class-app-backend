// קריאת רשימות הצינתוקים החינמיות מתוך מערכת ימות.
//
// הרצה חד-פעמית, מתוך השרת או מהמחשב המקומי:
//   YEMOT_API_TOKEN="<SYSTEM>:<PASSWORD>" node scripts/yemot-list-lists.js
//
// מה הסקריפט עושה: שולח TzintukimListManagement עם action=getlists ומדפיס
// את שמות הרשימות ומספר המנויים בכל אחת. הוא לא מבצע צינתוק, לא משנה דבר,
// ולא מדפיס את הטוקן לשום מקום.
//
// הטוקן נקרא אך ורק ממשתנה הסביבה — לא מארגומנט (ארגומנטים נשמרים בהיסטוריית
// הפקודה), לא מקובץ בריפו, ולא מודפס במקרה של שגיאה. אם הוא חסר — יציאה מיידית.

const API_BASE = process.env.YEMOT_API_BASE || 'https://www.call2all.co.il/ym/api';
const REQUEST_TIMEOUT_MS = 15000;

// מסיר ערכי טוקן מכל מחרוזת שיוצאת למסך, כך ששגיאה לא תדליף אותו.
function scrub(text, token) {
  const s = String(text || '');
  return token ? s.split(token).join('<טוקן מוסתר>') : s;
}

async function main() {
  const token = String(process.env.YEMOT_API_TOKEN || '').trim();
  if (!token) {
    console.error('חסר YEMOT_API_TOKEN. הרצה: YEMOT_API_TOKEN="<SYSTEM>:<PASSWORD>" node scripts/yemot-list-lists.js');
    process.exitCode = 1;
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  const bodyToken = token;
  const headerToken = token;
  const requestBody = JSON.stringify({ token: bodyToken, action: 'getlists' });

  let data;
  try {
    const response = await fetch(`${API_BASE}/TzintukimListManagement`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // הטוקן בכותרות ובגוף — שניהם אותו ערך. כך הבקשה עובדת גם אם
        // אחת הדרכים לא נתמכת במתודה הזו, ולא נוצרת סתירה פנימית.
        authorization: headerToken,
      },
      body: requestBody,
      signal: controller.signal,
    });

    const text = await response.text();
    try {
      data = JSON.parse(text);
    } catch {
      console.error(`התקבלה תשובה שאינה JSON (HTTP ${response.status}):`, scrub(text.slice(0, 300), token));
      process.exitCode = 1;
      return;
    }
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'הבקשה חרגה מזמן ההמתנה' : err.message;
    console.error('הקריאה נכשלה:', scrub(reason, token));
    process.exitCode = 1;
    return;
  } finally {
    clearTimeout(timer);
  }

  // EXCEPTION עם IllegalArgumentException = ימות קיבלו בקשה תקינה-לכאורה
  // אך לא הצליחו לעכל משהו. קורה כשהובאו שני ערכים שונים לטוקן: אחד
  // בכותרת authorization ואחד בגוף. לכן השוואה בין השניים מסגירה את הבעיה
  // בלי להדפיס את הטוקן עצמו.
  if (data.responseStatus === 'EXCEPTION') {
    console.error('');
    console.error('--- פרטים לאבחון (ללא הטוקן עצמו) ---');
    console.error('אורך הטוקן:', token.length);
    console.error('יש נקודתיים בטוקן:', token.includes(':'));
    console.error('שני החלקים לא ריקים:', token.split(':').every((p) => p.trim().length > 0));
    console.error('המספר מתחיל ב-0:', token.split(':')[0].startsWith('0'));
    console.error('מספר הספרות במספר המערכת:', token.split(':')[0].length);
    console.error('יש רווחים/רווחים בתחילת או בסוף:', token !== token.trim());
    console.error('יש תווי CR/LF:', /[\r\n]/.test(token));
  }

  if (data.responseStatus !== 'OK') {
    // מדפיסים את כל שדות התשובה (חוץ מהטוקן, שכבר מוסתר) — לא רק status ו-message.
    // ימות מחזירים לפעמים את סיבת הכשל בשדה אחר, או נותנים קוד שגיאה מספרי,
    // ובלעדיו אי אפשר לדעת מה בדיוק נכשל.
    const { token: _ignored, ...rest } = data;
    console.error('ימות השיבה:', scrub(JSON.stringify(rest, null, 2), token));
    if (data.message === 'MFA_REQUIRED') {
      console.error('');
      console.error('המערכת מוגנת באימות דו-שלבי. שלוש דרכים לפתור:');
      console.error('  1. למחוק עכשיו את האימות הדו-שלבי בהגדרות המערכת, לבדוק שהכל עובד, ולהחזירו אחר כך.');
      console.error('  2. להוסיף את כתובת ה-IP של השרת ל"כתובות IP לבנות" (ניהול אימות דו-שלבי בימות).');
      console.error('  3. לבצע אימות בפועל: שלחו שיחה (action=SendCode), ואז את 4 הספרות (action=VerifyCode).');
      console.error('     את זה צריך לעשות בכל חיבור חדש — ולכן זה מתאים לבדיקה חד-פעמית, לא לשרת שרץ לבד.');
    }
    process.exitCode = 1;
    return;
  }

  const lists = Array.isArray(data.lists) ? data.lists : [];
  if (lists.length === 0) {
    console.log('לא נמצאו רשימות צינתוקים במערכת.');
    return;
  }

  console.log('רשימות הצינתוקים החינמיות:');
  console.log('');
  console.log('מספר הרשימה  |  מספר מנויים');
  console.log('-------------|-------------');
  for (const item of lists) {
    console.log(`${String(item.listName).padEnd(12)} |  ${item.subscribers}`);
  }
}

main();
