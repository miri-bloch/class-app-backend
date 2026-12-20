// מקור ה-DDL היחיד של המערכת.
//
// למה זה קיים: לפני כן היו שלושה מקורות DDL שלא הסכימו ביניהם —
// server.js (הגדול, שרץ בכל עליית שרת), database/setup-db.js, ו-
// database/restore-backup.js (12 טבלאות בלבד). אף אחד מהם לא היה יכול
// ליצור כיתה שלמה. עכשיו כולם קוראים מכאן, וכך כיתה חדשה נולדת עם בדיוק
// אותם עמודות ואותם אינדקסים שיש לכיתה הקיימת.
//
// שלושת המערכים חייבים לרוץ בסדר הזה: טבלאות → עמודות → אינדקסים.
// הסיבה: הרבה עמודות נוספו מאוחר (drive_file_id, hide_until, phone_number...)
// ולא מופיעות ב-CREATE TABLE של הטבלה עצמה, אלא כ-ALTER נפרד. כיתה חדשה
// מקבלת אותן רק אם ה-ALTER רץ אחרי ה-CREATE.
//
// IMPORTANT: כל ההצהרות כאן משתמשות בשמות טבלה לא-מוסמכים (users, לא
// public.users). זו התכונה שמאפשרת לכל סכימה לקבל עותק משלה בלי לשנות
// אף שורה — הכל נפתר לפי search_path של החיבור שמריץ את ה-DDL.

// ===== טבלאות =====
// פרמטר $1 הוא שם הסכימה (למשל class_1). הוא מוזרק דרך format(%I) בלבד —
// לעולם לא בשזירה ישירה — כדי ששם לא חוקי לא יוכל להפוך לפרצת הזרקה.
const TABLES_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL DEFAULT '',
  email_notifications BOOLEAN DEFAULT TRUE,
  notification_time TIME DEFAULT '20:00',
  is_student BOOLEAN DEFAULT FALSE,
  last_seen TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS assignments (
  id SERIAL PRIMARY KEY,
  subject VARCHAR(100) NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT,
  due_date DATE NOT NULL,
  difficulty_level INT CHECK (difficulty_level BETWEEN 1 AND 5),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS private_notes (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  assignment_id INT REFERENCES assignments(id) ON DELETE CASCADE,
  note_text TEXT,
  is_completed BOOLEAN DEFAULT FALSE,
  is_hidden BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, assignment_id)
);

CREATE TABLE IF NOT EXISTS milk_duty (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  duty_date DATE NOT NULL,
  is_completed BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS milk_rotation (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position INT NOT NULL,
  is_current BOOLEAN DEFAULT FALSE,
  UNIQUE(user_id),
  UNIQUE(position)
);

CREATE TABLE IF NOT EXISTS notice_board (
  id SERIAL PRIMARY KEY,
  author_id INT REFERENCES users(id) ON DELETE SET NULL,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  is_important BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS summaries (
  id SERIAL PRIMARY KEY,
  subject VARCHAR(100) NOT NULL,
  title VARCHAR(200) NOT NULL,
  drive_file_id VARCHAR(255) NOT NULL,
  drive_web_view_link TEXT NOT NULL,
  uploaded_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS shared_events (
  id SERIAL PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  event_date DATE NOT NULL,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  created_by_name VARCHAR(100) DEFAULT 'משתמשת',
  confirm_count INT DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS event_confirmations (
  event_id INT REFERENCES shared_events(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS personal_events (
  id SERIAL PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  event_date DATE NOT NULL,
  user_id INT REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS personal_files (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject VARCHAR(120) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  drive_file_id VARCHAR(255) NOT NULL,
  drive_folder_id VARCHAR(255),
  mime_type VARCHAR(150),
  size_bytes BIGINT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS feedback_reports (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  type VARCHAR(30) NOT NULL DEFAULT 'other',
  description TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS assignment_files (
  id SERIAL PRIMARY KEY,
  assignment_id INT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  original_name VARCHAR(255) NOT NULL,
  drive_file_id VARCHAR(255) NOT NULL,
  drive_web_view_link TEXT,
  mime_type VARCHAR(150),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notice_files (
  id SERIAL PRIMARY KEY,
  notice_id INT NOT NULL REFERENCES notice_board(id) ON DELETE CASCADE,
  original_name VARCHAR(255) NOT NULL,
  drive_file_id VARCHAR(255) NOT NULL,
  drive_web_view_link TEXT,
  mime_type VARCHAR(150),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state VARCHAR(128) PRIMARY KEY,
  code_verifier VARCHAR(128) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- קודי איפוס סיסמה. הקוד עצמו לא נשמר — רק הגיבוב שלו, יחד עם תוקף,
-- מספר ניסיונות כושלים וספירה של שימושים. בקשת איפוס חדשה קודמת מבטלת
-- קודמים, ורק בקשת "הגדרת סיסמה חדשה" צורכת את הקוד (used_at).
CREATE TABLE IF NOT EXISTS password_reset_codes (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash VARCHAR(255) NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0,
  used_at TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sleep_logs (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sleep_date DATE NOT NULL,
  bedtime TIME NOT NULL,
  reported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source VARCHAR(10) NOT NULL DEFAULT 'web',
  status VARCHAR(10) NOT NULL DEFAULT 'on_time',
  note VARCHAR(300),
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, sleep_date),
  CONSTRAINT sleep_logs_source_check CHECK (source IN ('web','guest','phone','admin')),
  CONSTRAINT sleep_logs_status_check CHECK (status IN ('on_time','late'))
);

CREATE TABLE IF NOT EXISTS sleep_phone_calls (
  call_id VARCHAR(64) PRIMARY KEY,
  phone VARCHAR(20),
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  sleep_date DATE,
  response TEXT,
  step VARCHAR(20) NOT NULL DEFAULT 'start',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- אבחון: הפרמטרים שימות שלחה בפועל (בלי הסוד). מאפשר לדעת באיזה שם הגיעה
-- ההקשה כשהקו לא מזהה אותה.
ALTER TABLE sleep_phone_calls ADD COLUMN IF NOT EXISTS raw_params TEXT;

-- צינתוק תזכורת ללכת לישון: המשתתפת מפעילה באתר ובוחרת שעה, וימות מתקשרת
-- אליה בשעה הזו. השעה נשמרת כאן ולא ב-users.notification_time של המייל,
-- כדי ששני הסוגים לא יידרסו זה את זה.
ALTER TABLE users ADD COLUMN IF NOT EXISTS sleep_reminder_enabled BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sleep_reminder_time TIME;

-- בחירת חלון הצינתוק: 1..12 = אחד מ-12 חלונות חצי-שעה (22:30 עד 04:00),
-- 13 = "לא רוצה תזכורת", NULL = עדיין לא בחרה.
-- הרישום עצמו נעשה בקו (רשימת צינתוק חינמית לכל חלון) — כאן נשמרת רק
-- הבחירה לתצוגה ולסטטיסטיקה, ולכן העמודה הזו לא מחליפה את sleep_reminder_time
-- אלא נוספת לצידה.
ALTER TABLE users ADD COLUMN IF NOT EXISTS sleep_list_slot SMALLINT;
DO $$
BEGIN
  IF NOT EXISTS (
    -- השיוך לטבלה עצמה (ולא רק לשם) הכרחי: שם אילוץ אינו ייחודי במסד,
    -- ואילוץ באותו שם בטבלה אחרת היה משמיט את הבדיקה כאן בשקט.
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_sleep_list_slot_check'
      AND conrelid = 'users'::regclass
  ) THEN
    ALTER TABLE users ADD CONSTRAINT users_sleep_list_slot_check
      CHECK (sleep_list_slot BETWEEN 1 AND 13);
  END IF;
END $$;

-- יומן צינתוקים — ייחודיות לפי תאריך ושעה מונעת צינתוק כפול אם המתזמן
-- ירוץ פעמיים באותו חלון (למשל אחרי הפעלה מחדש של השרת).
-- status: pending (נרשם לפני החיוג), sent, failed. מי שנשאר pending
-- (השרת נפל באמצע) לא נשלח שוב אוטומטית — עדיף פספוס מאשר צינתוק כפול.
CREATE TABLE IF NOT EXISTS sleep_reminder_log (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reminder_date DATE NOT NULL,
  reminder_time TIME NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'pending',
  detail VARCHAR(300),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, reminder_date, reminder_time),
  CONSTRAINT sleep_reminder_log_status_check CHECK (status IN ('pending','sent','failed'))
);

-- הגדרות פר-כיתה (מערכת שעות, תזכורת בוחן, תורנות חלב וכו').
-- במקור הערכים האלה היו מקודדים ב-frontend/app.js — כלומר תוכן של כיתה אחת
-- שהיה מוצג לכיתה שנייה. כאן הוא יושב בתוך הסכימה של הכיתה שלו בלבד.
CREATE TABLE IF NOT EXISTS class_settings (
  key VARCHAR(80) PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`;

// ===== עמודות שנוספו אחרי יצירת הטבלאות =====
// כל אחת מהן הייתה במקור ALTER בודד ב-server.js. הן נשמרות כאן כדי שכיתה
// חדשה תקבל אותן מלכתחילה, וגם כדי שכיתה קיימת תמשיך לקבל אותן.
const COLUMNS_DDL = `
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_notifications BOOLEAN DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_time TIME DEFAULT '20:00';
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_student BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen TIMESTAMP;
-- התחברות באמצעות גוגל: מזהה חשבון גוגל (sub) של המשתמשת
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(64);
-- משתמשת שנוצרה בהתחברות גוגל מקבלת password_hash ריק, ולכן אינה יכולה
-- להתחבר עם סיסמה. איפוס סיסמה ("שכחתי סיסמה") עדיין יעניק לה סיסמה.
ALTER TABLE users ALTER COLUMN password_hash SET DEFAULT '';

-- יעד אישי, השתתפות במבצע שינה ומספר טלפון לזיהוי בקו ימות המשיח.
-- הדיווח היחיד הוא דרך הקו, ולכן אין עוד טוקן לטופס אורח.
ALTER TABLE users ADD COLUMN IF NOT EXISTS sleep_target_time TIME DEFAULT '00:30';
ALTER TABLE users ADD COLUMN IF NOT EXISTS sleep_opt_in BOOLEAN DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_number VARCHAR(20);
-- שאריות של מנגנון טוקן-אורח ישן — מוסרות מכל סכימה, קיימת או חדשה.
DROP INDEX IF EXISTS idx_users_sleep_guest_token;
ALTER TABLE users DROP COLUMN IF EXISTS sleep_guest_token;

ALTER TABLE assignments ADD COLUMN IF NOT EXISTS drive_file_id VARCHAR(255);
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS drive_web_view_link TEXT;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS attachment_name VARCHAR(255);
-- מטלה שהוספה בלי התחברות ("הוספה מהירה")
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS as_quick BOOLEAN DEFAULT FALSE;
-- מחיקה לכולן היא מחיקה רכה, כדי שמי שלא ביצעה תמשיך לראות את המטלה
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;

-- העלמה אישית של מטלה: הסתרה אחרי "בוצע" (נעלמת אחרי 48 שעות)
-- ומחיקה עצמאית אצל המשתמשת בלבד — ראו routes/assignments.js
ALTER TABLE private_notes ADD COLUMN IF NOT EXISTS is_dismissed BOOLEAN DEFAULT FALSE;
ALTER TABLE private_notes ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP;
ALTER TABLE private_notes ADD COLUMN IF NOT EXISTS vanished_at TIMESTAMP;
ALTER TABLE private_notes ADD COLUMN IF NOT EXISTS hide_until TIMESTAMP;

ALTER TABLE notice_board ADD COLUMN IF NOT EXISTS drive_file_id VARCHAR(255);
ALTER TABLE notice_board ADD COLUMN IF NOT EXISTS drive_web_view_link TEXT;
ALTER TABLE notice_board ADD COLUMN IF NOT EXISTS attachment_name VARCHAR(255);

ALTER TABLE shared_events ADD COLUMN IF NOT EXISTS confirm_count INT DEFAULT 1;
`;

// ===== אינדקסים =====
const INDEXES_DDL = `
-- התחברות אינה רגישה לאותיות: אין שתי משתמשות שאותיות המייל שלהן שונות
-- רק ברישיות.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id
  ON users (google_id) WHERE google_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_number
  ON users (phone_number) WHERE phone_number IS NOT NULL;
-- זיהוי המתקשרת בקו השינה: התאמה לפי 9 הספרות האחרונות, בלי תלות
-- בקידומת 0/972 ובמקפים. הביטוי זהה לשאילתה ב-getUserByPhone.
CREATE INDEX IF NOT EXISTS idx_users_phone_tail
  ON users (RIGHT(regexp_replace(phone_number, '\\D', '', 'g'), 9))
  WHERE phone_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_oauth_states_created ON oauth_states(created_at);
CREATE INDEX IF NOT EXISTS idx_shared_events_date ON shared_events(event_date);
CREATE INDEX IF NOT EXISTS idx_personal_events_user_date ON personal_events(user_id, event_date);
CREATE INDEX IF NOT EXISTS idx_personal_files_user ON personal_files(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assignment_files_assignment ON assignment_files(assignment_id);
CREATE INDEX IF NOT EXISTS idx_notice_files_notice ON notice_files(notice_id);
CREATE INDEX IF NOT EXISTS idx_sleep_logs_date ON sleep_logs(sleep_date, bedtime);
CREATE INDEX IF NOT EXISTS idx_sleep_logs_user_date ON sleep_logs(user_id, sleep_date DESC);
CREATE INDEX IF NOT EXISTS idx_sleep_phone_calls_phone ON sleep_phone_calls(phone, created_at DESC);
-- אימות קוד איפוס מחפש את הקוד הפעיל האחרון של המשתמשת.
CREATE INDEX IF NOT EXISTS idx_password_reset_codes_user
  ON password_reset_codes (user_id, created_at DESC);
`;

// ===== תיקוני נתונים (לא DDL) =====
// אלה UPDATE-ים שמתקנים שורות ותיקות כדי שלא יימחקו בבת אחת ברגע שדה חדש
// נכנס לשימוש. הם רצים בתוך אותה טרנזקציה של ה-DDL, אחריו.
//
// הם אידמפוטנטיים (WHERE ... IS NULL) ולכן בטוחים להרצה חוזרת, ובכיתה
// חדשה פשוט אין להן על מה לעבוד. שימו לב: שורת סימון התלמידות של הכיתה
// הקיימת (UPDATE users SET is_student ...) **אינה** כאן — היא נתוני-התחלה
// של כיתה מסוימת, וראו database/seed-class1-roles.js.
const DATA_FIXES_DDL = `
UPDATE private_notes SET completed_at = updated_at
 WHERE is_completed = TRUE AND completed_at IS NULL;
UPDATE private_notes SET hide_until = updated_at + INTERVAL '48 hours'
 WHERE is_hidden = TRUE AND hide_until IS NULL;
`;

// שם סכימה חוקי. זו שכבת ההגנה הראשונה והאחרונה מפני הזרקה לשם סכימה:
// שם שלא עובר את הבדיקה הזו לא מגיע לשום שזירה ל-SQL.
const SCHEMA_NAME_RE = /^[a-z_][a-z0-9_]*$/;

// בודק ששם הסכימה בטוח לשימוש, ומחזיר אותו. זורק הודעה ברורה אחרת —
// אין כאן נפילה שקטה, כי סכימה לא-נכונה פירושה כתיבה למקום הלא-נכון.
function assertSafeSchemaName(schemaName) {
  if (typeof schemaName !== 'string' || !SCHEMA_NAME_RE.test(schemaName)) {
    throw new Error(`שם סכימה לא חוקי: ${schemaName}`);
  }
  if (schemaName.length > 63) {
    throw new Error('שם סכימה ארוך מדי (מקסימום 63 תווים)');
  }
  return schemaName;
}

// מריץ את כל ה-DDL של כיתה אחת על חיבור נתון.
//
// client ולא pool — מכוון. כל ה-DDL חייב לרוץ בטרנזקציה אחת על חיבור
// יחיד, ומסיבה נוספת: CREATE TABLE יוצר את הרצפים של SERIAL בסכימה
// הנוכחית של החיבור שמריץ אותו. מעבירים חיבור שעליו כבר הוגדר
// search_path (או שימוש ב-schemaName כאן), והרצפים נולדים במקום הנכון.
async function bootstrapSchema(client, schemaName) {
  assertSafeSchemaName(schemaName);

  // יצירת הסכימה עצמה. זה לא היה כאן בהתחלה, והבאג היה שקט ומסוכן:
  // SET LOCAL על סכימה שאינה קיימת *אינו* נכשל — הוא מתעלם ממנה בשקט
  // ומשאיר את search_path על public. התוצאה: כל ה-CREATE TABLE היו
  // נוחתים ב-public, כלומר כיתה חדשה הייתה יוצרת עותק שני של כל טבלאות
  // האתר בתוך הסכימה הראשית, במקום סכימה מבודדת משלה.
  // public תמיד קיימת, ולכן הבעיה לא הייתה מתגלה עד הכיתה השנייה.
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`);

  // ה-search_path מוגדר כאן ולא על ה-pool — חיבור שחוזר למאגר לא נושא
  // אותו איתו, כי SET LOCAL מתבטל בסוף הטרנזקציה.
  await client.query(`SET LOCAL search_path TO ${schemaName}, public`);
  await client.query(TABLES_DDL);
  await client.query(COLUMNS_DDL);
  await client.query(INDEXES_DDL);
  await client.query(DATA_FIXES_DDL);
}

// סדר הכנסת שורות לפי תלויות מפתח-זר. משמש כל סקריפט שמעתיק או משחזר
// נתונים: users לפני assignments, assignments לפני private_notes,
// notice_board לפני notice_files, וכן הלאה. אם הסדר שגוי — ההכנסה נכשלת.
const TABLE_INSERT_ORDER = [
  'users',
  'assignments',
  'private_notes',
  'milk_duty',
  'milk_rotation',
  'notice_board',
  'summaries',
  'shared_events',
  'event_confirmations',
  'personal_events',
  'personal_files',
  'assignment_files',
  'notice_files',
  'feedback_reports',
  'oauth_states',
  'password_reset_codes',
  'sleep_logs',
  'sleep_phone_calls',
  'class_settings',
];

// כל הטבלאות שיש להן עמודת id מסוג SERIAL, ולכן גם רצף שיש לקדם אחרי
// העתקה. event_confirmations נעדרת בכוונה — יש לה מפתח מורכב בלי id.
const SERIAL_TABLES = [
  'users',
  'assignments',
  'private_notes',
  'milk_duty',
  'milk_rotation',
  'notice_board',
  'summaries',
  'shared_events',
  'personal_events',
  'personal_files',
  'assignment_files',
  'notice_files',
  'feedback_reports',
  'sleep_logs',
];

module.exports = {
  TABLES_DDL,
  COLUMNS_DDL,
  INDEXES_DDL,
  DATA_FIXES_DDL,
  TABLE_INSERT_ORDER,
  SERIAL_TABLES,
  SCHEMA_NAME_RE,
  assertSafeSchemaName,
  bootstrapSchema,
};
