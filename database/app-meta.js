// סכימת הרישום של הכיתות — app_meta.
//
// למה טבלה במסד ולא קובץ JSON: ה-allowlist של שמות הסכימות חייב להיות
// מקור אמת אחד בזמן ריצה. הטבלה יושבת במסד שממילא נגיש דרך ה-Pool הקיים,
// ולכן אפשר להוסיף כיתה בלי לגעת בקוד ובלי להוסיף תלות חדשה.
//
// הסכימה הזו *אינה* שייכת לאף כיתה. היא תמיד נגישה בשמה המלא (app_meta.classes)
// ולא דרך search_path — בדיוק כדי שאף בקשה לא תגיע אליה בטעות.

const pool = require('../db');
const { assertSafeSchemaName } = require('./schema');

// שם הסכימה הקבועה של הרישום. קבוע בקוד ואינו מגיע משום קלט.
const APP_META_SCHEMA = 'app_meta';

const APP_META_DDL = `
CREATE SCHEMA IF NOT EXISTS app_meta;

CREATE TABLE IF NOT EXISTS app_meta.classes (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  schema_name TEXT UNIQUE NOT NULL,
  domain TEXT,
  drive_folder_id TEXT,
  email_sender_name TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- שדרוג מסד שנוצר לפני הוספת עמודת הדומיין
ALTER TABLE app_meta.classes ADD COLUMN IF NOT EXISTS domain TEXT;

-- בעלת הכיתה: הגישה היחידה לכניסה הראשונה שלה היא המייל הזה, ולכן הוא
-- נשמר על הכיתה עצמה. ADD COLUMN IF NOT EXISTS — אידמפוטנטי, בטוח להרצה
-- חוזרת, ולא נוגע בנתונים קיימים.
ALTER TABLE app_meta.classes ADD COLUMN IF NOT EXISTS owner_email TEXT;
ALTER TABLE app_meta.classes ADD COLUMN IF NOT EXISTS owner_name TEXT;

-- לכל דומיין כיתה אחת בלבד. שני אינדקסים: הערך המלא, והערך בלי הפתיחית
-- www. — כדי ש-www.example.com ו-example.com ייחשבו אותו דומיין.
-- ה-UNIQUE מונע מצב שבו כתובת שייכת לשתי כיתות, שאז הבחירה הייתה
-- תלויה במקרה בסדר הטעינה.
CREATE UNIQUE INDEX IF NOT EXISTS classes_domain_key
  ON app_meta.classes (domain) WHERE domain IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS classes_domain_bare_key
  ON app_meta.classes (regexp_replace(domain, '^www\\.', '')) WHERE domain IS NOT NULL;

-- מנהלת-על היא גלובלית: היא אינה שייכת לאף כיתה, ולכן יושבת כאן
-- ולא ב-class_settings של כיתה מסוימת.
CREATE TABLE IF NOT EXISTS app_meta.super_admins (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- "תפיסת" צינתוק שינה — חד-פעמית וגלובלית.
--
-- הצינתוק נשלח לרשימת מנויות אחת אצל ימות, והיא אינה מפוצלת לפי כיתה. אם
-- התפיסה הייתה נשמרת ב-class_settings של כל כיתה בנפרד, כל כיתה הייתה
-- "תופסת" את אותו חלון ושולחת שוב לאותה רשימה — צינתוק כפול לכל כיתה.
-- לכן התפיסה יושבת כאן, במקום אחד לכולן.
CREATE TABLE IF NOT EXISTS app_meta.sleep_tzintuk_claims (
  day DATE NOT NULL,
  slot SMALLINT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (day, slot)
);
`;

// יוצרת את app_meta אם עוד לא קיימת. אידמפוטנטית לחלוטין — בטוחה
// להרצה בכל עליית שרת ובכל הרצה חוזרת של סקריפט ההתקנה.
async function ensureAppMeta(clientOrPool = pool) {
  await clientOrPool.query(APP_META_DDL);
}

// מחזיר את כל הכיתות הרשומות. השם schema_name תמיד עובר אימות צורה לפני
// שהוא יוצא מכאן, כדי שכל צרכן יקבל ערך שאפשר לשזור ל-SQL בלי לחשוב פעמיים.
async function listClasses(clientOrPool = pool, { activeOnly = false } = {}) {
  const where = activeOnly ? 'WHERE is_active = TRUE' : '';
  const result = await clientOrPool.query(
    `SELECT id, slug, display_name, schema_name, domain, drive_folder_id,
            email_sender_name, owner_email, owner_name, is_active, created_at
       FROM app_meta.classes
       ${where}
      ORDER BY id ASC`
  );
  return result.rows.map((row) => ({
    ...row,
    schema_name: assertSafeSchemaName(row.schema_name),
  }));
}

// רישום כיתה חדשה. slug ו-schema_name זהים לפי התכנון — בדיקת allowlist
// אחת בלבד, בלי מיפוי נוסף שאפשר לעקוף.
async function registerClass(client, { slug, displayName, domain = null, driveFolderId = null, emailSenderName = null }) {
  assertSafeSchemaName(slug);
  const result = await client.query(
    `INSERT INTO app_meta.classes (slug, display_name, schema_name, domain, drive_folder_id, email_sender_name)
     VALUES ($1, $2, $1, $3, $4, $5)
     RETURNING id, slug, display_name, schema_name, domain`,
    [slug, displayName, domain, driveFolderId, emailSenderName]
  );
  return result.rows[0];
}

module.exports = {
  APP_META_SCHEMA,
  APP_META_DDL,
  ensureAppMeta,
  listClasses,
  registerClass,
};
