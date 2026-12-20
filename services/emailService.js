require('dotenv').config();

// פונקציית עזר כללית לשליחת מייל דרך Brevo
async function sendBrevoEmail(toEmail, subject, htmlContent) {
  await sendEmail(toEmail, subject, htmlContent);
}

function createBrevoEmail({ toEmail, subject, htmlContent, attachments }) {
  const recipients = Array.isArray(toEmail) ? toEmail : [toEmail];
  return {
    sender: { name: 'HighCode System', email: process.env.SENDER_EMAIL || process.env.EMAIL_USER },
    to: recipients.map(email => ({ email })),
    subject,
    htmlContent,
    ...(attachments && attachments.length ? { attachment: attachments } : {}),
  };
}

// שגיאה המסומנת כשגיאת שירות המייל — כך המסלולים יכולים להחזיר הודעה ברורה
// במקום "שגיאה כללית", בלי לחשוף את פרטי השגיאה של Brevo למשתמשת.
function createEmailError(message, status) {
  const err = new Error(message);
  err.isEmailError = true;
  if (status) err.status = status;
  return err;
}

// פסק-זמן לבקשה מול Brevo. 30 שניות התגלו כקצרות מדי: שליחת קובץ מצורף
// דורשת העלאה של הקובץ כולו לבריבו, ולפני כן כבר הורדנו אותו מהדרייב.
// על Render החינמי (מעבד איטי במיוחד) כל התהליך יחד חצה את תקרת 100
// השניות של Cloudflare שיושב מול Render — ואז המשתמשת קיבלה 502 Bad Gateway
// **במקום** ההודעה האמיתית שהשרת החזיר, כי התשובה כבר לא הספיקה לחזור.
// פסק-זמן ארוך יותר משאיר את הכשל אצלנו, עם ההודעה הנכונה.
const BREVO_TIMEOUT_MS = Number(process.env.BREVO_TIMEOUT_MS) || 90000;

async function sendEmail(toEmail, subject, htmlContent, attachments) {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) {
    // בלי מפתח אין טעם לפנות ל-Brevo — הוא יחזיר 401 ונבזבז זמן.
    console.error('BREVO_API_KEY חסר או ריק — לא ניתן לשלוח מייל.');
    throw createEmailError('שירות המייל אינו מוגדר כרגע (חסר מפתח API)', 503);
  }

  const senderEmail = (process.env.SENDER_EMAIL || process.env.EMAIL_USER || '').trim();
  if (!senderEmail) {
    console.error('SENDER_EMAIL חסר — לא ניתן לשלוח מייל.');
    throw createEmailError('שירות המייל אינו מוגדר כרגע (חסרה כתובת שולח)', 503);
  }

  let response;
  try {
    response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(createBrevoEmail({ toEmail, subject, htmlContent, attachments })),
      signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
    });
  } catch (err) {
    // תקלת רשת / פסק זמן — לא הגענו ל-Brevo בכלל
    console.error('שגיאת תקשורת מול Brevo:', err.message);
    throw createEmailError('לא הצלחנו להתחבר לשירות המייל. נסי שוב בעוד רגע.', 502);
  }

  if (!response.ok) {
    let errorText = '';
    try {
      errorText = await response.text();
    } catch (_) { /* גוף השגיאה לא חובה */ }
    console.error(`Brevo API error (${response.status}): ${errorText}`);

    if (response.status === 401 || response.status === 403) {
      throw createEmailError('מפתח המייל אינו תקף — יש לפנות למנהלת המערכת', 502);
    }

    // 400 מבריבו אינו תקלת שרת — זו בקשה שהשירות סירב לקבל, בדרך כלל
    // סוג קובץ שאינו נתמך. חשוב לשמור על 400 ולא להפוך אותו ל-502:
    // 502 מסמן תקלה זמנית של השירות, ואם נחזיר אותו על קלט קבוע-ושגוי
    // המשתמשת תנסה שוב ושוב בלי סוף. בנוסף מזהים את סיבת הסירוב עצמה,
    // כי "invalid_parameter" בלבד לא אומר למשתמשת מה לתקן.
    if (response.status === 400) {
      const unsupportedFormat = /unsupported file format:\s*([\w+.-]+)/i.exec(errorText);
      if (unsupportedFormat) {
        const format = unsupportedFormat[1].toLowerCase();
        throw createEmailError(
          `שירות המייל אינו תומך בשליחת קבצים מסוג ${format} כקובץ מצורף. אפשר להוריד את הקובץ מהאתר במקום לשלוח אותו במייל.`,
          400
        );
      }
      throw createEmailError('שירות המייל סירב לקבל את הקובץ המצורף. נסי קובץ אחר.', 400);
    }

    throw createEmailError(`שירות המייל החזיר שגיאה (${response.status})`, 502);
  }

  return response.json();
}

// תבנית מעטפת כללית אחידה לכל מיילי המערכת לפי עיצוב הלוגו והכרטיס המדויק
function getBaseEmailTemplate(subtitleText, contentHtml) {
  return `
    <div dir="rtl" style="background-color: #050508; color: #ffffff; font-family: 'Heebo', Arial, sans-serif; padding: 40px 15px; text-align: center;">
      <div style="max-width: 600px; margin: auto;">
        
        <!-- לוגו המערכת בצבעי הטורקיז והסגול -->
        <div style="margin-bottom: 30px;">
          <h1 style="margin: 0; font-size: 28px; font-weight: 900; letter-spacing: 1px; line-height: 1;">
            <span style="display: inline-block; background: linear-gradient(135deg, #22d3ee, #c084fc); color: #050508; font-size: 13px; letter-spacing: 0; padding: 7px 6px 5px; border-radius: 7px; vertical-align: middle; margin-left: 8px;">HC</span><span style="color: #ffffff;">HIGH</span><span style="color: #22d3ee;">CODE</span>
          </h1>
          <p style="color: #64748b; font-size: 11px; margin: 6px 0 0 0; text-transform: uppercase; letter-spacing: 3px; font-weight: bold;">${subtitleText}</p>
        </div>

        <!-- כרטיס זכוכית מרכזי ממוורכז ומעוצב -->
        <div style="background-color: #0b0b12; border: 1px solid rgba(34, 211, 238, 0.25); border-radius: 14px; padding: 35px 25px; margin-bottom: 25px; text-align: center; box-shadow: 0 4px 25px rgba(0,0,0,0.6);">
          ${contentHtml}
        </div>

        <!-- פוטר מערכת עם קישור כניסה לאתר -->
        <div style="border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 20px;">
          <p style="font-size: 11px; color: #64748b; margin: 0 0 14px 0;">M BLOCH - HighCode © כל הזכויות שמורות</p>
          <a href="https://class-app-backend.onrender.com" target="_blank" rel="noopener"
             style="display: inline-block; background: linear-gradient(135deg, #22d3ee, #c084fc); color: #050508; text-decoration: none; font-weight: bold; font-size: 13px; padding: 11px 26px; border-radius: 8px; letter-spacing: 0.5px;">
            🔗 כניסה למערכת HighCode
          </a>
          <p style="font-size: 11px; color: #64748b; margin: 12px 0 0 0;">הקישור יעביר אותך ישירות לכניסה לכל מערכות הכיתה</p>
        </div>

      </div>
    </div>
  `;
}

async function sendBrandedEmail(toEmail, subject, subtitleText, contentHtml) {
  await sendEmail(toEmail, subject, getBaseEmailTemplate(subtitleText, contentHtml));
}

// שליחת מייל מעוצב עם קובץ מצורף (למשל קובץ שיעור שנשלח למשתמשת).
async function sendBrandedEmailWithAttachment(toEmail, subject, subtitleText, contentHtml, { buffer, name, mimeType }) {
  if (!buffer || !name) throw new Error('חסר קובץ מצורף לשליחה');
  const attachments = [{
    content: buffer.toString('base64'),
    name,
    ...(mimeType ? { type: mimeType } : {}),
  }];
  await sendEmail(toEmail, subject, getBaseEmailTemplate(subtitleText, contentHtml), attachments);
}

// 1. מייל איפוס סיסמה — שולח קוד בן 4 ספרות לאימות זהות, לפני הגדרת
// סיסמה חדשה. הסיסמה עצמה לא מוחלפת כאן: השרת שומר את גיבוב הקוד בלבד,
// והקוד פוקע אחרי רבע שעה ובשימוש ראשון.
async function sendPasswordResetEmail(toEmail, userName, code, ttlMinutes = 15) {
  const content = `
    <div style="font-size: 20px; font-weight: bold; color: #22d3ee; margin-bottom: 20px;">
      איפוס סיסמה למערכת 🔐
    </div>
    <div style="font-size: 15px; color: #cbd5e1; margin-bottom: 8px;">
      שלום ${escapeHtml(userName)},
    </div>
    <div style="font-size: 14px; color: #94a3b8; margin-bottom: 25px;">
      הוגשה בקשה לאיפוס סיסמת הגישה למערכת שלך. הנה קוד האימות בן 4 הספרות:
    </div>
    <div style="display: inline-block; background: rgba(34, 211, 238, 0.05); border: 2px dashed #22d3ee; padding: 12px 30px; border-radius: 10px; font-size: 24px; font-weight: bold; color: #22d3ee; margin-bottom: 25px; letter-spacing: 4px;">
      ${escapeHtml(code)}
    </div>
    <div style="font-size: 12px; color: #64748b;">
      הזיני את הקוד באתר ותוכלי לבחור סיסמה חדשה. הקוד תקף ל-${Number(ttlMinutes)} דקות בלבד,
      ושימוש חד-פעמי. אם לא ביקשת איפוס — אפשר להתעלם מהמייל; הסיסמה הקיימת לא השתנתה.
    </div>
  `;

  await sendBrevoEmail(
    toEmail,
    '🔐 איפוס סיסמה - HighCode',
    getBaseEmailTemplate('PASSWORD RESET', content)
  );
}

// 2. מייל עדכון שיעורי בית מעוצב במרכז
async function sendHomeworkDigest(toEmail, userName, assignments, examReminder = '') {
  if ((!assignments || assignments.length === 0) && !examReminder) return;

  const assignmentListHtml = (assignments || []).map(a => `
    <div style="background: rgba(255,255,255,0.03); border: 1px solid rgba(34,211,238,0.2); padding: 12px; border-radius: 8px; margin-bottom: 12px; text-align: right;">
      <strong style="color: #ffffff; font-size: 15px;">${a.title}</strong> <span style="color: #22d3ee; font-size: 13px;">(${a.subject})</span><br/>
      <span style="color: #94a3b8; font-size: 12px;">תאריך הגשה: ${new Date(a.due_date).toLocaleDateString('he-IL')}</span>
    </div>
  `).join('');

  const content = `
    <div style="font-size: 20px; font-weight: bold; color: #22d3ee; margin-bottom: 15px;">
      שלום ${userName}, מה חדש בשיעורי הבית? 📚
    </div>
    <div style="font-size: 14px; color: #cbd5e1; margin-bottom: 20px;">
      הנה ריכוז המטלות הפעילות הממתינות לך:
    </div>
    ${examReminder ? `<div style="background: rgba(192,132,252,0.12); border-right: 4px solid #c084fc; padding: 12px; margin-bottom: 18px; text-align: right; color: #e9d5ff;">📣 ${examReminder}</div>` : ''}
    <div style="max-width: 450px; margin: auto;">
      ${assignmentListHtml || '<div style="font-size: 14px; color: #94a3b8;">אין מטלות שמועד ההגשה שלהן מחר.</div>'}
    </div>
  `;

  await sendBrevoEmail(
    toEmail,
    '🔔 עדכון שיעורי בית ומטלות קרובות',
    getBaseEmailTemplate('HOMEWORK NOTIFICATION', content)
  );
}

// 3. מייל תורנות חלב מעוצב במרכז
async function sendMilkDutyEmail(toEmail, userName) {
  const content = `
    <div style="font-size: 20px; font-weight: bold; color: #22d3ee; margin-bottom: 15px;">
      שלום ${userName}, הגיע תורך בתורנות החלב! 🥛
    </div>
    <div style="font-size: 14px; color: #cbd5e1; line-height: 1.6;">
      התור הקודם הושלם בהצלחה, כעת עליך לדאוג לרכש החלב עבור הכיתה.
    </div>
  `;

  await sendBrevoEmail(
    toEmail,
    '🥛 תורנות חלב - HighCode',
    getBaseEmailTemplate('MILK DUTY NOTIFICATION', content)
  );
}

// ---------- מבצע השינה המוקדמת ----------

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const SLEEP_TILES_HTML = (count, reported) => `
  <div style="text-align: center;">
    <div style="display: inline-block; margin: 0 8px 12px;">
      <div style="font-size: 26px; font-weight: bold; color: #22d3ee;">${Number(reported) || 0}</div>
      <div style="font-size: 12px; color: #94a3b8;">דיווחו הלילה</div>
    </div>
    <div style="display: inline-block; margin: 0 8px 12px;">
      <div style="font-size: 26px; font-weight: bold; color: #c084fc;">${Number(count) || 0}</div>
      <div style="font-size: 12px; color: #94a3b8;">בזמן</div>
    </div>
  </div>`;

// סיכום אישי: אחרי לילה עם דיווח, במיוחד כשמדובר ברצף או בשיפור
async function sendSleepPersonalEmail(toEmail, { name, bedtime, status, streak, improvementMinutes }) {
  const statusText = status === 'on_time' ? 'בזמן ✅' : 'מאוחר ⏰';
  const streakHtml = streak > 1
    ? `<div style="font-size: 16px; color: #c084fc; margin-top: 10px;">🔥 רצף של ${streak} לילות</div>`
    : '';
  const improvementHtml = Number.isFinite(improvementMinutes) && improvementMinutes > 0
    ? `<div style="font-size: 14px; color: #22d3ee; margin-top: 10px;">📈 שיפור של ${improvementMinutes} דקות השבוע</div>`
    : '';

  const content = `
    <div style="font-size: 20px; font-weight: bold; color: #22d3ee; margin-bottom: 15px;">
      שלום ${escapeHtml(name)}, נרשמה שעת השינה שלך
    </div>
    <div style="background: rgba(192,132,252,0.10); border-right: 4px solid #c084fc; border-radius: 10px; padding: 16px; text-align: right; color: #e2e8f0;">
      <div style="font-size: 24px; font-weight: bold;">${escapeHtml(bedtime)}</div>
      <div style="font-size: 14px; color: #cbd5e1;">${statusText}</div>
    </div>
    ${streakHtml}
    ${improvementHtml}
  `;
  await sendBrevoEmail(
    toEmail,
    '🌙 סיכום השינה שלך',
    getBaseEmailTemplate('SLEEP REPORT', content)
  );
}

// סיכום שבועי כיתתי — בלי שמות של בנות, רק מספרים.
// הנתונים מחושבים ב-sleepService (getWeeklyClassSummary), כאן רק עיצוב.
async function sendSleepWeeklyEmail(toEmail, { name, reported, onTime, totalNights, averageBedtime, bestNight, improvementMinutes }) {
  const improvementHtml = Number.isFinite(improvementMinutes) && improvementMinutes !== 0
    ? `<div style="font-size: 13px; color: ${improvementMinutes > 0 ? '#22d3ee' : '#c084fc'}; margin-top: 10px;">
         ${improvementMinutes > 0
           ? `📈 השבוע נרדמנו בממוצע ${improvementMinutes} דקות מוקדם יותר מהשבוע שעבר`
           : `📉 השבוע נרדמנו בממוצע ${Math.abs(improvementMinutes)} דקות מאוחר יותר מהשבוע שעבר`}
       </div>`
    : '';
  const bestHtml = bestNight
    ? `<div style="font-size: 13px; color: #cbd5e1;">הלילה הכי מוקדם נרשם ב-${escapeHtml(bestNight)}</div>`
    : '';

  const content = `
    <div style="font-size: 20px; font-weight: bold; color: #c084fc; margin-bottom: 15px;">
      סיכום שבוע השינה של הכיתה 🌙
    </div>
    <div style="font-size: 14px; color: #cbd5e1; margin-bottom: 18px;">
      שלום ${escapeHtml(name)}, הנה איך עבר השבוע במבצע השינה המוקדמת.
    </div>
    ${SLEEP_TILES_HTML(onTime, reported)}
    <div style="font-size: 14px; color: #cbd5e1; margin-top: 6px;">
      שעת שינה ממוצעת: <strong style="color: #22d3ee;">${escapeHtml(averageBedtime || '—')}</strong>
    </div>
    <div style="font-size: 14px; color: #cbd5e1; margin-top: 6px;">
      לילות עם דיווח: ${Number(totalNights) || 0}
    </div>
    ${bestHtml}
    ${improvementHtml}
  `;
  await sendBrevoEmail(
    toEmail,
    '🌙 סיכום שבוע מבצע השינה',
    getBaseEmailTemplate('SLEEP WEEKLY', content)
  );
}

module.exports = {
  sendPasswordResetEmail,
  sendHomeworkDigest,
  sendMilkDutyEmail,
  sendSleepPersonalEmail,
  sendSleepWeeklyEmail,
  sendEmail,
  sendBrandedEmail,
  sendBrandedEmailWithAttachment,
  createEmailError,
};