// אזור הניהול — נתוני כל המשתמשות של הכיתה.
//
// כל הראוטר מוגן ב-requireSuperAdmin, גם אם בעתיד יוספו כאן נתיבים:
// ההגנה יושבת על router.use ולא על כל מסלול בנפרד, כדי שנתיב חדש
// לא יישאר פתוח בטעות.
//
// הכל על req.db — כלומר הכיתה שאליה הבקשה מנותבת (middleware/tenant.js).
// הערה: כל נתיב כאן הוא קריאה בלבד.

const express = require('express');
const router = express.Router();
const { requireSuperAdmin } = require('../middleware/superAdmin');
const adminService = require('../services/adminService');

// "האם אני מנהלת-על?" — משמש לבדיקה מהדפדפן (האם להציג את קישור /admin).
// מוגן כמו הכל, אבל התשובה 403 כאן אינה שגיאה: היא בדיוק המידע המבוקש.
router.get('/me', requireSuperAdmin, (req, res) => {
  res.json({
    email: req.user.email,
    fullName: req.user.full_name || null,
    classSlug: req.classSlug || null,
    classDisplayName: req.tenant?.displayName || null
  });
});

router.get('/users', requireSuperAdmin, async (req, res) => {
  try {
    const users = await adminService.listUsers(req.db);
    res.json({
      class: { slug: req.classSlug, displayName: req.tenant?.displayName || null },
      users
    });
  } catch (err) {
    console.error('אזור ניהול — שגיאה בטעינת משתמשות:', err.message);
    res.status(500).json({ error: 'שגיאה בטעינת רשימת המשתמשות' });
  }
});

function parseUserId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// פרטי כרטיס + קבצים + קבצי מטלות — בבקשה אחת, כדי שהכרטיס ייפתח מהר.
router.get('/users/:id', requireSuperAdmin, async (req, res) => {
  const id = parseUserId(req.params.id);
  if (!id) return res.status(400).json({ error: 'מזהה משתמשת לא תקין' });

  try {
    const user = await adminService.getUser(req.db, id);
    if (!user) return res.status(404).json({ error: 'המשתמשת לא נמצאה בכיתה הזו' });
    res.json({ class: { slug: req.classSlug, displayName: req.tenant?.displayName || null }, user });
  } catch (err) {
    console.error('אזור ניהול — שגיאה בטעינת כרטיס:', err.message);
    res.status(500).json({ error: 'שגיאה בטעינת פרטי המשתמשת' });
  }
});

router.get('/users/:id/files', requireSuperAdmin, async (req, res) => {
  const id = parseUserId(req.params.id);
  if (!id) return res.status(400).json({ error: 'מזהה משתמשת לא תקין' });

  try {
    const existing = await req.db.query('SELECT 1 FROM users WHERE id = $1', [id]);
    if (existing.rowCount === 0) return res.status(404).json({ error: 'המשתמשת לא נמצאה בכיתה הזו' });

    const [files, assignmentFiles] = await Promise.all([
      adminService.userFiles(req.db, id),
      adminService.userAssignmentFiles(req.db, id)
    ]);
    res.json({ files, assignmentFiles });
  } catch (err) {
    console.error('אזור ניהול — שגיאה בטעינת קבצים:', err.message);
    res.status(500).json({ error: 'שגיאה בטעינת הקבצים' });
  }
});

router.get('/files', requireSuperAdmin, async (req, res) => {
  const rawLimit = Number(req.query.limit);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 2000) : 500;
  try {
    const [files, bySubject, orphans] = await Promise.all([
      adminService.allFiles(req.db, { limit }),
      adminService.filesBySubject(req.db),
      adminService.orphanFiles(req.db)
    ]);
    res.json({ files, bySubject, orphans });
  } catch (err) {
    console.error('אזור ניהול — שגיאה בטעינת כל הקבצים:', err.message);
    res.status(500).json({ error: 'שגיאה בטעינת הקבצים' });
  }
});

module.exports = router;
