// רישום הכיתות בזמן ריצה.
//
// זהו ה-allowlist היחיד שקובע איזו סכימה מותרת. שם סכימה שמגיע מכל מקום
// אחר (טוקן, כותרת, גוף בקשה, שאילתה) *לא* נשזר ל-SQL — הוא רק מפתח לחיפוש
// במפה שנטענה מהמסד. מפתח שלא נמצא ⇒ אין כיתה ⇒ הבקשה נכשלת בקול רם.
//
// רענון: כל REFRESH_MS. הרענון אינו חוסם בקשות — הוא מחליף את המפה באחת
// חדשה שלמה, ולכן בקשה שרצה באמצע רואה או את המצב הישן או את החדש, לא שילוב.
//
// כשל מדורג: אם המסד לא נגיש — נשמרת המפה האחרונה הידועה ונרשמת שגיאה.
// האתר לא נופל בגלל רענון כושל. רק אם מעולם לא נטענה מפה — מוחזר 503.
//
// אין כאן נפילה שקטה ל-public. זו בדיוק הדרך שבה כיתה אחת "תזלוג" לשנייה.

const pool = require('../db');
const { ensureAppMeta, listClasses } = require('../database/app-meta');

const REFRESH_MS = 60 * 1000;

// class_1 / class_2 / class_10 ... — מזהה טכני בלבד.
// הרישום יכול להכיל רק סכימות שעוברות את התבנית הזו.
const CLASS_SLUG_RE = /^class_[0-9]+$/;

// הכיתה שאליה נופל טוקן ותיק שאין בו claim של כיתה. קיים לתקופת
// המעבר בלבד: ברגע שכל הטוקנים הישנים פגו (14 יום) אפשר להסיר את זה.
const LEGACY_DEFAULT_SLUG = 'class_1';

let bySlug = new Map(); // slug   -> רשומת כיתה מאומתת
let byId = new Map(); // id     -> רשומת כיתה מאומתת
let byDomain = new Map(); // domain -> רשומת כיתה מאומתת
let loadedOnce = false; // האם אי-פעם נטענה מפה בהצלחה
let readyPromise = null; // הבטחה אחת שנפתרת אחרי הטעינה הראשונה

// www. אינה חלק מזהות הכיתה — www.example.com ו-example.com הם אותו אתר.
function bareDomain(domain) {
  return String(domain || '').toLowerCase().replace(/^www\./, '');
}

function toRecord(row) {
  const slug = row.slug;
  // שתי בדיקות, בשני הכיוונים: ה-slug חייב להיות במבנה class_N,
  // וה-schema_name חייב להיות זהה ל-slug. כל סוטה — הרשומה נפסלת
  // ולא נכנסת למפה, במקום ליצור מיפוי שאפשר לעקוף.
  if (!CLASS_SLUG_RE.test(slug) || row.schema_name !== slug) {
    console.error(`דילוג על רשומת כיתה לא תקינה: slug=${slug} schema=${row.schema_name}`);
    return null;
  }
  return {
    id: row.id,
    slug,
    schemaName: row.schema_name,
    displayName: row.display_name,
    domain: row.domain ? bareDomain(row.domain) : null,
    driveFolderId: row.drive_folder_id || null,
    emailSenderName: row.email_sender_name || null,
    // בעלת הכיתה — מייל וכתבו. משווים תמיד באותיות קטנות, כמו בכל מקום
    // אחר שמשווה מייל במערכת.
    ownerEmail: row.owner_email ? String(row.owner_email).trim().toLowerCase() : null,
    ownerName: row.owner_name || null,
  };
}

async function refresh() {
  const rows = await listClasses(pool, { activeOnly: true });
  const nextBySlug = new Map();
  const nextById = new Map();
  const nextByDomain = new Map();
  for (const row of rows) {
    const record = toRecord(row);
    if (!record) continue;
    nextBySlug.set(record.slug, record);
    nextById.set(record.id, record);
    if (record.domain) {
      if (nextByDomain.has(record.domain)) {
        // האינדקס במסד כבר מונע את זה; כאן רק לא נותנים לשתיים לדרוס זו את זו.
        console.error(`דילוג על דומיין כפול: ${record.domain} (${record.slug})`);
        continue;
      }
      nextByDomain.set(record.domain, record);
    }
  }
  bySlug = nextBySlug;
  byId = nextById;
  byDomain = nextByDomain;
  loadedOnce = true;
  console.log(`רישום הכיתות נטען: ${bySlug.size} כיתות פעילות, ${byDomain.size} כיתות עם דומיין`);
}

// טעינה ראשונית ברקע (עליית שרת), רענון תקופתי לא חוסם.
// אינה מחכה לשרת הבקשות: מי שצריך את הרשימה קורא ready().
function init() {
  if (!readyPromise) {
    readyPromise = (async () => {
      await ensureAppMeta(pool);
      await refresh();
    })();
    // מי שממתין ל-ready() מקבל את השגיאה; זה רק כדי שלא תירשם אזהרת
    // "unhandled rejection" על אותה שגיאה עצמה.
    readyPromise.catch(() => {});
  }
  const timer = setInterval(() => {
    refresh().catch((err) => {
      console.error('שגיאה ברענון רישום הכיתות (נשארת המפה הקודמת):', err.message);
    });
  }, REFRESH_MS);
  // לא מחזיק את התהליך בחיים סתם בשביל הרענון.
  if (timer.unref) timer.unref();
  return readyPromise;
}

// נפתרת כאשר הרשימה נטענה לפחות פעם אחת. אם הטעינה הראשונה נכשלה —
// הבקשה שממתינה מקבלת שגיאה (ואיתה 503), ולא נופלת לכיתה כלשהי.
function ready() {
  if (loadedOnce) return Promise.resolve();
  if (readyPromise) return readyPromise;
  return Promise.reject(new Error('רישום הכיתות לא הופעל'));
}

// slug -> כיתה, או null. אין כאן נפילה לברירת מחדל.
function bySlugOrNull(slug) {
  if (typeof slug !== 'string') return null;
  return bySlug.get(slug) || null;
}

function byIdOrNull(id) {
  const n = Number(id);
  if (!Number.isInteger(n)) return null;
  return byId.get(n) || null;
}

// דומיין -> כיתה, או null. מנרמל www. כדי שלא יהיה תלוי איך המשתמשת הגיעה.
function byHostOrNull(host) {
  const bare = bareDomain(host);
  if (!bare) return null;
  return byDomain.get(bare) || null;
}

function getLegacyDefault() {
  return bySlug.get(LEGACY_DEFAULT_SLUG) || null;
}

function isLoaded() {
  return loadedOnce;
}

// רשימה ציבורית למסך הכניסה — slug ותצוגה בלבד, בלי תיקיית דרייב
// ובלי שם שולח, שאינם עניינה של בנות הכיתה.
function publicList() {
  return [...bySlug.values()].map((t) => ({ slug: t.slug, display_name: t.displayName }));
}

// מאיזו כיתה המשתמשת? מחפשים את המייל בכל סכימה רשומה, בסדר קבוע (id עולה).
// המייל הוא הזהות היחידה שחוצה כיתות, ולכן רק כאן מותר "להסתכל" ביותר
// מסכימה אחת. הבדיקה נעשית בלי search_path — השם נלקח מהמפה המאומתת בלבד,
// וכל סכימה נבדקת בנפרד, כך שאין מסלול שבו טבלה של כיתה אחת "נדבקת" לשנייה.
//
// מחזיר את רשומות הכיתות שבהן נמצא המייל — לא אובייקט משתמשת. בחירת
// הסיסמה או ההשוואה נעשית על ידי הקורא, לפי הצורך.
async function findClassesByEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return [];
  const found = [];
  for (const tenant of bySlug.values()) {
    const result = await pool.query(
      `SELECT id, full_name, email, password_hash, google_id
         FROM ${tenant.schemaName}.users
        WHERE LOWER(email) = $1`,
      [normalized]
    );
    if (result.rows.length > 0) {
      found.push({ tenant, user: result.rows[0] });
    }
  }
  return found;
}

module.exports = {
  REFRESH_MS,
  CLASS_SLUG_RE,
  LEGACY_DEFAULT_SLUG,
  init,
  refresh,
  ready,
  bySlug: bySlugOrNull,
  byId: byIdOrNull,
  byHost: byHostOrNull,
  getLegacyDefault,
  isLoaded,
  publicList,
  findClassesByEmail,
  // ליתר ביטחון: מאפשר לבדוק את התבנית בלי לטעון את המודול דרך המסד.
  isValidSlug: (s) => typeof s === 'string' && CLASS_SLUG_RE.test(s),
};
