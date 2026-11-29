const express = require('express');
const router = express.Router();
const multer = require('multer');
// פעולות הבקר שמטפלות בשליפת ובהעלאת סיכומים.
const summariesController = require('../controllers/summariesController');

// Multer שומר את קובץ הסיכום בזיכרון לפני העלאה ל-Drive.
// התקרה אחידה עם שאר מסלולי ההעלאה — ראו ההסבר ב-routes/assignments.js.
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES }
});

// מחזיר את הסיכומים הקיימים.
router.get('/', summariesController.getSummaries);

// מעלה סיכום חדש דרך שדה טופס בשם file.
router.post('/upload', upload.single('file'), summariesController.uploadSummary);

module.exports = router;