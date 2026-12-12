// התחברות באמצעות חשבון גוגל (OAuth 2.0 — Authorization Code עם PKCE).
//
// הזרימה:
//  1. השרת מייצר "state" אקראי + "code_verifier" ל-PKCE, שומר אותם בענן
//     זמני (טבלת oauth_states) ומפנה את המשתמשת למסך ההסכמה של גוגל.
//  2. גוגל מחזירה את המשתמשת לכתובת ה-callback עם code + state.
//  3. השרת מושך את ה-state (ונמחק אותו — חד-פעמי), מחליף את ה-code בטוקן
//     הרשאת גישה ושולף ממנו את המייל המאומת והשם.
//
// אין תלות בספרייה חיצונית — רק crypto מקורי של Node ו-fetch המובנה,
// כדי שהמערכת תעבוד גם בסביבה מסוננת ללא התקנות חדשות.

const crypto = require('crypto');
const pool = require('../db');

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';

function getClientId() {
  return process.env.GOOGLE_LOGIN_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '';
}

function getClientSecret() {
  return process.env.GOOGLE_LOGIN_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '';
}

// הכתובת שהמשתמשת חוזרת אליה מגוגל. חייבת להיות זהה לחלוטין לזו שרשומה
// ב-Google Cloud Console, אחרת גוגל מחזירה redirect_uri_mismatch.
function getRedirectUri(req) {
  if (process.env.GOOGLE_LOGIN_REDIRECT_URI) return process.env.GOOGLE_LOGIN_REDIRECT_URI;
  return `${req.protocol}://${req.get('host')}/api/auth/google/callback`;
}

function isConfigured() {
  return Boolean(getClientId() && getClientSecret());
}

function toBase64Url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

// מזהה כיתה שהגיע מהלקוח (classSlug). כל ערך אחר — null.
// ה-slug עצמו לא נכתב ל-SQL: הוא משרת רק לשם שורה בטבלת המצבים,
// והאימות בפועל נעשה מול רישום הכיתות כשקוראים אותו חזרה.
function normalizeClassSlug(classSlug) {
  return typeof classSlug === 'string' && /^class_[0-9]{1,6}$/.test(classSlug) ? classSlug : null;
}

// מחזיר אובייקט עם כל מה שצריך כדי להתחיל את הזרימה.
// הכיתה נשמרת *בתוך* ה-state ולא בפרמטר נפרד, כי גוגל מחזירה רק
// state ו-code — כל דבר אחר היה הולך לאיבוד בדרך.
async function createAuthRequest({ db = pool, classSlug = null } = {}) {
  const random = crypto.randomBytes(24).toString('base64url');
  const cls = normalizeClassSlug(classSlug);
  const state = cls ? `${cls}.${random}` : random;
  const codeVerifier = toBase64Url(crypto.randomBytes(48));
  const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());

  await db.query(
    `INSERT INTO oauth_states (state, code_verifier)
     VALUES ($1, $2)
     ON CONFLICT (state) DO NOTHING`,
    [state, codeVerifier]
  );
  // ניקוי states שפגו (אין טעם לשמור אותם)
  db.query(
    "DELETE FROM oauth_states WHERE created_at < NOW() - INTERVAL '10 minutes'"
  ).catch(() => {});

  return { state, codeChallenge };
}

function buildAuthUrl(req, { state, codeChallenge }) {
  const params = new URLSearchParams({
    client_id: getClientId(),
    redirect_uri: getRedirectUri(req),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    // בחירת חשבון בכל התחברות — לא מדלגים על המסך של גוגל
    prompt: 'select_account'
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

// שולף ומוחק את ה-state — חד-פעמי, כדי שלא ניתן יהיה להשתמש בו פעמיים.
// מחזיר { codeVerifier, classSlug } ומחזיר null אם ה-state חסר/פג/כבר נוצל.
// ה-state עצמו מגיע מגוגל, ולכן שולפים אותו בדיוק כמו שהוא — הכניסה
// והיציאה זהות, והחזרה היא תמיד 0 או שורה אחת.
async function consumeState(state) {
  if (!state) return null;
  const result = await pool.query(
    `DELETE FROM oauth_states
      WHERE state = $1 AND created_at > NOW() - INTERVAL '10 minutes'
      RETURNING code_verifier`,
    [state]
  );
  const row = result.rows[0];
  if (!row) return null;
  const prefix = String(state).split('.')[0];
  return {
    codeVerifier: row.code_verifier,
    classSlug: normalizeClassSlug(prefix)
  };
}

// מחליף code בטוקן גישה ושולף את פרטי החשבון המאומתים
async function exchangeCodeForUser(req, code, codeVerifier) {
  const body = new URLSearchParams({
    code,
    client_id: getClientId(),
    client_secret: getClientSecret(),
    redirect_uri: getRedirectUri(req),
    grant_type: 'authorization_code',
    code_verifier: codeVerifier
  });

  const tokenRes = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    const reason = tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`;
    throw new Error(`החלפת הקוד בטוקן נכשלה: ${reason}`);
  }

  const infoRes = await fetch(USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${tokenData.access_token}` }
  });
  const info = await infoRes.json().catch(() => ({}));
  if (!infoRes.ok || !info.email) {
    throw new Error('לא הצלחנו לקבל את פרטי החשבון מגוגל');
  }

  // גוגל מסמנת verified_email=true עבור כתובות שנבדקו — רק בהן נשתמש
  if (info.verified_email === false || info.email_verified === false) {
    throw new Error('כתובת המייל של חשבון גוגל אינה מאומתת');
  }

  return {
    email: String(info.email).trim().toLowerCase(),
    full_name: info.name || null,
    sub: info.sub || null
  };
}

module.exports = {
  isConfigured,
  createAuthRequest,
  buildAuthUrl,
  consumeState,
  exchangeCodeForUser
};
