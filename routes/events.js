const express = require('express');
const router = express.Router();
const { auth, optionalAuth } = require('../middleware/auth');

// נורמליזציה להשוואת שמות אירועים (התעלמות מרווחים עודפים ורגישות רישיות)
function normalizeTitle(title) {
  return String(title || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// כמות כל מי שאישרו/הצטרפו לאירוע = 1 (היוצרת) + מספר ההצטרפויות הייחודיות
async function getConfirmCount(db, eventId) {
  const res = await db.query(
    `SELECT confirm_count FROM shared_events WHERE id = $1`,
    [eventId]
  );
  return res.rows[0]?.confirm_count ?? 1;
}

// קבלת כל האירועים המשותפים
router.get('/', async (req, res) => {
  const db = req.db;
  try {
    const result = await db.query(`
      SELECT id, title, event_date, created_by_name, confirm_count
      FROM shared_events
      ORDER BY event_date ASC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'שגיאה בשליפת האירועים' });
  }
});

// הוספת אירוע משותף חדש, עם מניעת כפילויות חכמה
router.post('/', optionalAuth, async (req, res) => {
  const { title, event_date } = req.body;

  if (!title || !event_date) {
    return res.status(400).json({ error: 'כותרת ותאריך הם שדות חובה' });
  }

  // זהות סמכותית מ-optionalAuth בלבד (טוקן, או לגאסי בכיתה הוותיקה).
  const userId = req.user?.id ?? null;
  const userName = req.user?.full_name ?? 'משתמשת';

  const db = req.db;
  try {
    // חיפוש אירוע קיים באותו תאריך עם כותרת דומה (כדי למנוע כפילויות)
    const existing = await db.query(`
      SELECT * FROM shared_events
      WHERE event_date = $1
    `, [event_date]);

    const normTitle = normalizeTitle(title);
    const duplicate = existing.rows.find(ev => normalizeTitle(ev.title) === normTitle);

    // אם כבר קיים אירוע זהה באותו תאריך — נחזיר 409 כדי שה-frontend יוכל להציע "להצטרף" במקום כפילות
    if (duplicate) {
      return res.status(409).json({
        code: 'DUPLICATE',
        error: 'אירוע דומה כבר קיים בתאריך הזה',
        existingEvent: {
          id: duplicate.id,
          title: duplicate.title,
          event_date: duplicate.event_date,
          created_by_name: duplicate.created_by_name,
          confirm_count: duplicate.confirm_count
        }
      });
    }

    const result = await db.query(
      `INSERT INTO shared_events (title, event_date, user_id, created_by_name, confirm_count)
       VALUES ($1, $2, $3, $4, 1)
       RETURNING *`,
      [title, event_date, userId || null, userName || 'משתמשת']
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'שגיאה בהוספת האירוע' });
  }
});

// הצטרפות / אישור לאירוע קיים (עליית "הצטרפות" במקום הוספת כפילות)
router.post('/:id/confirm', optionalAuth, async (req, res) => {
  const eventId = req.params.id;
  // הזהות מ-optionalAuth בלבד — אין נפילה ל-req.body.userId.
  const userId = req.user?.id ?? null;

  const db = req.db;
  try {
    const ev = await db.query(
      `SELECT id, user_id, confirm_count FROM shared_events WHERE id = $1`,
      [eventId]
    );
    if (ev.rows.length === 0) {
      return res.status(404).json({ error: 'האירוע לא נמצא' });
    }
    const event = ev.rows[0];

    // זו היוצרת בעצמה? אין טעם להגדיל את הספירה עליה מחדש
    if (userId && Number(event.user_id) === Number(userId)) {
      return res.json({ id: eventId, confirm_count: event.confirm_count, already: true });
    }

    // הצטרפות ייחודית למשתמשת — מונע ספירה כפולה של אותה בנות
    // הצטרפות חייבת זהות אמיתית (טוקן, או לגאסי בכיתה הוותיקה): ללא זהות אין דרך למנוע כפילות,
    // ולכן איננו רושמים כלל (כל משתמשת מחוברת ממילא).
    if (userId) {
      const join = await db.query(
        `INSERT INTO event_confirmations (event_id, user_id)
         VALUES ($1, $2)
         ON CONFLICT (event_id, user_id) DO NOTHING
         RETURNING event_id`,
        [eventId, userId]
      );

      if (join.rows.length > 0) {
        await db.query(
          `UPDATE shared_events SET confirm_count = confirm_count + 1 WHERE id = $1`,
          [eventId]
        );
      }
    }

    const count = await getConfirmCount(db, eventId);
    res.json({ id: eventId, confirm_count: count, already: false });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'שגיאה בהצטרפות לאירוע' });
  }
});

// ---------- אירועים אישיים (נראים רק ליוצרת, אינם מתאחדים עם המשותפים) ----------

// שליפת האירועים האישיים של המשתמשת המחוברת בלבד
router.get('/personal', auth, async (req, res) => {
  // הזהות מ-auth בלבד — לא ניתן לבקש אירועים אישיים של אחרת, וגם לא בלי
  // משתמשת מחוברת: `WHERE user_id = NULL` היה מחזיר שורות יתומות, שהן בדיוק
  // סימן לכך שהמסד כבר מכיל רשומה בלי בעלים.
  const userId = req.user.id;
  const db = req.db;
  try {
    const result = await db.query(
      `SELECT id, title, event_date
       FROM personal_events
       WHERE user_id = $1
       ORDER BY event_date ASC`,
      [userId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'שגיאה בשליפת האירועים האישיים' });
  }
});

// הוספת אירוע אישי (שמור רק למשתמשת שיצרה אותו)
router.post('/personal', optionalAuth, async (req, res) => {
  const { title, event_date } = req.body;
  // הזהות מ-optionalAuth בלבד (טוקן, או לגאסי בכיתה הוותיקה).
  const userId = req.user?.id ?? null;

  if (!title || !event_date) {
    return res.status(400).json({ error: 'כותרת ותאריך הם שדות חובה' });
  }
  if (!userId) {
    return res.status(401).json({ error: 'נדרשת התחברות להוספת אירוע אישי' });
  }

  const db = req.db;
  try {
    const result = await db.query(
      `INSERT INTO personal_events (title, event_date, user_id)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [title, event_date, userId]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'שגיאה בהוספת האירוע האישי' });
  }
});

// מחיקת אירוע אישי — רק היוצרת יכולה למחוק את האירוע שלה
router.delete('/personal/:id', auth, async (req, res) => {
  const eventId = req.params.id;
  const userId = req.user?.id;

  const db = req.db;
  try {
    const result = await db.query(
      `DELETE FROM personal_events
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [eventId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'האירוע האישי לא נמצא או אינו שלך' });
    }

    res.json({ message: 'האירוע האישי נמחק בהצלחה' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'שגיאה במחיקת האירוע האישי' });
  }
});

// מחיקת אירוע משותף (משפיעה על כולם — דורש התחברות וה-frontend מבקש אישור)
router.delete('/:id', auth, async (req, res) => {
  const eventId = req.params.id;

  const db = req.db;
  try {
    const result = await db.query(
      'DELETE FROM shared_events WHERE id = $1 RETURNING *',
      [eventId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'האירוע לא נמצא' });
    }

    res.json({ message: 'האירוע נמחק בהצלחה' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'שגיאה במחיקת האירוע' });
  }
});

module.exports = router;
