// שכבת הנתונים של אזור הניהול (routes/admin.js).
//
// כל פונקציה מקבלת את החיבור של הבקשה (req.db) — כלומר סכימת הכיתה
// שהבקשה מנותבת אליה (middleware/tenant.js). לכן אין כאן שום שיזור של
// שם סכימה: הקריאה של "כל המשתמשות" ושל "הקבצים של אורי" היא אותה
// שאילתה, וההבדל היחיד הוא ה-search_path.
//
// הערה על פרטיות: هذه השכבה מיועדת *רק* לראוטר המוגן ב-requireSuperAdmin.
// שום מסלול של משתמשת רגילה לא קורא ממנה.

function daysSince(date) {
  if (!date) return null;
  return Math.floor((Date.now() - new Date(date).getTime()) / (24 * 60 * 60 * 1000));
}

// ===== רשימת המשתמשות עם מונים — לעמוד הראשי של אזור הניהול =====
async function listUsers(db) {
  const r = await db.query(
    `SELECT u.id,
            u.full_name,
            u.email,
            u.is_student,
            u.last_seen,
            u.created_at,
            u.sleep_opt_in,
            u.email_notifications,
            COALESCE(f.file_count, 0)::int  AS file_count,
            COALESCE(f.total_bytes, 0)      AS total_bytes,
            f.last_upload_at,
            COALESCE(n.completed_count, 0)::int AS completed_count
       FROM users u
       LEFT JOIN (
         SELECT user_id,
                COUNT(*)          AS file_count,
                SUM(size_bytes)   AS total_bytes,
                MAX(created_at)   AS last_upload_at
           FROM personal_files
          GROUP BY user_id
       ) f ON f.user_id = u.id
       LEFT JOIN (
         SELECT user_id, COUNT(*) FILTER (WHERE is_completed) AS completed_count
           FROM private_notes
          GROUP BY user_id
       ) n ON n.user_id = u.id
      ORDER BY u.last_seen DESC NULLS LAST, u.id ASC`
  );

  return r.rows.map((u) => ({
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    is_student: u.is_student,
    last_seen: u.last_seen,
    created_at: u.created_at,
    days_since_last_seen: daysSince(u.last_seen),
    sleep_opt_in: u.sleep_opt_in,
    email_notifications: u.email_notifications,
    file_count: u.file_count,
    total_bytes: Number(u.total_bytes || 0),
    last_upload_at: u.last_upload_at,
    completed_count: u.completed_count
  }));
}

// ===== כרטיס משתמשת =====
// משתמשות אחת, או null אם אין כזו בכיתה הזו.
async function getUser(db, userId) {
  const r = await db.query(
    `SELECT id, full_name, email, is_student, last_seen, created_at,
            email_notifications, notification_time,
            sleep_opt_in, sleep_target_time, sleep_reminder_enabled,
            sleep_reminder_time, phone_number,
            (google_id IS NOT NULL)     AS has_google,
            (COALESCE(password_hash, '') <> '') AS has_password
       FROM users
      WHERE id = $1`,
    [userId]
  );
  const u = r.rows[0];
  if (!u) return null;

  // מונים — שלוש שאילתות קטנות וקלות, לא JOIN יחיד. הן נקראות רק
  // כשפותחים כרטיס, ולכן הקריאות שלהן נדירות.
  const [notes, milk, files, assignments] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE is_completed)::int AS completed,
              COUNT(*) FILTER (WHERE is_hidden)::int    AS hidden,
              COUNT(*) FILTER (WHERE is_dismissed)::int AS dismissed,
              MAX(completed_at) AS last_completed_at
         FROM private_notes WHERE user_id = $1`,
      [u.id]
    ),
    db.query(
      `SELECT (SELECT COUNT(*)::int FROM milk_duty WHERE user_id = $1) AS duty_count,
              (SELECT MIN(position) FROM milk_rotation WHERE user_id = $1) AS rotation_position`,
      [u.id]
    ).catch(() => ({ rows: [{ duty_count: 0, rotation_position: null }] })),
    db.query(
      `SELECT COUNT(*)::int AS file_count,
              COUNT(DISTINCT subject)::int AS subject_count,
              SUM(size_bytes) AS total_bytes,
              MAX(created_at) AS last_upload_at
         FROM personal_files WHERE user_id = $1`,
      [u.id]
    ),
    db.query(
      `SELECT COUNT(*)::int AS assignment_count, MAX(af.created_at) AS last_upload_at
         FROM assignment_files af
         JOIN private_notes pn ON pn.assignment_id = af.assignment_id
        WHERE pn.user_id = $1 AND pn.is_hidden = FALSE`,
      [u.id]
    ).catch(() => ({ rows: [{ assignment_count: 0, last_upload_at: null }] }))
  ]);

  return {
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    is_student: u.is_student,
    last_seen: u.last_seen,
    days_since_last_seen: daysSince(u.last_seen),
    created_at: u.created_at,
    email_notifications: u.email_notifications,
    notification_time: u.notification_time,
    sleep_opt_in: u.sleep_opt_in,
    sleep_target_time: u.sleep_target_time,
    sleep_reminder_enabled: u.sleep_reminder_enabled,
    sleep_reminder_time: u.sleep_reminder_time,
    phone_number: u.phone_number,
    has_google: u.has_google,
    has_password: u.has_password,
    notes: notes.rows[0],
    milk: milk.rows[0],
    files: {
      file_count: files.rows[0].file_count,
      subject_count: files.rows[0].subject_count,
      total_bytes: Number(files.rows[0].total_bytes || 0),
      last_upload_at: files.rows[0].last_upload_at
    },
    assignment_uploads: assignments.rows[0]
  };
}

// ===== קבצים אישיים — של משתמשת אחת =====
async function userFiles(db, userId) {
  const r = await db.query(
    `SELECT pf.id, pf.user_id, u.full_name, u.email,
            pf.subject, pf.file_name, pf.drive_file_id,
            pf.mime_type, pf.size_bytes, pf.created_at
       FROM personal_files pf
       JOIN users u ON u.id = pf.user_id
      WHERE pf.user_id = $1
      ORDER BY pf.created_at DESC`,
    [userId]
  );
  return r.rows.map((row) => ({
    ...row,
    size_bytes: row.size_bytes === null ? null : Number(row.size_bytes),
    // קישור צפייה: לפי מזהה הקובץ בדרייב. הקישור עצמו לא נשמר במסד
    // עבור קבצים אישיים, ולכן נבנה מחדש.
    drive_url: row.drive_file_id
      ? `https://drive.google.com/file/d/${encodeURIComponent(row.drive_file_id)}/view`
      : null
  }));
}

// ===== כל הקבצים האישיים בכיתה, עם בעלת הקובץ =====
async function allFiles(db, { limit = 500 } = {}) {
  const r = await db.query(
    `SELECT pf.id, pf.user_id, u.full_name, u.email,
            pf.subject, pf.file_name, pf.drive_file_id,
            pf.mime_type, pf.size_bytes, pf.created_at
       FROM personal_files pf
       JOIN users u ON u.id = pf.user_id
      ORDER BY pf.created_at DESC
      LIMIT $1`,
    [limit]
  );
  return r.rows.map((row) => ({
    ...row,
    size_bytes: row.size_bytes === null ? null : Number(row.size_bytes),
    drive_url: row.drive_file_id
      ? `https://drive.google.com/file/d/${encodeURIComponent(row.drive_file_id)}/view`
      : null
  }));
}

// סיכום לפי מקצוע — "איזה קבצים שייכים למי", במבט אחד.
async function filesBySubject(db) {
  const r = await db.query(
    `SELECT subject,
            COUNT(*)::int                  AS file_count,
            COUNT(DISTINCT user_id)::int   AS user_count,
            SUM(size_bytes)                AS total_bytes,
            MAX(created_at)                AS last_upload_at
       FROM personal_files
      GROUP BY subject
      ORDER BY file_count DESC, subject ASC`
  );
  return r.rows.map((row) => ({ ...row, total_bytes: Number(row.total_bytes || 0) }));
}

// קבצים שהועלו על מטלות — רק אלה שהמשתמשת רואה בפועל: יש לה סימון
// private_notes על המטלה, והיא לא הסתירה אותה. הקבצים מצורפים למטלה
// ולא למשתמשת, ולכן זו הדרך היחידה לשייך אותם אליה.
async function userAssignmentFiles(db, userId) {
  const r = await db.query(
    `SELECT DISTINCT af.id, af.assignment_id, af.original_name, af.drive_file_id,
            af.drive_web_view_link, af.mime_type, af.created_at,
            a.title, a.subject
       FROM assignment_files af
       JOIN assignments a ON a.id = af.assignment_id
       JOIN private_notes pn ON pn.assignment_id = af.assignment_id
      WHERE pn.user_id = $1 AND pn.is_hidden = FALSE
      ORDER BY af.created_at DESC`,
    [userId]
  );
  return r.rows;
}

// רשומות שמצביעות על משתמשת שאינה קיימת. בעקבות ON DELETE CASCADE
// המקרה הזה אמור להיות ריק — לכן הוא מדווח כאזהרה ולא כממצא רגיל.
async function orphanFiles(db) {
  const r = await db.query(
    `SELECT pf.id, pf.user_id, pf.subject, pf.file_name, pf.created_at
       FROM personal_files pf
       LEFT JOIN users u ON u.id = pf.user_id
      WHERE u.id IS NULL
      ORDER BY pf.created_at DESC
      LIMIT 200`
  );
  return r.rows;
}

module.exports = {
  listUsers,
  getUser,
  userFiles,
  allFiles,
  filesBySubject,
  userAssignmentFiles,
  orphanFiles
};
