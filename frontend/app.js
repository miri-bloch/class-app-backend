// קובץ frontend/app.js המעודכן (עם כתובת API יחסית לפריסה ב-Render):
const API_URL = '/api';
let currentUserId = null;
let currentUserName = null;
let currentToken = localStorage.getItem('class_app_token') || null;

// ===== בחירת כיתה במסך הכניסה =====
// הכיתה נשמרת ב-localStorage כדי שמסך הכניסה יזכור את הבחירה של המשתמשת
// בין ביקור לביקור. זו *לא* הרשאה — השרת מחליט לאיזו כיתה הבקשה שייכת
// לפי הטוקן בחתימה, והכיתה כאן רק מסייעת למסך הכניסה לפני שיש טוקן.
const SELECTED_CLASS_KEY = 'class_app_selected_class';

// כל מפתח של נתוני דפדפן מקבל את שם הכיתה הנוכחית — כדי שאירועי לוח
// (ושאר נתונים מקומיים) של כיתה אחת לא יופיעו בכיתה שנייה באותו דפדפן.
// בלי כיתה — מפתח משותף, כמו שהיה לפני פיצול הכיתות.
function classScopedKey(base) {
  return selectedClassSlug ? `${base}:${selectedClassSlug}` : base;
}
let selectedClassSlug = localStorage.getItem(SELECTED_CLASS_KEY) || null;
// הרשימה שהגיעה מהשרת — slug ושם לתצוגה. הרשימה עצמה מגיעה מהמסד.
let availableClasses = [];

// ה-slug שהמשתמשת בחרה במסך הכניסה, או null. הצורות מגיעות מהשרת בלבד.
function getSelectedClassSlug() {
  return selectedClassSlug;
}

function setSelectedClassSlug(slug) {
  selectedClassSlug = slug || null;
  if (selectedClassSlug) localStorage.setItem(SELECTED_CLASS_KEY, selectedClassSlug);
  else localStorage.removeItem(SELECTED_CLASS_KEY);
}

function showClassChoiceMessage(message) {
  const target = document.getElementById('login-message') || document.getElementById('register-message');
  if (!target) {
    showToast(message, true);
    return;
  }
  target.textContent = message;
  target.style.color = '#f43f5e';
}

// ממלא את בורר הכיתה. קיים רק כשבמסד יש יותר מכיתה אחת — במצב של כיתה
// אחת אין מה לבחור, וטופס הכניסה נשאר בדיוק כפי שהוא היה.
async function initClassSelector() {
  const groups = Array.from(document.querySelectorAll('[data-class-select-group]'));
  if (groups.length === 0) return;
  let data;
  try {
    const res = await fetch(`${API_URL}/auth/public-classes`);
    data = await res.json();
    if (!res.ok) throw new Error(data.error || 'שגיאה');
  } catch (e) {
    groups.forEach((group) => { group.style.display = 'none'; });
    return;
  }

  availableClasses = Array.isArray(data.classes) ? data.classes : [];
  if (availableClasses.length < 2) {
    groups.forEach((group) => { group.style.display = 'none'; });
    return;
  }

  // בחירה קודמת שנשמרה — אם הכיתה עדיין קיימת, משאירים אותה מסומנת
  const known = availableClasses.some((c) => c.slug === selectedClassSlug);
  if (!known) setSelectedClassSlug(null);
  // בחירה שנשמרה מוצגת מיד בכל בוררי הכיתה — גם בטופס ההרשמה
  // שנפתח אחר כך, בלי לחכות לשינוי בטופס הכניסה.
  if (selectedClassSlug) {
    document.querySelectorAll('[data-class-select-group] select').forEach((select) => {
      if (!select.value || !availableClasses.some((c) => c.slug === select.value)) {
        select.value = selectedClassSlug;
      }
    });
  }

  groups.forEach((group) => {
    const select = group.querySelector('select');
    if (!select) return;
    select.innerHTML = '<option value="" disabled>בחרי כיתה...</option>'
      + availableClasses
        .map((c) => `<option value="${c.slug}">${c.display_name}</option>`)
        .join('');
    select.value = selectedClassSlug || '';
    select.addEventListener('change', () => {
      const slug = select.value;
      setSelectedClassSlug(slug);
      // שני הטפסים מציגים את אותה בחירה — שינוי באחד משקף את השני
      document.querySelectorAll('[data-class-select-group] select').forEach((other) => {
        if (other !== select) other.value = slug;
      });
    });
    group.style.display = 'block';
  });
}

// הכפתור "קישורי הגשה" מוסתר בכיתה 2 ומעלה. כיתה 1 (הוותיקה) נשארת
// כמו שהיא — בלי כיתה מזוהה, הכפתור מוצג, כי בקרת הכיתה עדיין לא נטענה.
// התצוגה נגזרת מה-slug בלבד — לא מהקישור עצמו, כדי שביטול ההסתרה
// בעיצוב עתידי יהיה שינוי במקום אחד: הוסיפו את ה-slug לרשימה.
// סובלני לפורמט: גם "2" וגם "class_2" / "class-2" נחשבים "כיתה 2".
const NO_LINKS_FAB_CLASS_NUMBERS = ['class_2', 'class-2', '2'];
function initLinksFabVisibility() {
  const btn = document.getElementById('github-links-btn');
  if (!btn) return;
  btn.hidden = NO_LINKS_FAB_CLASS_NUMBERS.includes(selectedClassSlug);
}

// ===== מקצועות ומערכת שעות לפי כיתה =====
// כל כיתה לומדת מקצועות אחרים, ולכן רשימת המקצועות (בתפריטי ההוספה,
// בקבצים האישיים ובחלון העריכה) ומערכת השעות השבועית אינן קבועות ב-HTML.
// כיתה 1 (הוותיקה) נשארת בדיוק כמו שהייתה — הערכים שלה הם ברירת המחדל
// שמופיעה ב-HTML, והמפה כאן מגדירה רק את הכיתות שהוגדרו מחדש.
// ה-slug הוא המפתח; "class-2" ו-"2" נחשבים לאותה כיתה, כמו בהסתרת הכפתור.
const CLASS2_SLUGS = ['class_2', 'class-2', '2'];

const CLASS_SUBJECTS = {
  class_2: [
    'לימודי קודש',
    'בסיסי נתונים SQL',
    'Full Stack Git',
    'מתמטיקה בדידה',
    'מערכות ספרתיות',
    'אנגלית עסקית',
    'אלגוריתמיקה ותכנות java',
    'תקשורת נתונים',
    'אבטחת מידע',
    'מתמטיקה א׳',
    'full stack client',
    'מבוא למחשבים',
    'עבודה מעשית'
  ]
};

// מערכת השעות של כיתה 2 — לפי המערכת החדשה (שעות לפי תקופות).
const CLASS2_SCHEDULE = [
  {
    day: 'יום ראשון',
    lessons: [
      { time: '08:45 - 13:05', subject: 'לימודי קודש' },
      { time: '13:15 - 15:30', subject: 'בסיסי נתונים SQL' },
      { time: '15:30 - 17:45', subject: 'Full Stack Git' }
    ]
  },
  {
    day: 'יום שני',
    lessons: [
      { time: '08:45 - 10:35', subject: 'מתמטיקה בדידה' },
      { time: '10:45 - 13:05', subject: 'מערכות ספרתיות' },
      { time: '13:15 - 15:30', subject: 'אנגלית עסקית' }
    ]
  },
  {
    day: 'יום שלישי',
    lessons: [
      { time: '08:45 - 10:35', subject: 'אלגוריתמיקה ותכנות java' },
      { time: '10:45 - 12:10', subject: 'תקשורת נתונים' },
      { time: '12:20 - 14:00', subject: 'אבטחת מידע' },
      { time: '14:00 - 15:30', subject: 'מתמטיקה א׳' }
    ]
  },
  {
    day: 'יום רביעי',
    lessons: [
      { time: '08:45 - 11:25', subject: 'לימודי קודש' },
      { time: '11:25 - 13:05', subject: 'מתמטיקה א׳' },
      { time: '13:15 - 15:30', subject: 'full stack client' }
    ]
  },
  {
    day: 'יום חמישי',
    lessons: [
      { time: '08:45 - 11:25', subject: 'לימודי קודש' },
      { time: '11:25 - 13:05', subject: 'אלגוריתמיקה ותכנות java' },
      { time: '13:15 - 15:30', subject: 'מבוא למחשבים' }
    ]
  },
  {
    day: 'יום שישי',
    lessons: [
      { time: '08:45 - 11:25', subject: 'עבודה מעשית' }
    ]
  }
];

// האם הכיתה הנוכחית היא כיתה 2 (לפי ה-slug שנבחר/נקבע בטוקן)
function isClass2() {
  return CLASS2_SLUGS.includes(selectedClassSlug);
}

// שם הכיתה להצגה בכרטיס מערכת השעות. כיתה 1 — "שבבים א'" כמו בכותרת ב-HTML.
// כיתה 2 — "שבבים יג" (השם מהמערכת החדשה). אם הכיתה לא מזוהה — ברירת המחדל.
function getScheduleClassLabel() {
  if (isClass2()) return 'שבבים יג';
  return "שבבים א'";
}

// מעדכן את תפריטי המקצועות הקבועים ב-HTML (הוספת מטלה, קבצים אישיים)
// לרשימת המקצועות של הכיתה הנוכחית. כיתה 1 — לא נוגעים, הערכים שב-HTML נשארים.
// "אחר" נשמר בקבצים האישיים (האפשרות האחרונה) כי הוא לא מקצוע לימוד.
function applyClassSubjects() {
  const subjects = isClass2() ? CLASS_SUBJECTS.class_2 : null;
  if (!subjects) return;

  const newAssignment = document.getElementById('new-assignment-subject');
  if (newAssignment) {
    const placeholder = newAssignment.querySelector('option[value=""]');
    newAssignment.innerHTML = '';
    if (placeholder) newAssignment.appendChild(placeholder);
    subjects.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      newAssignment.appendChild(opt);
    });
  }

  const personalFile = document.getElementById('personal-file-subject');
  if (personalFile) {
    const placeholder = personalFile.querySelector('option[value=""]');
    const other = personalFile.querySelector('option[value="אחר"]');
    personalFile.innerHTML = '';
    if (placeholder) personalFile.appendChild(placeholder);
    subjects.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      personalFile.appendChild(opt);
    });
    if (other) personalFile.appendChild(other);
  }

  // תפריטי ההוספה המהירה והעריכה נבנו מהרשימה הישנה — מאפסים כדי שיתמלאו מחדש
  ['quick-add-anon-subject', 'quick-add-modal-subject', 'edit-assignment-subject'].forEach((id) => {
    const select = document.getElementById(id);
    if (!select) return;
    const placeholder = select.querySelector('option[value=""]');
    select.innerHTML = '';
    if (placeholder) select.appendChild(placeholder);
    delete select.dataset.filled;
  });
  ['quick-add-anon-subject', 'quick-add-modal-subject'].forEach((id) => {
    fillSubjectSelect(document.getElementById(id));
  });
  // תפריט העריכה נשאר ריק עד שפותחים מטלה (fillSubjectSelect קורא אותו מחדש)
}

// כותרת מערכת השעות — משתנה לפי הכיתה (בשני העיצובים הכותרת היא h2 בתוך #tab-schedule)
function applyScheduleTitle() {
  const panel = document.getElementById('tab-schedule');
  const heading = panel ? panel.querySelector('h2') : null;
  if (!heading) return;
  heading.textContent = `🗓️ מערכת שעות שבועית - ${getScheduleClassLabel()} (לחצי על מקצוע לצפייה במטלות פעילות)`;
}

// האם לבחור כיתה לפני שממשיכים. מחזיר true אם אפשר להמשיך.
// התנאי הוא "יש מה לבחור" (יותר מכיתה אחת מהשרת) — לא בחירה קודמת,
// כדי ששינוי שם של כיתה או הוספת כיתה לא ייחסמו על שמירה ישנה בדפדפן.
function requireClassSelection() {
  if (availableClasses.length < 2) return true;
  if (selectedClassSlug && availableClasses.some((c) => c.slug === selectedClassSlug)) return true;
  showClassChoiceMessage('נא לבחור כיתה');
  return false;
}

// שליחת בקשות עם הטוקן בכותרת Authorization כדי שהשרת יזהה מי באמת מחוברת.
// הכיתה שנבחרה נשלחת תמיד בכותרת X-Class-Slug — גם כשיש טוקן. השרת מעדיף
// את ה-claim cls שבטוקן, ומ-X-Class-Slug הוא נעזר רק כשהטוקן ותיק ואין בו
// cls. בלי לשלוח אותה אחרי הכניסה, בקשה של י"ג הייתה נופלת לכיתה הוותיקה.
// בכל תשובה נבדקת גם החלפת כיתה: אם השרת סימן שהไซמה של הבקשה אינה
// זו של הטוקן (למשל אחרי שהמשתמשת עברה למסך של כיתה אחרת) — הסשן נמחק
// והדף נטען מחדש, כדי שלא יישארו על המסך נתונים של הכיתה הקודמת.
async function authFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (currentToken) headers.set('Authorization', `Bearer ${currentToken}`);
  if (selectedClassSlug) headers.set('X-Class-Slug', selectedClassSlug);
  const res = await fetch(url, { ...options, headers });
  if (res.headers.get('X-Class-Changed') === '1') {
    clearSessionStorage();
    showToast('הכיתה שנבחרה שונתה — נא להתחבר מחדש', true);
    window.location.reload();
  }
  return res;
}

const loginSection = document.getElementById('login-section');
const registerSection = document.getElementById('register-section');
const authContainer = document.getElementById('auth-container');
const dashboardApp = document.getElementById('dashboard-app');

// ===== התחברות באמצעות גוגל =====
// השרת מחזיר לכתובת הראשית עם google_token ו-google_user — כאן שומרים
// את הסשן ומנקים את הפרמטרים מהכתובת, כדי שהטוקן לא יישאר בהיסטוריה.
function handleGoogleAuthReturn() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('google_token');
  const rawUser = params.get('google_user');
  const error = params.get('auth_error');

  if (!token && !rawUser && !error) return false;

  params.delete('google_token');
  params.delete('google_user');
  params.delete('auth_error');
  const cleanUrl = window.location.pathname + (params.toString() ? `?${params}` : '');
  // replaceState — כדי שהטוקן לא יישאר בלחיצה על "אחורה"
  window.history.replaceState({}, '', cleanUrl);

  if (error) {
    const msg = document.getElementById('login-message');
    if (msg) {
      msg.textContent = error;
      msg.style.color = '#f43f5e';
    }
    return false;
  }

  try {
    const user = JSON.parse(rawUser);
    if (user && token) {
      saveSession(user, token);
      return true;
    }
  } catch (e) {
    console.error('פרטי ההתחברות מגוגל אינם תקינים', e);
  }
  return false;
}

// מציג את כפתור גוגל רק אם השרת מוגדר עם מפתחות גוגל
async function initGoogleLoginButton() {
  const box = document.getElementById('google-login-box');
  if (!box) return;
  try {
    const res = await fetch(`${API_URL}/auth/google/status`);
    const data = await res.json();
    box.style.display = data.enabled ? 'block' : 'none';
  } catch (e) {
    box.style.display = 'none';
  }
}

// ההתחברות עם גוגל היא ניווט מלא (יציאה מהאתר וחזרה), ולכן הכיתה
// חייבת להיות בכתובת. הכפתור הוא קישור — מעדכנים את href לפני כל לחיצה
// לפי הבחירה הנוכחית. בחירה חסרה — לא מנווטים בכלל.
function initGoogleClassLink() {
  const link = document.querySelector('#google-login-box a[href^="/api/auth/google"]');
  if (!link) return;
  link.addEventListener('click', (e) => {
    if (availableClasses.length < 2) return;
    if (!requireClassSelection()) {
      e.preventDefault();
      return;
    }
    link.href = `/api/auth/google?classSlug=${encodeURIComponent(selectedClassSlug)}`;
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initGoogleLoginButton();
  initClassSelector();
  initLinksFabVisibility();
  applyClassSubjects();
  applyScheduleTitle();
  initGoogleClassLink();
  if (handleGoogleAuthReturn()) return;

  // כניסה אוטומטית מהשמירה בדפדפן — רק כשיש גם טוקן חתום. בלי טוקן
  // השרת לא יודע מי המשתמשת ולאיזו כיתה היא שייכת, והלוח היה נטען
  // ריק או בכיתה הלא נכונה. במקרה כזה חוזרים למסך הכניסה.
  const savedUser = localStorage.getItem('class_app_user');
  const savedTime = localStorage.getItem('class_app_time');
  const savedToken = localStorage.getItem('class_app_token');

  if (savedUser && savedTime && savedToken) {
    const twoWeeks = 14 * 24 * 60 * 60 * 1000;
    if (Date.now() - parseInt(savedTime) < twoWeeks) {
      try {
        const userObj = JSON.parse(savedUser);
        currentToken = savedToken;
        // הכיתה שהשרת החתים בטוקן היא היחידה שנטענת — גם אם נשמרה בחירה אחרת.
        if (userObj.cls) setSelectedClassSlug(userObj.cls);
        currentUserId = userObj.id;
        currentUserName = userObj.full_name;
        initDashboard(userObj.full_name, userObj.email);
        return;
      } catch (e) {
        console.error('שמירת הסשן בדפדפן אינה תקינה', e);
      }
    }
    clearSessionStorage();
  } else if (savedUser || savedTime) {
    // שאריות של סשן ישן בלי טוקן — מנקים כדי שלא ייתפסו כ"מחוברת".
    clearSessionStorage();
  }
});

function saveSession(user, token) {
  currentUserId = user.id;
  currentUserName = user.full_name;
  // הכיתה שהשרת קבע — לא הבחירה שנשמרה בדפדפן. הן אמורות להיות זהות,
  // אבל רק השרת יודע בוודאות, והוא זה שהחתים את הטוקן.
  if (user.cls) setSelectedClassSlug(user.cls);
  localStorage.setItem('class_app_user', JSON.stringify(user));
  localStorage.setItem('class_app_time', Date.now().toString());
  // שמירת הטוקן כדי שפעולות מאובטחות (שליחת קבצים למייל, ניהול תור החלב) יצליחו.
  if (token) {
    currentToken = token;
    localStorage.setItem('class_app_token', token);
  }
  initDashboard(user.full_name, user.email);
}

// ניקוי הסשן בלבד — בלי שינוי במסך ובלי הודעה. משמשת גם בכניסה (לניקוי
// שאריות) וגם ב-X-Class-Changed, שאחריו הדף נטען מחדש.
function clearSessionStorage() {
  localStorage.removeItem('class_app_user');
  localStorage.removeItem('class_app_time');
  localStorage.removeItem('class_app_token');
  currentToken = null;
  currentUserId = null;
  currentUserName = null;
}

function logoutSession() {
  clearSessionStorage();
  dashboardApp.style.display = 'none';
  document.getElementById('user-profile-header').style.display = 'none';
  authContainer.style.display = 'block';
  const loginForm = document.getElementById('login-form');
  if (loginForm) loginForm.reset();
  showToast('התנתקת מהמערכת בהצלחה');
}

document.getElementById('show-register-btn').addEventListener('click', () => {
  loginSection.style.display = 'none';
  registerSection.style.display = 'block';
});
document.getElementById('show-login-btn').addEventListener('click', () => {
  registerSection.style.display = 'none';
  loginSection.style.display = 'block';
});

function setGreetingBanner(userName) {
  const hour = new Date().getHours();
  let greeting = 'שלום רב';
  if (hour >= 5 && hour < 12) greeting = `בוקר טוב, ${userName} ☕`;
  else if (hour >= 12 && hour < 17) greeting = `צהריים טובים, ${userName} ☀️`;
  else if (hour >= 17 && hour < 21) greeting = `ערב טוב, ${userName} 🌆`;
  else greeting = `לילה טוב, ${userName} 🌙`;

  document.getElementById('greeting-banner').textContent = greeting;
}

function showToast(message, isError = false, duration = 3500) {
  const toast = document.getElementById('toast-notification');
  toast.textContent = message;
  toast.className = isError ? 'error show' : 'show';

  // טיימר אחד בלבד: קריאה חוזרת מאפסת את הקודם כדי שהטוסט לא ייעלם מוקדם מדי
  if (showToast._timer) clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toast.className = '';
  }, duration);
}

// מטפל בתשובת שרת של נתיב "שלחי למייל"/"הורדה".
// אם הקובץ נמחק מהדרייב (404 + fileGone) — מקבלים הודעה ארוכה וברורה יותר
// מזמן הטוסט הרגיל, כי המשתמשת צריכה להבין שעליה להעלות את הקובץ מחדש.
// מחזיר true אם הטיפול נגמר כאן, אחרת את אובייקט השגיאה שהתקבל.
async function handleFileResponseError(res, fallbackMessage = 'שגיאה בשליחת הקובץ') {
  let data = {};
  try { data = await res.json(); } catch (e) { /* תשובה בלי גוף JSON */ }

  if (res.status === 404 && data.fileGone) {
    showToast(data.error, true, 9000);
    return true;
  }
  showToast(data.error || fallbackMessage, true);
  return true;
}

// סוגי קבצים ששירות המייל (Brevo) מסרב לקבל כקובץ מצורף, לפי ניסיון בפועל.
// הבדיקה כאן חוסכת למשתמשת סיבוב מיותר: בלי זה היא לוחצת, ממתינה להורדה
// מהדרייב ולשליחה, ורק בסוף מקבלת סירוב. עדיף לומר לה מיד, לפני הכל.
// הבדיקה לפי הסיומת ולא לפי mime-type — הוא לא עקבי בין דפדפנים ולפעמים ריק.
const UNSUPPORTED_MAIL_EXTENSIONS = ['md', 'markdown'];

// מחזיר הודעה אם אין טעם לשלוח את הקובץ הזה במייל, אחרת null.
// reason מגיע מהשרת כשכבר ידוע בוודאות (למשל מהבחירה ברשימה) — ואז הוא גובר.
function getUnsupportedMailFileMessage(fileName) {
  if (!fileName) return null;
  const extension = String(fileName).split('.').pop().toLowerCase();
  if (!UNSUPPORTED_MAIL_EXTENSIONS.includes(extension)) return null;
  return `קבצים מסוג ${extension} אינם ניתנים לשליחה במייל. אפשר להוריד אותם מהאתר בלחיצה על "הורדה".`;
}

// בודק את סוג הקובץ לפני שליחה למייל. מחזיר true אם אפשר להמשיך,
// false אם כבר הוצגה הודעה — ואז אין לשלוח בכלל.
function confirmMailFileSupported(fileName) {
  const message = getUnsupportedMailFileMessage(fileName);
  if (!message) return true;
  showToast(message, true, 8000);
  return false;
}

function setButtonLoading(button, loadingText) {
  if (!button) return () => {};
  const originalText = button.textContent;
  button.disabled = true;
  button.classList.add('is-loading');
  button.textContent = loadingText;
  return () => {
    button.disabled = false;
    button.classList.remove('is-loading');
    button.textContent = originalText;
  };
}

function normalizeAttachmentName(filename) {
  if (!filename) return 'פתיחת קובץ';
  try {
    const bytes = new Uint8Array([...filename].map(character => character.charCodeAt(0) & 0xff));
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return /[\u0590-\u05FF]/.test(decoded) ? decoded : filename;
  } catch (error) {
    return filename;
  }
}

function parseLocalDate(dateValue) {
  if (!dateValue) return new Date(NaN);
  if (typeof dateValue === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
    const [year, month, day] = dateValue.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  return new Date(dateValue);
}

// שעת המעבר ל"יום חדש" מבחינת המשתמשת: 4:00 לפנות בוקר.
// עד 4:00 לפנות בוקר עדיין נחשב "אתמול" לצורך התג "למחר!" —
// כך מטלה שמגישה מחר לא מסומנת "למחר" כבר בחצות של היום הקודם.
const LOGICAL_DAY_START_HOUR = 4;

// מחזיר את תאריך "היום הלוגי": אם השעה כעת לפני 4:00 לפנות בוקר,
// מוזזים יום אחד אחורה (השעה 01:00 נחשבת עדיין אתמול).
function getLogicalToday() {
  const now = new Date();
  if (now.getHours() < LOGICAL_DAY_START_HOUR) {
    now.setDate(now.getDate() - 1);
  }
  return now;
}

function getDateKey(dateValue) {
  const date = dateValue instanceof Date ? dateValue : parseLocalDate(dateValue);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeSubjectName(subject) {
  const normalized = String(subject || '')
    .normalize('NFKC')
    .replace(/[׳’`]/g, "'")
    .replace(/[–—−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  // "תרגול C#" הוא אותה מטלה כמו "C#" — לחיצה במערכת השעות על כל אחד מהם
  // מציגה את אותן מטלות. השמירה עצמה שומרת את המקצוע המקורי שנבחר.
  if (['c#', 'פרויקט c#', 'תכנות מתקדם עם c#', 'תרגול c#'].includes(normalized)) return 'c#';
  return normalized;
}

document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const full_name = document.getElementById('reg-name').value;
  // המייל נשלח באותיות קטנות — ההתחברות אינה רגישה לאותיות
  const email = document.getElementById('reg-email').value.trim().toLowerCase();
  const password = document.getElementById('reg-password').value;
  const msg = document.getElementById('register-message');

  if (!requireClassSelection()) return;

  try {
    const res = await authFetch(`${API_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name, email, password })
    });
    const data = await res.json();
    if (res.ok) {
      msg.textContent = 'ההרשמה הצליחה!';
      msg.style.color = 'var(--neon-cyan)';
      setTimeout(() => saveSession(data.user, data.token), 1000);
    } else {
      msg.textContent = data.error || 'שגיאה בהרשמה';
      msg.style.color = '#f43f5e';
    }
  } catch (err) {
    msg.textContent = 'תקלת תקשורת';
    msg.style.color = '#f43f5e';
  }
});

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('email').value.trim().toLowerCase();
  const password = document.getElementById('password').value;
  const msg = document.getElementById('login-message');

  if (!requireClassSelection()) return;

  try {
    const res = await authFetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (res.ok) {
      msg.textContent = 'התחברת בהצלחה!';
      msg.style.color = 'var(--neon-cyan)';
      setTimeout(() => saveSession(data.user, data.token), 1000);
    } else {
      msg.textContent = data.error || 'שגיאה בהתחברות';
      msg.style.color = '#f43f5e';
    }
  } catch (err) {
    msg.textContent = 'תקלת תקשורת';
    msg.style.color = '#f43f5e';
  }
});

function initDashboard(userName, email) {
  authContainer.style.display = 'none';
  dashboardApp.style.display = 'block';
  
  document.getElementById('user-profile-header').style.display = 'flex';
  document.getElementById('user-profile-name').textContent = userName;
  document.getElementById('user-avatar-circle').textContent = userName ? userName.charAt(0).toUpperCase() : 'U';

  setGreetingBanner(userName);
  showExamReminder();
  // הכיתה נקבעת סופית רק אחרי הכניסה (מהטוקן) — לכן מריצים כאן שוב
  // את התאמת המקצועות והכותרת, ולא מסתמכים על מה שנעשה בטעינת הדף
  applyClassSubjects();
  applyScheduleTitle();
  loadNotices();
  loadAssignments();
  loadAssignmentStats();
  loadMilkRotation();
  loadShvabimSchedule();
  loadWeeklyCalendar();
  loadEmailPreference();
  initTabs();
}

// ניווט בכרטיסיות: מציג פאנל אחד בלבד ומעדכן את הכפתור הפעיל
function initTabs() {
  const tabButtons = document.querySelectorAll('.tab-btn');
  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      // עדכון כפתורים פעילים
      tabButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      // עדכון פאנלים
      document.querySelectorAll('.tab-panel').forEach(panel => {
        panel.classList.toggle('active', panel.id === target);
      });
      // טעינת הנתונים של הלשונית שנפתחה
      if (target === 'tab-files' && typeof window.loadPersonalFiles === 'function') {
        window.loadPersonalFiles();
      }
      if (target === 'tab-files-by-subject' && typeof window.loadFilesBySubject === 'function') {
        window.loadFilesBySubject();
      }
      if (target === 'tab-sleep' && typeof window.loadSleep === 'function') {
        window.loadSleep();
      }
      // ללא גלילה — המעבר משאיר את התצוגה במקומה הנוכחי
    });
  });
}

async function loadEmailPreference() {
  const toggle = document.getElementById('daily-email-toggle');
  const timeInput = document.getElementById('daily-email-time');
  if (!toggle || !currentUserId) return;

  try {
    const response = await authFetch(`${API_URL}/auth/notification-settings/${currentUserId}`);
    if (response.ok) {
      const settings = await response.json();
      toggle.checked = settings.email_notifications;
      if (timeInput && settings.notification_time) {
        timeInput.value = settings.notification_time.slice(0, 5);
        timeInput.dataset.savedValue = timeInput.value;
      }
    }
  } catch (error) {
    showToast('לא הצלחנו לטעון את העדפת המייל', true);
  }
}

async function updateEmailPreference(enabled) {
  if (!currentUserId) return;
  const toggle = document.getElementById('daily-email-toggle');

  try {
    const response = await authFetch(`${API_URL}/auth/notification-settings/${currentUserId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email_notifications: enabled })
    });

    if (!response.ok) throw new Error('Preference update failed');
    showToast(enabled ? 'המייל היומי הופעל' : 'המייל היומי בוטל');
  } catch (error) {
    if (toggle) toggle.checked = !enabled;
    showToast('לא הצלחנו לשמור את העדפת המייל', true);
  }
}

async function updateEmailTime(notificationTime) {
  if (!currentUserId || !notificationTime) return;
  const timeInput = document.getElementById('daily-email-time');
  const previousTime = timeInput.dataset.savedValue || '';

  try {
    const response = await authFetch(`${API_URL}/auth/notification-settings/${currentUserId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notification_time: notificationTime })
    });
    if (!response.ok) throw new Error('Notification time update failed');
    timeInput.dataset.savedValue = notificationTime;
    showToast('שעת המייל היומי נשמרה');
  } catch (error) {
    timeInput.value = previousTime;
    showToast('לא הצלחנו לשמור את שעת המייל', true);
  }
}

setInterval(async () => {
  if (!currentUserId) return;
  try {
    const res = await authFetch(`${API_URL}/auth/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: currentUserId })
    });
    const data = await res.json();
    const badge = document.getElementById('online-count');
    if (badge && data.onlineCount !== undefined) {
      badge.textContent = data.onlineCount;
    }
  } catch (err) {}
}, 30000);

document.getElementById('notice-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('notice-title').value;
  const content = document.getElementById('notice-content').value;
  const attachmentInput = document.getElementById('notice-attachment');
  const attachments = attachmentInput ? Array.from(attachmentInput.files) : [];
  const restoreButton = setButtonLoading(e.currentTarget.querySelector('button[type="submit"]'), 'שולחת מייל...');
  showToast('המודעה נשמרת והמייל נשלח, נא להמתין...');

  try {
    const formData = new FormData();
    // הכותבת נקבעת בשרת לפי הטוקן — אין צורך (ואין אפשרות) לשלוח author_id.
    formData.append('title', title);
    formData.append('content', content);
    formData.append('is_important', 'true');
    // כל הקבצים שנבחרו נשלחים תחת אותו שדה (attachments) ונשמרים בנפרד בשרת
    attachments.forEach(file => formData.append('attachments', file));

    const res = await authFetch(`${API_URL}/notices`, {
      method: 'POST',
      body: formData
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'שגיאה בפרסום המודעה');
    showToast(result.emails_skipped
      ? 'המודעה פורסמה. שליחת המיילים מושהית כרגע לכיתה הזו'
      : result.email_failures
        ? `המודעה פורסמה, אך שליחת המייל נכשלה ל-${result.email_failures} משתמשות`
        : 'המודעה פורסמה ונשלח מייל אוטומטי לכולן!');
    document.getElementById('notice-form').reset();
    loadNotices();
  } catch (err) {
    showToast(err.message || 'שגיאה בפרסום המודעה', true);
  } finally {
    restoreButton();
  }
});

// ─────────────────────────── האזור האישי: קבצים ───────────────────────────
// כל קובץ נשמר בדרייב של המערכת, אך מוצג אך ורק למשתמשת שהעלתה אותו.
// השרת מסנן לפי user_id מהטוקן, והקבצים אינם משותפים בקישור ציבורי.

let personalFilesCache = [];

// ממיר גודל בבתים לטקסט קריא
function formatFileSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = size;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value < 10 && unitIndex > 0 ? 1 : 0)} ${units[unitIndex]}`;
}

// בורח מתווים שעלולים לשבור את ה-HTML במידע חוזר מהשרת
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ==================== מבצע שינה ==================== //
// התוכן נבנה כאן; הנתונים מגיעים מ-/api/sleep — ראו routes/sleep.js.
// כל מספרי הסטטיסטיקה מגיעים מחושבים מהשרת (services/sleepService.js),
// והדפדפן רק מצייר אותם — כדי שלא יהיו שני חישובים שיכולים לסתור זה את זה.

const SLEEP_SOURCE_LABELS = {
  phone: 'מהקו',
  admin: 'מנהלת',
};

// משפטי מוטיבציה — נבחרים לפי המצב שלה, כדי שהמשפט יהיה רלוונטי ולא הצהרה כללית
const SLEEP_MOTIVATION = {
  beforeReport: [
    'הלילה עוד לפנינו — שיחה קצרה לקו והוא נרשם.',
    'יעד אחד קטן להיום: לסגור את היום בזמן.',
    'עוד לא דיווחת על הלילה. אפשר לתקן את זה בשיחה אחת.',
  ],
  early: [
    'מקום כזה לא מגיע במקרה — את בונה לעצמך הרגל טוב.',
    'שעת שינה כזו היא השקעה שמחזירה את עצמה כל היום.',
    'כל הכבוד! עוד לילה כזה ואת כבר לא זוכרת איך זה היה אחרת.',
  ],
  late: [
    'לילה אחד לא קובע כלום — הלילה מתחילים מחדש.',
    'הגוף יודע להחזיר את השגרה, גם אחרי לילה ארוך.',
    'הדבר היחיד שנשאר הוא להתקשר הלילה בזמן.',
  ],
  streak: [
    'הרצף שלך ראוי לתשומת לב — תשמרי עליו.',
    'ככה נראית התמדה אמיתית.',
    'הרצף הזה הוא שלך לגמרי. את שומרת עליו.',
  ],
};

// משפט אקראי מתוך רשימה — משתמשים ב-Math.random ולא בערך קבוע,
// כדי שהמשפט לא יהיה אותו דבר בכל טעינה.
function sleepPickSentence(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// שעת שינה "מנורמלת" לגרף: 00:30 הופך ל-1470 כדי שיהיה מאוחר מ-22:30
function sleepComparableMinutes(time) {
  const match = String(time || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes < 16 * 60 ? minutes + 24 * 60 : minutes;
}

function sleepFormatAverage(minutes) {
  if (!Number.isFinite(minutes)) return '—';
  const normalized = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h = String(Math.floor(normalized / 60)).padStart(2, '0');
  const m = String(normalized % 60).padStart(2, '0');
  return `${h}:${m}`;
}

// גובה עמודה: 20:00 → 100%, 01:00 → 0% (השעות המוקדמות גבוהות יותר)
function sleepBarHeight(time) {
  const minutes = sleepComparableMinutes(time);
  if (minutes === null) return 8;
  const from = 20 * 60;
  const span = 5 * 60;
  return Math.max(8, Math.min(100, Math.round(((from + span - minutes) / span) * 100)));
}

function sleepStamp(status) {
  return status === 'on_time'
    ? '<span class="sleep-badge on-time">בזמן</span>'
    : '<span class="sleep-badge late">מאוחר</span>';
}

function sleepRenderHistory(rows) {
  if (!rows || !rows.length) {
    return '<p class="empty-state">עדיין לא נרשמו לילות.</p>';
  }
  const bars = rows
    .slice(-14)
    .map((row) => {
      const height = sleepBarHeight(row.bedtime);
      const tone = row.status === 'on_time' ? 'sleep-time-on' : 'sleep-time-late';
      const label = escapeHtml(row.bedtime);
      return `
        <div class="sleep-bar-col" title="${escapeHtml(row.sleep_date)} · ${label}">
          <div class="sleep-bar ${tone}" style="height:${height}%"></div>
          <span class="sleep-bar-label">${label}</span>
        </div>`;
    })
    .join('');
  return `<div class="sleep-bars">${bars}</div>`;
}

// כרטיס המיקום האישי — המספרים בלבד. אין שום שם של בת אחרת בתשובת השרת,
// ולכן גם לא במסך: רק "מקום X מתוך Y" והיחס שלה ליתר הכיתה.
function sleepRenderRanking(night) {
  if (!night) return '';
  const r = night.ranking || {};

  if (!r.reported) {
    return `
      <div class="sleep-rank sleep-rank-muted">
        <div class="sleep-rank-main">עוד לא דיווחת על הלילה של ${escapeHtml(night.sleepDate)}</div>
        <p class="sleep-note">דיווחו עד כה ${Number(night.reportedCount) || 0} מתוך ${Number(night.participants) || 0} בנות.</p>
      </div>`;
  }

  if (!r.counted) {
    return `
      <div class="sleep-rank sleep-rank-late">
        <div class="sleep-rank-main">הלילה נרשמת ב-${escapeHtml(night.myBedtime)} — מחוץ ליעד</div>
        <p class="sleep-note">הדירוג כולל רק מי שנרדמה עד שעת היעד. הלילה הבא הוא הזדמנות חדשה.</p>
      </div>`;
  }

  const ahead = Number(r.aheadOfMe) || 0;
  const relation = ahead === 0
    ? 'את הראשונה הלילה!'
    : `רק ${ahead} ${ahead === 1 ? 'בת' : 'בנות'} נרדמו מוקדם ממך`;

  return `
    <div class="sleep-rank">
      <div class="sleep-rank-place">
        <span class="sleep-rank-num">${Number(r.rank) || '—'}</span>
        <span class="sleep-rank-of">מתוך ${Number(r.total) || 0}</span>
      </div>
      <div class="sleep-rank-main">המקום שלך הלילה</div>
      <p class="sleep-rank-relation">${relation}</p>
      <p class="sleep-note">שעת השינה שלך: <strong>${escapeHtml(night.myBedtime)}</strong></p>
    </div>`;
}

// בוחר את סוג המשפט לפי המצב: לפני דיווח / בזמן / מאוחר / רצף ארוך
function sleepMotivationKind(night, stats) {
  if (Number(stats.streak) >= 3) return 'streak';
  if (!night || !night.myBedtime) return 'beforeReport';
  return night.myStatus === 'on_time' ? 'early' : 'late';
}

window.loadSleep = async function loadSleep() {
  const root = document.getElementById('sleep-root');
  if (!root || !currentUserId) return;

  root.innerHTML = '<p class="empty-state">טוען נתוני שינה...</p>';

  try {
    const meRes = await authFetch(`${API_URL}/sleep/me`);
    if (!meRes.ok) {
      root.innerHTML = '<p class="empty-state">לא הצלחנו לטעון את נתוני השינה.</p>';
      return;
    }

    const { settings, stats, night } = await meRes.json();

    // בחירת חלון הצינתוק נטענת בנפרד: אם היא נכשלת (למשל השרת עוד לא פרוס),
    // שאר מסך השינה ממשיך לעבוד כרגיל.
    let slotChoice = { slot: null, time: null, enabled: false, hasPhone: false };
    let slotOptions = [];
    let canRemind = false;
    try {
      const slotRes = await authFetch(`${API_URL}/sleep/me/list-slot`);
      if (slotRes.ok) {
        const data = await slotRes.json();
        slotChoice = data.choice || slotChoice;
        slotOptions = Array.isArray(data.slots) ? data.slots : [];
        canRemind = data.canEnable === true;
      }
    } catch (err) {
      console.warn('לא נטענה בחירת חלון הצינתוק:', err.message);
    }

    const lastNight = stats.lastNight;
    const improvement = Number(stats.improvementMinutes);
    const improvementHtml = Number.isFinite(improvement) && improvement > 0
      ? `<span class="sleep-trend up">שיפור של ${improvement} דקות</span>`
      : '';
    const motivation = sleepPickSentence(SLEEP_MOTIVATION[sleepMotivationKind(night, stats)]);

    root.innerHTML = `
      <div class="sleep-motivation">${escapeHtml(motivation)}</div>

      <div class="sleep-hero">
        <div class="sleep-tile">
          <span class="sleep-tile-label">הלילה הקודם</span>
          <strong>${lastNight ? escapeHtml(lastNight.bedtime) : '—'}</strong>
          ${lastNight ? sleepStamp(lastNight.status) : ''}
        </div>
        <div class="sleep-tile">
          <span class="sleep-tile-label">רצף</span>
          <strong class="sleep-streak">${Number(stats.streak) || 0}</strong>
          <span class="sleep-tile-label">לילות ברצף</span>
        </div>
        <div class="sleep-tile">
          <span class="sleep-tile-label">ממוצע שבועי</span>
          <strong>${sleepFormatAverage(stats.avgLast7Minutes)}</strong>
          ${improvementHtml}
        </div>
        <div class="sleep-tile">
          <span class="sleep-tile-label">עמידה ביעד</span>
          <strong>${Number(stats.onTimeRate) || 0}%</strong>
          <span class="sleep-tile-label">${Number(stats.onTimeNights) || 0} מתוך ${Number(stats.totalNights) || 0} לילות</span>
        </div>
      </div>

      <section class="card sleep-rank-card">
        <h3 class="card-title">המקום שלי בכיתה</h3>
        <p class="sleep-target">שעת היעד שלך: <strong>${escapeHtml(settings.sleep_target_time || '—')}</strong></p>
        ${sleepRenderRanking(night)}
      </section>

      <section class="card sleep-phone-card">
        <h3 class="card-title">הדיווח מתבצע בקו הטלפון</h3>
        <ol class="sleep-phone-steps">
          <li>מתקשרים למספר הקו של הכיתה:
            <a class="sleep-line-number" href="tel:+972772221375" dir="ltr">077-222-1375</a>
          </li>
          <li>הקו מבקש להקיש 1 — מקישים 1 ומסיימים. השעה נלקחת מהשעה של השיחה עצמה; אין צורך להקיש אותה.</li>
          <li>הדיווח עולה לאתר אוטומטית, והקו אומר לה לילה טוב.</li>
        </ol>
        <p class="sleep-note">דיווח לפני שהגיע זמן השינה? יירשם הזמן שבו התקשרת — לכן עדיף להתקשר בסמוך לשעת השינה שלך.</p>
        <p class="sleep-note">
          ${settings.phone_number
            ? `המספר המשויך לחשבון שלך: <strong>${escapeHtml(settings.phone_number)}</strong>`
            : 'עוד לא הוגדר מספר טלפון לחשבון שלך — הקו לא יזהה אותך בלעדיו.'}
        </p>
        <form id="sleep-phone-form" class="form-well form-row">
          <label class="field-label" for="sleep-phone">מספר טלפון לדיווח</label>
          <input type="tel" id="sleep-phone" inputmode="tel" autocomplete="tel"
                 placeholder="05xxxxxxxx" value="${escapeHtml(settings.phone_number || '')}">
          <button type="submit" class="neon-btn">שמירת המספר</button>
        </form>
        <p class="sleep-note">יש להזין את המספר שממנו תתבצע השיחה — הקו מזהה אותך לפי המחייג.</p>
      </section>

      ${sleepRenderReminderCard(slotChoice, slotOptions, canRemind)}

      <section class="card sleep-history">
        <h3 class="card-title">14 הלילות האחרונים</h3>
        ${sleepRenderHistory(stats.history || [])}
      </section>
    `;

    const phoneForm = document.getElementById('sleep-phone-form');
    if (phoneForm) {
      phoneForm.addEventListener('submit', (event) => {
        event.preventDefault();
        sleepSavePhone();
      });
    }

    const slotGrid = document.getElementById('sleep-slot-grid');
    if (slotGrid) {
      slotGrid.addEventListener('click', (event) => {
        const button = event.target.closest('[data-slot]');
        if (!button || button.disabled) return;
        const slot = button.dataset.slot === 'none' ? null : Number(button.dataset.slot);
        sleepSaveListSlot(slot);
      });
    }
  } catch (err) {
    console.error('שגיאה בטעינת שינה:', err);
    root.innerHTML = '<p class="empty-state">לא הצלחנו לטעון את נתוני השינה.</p>';
  }
};

// כרטיס הצינתוק: 12 כפתורי חלון חצי-שעה (22:30 … 04:00) וכפתור "לא רוצה".
// הבחירה כאן נשמרת באתר; הרישום לרשימה עצמו נעשה בקו, ולכן הכרטיס מסביר זאת.
// אם השירות עדיין לא הופעל בשרת (canRemind=false) — הכפתורים מושבתים.
function sleepRenderReminderCard(choice, slots, canRemind) {
  const c = choice || {};
  const selected = c.slot === null || c.slot === undefined ? null : Number(c.slot);

  if (!canRemind) {
    return `
      <section class="card sleep-reminder-card">
        <h3 class="card-title">תזכורת טלפונית ללכת לישון</h3>
        <p class="sleep-note">התזכורת עדיין אינה זמינה. בינתיים אפשר להמשיך לדווח על השינה בקו כרגיל.</p>
      </section>`;
  }

  const buttons = (slots || []).map(({ slot, time }) => `
    <button type="button" class="sleep-slot-btn ${selected === slot ? 'is-selected' : ''}"
            data-slot="${slot}" aria-pressed="${selected === slot}">
      <span class="sleep-slot-time" dir="ltr">${escapeHtml(time)}</span>
    </button>`).join('');

  const statusHtml = selected === null
    ? '<p class="sleep-note">עוד לא בחרת חלון.</p>'
    : selected === 13
      ? '<p class="sleep-note">בחרת שלא לקבל תזכורת.</p>'
      : `<p class="sleep-note">בחרת חלון <strong dir="ltr">${escapeHtml(c.time || '')}</strong>.</p>`;

  return `
    <section class="card sleep-reminder-card">
      <h3 class="card-title">תזכורת טלפונית ללכת לישון</h3>
      <p class="sleep-note">בחרי חלון — הקו יצלצל אלייך בתוך החלון הזה ותזכיר לך ללכת לישון.</p>
      <div class="sleep-slot-grid" id="sleep-slot-grid">
        ${buttons}
        <button type="button" class="sleep-slot-btn sleep-slot-none ${selected === 13 ? 'is-selected' : ''}"
                data-slot="13" aria-pressed="${selected === 13}">
          <span class="sleep-slot-time">לא רוצה תזכורת</span>
        </button>
      </div>
      ${statusHtml}
      <p class="sleep-note">
        הרישום לרשימת הצינתוקים נעשה בקו הטלפון
        (<a class="sleep-line-number" href="tel:+972772221375" dir="ltr">077-222-1375</a>).
        ${c.hasPhone ? '' : 'קודם יש לשמור כאן למטה את מספר הטלפון שממנו תתבצע השיחה.'}
      </p>
    </section>`;
}

async function sleepSaveListSlot(slot) {
  try {
    const response = await authFetch(`${API_URL}/sleep/me/list-slot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'שגיאה בשמירת הבחירה');
    showToast(data.message || 'הבחירה נשמרה');
    await window.loadSleep();
  } catch (err) {
    showToast(err.message || 'לא הצלחנו לשמור את הבחירה', true);
  }
}

async function sleepSavePhone() {
  const input = document.getElementById('sleep-phone');
  const phone = input ? input.value.trim() : '';

  try {
    const response = await authFetch(`${API_URL}/sleep/me/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: phone }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'שגיאה בשמירת המספר');
    showToast('המספר נשמר — מעכשיו הקו יזהה אותך');
    await window.loadSleep();
  } catch (err) {
    showToast(err.message || 'לא הצלחנו לשמור את המספר', true);
  }
}

window.loadPersonalFiles = async function loadPersonalFiles() {
  const list = document.getElementById('personal-files-list');
  const summary = document.getElementById('personal-files-summary');
  const filter = document.getElementById('personal-files-filter');
  if (!list) return;

  const subjectFilter = filter ? filter.value : '';
  const query = subjectFilter ? `?subject=${encodeURIComponent(subjectFilter)}` : '';

  try {
    const res = await authFetch(`${API_URL}/personal-files${query}`);
    if (!res.ok) throw new Error('שגיאה בטעינת הקבצים');
    personalFilesCache = await res.json();

    if (summary) {
      summary.textContent = personalFilesCache.length
        ? `${personalFilesCache.length} קבצים באזור האישי`
        : '';
    }

    if (!personalFilesCache.length) {
      list.innerHTML = '<div class="empty-state">עדיין לא העלית קבצים לאזור האישי.</div>';
    } else {
      list.innerHTML = personalFilesCache.map(file => {
        const uploadedAt = file.created_at
          ? parseLocalDate(file.created_at).toLocaleDateString('he-IL')
          : '';
        const size = formatFileSize(file.size_bytes);

        return `
          <div class="assignment-card" style="border-right-color: var(--neon-purple);">
            <div class="assignment-subject-row">
              <div class="assignment-subject">${escapeHtml(file.subject)}</div>
              <span style="font-size:0.7rem; background: rgba(168,85,247,0.2); color: var(--neon-purple); padding:2px 7px; border-radius:10px;">🔒 אישי</span>
            </div>
            <div class="assignment-title">📄 ${escapeHtml(file.file_name)}</div>
            <div class="assignment-date">
              הועלה: ${uploadedAt}${size ? ' · ' + size : ''}
            </div>
            <div style="display:flex; gap:8px; margin-top:10px; flex-wrap:wrap;">
              <button onclick="downloadPersonalFile(${file.id})" class="neon-btn outline" style="width:auto; padding:5px 9px; font-size:0.78rem;">הורדה ⬇️</button>
              <button onclick="sendPersonalFileToEmail(${file.id})" class="neon-btn outline" style="width:auto; padding:5px 9px; font-size:0.78rem;">שלחי לי למייל 📧</button>
              <button onclick="deletePersonalFile(${file.id})" class="neon-btn outline" style="width:auto; padding:5px 9px; font-size:0.78rem;">מחיקה 🗑</button>
            </div>
          </div>`;
      }).join('');
    }

    loadPersonalFilesFilter();
  } catch (err) {
    list.innerHTML = '<div class="empty-state">שגיאה בטעינת הקבצים</div>';
  }
};

// בונה את רשימת הסינון לפי המקצועות שקיימים בפועל אצל המשתמשת
async function loadPersonalFilesFilter() {
  const filter = document.getElementById('personal-files-filter');
  if (!filter) return;

  const currentValue = filter.value;

  try {
    const res = await authFetch(`${API_URL}/personal-files`);
    if (!res.ok) return;
    const allFiles = await res.json();
    const subjects = [...new Set(allFiles.map(f => f.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'he'));

    filter.innerHTML = '<option value="">כל המקצועות</option>'
      + subjects.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');

    // שומרים על הסינון שנבחר אם הוא עדיין קיים
    if (subjects.includes(currentValue)) filter.value = currentValue;
  } catch (err) {}
}

document.getElementById('personal-files-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const subject = document.getElementById('personal-file-subject').value;
  const input = document.getElementById('personal-file-input');
  const files = input ? Array.from(input.files) : [];
  const restoreButton = setButtonLoading(e.currentTarget.querySelector('button[type="submit"]'), 'מעלה...');
  // שומרים את הטופס מראש: currentTarget מתאפס אחרי await, ואז אי אפשר לאפס אותו
  const form = e.currentTarget;

  if (!subject) {
    showToast('נא לבחור מקצוע לקובץ', true);
    restoreButton();
    return;
  }
  if (!files.length) {
    showToast('נא לבחור לפחות קובץ אחד', true);
    restoreButton();
    return;
  }

  try {
    const formData = new FormData();
    formData.append('subject', subject);
    files.forEach(file => formData.append('files', file));

    const res = await authFetch(`${API_URL}/personal-files`, {
      method: 'POST',
      body: formData
    });
    // תשובה תקינה: 201 עם מערך הקבצים שנשמרו
    // תשובה חלקית: 207 עם { files: [...], error }
    const result = await res.json().catch(() => ({}));

    if (res.status === 207) {
      const savedCount = Array.isArray(result.files) ? result.files.length : 0;
      showToast(`הועלו ${savedCount} מתוך ${files.length} קבצים — חלקם נכשלו`, true);
    } else if (!res.ok) {
      throw new Error(result.error || 'שגיאה בהעלאת הקבצים');
    } else {
      const savedCount = Array.isArray(result) ? result.length : files.length;
      showToast(`הועלו ${savedCount} קבצים לאזור האישי!`);
    }

    form.reset();
    window.loadPersonalFiles();
  } catch (err) {
    showToast(err.message || 'שגיאה בהעלאת הקבצים', true);
  } finally {
    restoreButton();
  }
});

document.getElementById('personal-files-filter').addEventListener('change', () => {
  window.loadPersonalFiles();
});

// ===== טאב "קבצים לפי מקצוע" =====
// מרכז את כל קבצי המטלות לפי מקצוע (כולל מטלות שנמחקו לכולן),
// עם חיפוש ושליחה למייל של כל קובץ בנפרד.
let filesBySubjectCache = [];

window.loadFilesBySubject = async function loadFilesBySubject() {
  const list = document.getElementById('files-by-subject-list');
  const empty = document.getElementById('files-by-subject-empty');
  const summary = document.getElementById('files-by-subject-summary');
  if (!list) return;

  try {
    const res = await authFetch(`${API_URL}/assignments/files-by-subject`);
    if (!res.ok) throw new Error('שגיאה בטעינת הקבצים');
    filesBySubjectCache = await res.json();
    if (!Array.isArray(filesBySubjectCache)) filesBySubjectCache = [];
    renderFilesBySubject();
  } catch (err) {
    list.innerHTML = '<div class="empty-state">שגיאה בטעינת הקבצים</div>';
    if (empty) empty.hidden = true;
    if (summary) summary.textContent = '';
  }
};

function renderFilesBySubject() {
  const list = document.getElementById('files-by-subject-list');
  const empty = document.getElementById('files-by-subject-empty');
  const summary = document.getElementById('files-by-subject-summary');
  const search = document.getElementById('files-by-subject-search');
  if (!list) return;

  const query = normalizeSubjectName(search ? search.value : '');
  const groups = filesBySubjectCache
    .map(group => {
      const files = (group.files || []).filter(f =>
        !query ||
        normalizeSubjectName(f.originalName).includes(query) ||
        normalizeSubjectName(f.assignmentTitle).includes(query) ||
        normalizeSubjectName(group.subject).includes(query)
      );
      return { ...group, files };
    })
    .filter(group => group.files.length > 0);

  const totalFiles = groups.reduce((sum, g) => sum + g.files.length, 0);
  if (summary) {
    summary.textContent = totalFiles
      ? `${totalFiles} קבצים ב-${groups.length} מקצועות`
      : '';
  }

  if (!totalFiles) {
    list.innerHTML = '';
    if (empty) empty.hidden = false;
    return;
  }
  if (empty) empty.hidden = true;

  list.innerHTML = groups.map(group => {
    const rows = group.files.map(f => {
      const name = escapeHtml(normalizeAttachmentName(f.originalName));
      const title = escapeHtml(f.assignmentTitle || '');
      const date = f.dueDate ? parseLocalDate(f.dueDate).toLocaleDateString('he-IL') : '';
      const openLink = f.webViewLink
        ? `<a href="${escapeHtml(f.webViewLink)}" target="_blank" rel="noopener" class="neon-btn outline subject-file-btn" style="text-decoration:none;">פתיחה 🔗</a>`
        : '';
      return `
        <div class="subject-file-row">
          <div class="subject-file-info">
            <div class="subject-file-name">📎 ${name}</div>
            <div class="subject-file-meta">
              ${title}${date ? ' · הגשה: ' + escapeHtml(date) : ''}
              ${f.isDeleted ? ' · <span class="assignment-deleted-badge">נמחקה אצל כולן</span>' : ''}
            </div>
          </div>
          <div class="subject-file-actions">
            ${openLink}
            <button onclick="sendAssignmentToEmail(${Number(f.assignmentId)}, ${Number(f.fileId)})" class="neon-btn outline subject-file-btn">שלחי למייל 📧</button>
          </div>
        </div>`;
    }).join('');

    return `
      <div class="assignment-card subject-file-group">
        <div class="assignment-subject-row">
          <div class="assignment-subject">${escapeHtml(group.subject || 'כללי')}</div>
          <span class="subject-file-count">${group.files.length} קבצים</span>
        </div>
        <div class="subject-file-list">${rows}</div>
      </div>`;
  }).join('');
}

// חיפוש חי בטאב הקבצים
(() => {
  const search = document.getElementById('files-by-subject-search');
  if (search) search.addEventListener('input', renderFilesBySubject);
})();

// הורדה דרך בקשה מאומתת — הקובץ עצמו אינו נגיש בקישור ציבורי
window.downloadPersonalFile = async function downloadPersonalFile(fileId) {
  try {
    const res = await authFetch(`${API_URL}/personal-files/${fileId}/download`);
    if (!res.ok) {
      await handleFileResponseError(res, 'שגיאה בהורדת הקובץ');
      return;
    }

    const disposition = res.headers.get('Content-Disposition') || '';
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
    let fileName = 'קובץ';
    if (utf8Match) {
      try { fileName = decodeURIComponent(utf8Match[1]); } catch (e) { fileName = utf8Match[1]; }
    } else if (plainMatch) {
      fileName = plainMatch[1];
    }

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } catch (err) {
    showToast(err.message || 'שגיאה בהורדת הקובץ', true);
  }
};

window.deletePersonalFile = async function deletePersonalFile(fileId) {
  const file = personalFilesCache.find(f => Number(f.id) === Number(fileId));
  const fileLabel = file ? `"${file.file_name}"` : 'קובץ זה';
  if (!await showCustomConfirm('מחיקת קובץ', `האם למחוק את ${fileLabel} מהאזור האישי?`)) return;

  try {
    const res = await authFetch(`${API_URL}/personal-files/${fileId}`, { method: 'DELETE' });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'שגיאה במחיקת הקובץ');
    }
    showToast('הקובץ נמחק');
    window.loadPersonalFiles();
  } catch (err) {
    showToast(err.message || 'שגיאה במחיקת הקובץ', true);
  }
};

// ==================== הוספת מטלה מהירה בלי התחברות ====================
// זמין בכל מצב: מהמסך הראשי (כרטיס "הוספה מהירה"), מהכפתור הצדדי בכל עמוד,
// ומהמסך המחובר — כדי שהמטלה תופיע מיד ברשימה בלי רענון.
// המטלה נשמרת בשרת ומופיעה אצל כולן, כי רשימת המטלות משותפת לכיתה.

// רשימת המקצועות מגיעה מהתפריט של טופס ההוספה שבכרטיס המטלות
function getSubjectOptions() {
  const source = document.getElementById('new-assignment-subject');
  const options = source ? Array.from(source.options).filter(o => o.value) : [];
  return options.map(o => ({ value: o.value, label: o.textContent.trim() }));
}

// ממלא כל תפריט מקצוע ריק (שומר על מה שנבחר, למילוי חוזר)
function fillSubjectSelect(select) {
  if (!select || select.dataset.filled === 'true') return;
  getSubjectOptions().forEach(({ value, label }) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  });
  select.dataset.filled = 'true';
}

function localTodayKey() {
  const now = new Date();
  return getDateKey(now);
}

function initQuickAdd() {
  ['quick-add-anon-subject', 'quick-add-modal-subject'].forEach(id => fillSubjectSelect(document.getElementById(id)));

  ['quick-add-anon-date', 'quick-add-modal-date'].forEach(id => {
    const input = document.getElementById(id);
    if (!input) return;
    // ברירת מחדל: מחר — שדה התאריך נשאר חובה כדי שכולם ידעו מתי להגיש
    if (!input.value) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      input.value = getDateKey(tomorrow);
    }
    input.min = localTodayKey();
  });

  const anonForm = document.getElementById('quick-add-anon-form');
  if (anonForm) {
    anonForm.addEventListener('submit', e => submitQuickAdd(
      e.currentTarget,
      'quick-add-anon-subject',
      'quick-add-anon-title',
      'quick-add-anon-date'
    ));
    // הטופס החיצוני תומך בקובץ בדיוק כמו החלון: אותם שמות, אותו טיפול.
    // מאפיין accept לא מוגבל בכוונה — רוב סוגי הקבצים אינם בטוחים לפתיחה
    // אך בטוחים לגמרי להעברה, וכפייה של סינון הייתה מונעת העלאת קבצים
    // לגיטימיים. השרת הוא שמוודא את הסוג ואת הגודל.
    initQuickAddFileHint(anonForm);
  }

  const modalForm = document.getElementById('quick-add-modal-form');
  if (modalForm) {
    modalForm.addEventListener('submit', e => submitQuickAdd(
      e.currentTarget,
      'quick-add-modal-subject',
      'quick-add-modal-title',
      'quick-add-modal-date',
      () => closeQuickAddModal()
    ));
    initQuickAddFileHint(modalForm);
  }
}

// מציג ליד שדה הקובץ את שם הקובץ שנבחר וגודלו, ומאפס את הרמז
// כשמנקים את השדה (למשל אחרי שליחה מוצלחת או בחירת "ביטול").
function initQuickAddFileHint(form) {
  const input = form.querySelector('input[type="file"]');
  const hint = form.querySelector('.quick-add-file-hint');
  if (!input || !hint) return;

  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    hint.hidden = !file;
    hint.classList.toggle('is-error', !!file && file.size > QUICK_ADD_MAX_FILE_BYTES);
    hint.textContent = file
      ? describeQuickAddFile(file) + (file.size > QUICK_ADD_MAX_FILE_BYTES ? ` — גדול מדי, עד ${QUICK_ADD_MAX_FILE_LABEL}` : '')
      : '';
  });

  form.addEventListener('reset', () => {
    hint.hidden = true;
    hint.textContent = '';
    hint.classList.remove('is-error');
  });
}

// קובץ מצורף בודד (אופציונלי) מתוך טופס — null אם לא נבחר קובץ.
// התקרה חייבת להיות זהה לזו של השרת (routes/assignments.js) — אחרת
// הדפדפן יחסום קובץ לגיטימי, או להפך: ישלח קובץ שהשרת ידחה.
const QUICK_ADD_MAX_FILE_BYTES = 25 * 1024 * 1024;

// טקסט אחד לשתי ההודעות על חריגת גודל, כדי שלא ייווצר פער ביניהן.
const QUICK_ADD_MAX_FILE_LABEL = `${Math.round(QUICK_ADD_MAX_FILE_BYTES / (1024 * 1024))}MB`;

function getQuickAddAttachment(form) {
  const input = form.querySelector('input[type="file"]');
  if (!input || !input.files || !input.files.length) return null;
  return input.files[0];
}

// שם קובץ בר-הצגה לרמז מתחת לשדה הקובץ
function describeQuickAddFile(file) {
  if (!file) return '';
  const mb = (file.size / (1024 * 1024)).toFixed(1);
  return `${file.name} (${mb}MB)`;
}

async function submitQuickAdd(form, subjectId, titleId, dateId, onSuccess) {
  const subject = document.getElementById(subjectId).value;
  const title = document.getElementById(titleId).value.trim();
  const due_date = document.getElementById(dateId).value;
  const file = getQuickAddAttachment(form);

  if (file && file.size > QUICK_ADD_MAX_FILE_BYTES) {
    showToast(`הקובץ גדול מדי — עד ${QUICK_ADD_MAX_FILE_LABEL}`, true);
    return;
  }

  const restoreButton = setButtonLoading(form.querySelector('button[type="submit"]'), 'שולחת...');

  try {
    // FormData בשני המקרים: כשאין קובץ זה פשוט אותו שדות טקסט,
    // וכשיש — הקובץ עובר בשרת דרך multer ונשמר ב-Google Drive.
    const body = new FormData();
    body.append('subject', subject);
    body.append('title', title);
    body.append('due_date', due_date);
    if (file) body.append('attachments', file, file.name);

    // בלי כותרת Content-Type — הדפדפן מוסיף בעצמו את ה-boundary של FormData
    const res = await authFetch(`${API_URL}/assignments/quick`, {
      method: 'POST',
      body
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      showToast(data.error || 'שגיאה בהוספת המטלה', true);
      return;
    }

    form.reset();
    // אחרי reset ברירת המחדל של התאריך מתאפסת — מחזירים אותה
    const dateInput = document.getElementById(dateId);
    if (dateInput) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      dateInput.value = getDateKey(tomorrow);
    }

    if (typeof onSuccess === 'function') onSuccess();
    // אם השרת קיבל את המטלה אבל הקובץ לא נשמר — אומרים את זה במפורש
    if (file && Array.isArray(data.files) && !data.files.length) {
      showToast('המטלה נוספה, אבל הקובץ לא נשמר 😕', true);
    } else {
      showToast(file ? 'המטלה והקובץ נוספו לכולן! ✨' : 'המטלה נוספה לכולן! ✨');
    }

    // מרועננת רק אם המשתמשת מחוברת ויש לוח מטלות בזיכרון
    if (currentUserId && typeof loadAssignments === 'function') {
      loadAssignments();
      loadAssignmentStats();
      loadWeeklyCalendar();
      loadShvabimSchedule();
    }
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  } finally {
    restoreButton();
  }
}

// ───────── פתיחה/סגירה של חלונות דרך מחלקות ─────────
// מדיניות האבטחה של האתר (CSP) חוסמת שינוי סגנון ישירות מהסקריפט
// (style.display = 'flex' נחסם), ולכן החלון נפתח ע"י מחלקת .is-open,
// שהסגנון שלה יושב בגיליון ה-CSS המורשה.
function setOverlayOpen(modal, open) {
  if (!modal) return;
  modal.classList.toggle('is-open', open);
  // כפתורי הצד מוסתרים רק כשבאמת נשאר חלון פתוח —
  // למשל כשעוברים מחלון אחד לאחר (דיווח שגיאה ← הגדרות).
  document.body.classList.toggle(
    'has-open-overlay',
    !!document.querySelector('.overlay.is-open')
  );
}

function isOverlayOpen(modal) {
  return !!modal && modal.classList.contains('is-open');
}

window.openQuickAddModal = function openQuickAddModal() {
  const modal = document.getElementById('quick-add-modal');
  if (!modal) return;
  setOverlayOpen(modal, true);
  const firstField = modal.querySelector('select, input');
  if (firstField) firstField.focus();
};

window.closeQuickAddModal = function closeQuickAddModal() {
  setOverlayOpen(document.getElementById('quick-add-modal'), false);
};

// Esc סוגר את החלון; לחיצה על הרקע שמחוץ לכרטיס גם היא סוגרת
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (isOverlayOpen(document.getElementById('quick-add-modal'))) {
    window.closeQuickAddModal();
  }
});

const quickAddModal = document.getElementById('quick-add-modal');
if (quickAddModal) {
  quickAddModal.addEventListener('click', e => {
    if (e.target === quickAddModal) window.closeQuickAddModal();
  });
}

initQuickAdd();

// ───────────────────── עריכת מטלה קיימת ─────────────────────
// פתוחה לכל משתמשת מחוברת: כותרת, פירוט, תאריך, מקצוע, והוספה/הסרה של קבצים.
let editingAssignment = null;

window.openEditAssignmentModal = async function openEditAssignmentModal(assignmentId) {
  const modal = document.getElementById('edit-assignment-modal');
  if (!modal) {
    showToast('חלון העריכה לא נמצא', true);
    return;
  }

  const form = document.getElementById('edit-assignment-form');
  const filesBox = document.getElementById('edit-assignment-files');
  const newFilesBox = document.getElementById('edit-assignment-new-files');

  try {
    if (!currentUserId) throw new Error('כדי לערוך מטלה יש להתחבר קודם');
    const res = await authFetch(`${API_URL}/assignments`);
    if (!res.ok) throw new Error('שגיאה בטעינת המטלה');
    const assignments = await res.json();
    editingAssignment = Array.isArray(assignments)
      ? assignments.find(a => Number(a.id) === Number(assignmentId))
      : null;
  } catch (err) {
    showToast(err.message || 'שגיאה בטעינת המטלה', true);
    return;
  }

  if (!editingAssignment) {
    showToast('המטלה לא נמצאה', true);
    return;
  }

  const a = editingAssignment;
  form.dataset.assignmentId = String(a.id);
  form.reset();

  // מילויים של השדות — אילו קיימים בדף
  const subjectSelect = document.getElementById('edit-assignment-subject');
  fillSubjectSelect(subjectSelect);
  if (subjectSelect) {
    const subject = a.subject || '';
    // אם המקצוע לא קיים ברשימה — מוסיפים אותו כערך זמני כדי שלא יאבד
    if (![...subjectSelect.options].some(opt => opt.value === subject)) {
      const opt = document.createElement('option');
      opt.value = subject;
      opt.textContent = subject;
      subjectSelect.appendChild(opt);
    }
    subjectSelect.value = subject;
  }
  const titleInput = document.getElementById('edit-assignment-title');
  if (titleInput) titleInput.value = a.title || '';
  const descInput = document.getElementById('edit-assignment-description');
  if (descInput) descInput.value = a.description || '';
  const dateInput = document.getElementById('edit-assignment-due-date');
  if (dateInput) dateInput.value = a.due_date ? getDateKey(parseLocalDate(a.due_date)) : '';
  if (newFilesBox) newFilesBox.value = '';

  if (filesBox) {
    const files = Array.isArray(a.files) && a.files.length
      ? a.files
      : (a.drive_file_id ? [{ id: null, original_name: a.attachment_name, drive_file_id: a.drive_file_id }] : []);

    if (!files.length) {
      filesBox.innerHTML = '<div class="edit-assignment-no-files">אין קבצים מצורפים למטלה.</div>';
    } else {
      filesBox.innerHTML = files.map(f => {
        const name = escapeHtml(normalizeAttachmentName(f.original_name || 'קובץ'));
        // קובץ מהשדות הישנים (בלי רשומה בטבלת הקבצים) — לא ניתן להסיר אותו מכאן
        const removeBtn = f.id
          ? `<button type="button" class="edit-assignment-file-remove" data-file-id="${Number(f.id)}" title="הסרת הקובץ מהמטלה">הסרה ✕</button>`
          : '<span class="edit-assignment-file-legacy">קובץ מקורי</span>';
        return `<div class="edit-assignment-file-row"><span>📎 ${name}</span>${removeBtn}</div>`;
      }).join('');
    }
  }

  setOverlayOpen(modal, true);
  if (titleInput) titleInput.focus();
};

window.closeEditAssignmentModal = function closeEditAssignmentModal() {
  setOverlayOpen(document.getElementById('edit-assignment-modal'), false);
};

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (isOverlayOpen(document.getElementById('edit-assignment-modal'))) {
    window.closeEditAssignmentModal();
  }
});

(() => {
  const modal = document.getElementById('edit-assignment-modal');
  if (modal) {
    modal.addEventListener('click', e => {
      if (e.target === modal) window.closeEditAssignmentModal();
    });
  }

  // הסרת קובץ מהמטלה — נשמרת מיד
  const filesBox = document.getElementById('edit-assignment-files');
  if (filesBox) {
    filesBox.addEventListener('click', async e => {
      const btn = e.target.closest('[data-file-id]');
      if (!btn) return;
      const assignmentId = document.getElementById('edit-assignment-form')?.dataset.assignmentId;
      if (!assignmentId) return;

      if (!await showCustomConfirm(
        'הסרת קובץ',
        'הקובץ יוסר מהמטלה אצל כולן. להמשיך?',
        'הסירי',
        'ביטול'
      )) return;

      const restore = setButtonLoading(btn, 'מסירה...');
      try {
        const res = await authFetch(`${API_URL}/assignments/${assignmentId}/files/${btn.dataset.fileId}`, {
          method: 'DELETE'
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          showToast(data.error || 'שגיאה בהסרת הקובץ', true);
          return;
        }
        showToast('הקובץ הוסר מהמטלה');
        await window.openEditAssignmentModal(assignmentId);
        loadAssignments();
        loadWeeklyCalendar();
      } catch (err) {
        showToast('תקלת תקשורת מול השרת', true);
      } finally {
        restore();
      }
    });
  }

  const form = document.getElementById('edit-assignment-form');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const assignmentId = form.dataset.assignmentId;
    if (!assignmentId) return;

    const subject = document.getElementById('edit-assignment-subject')?.value || '';
    const title = (document.getElementById('edit-assignment-title')?.value || '').trim();
    const description = document.getElementById('edit-assignment-description')?.value || '';
    const dueDate = document.getElementById('edit-assignment-due-date')?.value || '';
    const newFiles = document.getElementById('edit-assignment-new-files');

    if (!subject) { showToast('נא לבחור מקצוע', true); return; }
    if (!title) { showToast('נא למלא כותרת למטלה', true); return; }
    if (!dueDate) { showToast('נא לבחור תאריך הגשה', true); return; }

    const restoreButton = setButtonLoading(form.querySelector('button[type="submit"]'), 'שומרת...');
    try {
      const body = new FormData();
      body.append('subject', subject);
      body.append('title', title);
      body.append('description', description);
      body.append('due_date', dueDate);
      if (newFiles && newFiles.files) {
        Array.from(newFiles.files).forEach(file => body.append('attachments', file));
      }

      const res = await authFetch(`${API_URL}/assignments/${assignmentId}`, {
        method: 'PUT',
        body
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'שגיאה בשמירת המטלה', true);
        return;
      }

      window.closeEditAssignmentModal();
      showToast('המטלה עודכנה אצל כולן! ✨');
      loadAssignments();
      loadAssignmentStats();
      loadWeeklyCalendar();
      loadShvabimSchedule();
      if (typeof window.loadFilesBySubject === 'function') window.loadFilesBySubject();
    } catch (err) {
      showToast('תקלת תקשורת מול השרת', true);
    } finally {
      restoreButton();
    }
  });
})();

// ───────────────────── דיווח על תקלות ובקשות פיצ'רים ─────────────────────
window.toggleFeedbackMenu = function toggleFeedbackMenu() {
  const modal = document.getElementById('feedback-modal');
  if (!modal) return;
  setOverlayOpen(modal, !isOverlayOpen(modal));
};

const feedbackForm = document.getElementById('feedback-form');
if (feedbackForm) feedbackForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const type = document.getElementById('feedback-type').value;
  const description = document.getElementById('feedback-description').value.trim();
  const screenshotInput = document.getElementById('feedback-screenshot');
  const modal = document.getElementById('feedback-modal');
  const restoreButton = setButtonLoading(feedbackForm.querySelector('button[type="submit"]'), 'שולחת...');

  let screenshotDataUrl = '';
  try {
    if (screenshotInput && screenshotInput.files && screenshotInput.files[0]) {
      const file = screenshotInput.files[0];
      const reader = new FileReader();
      screenshotDataUrl = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('שגיאה בקריאת צילום המסך'));
        reader.readAsDataURL(file);
      });
    }

    if (!description) {
      throw new Error('יש לכתוב תיאור לפני השליחה');
    }

    const res = await authFetch(`${API_URL}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, description, screenshotDataUrl })
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error || 'שגיאה בשליחת הפנייה');

    showToast('הפנייה נשלחה בהצלחה! תודה על העדכון 🙏');
    feedbackForm.reset();
    if (screenshotInput) screenshotInput.value = '';
    setOverlayOpen(modal, false);
  } catch (err) {
    showToast(err.message || 'שגיאה בשליחת הפנייה', true);
  } finally {
    restoreButton();
  }
});

// סגירה בלחיצה על הרקע שמחוץ לטופס
const feedbackModal = document.getElementById('feedback-modal');
if (feedbackModal) feedbackModal.addEventListener('click', (e) => {
  if (e.target === e.currentTarget) setOverlayOpen(e.currentTarget, false);
});

// מרכיב את קישורי הקבצים של המודעה — כל הקבצים, עם נפילה חזרה לשדה הבודד הישן.
function renderNoticeAttachments(notice) {
  const files = Array.isArray(notice.files) && notice.files.length
    ? notice.files
    : (notice.drive_file_id
        ? [{
            original_name: notice.attachment_name,
            drive_file_id: notice.drive_file_id,
            drive_web_view_link: notice.drive_web_view_link
          }]
        : []);

  if (!files.length) return '';

  return `<div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:6px;">${
    files.map(f => {
      const viewLink = f.drive_web_view_link || `https://drive.google.com/file/d/${f.drive_file_id}/view`;
      // כפתור המייל מוצג רק לקבצים שיש להם רשומה במערכת (id), ולא לשדה הבודד הישן.
      // שם הקובץ מועבר ל-JS כערך מוצפן ולא כטקסט חופשי בתוך ה-onclick — שם
      // קובץ יכול להכיל גרשיים או מרכאות שישברו את המחרוזת.
      const escapedName = encodeURIComponent(f.original_name || '');
      const mailButton = f.id
        ? `<button onclick="sendNoticeFileToEmail(${f.id}, decodeURIComponent('${escapedName}'))" class="notice-attachment" style="cursor:pointer;">שלחי לי למייל 📧</button>`
        : '';
      return `<a class="notice-attachment" href="${viewLink}" target="_blank" rel="noopener">📎 ${normalizeAttachmentName(f.original_name) || 'פתיחת קובץ מצורף'}</a>${mailButton}`;
    }).join('')
  }</div>`;
}

async function loadNotices() {
  const list = document.getElementById('notices-list');
  try {
    const res = await authFetch(`${API_URL}/notices`);
    const notices = await res.json();
    list.innerHTML = notices.length ? '' : '<div style="color:var(--text-muted)">אין מודעות.</div>';
    notices.forEach(n => {
      list.innerHTML += `
        <div class="assignment-card" style="border-right-color: #f43f5e; position: relative;">
          <div style="display: flex; justify-content: space-between; align-items: flex-start;">
            <div class="assignment-title">${n.title}</div>
            <button onclick="deleteNotice(${n.id})" style="background:none; border:none; color:#f43f5e; cursor:pointer; font-size:0.8rem; padding:0;" title="מחק הודעה">✕ מחיקה</button>
          </div>
          <div style="font-size:0.9rem; margin-top:4px;">${n.content}</div>
          ${renderNoticeAttachments(n)}
          <div class="assignment-date" style="margin-top:6px;">מאת: ${n.author_name || 'כיתה'}</div>
        </div>`;
    });
  } catch (err) { list.innerHTML = 'שגיאה בטעינת מודעות'; }
}

// תזכורת בוחן — טקסטים של כיתה 1 (הוותיקה). כיתה 2 לא מקבלת את התזכורת
// הזו, כי הבוחנים שלה שונים ואין עדיין תזכורת מוגדרת עבורה.
const CLASS1_EXAM_REMINDERS = {
  0: 'מחר יש בוחן במערכות הפעלה — בהצלחה בלמידה!',
  1: 'מחר יש בוחן ב-CORE — בהצלחה בלמידה!'
};

function showExamReminder() {
  const reminder = document.getElementById('exam-reminder');
  const text = document.getElementById('exam-reminder-text');
  const dismissButton = document.getElementById('dismiss-exam-reminder');
  if (!reminder || !text || !dismissButton) return;
  if (isClass2()) {
    reminder.hidden = true;
    return;
  }

  const today = new Date();
  const weekday = today.getDay();
  const examText = CLASS1_EXAM_REMINDERS[weekday] || '';
  const dismissedKey = `dismissed_exam_reminder_${getDateKey(today)}`;
  if (!examText || localStorage.getItem(dismissedKey)) return;

  text.textContent = examText;
  reminder.hidden = false;
  dismissButton.onclick = () => {
    localStorage.setItem(dismissedKey, 'true');
    reminder.hidden = true;
  };
}

async function deleteNotice(noticeId) {
  if (!await showCustomConfirm('מחיקת הודעה', 'האם את בטוחה שברצונך למחוק הודעה זו?')) return;
  try {
    const res = await authFetch(`${API_URL}/notices/${noticeId}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('ההודעה נמחקה בהצלחה');
      loadNotices();
    } else {
      showToast('שגיאה במחיקת ההודעה', true);
    }
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

// מרכיב את אזור הקבצים של המטלה.
// אם קיימת רשימת files (מטלה עם כמה קבצים) — מציגים קישור לכל קובץ.
// אחרת נופלים חזרה לשדה הבודד הישן (drive_file_id) לתאימות לאחור.
function renderAssignmentAttachments(assignment) {
  const files = Array.isArray(assignment.files) && assignment.files.length
    ? assignment.files
    : (assignment.drive_file_id
        ? [{
            original_name: assignment.attachment_name,
            drive_file_id: assignment.drive_file_id,
            drive_web_view_link: assignment.drive_web_view_link
          }]
        : []);

  if (!files.length) return '';

  // לכל קובץ כפתור "שלחי למייל" משלו — כדי שבמטלה עם כמה קבצים
  // יישארו נשלח הקובץ שהמשתמשת בחרה, ולא רק הקובץ הראשון
  const fileLinks = files.map(f => {
    const viewLink = f.drive_web_view_link || `https://drive.google.com/file/d/${f.drive_file_id}/view`;
    const fileArg = f.id ? String(Number(f.id)) : 'null';
    return `
      <div class="assignment-file-item">
        <a href="${viewLink}" target="_blank" rel="noopener" class="assignment-file-name" title="פתיחת הקובץ">📎 ${normalizeAttachmentName(f.original_name)}</a>
        <div class="assignment-file-actions">
          <a href="https://drive.google.com/uc?export=download&id=${f.drive_file_id}" target="_blank" rel="noopener" class="assignment-file-btn" title="הורדה">הורדה</a>
          <button type="button" onclick="sendAssignmentToEmail(${assignment.id}, ${fileArg})" class="assignment-file-btn" title="שליחת הקובץ למייל">שלחי למייל</button>
        </div>
      </div>`;
  }).join('');

  return `<div class="assignment-files">${fileLinks}</div>`;
}

// ───────────────────────────────────────────────────────────────────────────
// מצב המטלה אצל המשתמשת הנוכחית (הלוגיקה המלאה בשרת — routes/assignments.js):
//   • מוצגת רגיל — כל עוד היא לא הסירה/הסתירה אותה אצלה.
//   • מוסתרת (עין) — בוצעה, והמשתמשת הסתירה אותה; אפשר להחזיר עד 48 שעות
//     מסימון הביצוע, ואז היא נעלמת אצלה (has_vanished).
//   • הוסרה אצלי (is_dismissed) / נעלמה (has_vanished) — מוצגות רק במצב
//     "הציגי את מה שהוסר אצלי", עם כפתור החזרה.
//   • נמחקה אצל כולן (is_deleted) — רק מי שלא ביצעה אותה רואה אותה, עם ציון.
// ───────────────────────────────────────────────────────────────────────────
function isTrueFlag(value) {
  return value === true || value === 'true';
}

function assignmentUiState(a) {
  const completed = isTrueFlag(a.is_completed);
  const hidden = isTrueFlag(a.is_hidden);
  const dismissed = isTrueFlag(a.is_dismissed);
  const vanished = isTrueFlag(a.has_vanished);
  const deletedEverywhere = isTrueFlag(a.is_deleted);

  // נעלמה מהרשימה: מחיקה לכולן (אחרי ביצוע), הסרה עצמאית או התפוגגות ה-48 שעות
  const gone = dismissed || vanished || deletedEverywhere;
  return { completed, hidden, dismissed, vanished, deletedEverywhere, gone };
}

// המצב המוצג כרגע בטבלת המטלות:
//   • המקצוע הנבחר במסנן (ריק = כל המקצועות)
//   • האם מוצגות גם המטלות שהוסתרו — נשמר בזיכרון הדפדפן, לא בשרת.
//     ההסתרה עצמה נשמרת בשרת (private_notes); כאן נשמר רק מה *מוצג*.
const ASSIGNMENTS_SHOW_HIDDEN_KEY = 'class_assignments_show_hidden';

function readShowHiddenFlag() {
  try { return sessionStorage.getItem(ASSIGNMENTS_SHOW_HIDDEN_KEY) === '1'; }
  catch (e) { return false; }
}

function writeShowHiddenFlag(value) {
  try { sessionStorage.setItem(ASSIGNMENTS_SHOW_HIDDEN_KEY, value ? '1' : '0'); }
  catch (e) { /* מצב פרטי — פשוט לא נשמר */ }
}

// בחירת המיון של רשימת המטלות — נשמרת בזיכרון הדפדפן, כמו מצב ההסתרה.
// המיון מתבצע בצד הלקוח על הרשימה שכבר נטענה (השרת מחזיר תמיד לפי תאריך),
// ולכן אין צורך לבקש מהשרת בכל שינוי מיון.
const ASSIGNMENTS_SORT_KEY = 'class_assignments_sort';
const ASSIGNMENTS_SORT_MODES = new Set([
  'date_asc', 'date_desc',
  'subject_asc', 'subject_desc',
  'title_asc', 'title_desc',
  'incomplete_first', 'completed_first',
  'newest_first',
]);
const ASSIGNMENTS_DEFAULT_SORT = 'date_asc';

function readAssignmentsSort() {
  try {
    const value = sessionStorage.getItem(ASSIGNMENTS_SORT_KEY);
    return ASSIGNMENTS_SORT_MODES.has(value) ? value : ASSIGNMENTS_DEFAULT_SORT;
  } catch (e) { return ASSIGNMENTS_DEFAULT_SORT; }
}

function writeAssignmentsSort(value) {
  try { sessionStorage.setItem(ASSIGNMENTS_SORT_KEY, value); }
  catch (e) { /* מצב פרטי — פשוט לא נשמר */ }
}

// השוואה לפי עברית ואנגלית יחד (a, b, c ... א, ב, ג) — סדר שמוכר למשתמשות.
// localeCompare מחזיר 0 כשהערכים שווים, ו-|| ממשיך להשוואה הבאה.
const assignmentsCollator = new Intl.Collator(['he', 'en'], { sensitivity: 'base' });
function compareAssignmentText(a, b) {
  return assignmentsCollator.compare(a || '', b || '');
}

// מספר החותם של תאריך (0 לתאריך חסר) — להשוואה נומרית בלי הבדלי אזורי זמן
function assignmentDateValue(a) {
  const d = parseLocalDate(a.due_date);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

function assignmentCreatedValue(a) {
  const d = new Date(a.created_at);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

// מחזיר עותק ממוין של המטלות. לכל מיון יש "שובר שוויון" קבוע
// (בדרך כלל תאריך ההגשה) כדי שהסדר יהיה יציב בין רענונים.
function sortAssignmentsForDisplay(assignments, mode) {
  const list = [...assignments];
  const byDateAsc = (a, b) => assignmentDateValue(a) - assignmentDateValue(b) || a.id - b.id;

  switch (mode) {
    case 'date_desc':
      return list.sort((a, b) => assignmentDateValue(b) - assignmentDateValue(a) || b.id - a.id);
    case 'subject_asc':
      return list.sort((a, b) => compareAssignmentText(a.subject, b.subject) || byDateAsc(a, b));
    case 'subject_desc':
      return list.sort((a, b) => compareAssignmentText(b.subject, a.subject) || byDateAsc(a, b));
    case 'title_asc':
      return list.sort((a, b) => compareAssignmentText(a.title, b.title) || byDateAsc(a, b));
    case 'title_desc':
      return list.sort((a, b) => compareAssignmentText(b.title, a.title) || byDateAsc(a, b));
    case 'incomplete_first':
      return list.sort((a, b) =>
        Number(assignmentUiState(a).completed) - Number(assignmentUiState(b).completed) || byDateAsc(a, b));
    case 'completed_first':
      return list.sort((a, b) =>
        Number(assignmentUiState(b).completed) - Number(assignmentUiState(a).completed) || byDateAsc(a, b));
    case 'newest_first':
      return list.sort((a, b) => assignmentCreatedValue(b) - assignmentCreatedValue(a) || b.id - a.id);
    case 'date_asc':
    default:
      return list.sort(byDateAsc);
  }
}

// ממלא את מסנן המקצועות לפי המקצועות שקיימים בפועל במטלות,
// ומשאיר את הבחירה הקודמת אם היא עדיין קיימת.
function fillAssignmentsSubjectFilter(assignments, selectedValue) {
  const filter = document.getElementById('assignments-subject-filter');
  if (!filter) return;

  const subjects = [...new Set(assignments.map(a => a.subject).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'he'));

  filter.innerHTML = '<option value="">כל המקצועות</option>'
    + subjects.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');

  // אם המקצוע שנבחר כבר לא קיים ברשימה — חוזרים ל"כל המקצועות"
  filter.value = selectedValue && subjects.includes(selectedValue) ? selectedValue : '';
}

async function loadAssignments() {
  const list = document.getElementById('assignments-list');
  const summary = document.getElementById('assignments-summary');
  const showHiddenButton = document.getElementById('show-hidden-assignments');
  const filter = document.getElementById('assignments-subject-filter');
  const hideSubjectButton = document.getElementById('hide-subject-assignments');
  const sortSelect = document.getElementById('assignments-sort');
  const subject = filter ? filter.value : '';
  const sortMode = sortSelect ? sortSelect.value : ASSIGNMENTS_DEFAULT_SORT;
  const showRemoved = readShowHiddenFlag();

  const renderAssignments = (assignments) => {
    const today = parseLocalDate(getDateKey(getLogicalToday()));

    // סינון המקצוע לפני ההסתרה — כדי שספירת "כמה מוסתרות" תמיד תתייחס
    // למה שמסונן כרגע, ולא לכל הכיתה.
    const inSubject = subject
      ? assignments.filter(a => normalizeSubjectName(a.subject) === normalizeSubjectName(subject))
      : assignments;

    const removedCount = inSubject.filter(a => assignmentUiState(a).gone).length;
    // המיון על המטלות המוצגות בלבד. כאשר מוצגות גם המוסתרות תחת ההחזרה
    // של מקצוע, הן משתלבות באותו סדר לפי המיון שנבחר.
    const visibleAssignments = sortAssignmentsForDisplay(
      inSubject.filter(a => showRemoved || !assignmentUiState(a).gone),
      sortMode
    );

    // מה שההסתרה הקבוצתית תפעל עליו — בדיוק המטלות שמוצגות כרגע.
    // כך מטלות ותיקות שכבר הוסתרו ואינן מוצגות לא נגררות שוב.
    const shownIds = visibleAssignments.map(a => a.id);

    if (summary) {
      summary.textContent = subject
        ? `${visibleAssignments.length} מטלות · ${subject}`
        : `${visibleAssignments.length} מטלות מוצגות`;
    }
    if (showHiddenButton) {
      showHiddenButton.style.display = removedCount > 0 ? 'inline-flex' : 'none';
      showHiddenButton.textContent = showRemoved
        ? 'חזרי לרשימה הרגילה'
        : `הציגי ${removedCount} מטלות שהוסרו אצלי`;
    }
    if (hideSubjectButton) {
      // רק כשבחרו מקצוע ויש מטלות מוצגות לפעול עליהן
      const canAct = Boolean(subject) && shownIds.length > 0;
      hideSubjectButton.style.display = canAct ? 'inline-flex' : 'none';
      hideSubjectButton.textContent = showRemoved
        ? `↩ החזירי ${shownIds.length} מטלות של ${subject}`
        : `🙈 הסתירי את ${shownIds.length} המטלות של ${subject}`;
      // רשימת המזהים נשמרת על הכפתור עצמו — מכאן קורא הפונקציה
      hideSubjectButton.dataset.assignmentIds = shownIds.join(',');
    }
    list.innerHTML = visibleAssignments.length ? '' : '<div class="empty-state">אין מטלות להצגה.</div>';

    visibleAssignments.forEach(a => {
      const state = assignmentUiState(a);
      const isChecked = state.completed ? 'checked' : '';
      const compCount = parseInt(a.completed_count) || 0;
      const totUsers = parseInt(a.total_users) || 1;
      const classPct = Math.round((compCount / totUsers) * 100);
      const meIsStudent = isTrueFlag(a.me_is_student);
      const dateObj = parseLocalDate(a.due_date);
      const gregorianDate = dateObj.toLocaleDateString('he-IL');
      // "למחר" מחושב מול היום הלוגי (מתחלף ב-4:00 לפנות בוקר)
      const tomorrow = new Date(getLogicalToday());
      tomorrow.setDate(tomorrow.getDate() + 1);
      const isDueTomorrow = getDateKey(dateObj) === getDateKey(tomorrow);
      // הצביעה ה"ישנה" נשארת קשורה לעברת זמן ההגשה (מטלה שעברה זמנה)
      const isDue = dateObj < today;
      let hebrewDate = '';

      try {
        const formatter = new Intl.DateTimeFormat('he-IL-u-ca-hebrew', { day: 'numeric', month: 'long' });
        hebrewDate = formatter.format(dateObj);
      } catch (e) {
        hebrewDate = '';
      }

      // כפתור העין — הסתרה/החזרה של המטלה. זמין גם בלי סימון "בוצע";
      // מטלה שבוצעה ומסתירים אותה נעלמת אחרי 48 שעות מסימון הביצוע.
      const eyeButton = !state.gone
        ? (state.hidden
            ? `<button type="button" onclick="toggleAssignmentHidden(${a.id}, false)" class="assignment-icon-btn assignment-eye is-hidden" data-vanish-in="${parseInt(a.vanish_in_seconds) || 0}" title="החזירי את המטלה לרשימה" aria-label="החזירי את המטלה לרשימה"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/><path d="M4 4l16 16"/></svg></button>`
            : `<button type="button" onclick="toggleAssignmentHidden(${a.id}, true)" class="assignment-icon-btn assignment-eye" title="הסתירי את המטלה מהרשימה — אפשר להחזיר בכל רגע" aria-label="הסתירי את המטלה מהרשימה"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/></svg></button>`)
        : '';

      // כפתור ההסרה האישית — מוצג רק במטלה שאינה נעלמה כבר
      const dismissButton = state.gone
        ? `<button type="button" onclick="restoreAssignmentForMe(${a.id})" class="assignment-icon-btn assignment-restore-personal" title="החזירי את המטלה לרשימה שלי" aria-label="החזירי את המטלה אליי"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg></button>`
        : `<button type="button" onclick="removeAssignmentForMe(${a.id})" class="assignment-icon-btn assignment-remove-personal" title="הסירי מהרשימה שלי בלבד — אצל כולן היא תישאר" aria-label="הסירי מהרשימה שלי בלבד"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l.9 12.2A1.8 1.8 0 0 0 9.2 21h5.6a1.8 1.8 0 0 0 1.8-1.8L17.5 7"/></svg></button>`;

      const editButton = state.gone ? '' : `<button type="button" onclick="openEditAssignmentModal(${a.id})" class="assignment-icon-btn assignment-edit" title="עריכת המטלה — כותרת, פירוט, תאריך וקבצים" aria-label="עריכת המטלה"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m14 6 4 4"/></svg></button>`;

      const deleteButton = `<button type="button" onclick="deleteAssignment(${a.id})" class="assignment-icon-btn assignment-delete" title="מחיקה לכולן — מי שביצעה לא תראה אותה יותר; מי שלא ביצעה תמשיך לראות" aria-label="מחיקה לכולן"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l.9 12.2A1.8 1.8 0 0 0 9.2 21h5.6a1.8 1.8 0 0 0 1.8-1.8L17.5 7"/><path d="M10 11v6M14 11v6"/></svg></button>`;

      list.innerHTML += `
        <div class="assignment-card assignment-item ${isDue ? 'assignment-old' : ''} ${state.gone ? 'assignment-gone' : ''}" id="assignment-${a.id}">
          <div class="assignment-card-header">
            <div class="assignment-card-main">
              <div class="assignment-subject-row">
                <div class="assignment-subject">${a.subject}</div>
                ${isDueTomorrow ? '<span class="assignment-tomorrow-badge">למחר!</span>' : ''}
                ${state.deletedEverywhere ? '<span class="assignment-deleted-badge" title="המטלה נמחקה אצל כולן — את רואה אותה כי עוד לא סימנת אותה כבוצעה">נמחקה אצל כולן</span>' : ''}
                ${state.dismissed ? '<span class="assignment-removed-badge">הוסרה אצלי</span>' : ''}
                ${state.vanished ? '<span class="assignment-removed-badge">עברו 48 שעות מהביצוע</span>' : ''}
              </div>
              <div class="assignment-title">${a.title}</div>
            </div>
            <div class="assignment-actions" role="group" aria-label="פעולות על המטלה">
              ${dismissButton}
              ${eyeButton}
              ${editButton}
              ${deleteButton}
            </div>
          </div>
          <div class="assignment-date">הגשה: ${gregorianDate} ${hebrewDate ? '(' + hebrewDate + ')' : ''}</div>
          <div class="assignment-class-stats">
            <span class="assignment-stats-label">ביצוע בכיתה: ${compCount}/${totUsers} (${classPct}%)</span>
            <div class="assignment-stats-bar">
              <div class="assignment-stats-fill" style="width:${classPct}%"></div>
            </div>
          </div>
          ${renderAssignmentAttachments(a)}
          <div class="assignment-personal-note">
            <div class="assignment-personal-note-row">
              <input type="text" class="assignment-personal-note-input" placeholder="הערה אישית (רק את רואה)..." value="${(a.note_text || '').replace(/"/g, '&quot;')}">
              <button onclick="savePersonalNote(${a.id})" class="assignment-personal-note-save" title="שמרי הערה">שמרי ✏️</button>
            </div>
          </div>
          ${!meIsStudent ? '<div class="assignment-nonstudent-hint">💭 משתמשת יקרה — הביצוע שלך כאן לא נספר בסטטיסטיקת הכיתה.</div>' : ''}
          <label class="assignment-complete">
            <input type="checkbox" class="complete-checkbox custom-checkbox" ${isChecked} onchange="toggleAssignment(${a.id}, this.checked)"> בוצע ✓
          </label>
        </div>`;
    });
  };

  try {
    const res = await authFetch(`${API_URL}/assignments?userId=${currentUserId}`);
    const assignments = await res.json();

    // בורר המקצועות נבנה מהמטלות עצמן, כדי שתמיד ישקף מה שבאמת קיים
    fillAssignmentsSubjectFilter(assignments, subject);
    // בחירת המיון נשמרת גם בין רענונים — לא מתאפסת בכל טעינת רשימה
    if (sortSelect) sortSelect.value = sortMode;
    renderAssignments(assignments);

    if (sortSelect) {
      sortSelect.onchange = () => {
        writeAssignmentsSort(sortSelect.value);
        // מיון מחדש של הרשימה הקיימת — בלי לפנות לשרת
        renderAssignments(assignments);
      };
    }
    if (filter) {
      filter.onchange = () => {
        // בחירת מקצוע תמיד מתחילה בתצוגה הרגילה (בלי המוסתרות), כדי
        // שלא תיפתח ההסתרה של המקצוע הקודם בטעות
        writeShowHiddenFlag(false);
        loadAssignments();
      };
    }
    if (showHiddenButton) {
      showHiddenButton.onclick = () => {
        writeShowHiddenFlag(!readShowHiddenFlag());
        loadAssignments();
      };
    }
    if (hideSubjectButton) {
      hideSubjectButton.onclick = () => {
        if (!subject) return;
        // המזהים שמוצגים כרגע — בדיוק מה שהכפתור מציג ("הסתירי את N המטלות")
        const ids = (hideSubjectButton.dataset.assignmentIds || '')
          .split(',')
          .map(v => Number(v))
          .filter(v => Number.isInteger(v) && v > 0);
        if (ids.length === 0) return;
        toggleAssignmentsForSubject(subject, ids, !readShowHiddenFlag());
      };
    }
  } catch (err) { list.innerHTML = '<div class="empty-state">שגיאה בטעינת מטלות</div>'; }
}

// הסתרה/החזרה של מטלות המקצוע שמוצגות כרגע, בבת אחת — endpoint קבוצתי אחד.
// במצב הרגיל מסתירים את מה שמוצג; במצב "הצגת מוסתרות" מחזירים את מה שמוצג.
// assignmentIds נשלח מהלקוח כדי שהפעולה תגע רק במה שהמשתמשת רואה, ולא
// במטלות ותיקות שכבר הוסתרו מזמן ואינן ברשימה.
async function toggleAssignmentsForSubject(subject, assignmentIds, hidden) {
  try {
    const res = await authFetch(`${API_URL}/assignments/hide-subject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject, hidden, assignmentIds })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || 'שגיאה בעדכון הסתרת המקצוע', true);
      return;
    }
    const affected = Number(data.affected) || 0;
    showToast(hidden
      ? `${affected} מטלות של ${subject} הוסתרו`
      : `${affected} מטלות של ${subject} הוחזרו לרשימה`);
    loadAssignments();
    // הטאב "קבצים לפי מקצוע" מציג גם מטלות שהוסתרו אצל המשתמשת (isDeleted),
    // ולכן ההסתרה הקבוצתית משנה אותו ישירות. index.html (העיצוב הקלאסי) אינו
    // מכיל את הטאב כלל — אין לו מה לרענן.
    if (typeof window.loadFilesBySubject === 'function') window.loadFilesBySubject();
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

// הסתרת מטלה שבוצעה (עין) או החזרתה. ההסתרה מתפוגגת 48 שעות מסימון הביצוע.
async function toggleAssignmentHidden(assignmentId, hidden) {
  try {
    const res = await authFetch(`${API_URL}/assignments/${assignmentId}/toggle-hidden`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden })
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showToast(data.error || 'שגיאה בעדכון ההסתרה', true);
      return;
    }
    showToast(hidden
      ? 'המטלה הוסתרה — אפשר להחזיר אותה בלחיצה על העין'
      : 'המטלה הוחזרה לרשימה');
    loadAssignments();
    loadWeeklyCalendar();
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

// הסרה אישית: המטלה נעלמת מהרשימה של המשתמשת בלבד ונשארת אצל כל השאר.
async function removeAssignmentForMe(assignmentId) {
  if (!await showCustomConfirm(
    'הסרה אצלי בלבד',
    'המטלה תוסר מהרשימה שלך בלבד. היא תישאר אצל כל שאר המשתמשות, ותמיד תוכלי להחזיר אותה דרך "הציגי מטלות שהוסרו אצלי".',
    'הסירי אצלי',
    'ביטול'
  )) return;

  try {
    const res = await authFetch(`${API_URL}/assignments/${assignmentId}/personal`, { method: 'DELETE' });
    if (res.ok) {
      showToast('המטלה הוסרה מהרשימה שלך בלבד');
      loadAssignments();
      loadWeeklyCalendar();
    } else {
      showToast('שגיאה בהסרת המטלה', true);
    }
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

async function restoreAssignmentForMe(assignmentId) {
  try {
    const res = await authFetch(`${API_URL}/assignments/${assignmentId}/personal/restore`, { method: 'POST' });
    if (res.ok) {
      showToast('המטלה הוחזרה לרשימה שלך');
      loadAssignments();
      loadWeeklyCalendar();
    } else {
      showToast('שגיאה בהחזרת המטלה', true);
    }
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

// מחיקה לכולן: מי שכבר ביצעה — המטלה נעלמת אצלה; מי שעוד לא ביצעה — ממשיכה
// לראות אותה עם ציון "נמחקה אצל כולן". הפעולה אינה ניתנת לביטול.
async function deleteAssignment(assignmentId) {
  if (!await showCustomConfirm(
    'מחיקה לכולן',
    'המטלה תימחק אצל כולן: מי שכבר סימנה אותה כבוצעה לא תראה אותה יותר, ומי שעוד לא ביצעה תמשיך לראות אותה עם ציון "נמחקה אצל כולן". הפעולה אינה ניתנת לביטול.',
    'מחקי לכולן',
    'ביטול',
    'רוצה להעלים אותה רק אצלך? סגרי חלון זה ולחצי על "📍 רק אצלי".'
  )) return;

  try {
    const res = await authFetch(`${API_URL}/assignments/${assignmentId}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('המטלה נמחקה אצל כולן');
      loadAssignments();
      loadWeeklyCalendar();
      if (typeof loadAssignmentStats === 'function') loadAssignmentStats();
    } else {
      showToast('שגיאה במחיקת המטלה', true);
    }
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

document.getElementById('add-assignment-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const subject = document.getElementById('new-assignment-subject').value;
  const title = document.getElementById('new-assignment-title').value;
  const due_date = document.getElementById('new-assignment-date').value;
  const attachmentInput = document.getElementById('new-assignment-attachment');
  const attachments = attachmentInput ? Array.from(attachmentInput.files) : [];
  const restoreButton = setButtonLoading(e.currentTarget.querySelector('button[type="submit"]'), 'שומרת...');

  try {
    const formData = new FormData();
    formData.append('subject', subject);
    formData.append('title', title);
    formData.append('due_date', due_date);
    formData.append('difficulty_level', '3');
    // כל הקבצים שנבחרו נשלחים תחת אותו שדה (attachments) ונשמרים בנפרד בשרת
    attachments.forEach(file => formData.append('attachments', file));

    const res = await authFetch(`${API_URL}/assignments`, {
      method: 'POST',
      body: formData
    });
    if (res.ok) {
      document.getElementById('add-assignment-form').reset();
      loadAssignments();
      loadAssignmentStats();
      loadWeeklyCalendar();
      loadShvabimSchedule();
      showToast('המטלה נוספה בהצלחה!');
    } else {
      showToast('שגיאה בהוספת המטלה', true);
    }
  } catch (err) {
    showToast('שגיאה בהוספת המטלה', true);
  } finally {
    restoreButton();
  }
});

async function toggleAssignment(id, isCompleted) {
  // קריאת ההערה הנוכחית משדה ההערה בכרטיס (אם כבר הוצג) מבלי למחוק אותה,
  // כדי שסימון V לא יאפס את ההערה האישית של המשתמשת.
  const card = document.getElementById(`assignment-${id}`);
  const noteInput = card ? card.querySelector('.assignment-personal-note-input') : null;
  let currentNote = noteInput ? noteInput.value : '';

  // אם אין שדה הערה בכרטיס — נשלוף את ההערה הקיימת מהשרת כדי לשמרה.
  if (currentNote === '') {
    try {
      const res = await authFetch(`${API_URL}/assignments?userId=${currentUserId}`);
      if (res.ok) {
        const all = await res.json();
        const match = all.find(a => Number(a.id) === Number(id) && a.note_text);
        if (match) currentNote = match.note_text || '';
      }
    } catch (err) {}
  }

  const response = await authFetch(`${API_URL}/assignments/${id}/note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: currentUserId, is_completed: isCompleted, note_text: currentNote })
  });
  if (!response.ok) {
    showToast('שגיאה בעדכון ביצוע המטלה', true);
    return;
  }
  loadAssignments();
  loadAssignmentStats();
}

// שמירת הערה אישית למטלה — UPSERT של (user_id, assignment_id)
async function savePersonalNote(id) {
  const card = document.getElementById(`assignment-${id}`);
  const noteInput = card ? card.querySelector('.assignment-personal-note-input') : null;
  const noteText = noteInput ? noteInput.value : '';

  const saveBtn = card ? card.querySelector('.assignment-personal-note-save') : null;
  const restoreButton = setButtonLoading(saveBtn, 'שומרת...');
  // שומרים גם את מצב הביצוע הנוכחי (V) כדי שלא יאופס על ידי שמירת הערה.
  const completeBox = card ? card.querySelector('.complete-checkbox') : null;
  const isCompleted = completeBox ? completeBox.checked : false;
  try {
    const res = await authFetch(`${API_URL}/assignments/${id}/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: currentUserId, is_completed: isCompleted, note_text: noteText })
    });
    if (!res.ok) throw new Error('שגיאה בשמירת ההערה');
    showToast('ההערה האישית נשמרה!');
  } catch (err) {
    showToast(err.message || 'שגיאה בשמירת ההערה', true);
  } finally {
    if (restoreButton) restoreButton();
  }
}

// שליחת קובץ מצורף של מטלה למייל. fileId אופציונלי: כשמטלה כוללת כמה
// קבצים, השרת מבקש לבחור — ואז מוצגת רשימת הבחירה ונשלחת הבחירה בלבד.
async function sendAssignmentToEmail(assignmentId, fileId) {
  const url = `${API_URL}/assignments/${assignmentId}/send-to-email`;
  const payload = fileId ? { fileId } : {};

  let res;
  try {
    res = await authFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
    return;
  }

  // למטלה עם כמה קבצים — בחירת הקובץ המבוקש
  if (res.status === 400) {
    const data = await res.json().catch(() => ({}));
    if (data.needsFileChoice && Array.isArray(data.files) && data.files.length > 0) {
      // השרת כבר החזיר לנו את שמות הקבצים — מנצלים זאת כדי לחסום סוג
      // שאינו נתמך עוד לפני ההמתנה לשליחה. אחרת המשתמשת הייתה בוחרת,
      // ממתינה להורדה מהדרייב, ורק אז מקבלת סירוב על סוג הקובץ.
      const supported = data.files.filter(f => !getUnsupportedMailFileMessage(f.originalName));
      if (supported.length === 0) {
        showToast(getUnsupportedMailFileMessage(data.files[0].originalName), true, 8000);
        return;
      }
      const chosenId = await chooseAssignmentFile(supported);
      if (!chosenId) return;
      return sendAssignmentToEmail(assignmentId, chosenId);
    }
    showToast(data.error || 'שגיאה בשליחת הקובץ', true);
    return;
  }

  if (!res.ok) {
    await handleFileResponseError(res, 'שגיאה בשליחת הקובץ');
    return;
  }
  const data = await res.json().catch(() => ({}));
  showToast(data.message || 'הקובץ נשלח בהצלחה למייל שלך!');
}

// בורר קובץ פשוט עבור "שלחי למייל" — מחזיר את מזהה הקובץ שנבחר, או null
function chooseAssignmentFile(files) {
  return new Promise(resolve => {
    const overlay = document.getElementById('file-choice-modal');
    const list = document.getElementById('file-choice-list');
    // הגנה: בלעדיו יכול להישלח קובץ שלא נבחר במפורש
    if (!overlay || !list) {
      showToast('לא ניתן להציג את רשימת הקבצים', true);
      resolve(null);
      return;
    }

    list.innerHTML = files.map(f => {
      const name = escapeHtml(normalizeAttachmentName(f.originalName || 'קובץ'));
      return `<button type="button" class="file-choice-item" data-file-id="${Number(f.id)}">📎 ${name}</button>`;
    }).join('');

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      setOverlayOpen(overlay, false);
      list.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') finish(null); };

    list.onclick = (e) => {
      const btn = e.target.closest('[data-file-id]');
      if (btn) finish(Number(btn.dataset.fileId));
    };
    overlay.querySelectorAll('[data-file-choice-cancel]').forEach(b => {
      b.onclick = () => finish(null);
    });
    document.addEventListener('keydown', onKey);

    setOverlayOpen(overlay, true);
  });
}

// שליחת קובץ מהאזור האישי למייל של המשתמשת עצמה (לפי ההגדרות שלה)
async function sendPersonalFileToEmail(fileId) {
  // הסוג נבדק מול המטמון של הרשימה, בלי בקשה נוספת. אם הקובץ לא נמצא
  // במטמון (למשל אחרי רענון) — ממשיכים לשליחה, והשרת כבר יחזיר הודעה.
  const cached = Array.isArray(personalFilesCache)
    ? personalFilesCache.find(f => String(f.id) === String(fileId))
    : null;
  if (cached && !confirmMailFileSupported(cached.original_name)) return;

  try {
    const res = await authFetch(`${API_URL}/personal-files/${fileId}/send-to-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (!res.ok) {
      await handleFileResponseError(res, 'שגיאה בשליחת הקובץ');
      return;
    }
    const data = await res.json().catch(() => ({}));
    showToast(data.message || 'הקובץ נשלח בהצלחה למייל שלך!');
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

// שליחת קובץ מצורף של מודעה למייל של המשתמשת עצמה.
// fileName אופציונלי (מגיע מהכפתור) ומאפשר לחסום סוג לא נתמך לפני השליחה.
async function sendNoticeFileToEmail(fileId, fileName) {
  if (fileName && !confirmMailFileSupported(fileName)) return;

  try {
    const res = await authFetch(`${API_URL}/notices/files/${fileId}/send-to-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (!res.ok) {
      await handleFileResponseError(res, 'שגיאה בשליחת הקובץ');
      return;
    }
    const data = await res.json().catch(() => ({}));
    showToast(data.message || 'הקובץ נשלח בהצלחה למייל שלך!');
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

async function loadAssignmentStats() {
  const statsList = document.getElementById('stats-list');
  try {
    const res = await authFetch(`${API_URL}/assignments/stats/completion`);
    const stats = await res.json();
    statsList.innerHTML = '';
    stats.forEach(s => {
      const comp = parseInt(s.completed_count) || 0;
      const total = parseInt(s.total_users) || 1;
      const pct = Math.round((comp / total) * 100);
      statsList.innerHTML += `
        <div class="stats-card">
          <div class="stats-card-top">
            <span class="stats-card-subject">${s.subject || 'כללי'}</span>
            <span class="stats-card-badge">${pct}%</span>
          </div>
          <div class="stats-card-title">${s.title}</div>
          <div class="assignment-class-stats">
            <span class="assignment-stats-label">השלימו: ${comp}/${total} תלמידות</span>
            <div class="assignment-stats-bar">
              <div class="assignment-stats-fill" style="width:${pct}%"></div>
            </div>
          </div>
        </div>`;
    });
  } catch (err) {}
}

async function loadShvabimSchedule() {
  const grid = document.getElementById('shvabim-schedule-grid');
  if (!grid) return;
  grid.innerHTML = '';

  const scheduleData = isClass2() ? CLASS2_SCHEDULE : [
    {
      day: 'יום ראשון',
      lessons: [
        { time: '13:05 - 14:40', subject: 'full stack - angular' },
        { time: '15:20 - 16:10', subject: 'ארגון המחשב' }
      ]
    },
    {
      day: 'יום שני',
      lessons: [
        { time: '08:45 - 10:35', subject: 'מבני נתונים' },
        { time: '10:45 - 13:05', subject: 'תכנות מתקדם עם C#' },
        { time: '13:05 - 15:20', subject: 'מערכות הפעלה' }
      ]
    },
    {
      day: 'יום שלישי',
      lessons: [
        { time: '08:00 - 10:35', subject: 'core' },
        { time: '10:45 - 13:50', subject: 'תכנות מתקדם עם ג׳אווה' },
        { time: '14:00 - 15:20', subject: 'מבני נתונים' },
        { time: '17:30 - 19:30', subject: 'פייתון' },
        { time: '19:40 - 21:00', subject: 'unit test & qa' }
      ]
    },
    {
      day: 'יום רביעי',
      lessons: [
        { time: '12:20 - 13:50', subject: 'תקשורת נתונים ואבטחת מידע' },
        { time: '14:00 - 15:20', subject: 'לינוקס' },
        { time: '20:00 - 21:20', subject: 'full stack - react' },
        { time: 'מתוקשב', subject: 'node.js' }
      ]
    },
    {
      day: 'יום חמישי',
      lessons: [
        { time: '13:05 - 16:10', subject: 'עקרונות פיתוח עם AI וחדשנות' }
      ]
    },
    {
      day: 'יום שישי',
      lessons: [
        { time: '08:30 - 09:50', subject: 'תרגול C#' },
        { time: '10:05 - 11:20', subject: 'מבני נתונים' }
      ]
    }
  ];

  scheduleData.forEach(d => {
    let lessonsHtml = d.lessons.map(l => `
      <div onclick="showSubjectAssignments('${l.subject}')" style="background: rgba(34,211,238,0.12); border-right: 3px solid var(--neon-cyan); padding: 8px; border-radius: 6px; cursor: pointer; transition: all 0.2s;" onmouseover="this.style.background='rgba(34,211,238,0.25)'" onmouseout="this.style.background='rgba(34,211,238,0.12)'">
        <div style="font-size: 0.75rem; color: var(--text-muted); direction: ltr; text-align: right;">${l.time}</div>
        <div style="font-size: 0.9rem; font-weight: bold; color: var(--neon-cyan); margin-top: 3px;">📚 ${l.subject}</div>
      </div>
    `).join('');

    grid.innerHTML += `
      <div style="background: rgba(0,0,0,0.4); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 12px; min-height: 200px; display: flex; flex-direction: column;">
        <div style="font-weight: bold; color: var(--neon-cyan); border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 6px; margin-bottom: 10px; font-size: 0.95rem; text-align: center;">
          ${d.day}
        </div>
        <div style="flex-grow: 1; display: flex; flex-direction: column; gap: 8px;">
          ${lessonsHtml}
        </div>
      </div>`;
  });

}

async function showSubjectAssignments(subjectName) {
  try {
    const res = await authFetch(`${API_URL}/assignments?userId=${currentUserId}`);
    if (!res.ok) return;
    const assignments = await res.json();

    const subjectAssignments = assignments.filter(a => {
      if (!a.subject || !a.due_date) return false;
      if (normalizeSubjectName(a.subject) !== normalizeSubjectName(subjectName)) return false;
      // מטלה שהוסרה/הסתרה/נעלמה אצל המשתמשת לא מוצגת גם בחלון המקצוע
      if (assignmentUiState(a).gone) return false;
      return true;
    });

    const modal = document.getElementById('custom-modal');
    const titleEl = document.getElementById('modal-title');
    const descEl = document.getElementById('modal-desc');
    const inputContainer = document.getElementById('modal-input-container');
    const submitBtn = document.getElementById('modal-submit-btn');
    const cancelBtn = document.getElementById('modal-cancel-btn');

    titleEl.textContent = `מטלות במקצוע: ${subjectName}`;
    inputContainer.style.display = 'none';
    submitBtn.style.display = 'none';
    cancelBtn.textContent = 'סגור';

    if (subjectAssignments.length === 0) {
      descEl.innerHTML = `<p style="color: var(--text-muted); text-align: center; padding: 20px;">אין מטלות במקצוע ${subjectName}.</p>`;
    } else {
      let html = `<div style="display: flex; flex-direction: column; gap: 10px; text-align: right;">`;
      subjectAssignments.forEach(a => {
        const gregorianDate = parseLocalDate(a.due_date).toLocaleDateString('he-IL');
        const completedLabel = a.is_completed ? 'בוצע ✓' : 'טרם בוצע';
        html += `
          <div style="background: rgba(0,0,0,0.4); border-right: 4px solid var(--neon-cyan); padding: 10px; border-radius: 6px;">
            <div style="font-weight: bold; color: white; font-size: 0.95rem;">${a.title}</div>
            <div style="font-size: 0.8rem; color: var(--text-muted); margin-top: 4px;">תאריך הגשה: ${gregorianDate} · ${completedLabel}</div>
          </div>`;
      });
      html += `</div>`;
      descEl.innerHTML = html;
    }

    modal.style.display = 'flex';

    const newCancelBtn = cancelBtn.cloneNode(true);
    cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);
    newCancelBtn.addEventListener('click', () => {
      modal.style.display = 'none';
    });

  } catch (err) {
    showToast('שגיאה בטעינת מטלות למקצוע', true);
  }
}

async function loadMilkRotation() {
  try {
    const res = await authFetch(`${API_URL}/milk`);
    const data = await res.json();

    const current = data.current;
    const upcoming = data.upcoming || [];

    const currentPersonEl = document.getElementById('current-milk-person');
    const fulfillContainer = document.getElementById('fulfill-milk-container');
    const notYourTurnMsg = document.getElementById('not-your-turn-msg');

    if (!current) {
      if (currentPersonEl) currentPersonEl.textContent = 'אין סדר תור מוגדר עדיין';
      if (fulfillContainer) fulfillContainer.style.display = 'none';
      if (notYourTurnMsg) notYourTurnMsg.style.display = 'none';
      const upcomingContainer = document.getElementById('upcoming-milk-queue');
      if (upcomingContainer) upcomingContainer.innerHTML = '';
      return;
    }

    if (currentPersonEl) currentPersonEl.textContent = current.full_name;

    if (data.is_mine) {
      if (fulfillContainer) fulfillContainer.style.display = 'block';
      if (notYourTurnMsg) notYourTurnMsg.style.display = 'none';
    } else {
      if (fulfillContainer) fulfillContainer.style.display = 'none';
      if (notYourTurnMsg) notYourTurnMsg.style.display = 'block';
    }

    let upcomingContainer = document.getElementById('upcoming-milk-queue');
    if (!upcomingContainer) {
      upcomingContainer = document.createElement('div');
      upcomingContainer.id = 'upcoming-milk-queue';
      document.getElementById('current-milk-person').parentNode.appendChild(upcomingContainer);
    }

    if (upcoming.length > 0) {
      upcomingContainer.innerHTML = `
        <div style="margin-top: 12px; border-top: 1px dashed rgba(255,255,255,0.1); padding-top: 8px; font-size: 0.8rem; color: var(--text-muted);">
          <span style="font-weight: 500;">הבאות בתור:</span> ${upcoming.map(u => u.full_name).join(' ➔ ')}
        </div>
      `;
    } else {
      upcomingContainer.innerHTML = '';
    }
  } catch (err) {
    const el = document.getElementById('current-milk-person');
    if (el) el.textContent = 'שגיאה בטעינת נתוני תורנות';
  }
}

async function fulfillMilkDuty() {
  const button = document.querySelector('button[onclick="fulfillMilkDuty()"]');
  const restoreButton = setButtonLoading(button, 'שולחת מייל...');
  try {
    const res = await authFetch(`${API_URL}/milk/advance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' }
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      showToast(errData.error || 'שגיאה בקידום התור', true);
      return;
    }

    showToast('התורנות הסתיימה! התור עבר אוטומטית לבת הבאה.');
    loadMilkRotation();
  } catch (err) {
    showToast('שגיאה בעדכון התורנות', true);
  } finally {
    restoreButton();
  }
}

async function advanceMilkDutyForAdmin() {
  const confirmed = await showCustomConfirm('קידום תור החלב', 'האם לקדם את התורנית הנוכחית ולהודיע לבאה בתור במייל?');
  if (!confirmed) return;

  const button = document.querySelector('button[onclick="advanceMilkDutyForAdmin()"]');
  const restoreButton = setButtonLoading(button, 'מקדמת תור...');

  try {
    const advanceResponse = await authFetch(`${API_URL}/milk/advance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' }
    });

    if (!advanceResponse.ok) {
      const errData = await advanceResponse.json().catch(() => ({}));
      showToast(errData.error || 'שגיאה בקידום התור', true);
      return;
    }

    showToast('התור קודם בהצלחה ונשלחה הודעה לבאה בתור!');
    loadMilkRotation();
  } catch (err) {
    showToast('שגיאה בקידום תור החלב', true);
  } finally {
    restoreButton();
  }
}

// מצב הסדר הנוכחי (רשימת user_id לפי הסדר) באזור הניהול.
let currentMilkRotationUserIds = [];
const milkNameMap = {}; // id -> full_name לצורך תצוגה נוחה.

async function loadMilkRotationAdmin() {
  const listEl = document.getElementById('milk-rotation-admin-list');
  if (!listEl) return;

  try {
    const res = await authFetch(`${API_URL}/milk`);
    const data = await res.json();
    currentMilkRotationUserIds = (data.rotation || []).map(r => r.user_id);
    (data.rotation || []).forEach(r => { milkNameMap[r.user_id] = r.full_name; });

    renderMilkRotationAdminList();
    refreshMilkSelect();
  } catch (err) {
    listEl.innerHTML = '<div style="color:#f43f5e;">שגיאה בטעינת סדר התור</div>';
  }
}

// מציגה את הסדר הנוכחי עם חצים להזזה וכפתור מחיקה לכל שורה.
function renderMilkRotationAdminList() {
  const listEl = document.getElementById('milk-rotation-admin-list');
  if (!listEl) return;

  if (currentMilkRotationUserIds.length === 0) {
    listEl.innerHTML = '<div style="color:var(--text-muted);">עדיין אין סדר מוגדר.</div>';
    return;
  }

  listEl.innerHTML = currentMilkRotationUserIds.map((uid, i) => `
    <div style="display:flex; align-items:center; gap:6px; padding:4px 0; border-bottom: 1px dashed rgba(255,255,255,0.08);">
      <span style="flex:1; ${i === 0 ? 'color: var(--neon-cyan); font-weight: bold;' : ''}">${i + 1}. ${milkNameMap[uid] || ('#' + uid)}${i === 0 ? ' 👑' : ''}</span>
      <button onclick="moveMilkRotation(${i}, -1)" title="העליי למעלה" style="background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.15); color:#cbd5e1; border-radius:4px; padding:2px 7px; font-size:0.75rem; cursor:pointer;">↑</button>
      <button onclick="moveMilkRotation(${i}, 1)" title="הורידי למטה" style="background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.15); color:#cbd5e1; border-radius:4px; padding:2px 7px; font-size:0.75rem; cursor:pointer;">↓</button>
      <button onclick="removeFromMilkRotation(${i})" title="הסירי מהתור" style="background:rgba(244,63,94,0.1); border:1px solid rgba(244,63,94,0.3); color:#f43f5e; border-radius:4px; padding:2px 7px; font-size:0.75rem; cursor:pointer;">✕</button>
    </div>`).join('');
}

// מעדכנת את רשימת המשתמשות ב-select כך שהנוכחיות לא יופיעו פעמיים.
function refreshMilkSelect() {
  const selectEl = document.getElementById('milk-rotation-add-select');
  if (!selectEl) return;
  authFetch(`${API_URL}/auth/users`)
    .then(r => (r.ok ? r.json() : []))
    .then(users => {
      selectEl.innerHTML = '<option value="">בחרי משתמשת...</option>';
      users.forEach(u => {
        if (!currentMilkRotationUserIds.includes(u.id)) {
          selectEl.innerHTML += `<option value="${u.id}">${u.full_name}</option>`;
        }
      });
    })
    .catch(() => {});
}

// הזזת משתמשת למעלה (dir=-1) או למטה (dir=1) בסדר התור.
function moveMilkRotation(index, dir) {
  const target = index + dir;
  if (target < 0 || target >= currentMilkRotationUserIds.length) return;
  const tmp = currentMilkRotationUserIds[index];
  currentMilkRotationUserIds[index] = currentMilkRotationUserIds[target];
  currentMilkRotationUserIds[target] = tmp;
  renderMilkRotationAdminList();
}

// מחיקת משתמשת מהתור.
function removeFromMilkRotation(index) {
  if (index < 0 || index >= currentMilkRotationUserIds.length) return;
  currentMilkRotationUserIds.splice(index, 1);
  renderMilkRotationAdminList();
  refreshMilkSelect();
}

// טעינת תור ברירת מחדל: חני, שבי מאיר, טובי קלרמן, ריקי פקמן, מירי בלוך.
function loadDefaultMilkRotation() {
  currentMilkRotationUserIds = [9, 15, 11, 10, 13]; // חני, שבי מאיר, טובי קלרמן, ריקי פקמן, מירי בלוך
  renderMilkRotationAdminList();
  refreshMilkSelect();
  showToast('תור ברירת המחדל נטען — לחצי על "שמרי" שייכנס לתוקף');
}

function addToMilkRotation() {
  const selectEl = document.getElementById('milk-rotation-add-select');
  if (!selectEl || !selectEl.value) {
    showToast('יש לבחור משתמשת להוספה', true);
    return;
  }
  const uid = Number(selectEl.value);
  if (currentMilkRotationUserIds.includes(uid)) return;
  currentMilkRotationUserIds.push(uid);
  renderMilkRotationAdminList();
  refreshMilkSelect();
}

async function saveMilkRotation() {
  if (currentMilkRotationUserIds.length === 0) {
    showToast('התור ריק — אין מה לשמור', true);
    return;
  }
  try {
    const res = await authFetch(`${API_URL}/milk/rotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userIds: currentMilkRotationUserIds })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'שגיאה בשמירת הסדר');
    showToast('סדר התור נשמר בהצלחה!');
    loadMilkRotationAdmin();
    loadMilkRotation();
  } catch (err) {
    showToast(err.message || 'שגיאה בשמירת הסדר', true);
  }
}

let weekOffset = 0;

function getWeekDates(offset = 0) {
  const now = new Date();
  const currentDay = now.getDay();
  const firstDayOfWeek = new Date(now);
  firstDayOfWeek.setDate(now.getDate() - currentDay + (offset * 7));

  const weekDates = [];
  for (let i = 0; i < 7; i++) {
    const day = new Date(firstDayOfWeek);
    day.setDate(firstDayOfWeek.getDate() + i);
    weekDates.push(day);
  }
  return weekDates;
}

function changeWeek(direction) {
  weekOffset += direction;
  loadWeeklyCalendar();
}

async function loadWeeklyCalendar() {
  const grid = document.getElementById('weekly-calendar-grid');
  const label = document.getElementById('current-week-label');
  if (!grid) return;
  grid.innerHTML = '';

  const weekDays = getWeekDates(weekOffset);
  const startStr = weekDays[0].toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
  const endStr = weekDays[6].toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
  if (label) label.textContent = `שבוע: ${startStr} - ${endStr}`;

  let events = JSON.parse(localStorage.getItem(classScopedKey('class_events'))) || [];

  // טעינת האירועים המשותפים מהשרת (מופיעים לכולם, לא אישיים)
  try {
    const eventsRes = await authFetch(`${API_URL}/events`);
    if (eventsRes.ok) {
      const sharedEvents = await eventsRes.json();
      // ממירים event_date לפורמט date אחיד אצל ה-frontend (YYYY-MM-DD) בצורה טהורה,
      // כדי שיתאים ל-dateString בלוח גם כשהשרת מחזיר ISO עם שעה.
      events = sharedEvents.map(ev => ({ id: ev.id, title: ev.title, date: String(ev.event_date).slice(0, 10), created_by_name: ev.created_by_name, confirm_count: ev.confirm_count, personal: false }));
    }
  } catch (err) {
    console.error('שגיאה בטעינת אירועים משותפים:', err);
  }

  // טעינת האירועים האישיים (אם המשתמשת מחוברת) — נראים רק לה וסומנו 🔒
  let personalEvents = [];
  if (currentUserId) {
    try {
      // הזהות מהטוקן בלבד — השרת מתעלם מ-userId בבקשה.
      const personalRes = await authFetch(`${API_URL}/events/personal`);
      if (personalRes.ok) {
        personalEvents = await personalRes.json();
        personalEvents = personalEvents.map(ev => ({ id: ev.id, title: ev.title, date: String(ev.event_date).slice(0, 10), personal: true }));
      }
    } catch (err) {
      console.error('שגיאה בטעינת אירועים אישיים:', err);
    }
  }

  let assignments = [];
  try {
    if (currentUserId) {
      const res = await authFetch(`${API_URL}/assignments?userId=${currentUserId}`);
      if (res.ok) assignments = await res.json();
    }
  } catch (err) {}

  // סימון "היום" בלוח — תמיד לפי התאריך האמיתי של היום, ותא אחד בלבד.
  // (הערה: getLogicalToday שימש כאן בעבר וסימן שני תאים בין חצות ל-4:00 —
  // זו טעות; הכללים של "עבר/מחר" רשאים להזיז את היום, הלוח לא.)
  const todayStr = getDateKey(new Date());

  weekDays.forEach(day => {
    const dateString = getDateKey(day);
    const dayName = day.toLocaleDateString('he-IL', { weekday: 'long' });
    const formattedDate = day.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
    
    let hebrewDateStr = '';
    try {
      const formatter = new Intl.DateTimeFormat('he-IL-u-ca-hebrew', { day: 'numeric', month: 'long' });
      hebrewDateStr = formatter.format(day);
    } catch (e) {
      hebrewDateStr = '';
    }

    const dayEvents = events.filter(e => e.date === dateString);
    const dayPersonalEvents = personalEvents.filter(e => e.date === dateString);
    const dayAssignments = assignments.filter(a => {
      if (!a.due_date) return false;
      // מטלה שהוסרה/הוסתרה אצלה לא נשארת בלוח — כמו ברשימת המטלות,
      // כדי שלא "תחזור" דרך הלוח השבועי.
      if (assignmentUiState(a).gone) return false;
      return String(a.due_date).slice(0, 10) === dateString;
    });

    const isToday = dateString === todayStr;

    const cardStyle = isToday 
      ? 'background: rgba(0,0,0,0.5); border: 2px solid var(--neon-cyan); box-shadow: 0 0 15px rgba(34,211,238,0.4); border-radius: 10px; padding: 14px; min-height: 220px; display: flex; flex-direction: column;'
      : 'background: rgba(0,0,0,0.4); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 14px; min-height: 220px; display: flex; flex-direction: column;';

    grid.innerHTML += `
      <div style="${cardStyle}">
        <div style="font-weight: bold; color: var(--neon-cyan); border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 6px; margin-bottom: 8px; font-size: 0.95rem; display: flex; justify-content: space-between; align-items: center;">
          <span>${dayName}</span>
          ${isToday ? '<span style="font-size: 0.7rem; background: var(--neon-cyan); color: #050508; padding: 2px 6px; border-radius: 4px; font-weight: bold;">היום</span>' : ''}
        </div>
        <div style="font-size: 0.75rem; color: var(--text-muted); margin-bottom: 8px;">
          ${formattedDate} ${hebrewDateStr ? '| ' + hebrewDateStr : ''}
        </div>
        <div style="flex-grow: 1; display: flex; flex-direction: column; gap: 6px;">
          ${dayAssignments.map(a => `
            <div style="background: rgba(34,211,238,0.15); border-right: 3px solid var(--neon-cyan); padding: 5px 8px; border-radius: 4px; font-size: 0.8rem;">
              <span style="color: var(--neon-cyan); font-weight: bold;">📚 ${a.subject}:</span> <span>${a.title}</span>
            </div>`).join('')}
          ${dayEvents.map(e => `
            <div style="background: rgba(168,85,247,0.15); border-right: 3px solid var(--neon-purple); padding: 5px 8px; border-radius: 4px; font-size: 0.8rem; display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <span style="flex:1;">📌 ${e.title}${e.created_by_name || e.confirm_count ? ` <span style="color:var(--text-muted); font-size:0.7rem;">${e.created_by_name ? 'הוסיפה: ' + e.created_by_name : ''}${e.confirm_count ? (e.created_by_name ? ' • ' : '') + e.confirm_count + ' בנות' : ''}</span>` : ''}</span>
              <button onclick="deleteEvent(${e.id})" title="מחיקה לכולם" style="background:none; border:none; color:#f43f5e; cursor:pointer; font-size:0.75rem; padding:0; flex-shrink:0;">✕</button>
            </div>`).join('')}
          ${dayPersonalEvents.map(e => `
            <div style="background: rgba(34,211,238,0.12); border-right: 3px solid var(--neon-cyan); padding: 5px 8px; border-radius: 4px; font-size: 0.8rem; display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <span style="flex:1;">🔒 ${e.title} <span style="color:var(--text-muted); font-size:0.7rem;">אישי</span></span>
              <button onclick="deletePersonalEvent(${e.id})" title="מחיקת אירוע אישי" style="background:none; border:none; color:#f43f5e; cursor:pointer; font-size:0.75rem; padding:0; flex-shrink:0;">✕</button>
            </div>`).join('')}
          ${!dayAssignments.length && !dayEvents.length && !dayPersonalEvents.length ? '<span style="color: var(--text-muted); font-size: 0.75rem; text-align: center; margin-top: auto; margin-bottom: auto;">אין אירועים או מטלות</span>' : ''}
        </div>
      </div>`;
  });
}

const calendarForm = document.getElementById('calendar-event-form');
if (calendarForm) {
  calendarForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('event-title').value;
    const date = document.getElementById('event-date').value;
    // זיהוי איזה כפתור נשלח: shared (לכולן) או personal (אישי, רק לי)
    const scope = e.submitter ? e.submitter.dataset.scope : 'shared';

    // אירוע אישי — נשמר בטבלת personal_events ורואה אותו רק היוצרת
    if (scope === 'personal') {
      try {
        const res = await authFetch(`${API_URL}/events/personal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, event_date: date, userId: currentUserId || null })
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'שגיאה בהוספת האירוע האישי');
        }
        calendarForm.reset();
        await loadWeeklyCalendar();
        showToast('האירוע האישי נשמר — רק את רואה אותו 🔒');
        return;
      } catch (err) {
        console.error(err);
        showToast(err.message || 'שגיאה בהוספת האירוע האישי', true);
        return;
      }
    }

    try {
      const res = await authFetch(`${API_URL}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          event_date: date,
          userId: currentUserId || null,
          userName: currentUserName || 'משתמשת'
        })
      });

      if (res.status === 409) {
        // אירוע דומה כבר קיים — מניעת כפילויות חכמה: מציעים להצטרף במקום להוסיף כפילות
        const dupData = await res.json().catch(() => ({}));
        const existing = dupData.existingEvent;
        if (existing) {
          const ok = await showCustomConfirm(
            'האירוע כבר קיים!',
            `לאירוע "${existing.title}" כבר יש ${existing.confirm_count} בנות. כדי לא ליצור כפילות, את רוצה להצטרף אליו במקום?`,
            'מצטרפת',
            'ביטול'
          );
          if (ok) {
            const confirmRes = await authFetch(`${API_URL}/events/${existing.id}/confirm`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ userId: currentUserId || null })
            });
            if (confirmRes.ok) {
              calendarForm.reset();
              await loadWeeklyCalendar();
              showToast('נצטרפת לאירוע! עכשיו גם את חלק מזה.');
            }
          } else {
            calendarForm.reset();
          }
        }
        return;
      }

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'שגיאה בהוספת האירוע');
      }

      // מנקים אירוע מקומי ישן בעל אותו שם ותאריך אם נשאר מה-localStorage
      let localCalendarEvents = JSON.parse(localStorage.getItem(classScopedKey('class_events'))) || [];
      localCalendarEvents = localCalendarEvents.filter(ev => !(ev.title === title && ev.date === date));
      localStorage.setItem(classScopedKey('class_events'), JSON.stringify(localCalendarEvents));

      calendarForm.reset();
      await loadWeeklyCalendar();
      showToast('האירוע נוסף לכולם בלוח השנה!');
    } catch (err) {
      console.error(err);
      showToast(err.message || 'שגיאה בהוספת האירוע');
    }
  });
}

async function deleteEvent(id) {
  // מאחר והמחיקה משפיעה על כל הבנות — מבקשים אישור לפני שממשיכים
  const ok = await showCustomConfirm(
    'מחיקת אירוע לכולם',
    'האירוע הזה מופיע אצל כל הבנות בכיתה. למחוק אותו לכולם?',
    'כן, מחקי לכולם',
    'ביטול'
  );
  if (!ok) return;

  try {
    const res = await authFetch(`${API_URL}/events/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'שגיאה במחיקת האירוע');
    }
    // ניקוי מ-localStorage אם האירוע היה שם מפעם
    let localCalendarEvents = JSON.parse(localStorage.getItem(classScopedKey('class_events'))) || [];
    localCalendarEvents = localCalendarEvents.filter(ev => ev.id !== id);
    localStorage.setItem(classScopedKey('class_events'), JSON.stringify(localCalendarEvents));
    await loadWeeklyCalendar();
    showToast('האירוע נמחק מכולם בהצלחה');
  } catch (err) {
    console.error(err);
    showToast(err.message || 'שגיאה במחיקת האירוע');
  }
}

// מחיקת אירוע אישי — נוגעת רק למשתמשת עצמה, אין צורך באישור "לכולם"
async function deletePersonalEvent(id) {
  const ok = await showCustomConfirm(
    'מחיקת אירוע אישי',
    'האירוע האישי הזה נראה רק לך. למחוק אותו?',
    'כן, מחקי',
    'ביטול'
  );
  if (!ok) return;

  try {
    const res = await authFetch(`${API_URL}/events/personal/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'שגיאה במחיקת האירוע האישי');
    }
    await loadWeeklyCalendar();
    showToast('האירוע האישי נמחק');
  } catch (err) {
    console.error(err);
    showToast(err.message || 'שגיאה במחיקת האירוע האישי', true);
  }
}

function toggleAccessibilityMenu() {
  const modal = document.getElementById('accessibility-modal');
  if (!modal) return;
  setOverlayOpen(modal, !isOverlayOpen(modal));
}

let currentZoom = 1;
function adjustFontSize(direction) {
  currentZoom += direction * 0.08;
  if (currentZoom < 0.85) currentZoom = 0.85;
  if (currentZoom > 1.3) currentZoom = 1.3;
  document.body.style.zoom = currentZoom;
  showToast('גודל תצוגה עודכן');
}

// ברירת המחדל היא מצב בהיר: רק מי ששמרה 'dark' במפורש תחזור למצב כהה.
// מי שאין לה העדפה שמורה (או ששמרה 'light') תיפתח במצב בהיר.
let isHighContrast = localStorage.getItem('class_app_theme') !== 'dark';

function applyTheme() {
  document.body.classList.toggle('light-theme', isHighContrast);
  // עדכון סמל מצב התאורה בהדר — סמל יחיד (☀️ למצב בהיר, 🌙 למצב כהה) במקום טקסט ארוך.
  const themeToggle = document.querySelector('.theme-toggle-btn');
  if (themeToggle) {
    themeToggle.textContent = isHighContrast ? '🌙' : '☀️';
    themeToggle.title = isHighContrast ? 'החלף למצב כהה' : 'החלף למצב בהיר';
  }
  // עדכון הכפתור במודל הנגישות.
  const contrastButton = document.querySelector('[onclick="toggleHighContrast()"]:not(.theme-toggle-btn)');
  if (contrastButton) {
    contrastButton.textContent = isHighContrast ? 'הפעלת מצב כהה 🌙' : 'הפעלת מצב בהיר ☀️';
  }
}

applyTheme();

function toggleHighContrast() {
  isHighContrast = !isHighContrast;
  localStorage.setItem('class_app_theme', isHighContrast ? 'light' : 'dark');
  applyTheme();
  showToast(isHighContrast ? 'הופעל מצב בהיר' : 'הופעל מצב כהה');
}

// ==================== מעבר בין העיצוב הקיים לעיצוב החדש ====================
// אותו עמוד ואותה התחברות — רק קובץ ה-HTML (והעיצוב שלו) מוחלף.
// שני הקבצים חולקים את אותם מזהים ומחלקות, ולכן app.js זהה בשניהם.
const DESIGNS = {
  classic: { file: 'index.html', label: 'העיצוב הקיים' },
  fresh:   { file: 'index-new.html', label: 'העיצוב החדש' }
};

// ברירת המחדל היא תמיד העיצוב הקיים, אלא אם נבחר אחרת במפורש.
function getCurrentDesign() {
  const saved = localStorage.getItem('class_app_design');
  // הגנה מהחלפה הדדית אינסופית: אם הסימון לא מתאים לעמוד שאנחנו בו כרגע — מתעלמים ממנו.
  const facing = document.documentElement.dataset.design;
  if (facing && saved && saved !== facing) {
    if (facing === 'fresh' && saved === 'classic') return 'classic';
    if (saved === 'fresh') return 'fresh';
  }
  if (saved && DESIGNS[saved]) return saved;
  return facing && DESIGNS[facing] ? facing : 'classic';
}

// נקרא מהכפתור שבהדר — עובר לעיצוב השני ושומר את הבחירה.
function switchDesign() {
  const next = getCurrentDesign() === 'fresh' ? 'classic' : 'fresh';
  localStorage.setItem('class_app_design', next);
  const target = DESIGNS[next].file;
  // מעבר מהיר: נטען את אותו עמוד עם פרמטר כדי לעקוף מטמון, אחרי שמירת ההעדפה.
  window.location.href = target + '?design=' + next;
}

// מסנכרן את הסימון כדי שהעמוד הנוכחי יידע איזה עיצוב הוא מציג.
(function stampDesign() {
  const facing = document.documentElement.dataset.design || 'classic';
  localStorage.setItem('class_app_design', facing);
})();

// מעדכן את תיאור הכפתור לפי העיצוב שאליו הוא מוביל.
(function labelDesignButton() {
  const btn = document.querySelector('[onclick="switchDesign()"]');
  if (!btn) return;
  const other = getCurrentDesign() === 'fresh' ? DESIGNS.classic : DESIGNS.fresh;
  btn.title = `מעבר ל${other.label}`;
  btn.setAttribute('aria-label', `מעבר ל${other.label}`);
})();

// פתיחת ממשק הניהול. אין סיסמה בצד הלקוח: שואלים את השרת "האם אני
// מנהלת-על?" (GET /api/admin/me), וההחלטה נשארת אצלו. 401 = עוד לא התחברה,
// 403 = מחוברת אבל אין הרשאה.
async function verifyAdminPassword() {
  try {
    const res = await authFetch(`${API_URL}/admin/me`);
    if (res.ok) {
      document.getElementById('admin-login-box').style.display = 'none';
      document.getElementById('admin-panel-content').style.display = 'block';
      const areaLink = document.getElementById('admin-area-link');
      if (areaLink) areaLink.style.display = 'inline-block';
      showToast('נפתח ממשק הניהול!');
      loadUsersList();
      loadMilkRotationAdmin();
      return;
    }
    if (res.status === 401) showToast('נא להתחבר קודם לחשבון המנהלת', true);
    else if (res.status === 403) showToast('לחשבון הזה אין הרשאת ניהול', true);
    else showToast('לא ניתן לבדוק הרשאות כרגע — נסי שוב', true);
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

const adminEmailForm = document.getElementById('admin-email-form');
if (adminEmailForm) {
  adminEmailForm.addEventListener('submit', async e => {
    e.preventDefault();
    // שומרים את הטופס מראש: currentTarget מתאפס אחרי await
    const form = e.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    const restoreButton = setButtonLoading(submitButton, 'שולחת מייל...');

    try {
      const response = await authFetch(`${API_URL}/auth/admin/send-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toEmail: document.getElementById('admin-email-to').value,
          subject: document.getElementById('admin-email-subject').value,
          content: document.getElementById('admin-email-content').value
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      showToast(data.message || 'המייל המעוצב נשלח בהצלחה!');
      form.reset();
    } catch (err) {
      showToast(err.message || 'שגיאה בשליחת המייל', true);
    } finally {
      restoreButton();
    }
  });
}

async function loadUsersList() {
  const container = document.getElementById('users-management-list');
  try {
    const res = await authFetch(`${API_URL}/auth/users`);
    const users = await res.json();
    container.innerHTML = users.length ? '' : '<div style="color:var(--text-muted)">אין משתמשות רשומות.</div>';
    
    users.forEach(u => {
      let lastSeenStr = 'טרם התחברה';
      if (u.last_seen) {
        try {
          lastSeenStr = new Date(u.last_seen).toLocaleString('he-IL', {
            day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
          });
        } catch (e) { lastSeenStr = 'טרם התחברה'; }
      }
      container.innerHTML += `
        <div style="background: rgba(0,0,0,0.4); padding: 10px 15px; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; border-right: 4px solid #f43f5e; gap: 10px;">
          <div style="min-width: 0;">
            <div style="display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap;">
              <span style="font-weight: bold; color: white;">${u.full_name}</span>
              <span style="font-size: 0.85rem; color: var(--text-muted);">(${u.email})</span>
            </div>
            <div style="font-size: 0.78rem; color: var(--text-muted); margin-top: 3px;">התחברות אחרונה: ${lastSeenStr}</div>
          </div>
          <button onclick="deleteUser(${u.id})" class="neon-btn outline" style="width: auto; padding: 5px 12px; font-size: 0.8rem; border-color: #f43f5e; color: #f43f5e; flex-shrink: 0;">מחיקת משתמשת</button>
        </div>`;
    });
  } catch (err) {
    container.innerHTML = '<div style="color:#f43f5e;">שגיאה בטעינת רשימת המשתמשות</div>';
  }
}

async function deleteUser(userId) {
  if (!await showCustomConfirm('מחיקת משתמשת', 'האם את בטוחה שאת רוצה למחוק משתמשת זו לצמיתות?')) return;

  try {
    const res = await authFetch(`${API_URL}/auth/users/${userId}`, {
      method: 'DELETE'
    });
    if (res.ok) {
      showToast('המשתמשת הוסרה בהצלחה!');
      loadUsersList();
    } else {
      showToast('שגיאה במחיקת המשתמשת', true);
    }
  } catch (err) {
    showToast('תקלת תקשורת מול השרת', true);
  }
}

// warning — שורת הדגשה אופציונלית מתחת לתיאור (למשל: הפעולה משפיעה על כולן).
function showCustomConfirm(title, description, confirmLabel = 'כן, מחקי', cancelLabel = 'ביטול', warning = '') {
  return new Promise(resolve => {
    const modal = document.getElementById('custom-modal');
    const titleEl = document.getElementById('modal-title');
    const descEl = document.getElementById('modal-desc');
    const warningEl = document.getElementById('modal-warning');
    const inputContainer = document.getElementById('modal-input-container');
    const submitBtn = document.getElementById('modal-submit-btn');
    const cancelBtn = document.getElementById('modal-cancel-btn');

    titleEl.textContent = title;
    descEl.textContent = description;
    descEl.style.display = 'block';
    if (warningEl) {
      warningEl.textContent = warning;
      warningEl.style.display = warning ? 'block' : 'none';
    }
    inputContainer.style.display = 'none';
    submitBtn.style.display = 'block';
    submitBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;
    modal.style.display = 'flex';

    const newSubmitBtn = submitBtn.cloneNode(true);
    const newCancelBtn = cancelBtn.cloneNode(true);
    submitBtn.parentNode.replaceChild(newSubmitBtn, submitBtn);
    cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);

    const close = result => {
      modal.style.display = 'none';
      resolve(result);
    };

    newSubmitBtn.addEventListener('click', () => close(true));
    newCancelBtn.addEventListener('click', () => close(false));
  });
}

function showCustomPrompt(title, description, placeholder, callback) {
  const modal = document.getElementById('custom-modal');
  const titleEl = document.getElementById('modal-title');
  const descEl = document.getElementById('modal-desc');
  const inputContainer = document.getElementById('modal-input-container');
  const inputEl = document.getElementById('modal-input-field');
  const submitBtn = document.getElementById('modal-submit-btn');
  const cancelBtn = document.getElementById('modal-cancel-btn');

  titleEl.textContent = title;
  descEl.textContent = description;
  descEl.style.display = 'block';
  const warningEl = document.getElementById('modal-warning');
  if (warningEl) warningEl.style.display = 'none';
  inputContainer.style.display = 'block';
  submitBtn.style.display = 'block';
  submitBtn.textContent = 'אישור';
  cancelBtn.textContent = 'ביטול';

  inputEl.value = '';
  inputEl.placeholder = placeholder;
  modal.style.display = 'flex';
  inputEl.focus();

  const newSubmitBtn = submitBtn.cloneNode(true);
  const newCancelBtn = cancelBtn.cloneNode(true);
  submitBtn.parentNode.replaceChild(newSubmitBtn, submitBtn);
  cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);

  newSubmitBtn.addEventListener('click', () => {
    const val = inputEl.value.trim();
    modal.style.display = 'none';
    callback(val);
  });

  newCancelBtn.addEventListener('click', () => {
    modal.style.display = 'none';
    callback(null);
  });

  inputEl.onkeydown = (e) => {
    if (e.key === 'Enter') {
      newSubmitBtn.click();
    }
  };
}

// שחזור סיסמה בשני שלבים: (1) בקשת קוד למייל, (2) הזנת הקוד ובחירת סיסמה
// חדשה. הסיסמה הקיימת לא משתנה עד שהקוד אומת.
function promptPasswordResetCode(email, expiresInMinutes) {
  showCustomPrompt(
    'הזנת קוד איפוס',
    `שלחנו קוד בן 6 ספרות לכתובת ${email}. הקוד תקף ל-${expiresInMinutes || 15} דקות:`,
    '123456',
    async (code) => {
      if (!code) return;
      if (!/^\d{6}$/.test(String(code).trim())) {
        showToast('קוד האיפוס חייב להיות 6 ספרות', true);
        return;
      }

      showCustomPrompt(
        'סיסמה חדשה',
        'בחרי סיסמה חדשה של 4 תווים לפחות:',
        'סיסמה חדשה',
        async (newPassword) => {
          if (newPassword === null) return;
          if (newPassword.length < 4) {
            showToast('נא לבחור סיסמה של 4 תווים לפחות', true);
            return;
          }

          showToast('מאפסת סיסמה, נא להמתין...');
          try {
            // fetch רגיל, לא authFetch: זו קריאה לפני התחברות. טוקן ישן
            // בדפדפן היה קובע את הכיתה לפי הטוקן ולא לפי הבחירה במסך הכניסה.
            const headers = { 'Content-Type': 'application/json' };
            if (selectedClassSlug) headers['X-Class-Slug'] = selectedClassSlug;
            const res = await fetch(`${API_URL}/auth/reset-password`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                email,
                code: String(code).trim(),
                newPassword
              })
            });
            const data = await res.json();
            if (res.ok) {
              showToast('הסיסמה הוחלפה בהצלחה, מתחברת...');
              saveSession(data.user, data.token);
            } else {
              showToast(data.error || 'שגיאה באיפוס הסיסמה', true);
            }
          } catch (err) {
            showToast('תקלת תקשורת מול השרת', true);
          }
        }
      );
    }
  );
}

document.addEventListener('click', async (e) => {
  if (e.target && e.target.id === 'forgot-password-link') {
    e.preventDefault();

    showCustomPrompt(
      'שחזור סיסמה למערכת',
      'אנא הקישי את כתובת המייל איתה נרשמת, ונשלח אלייך קוד איפוס:',
      'name@example.com',
      async (email) => {
        if (!email) return;
        const normalizedEmail = String(email).trim().toLowerCase();

        showToast('שולחת קוד איפוס, נא להמתין...');
        try {
          const headers = { 'Content-Type': 'application/json' };
          if (selectedClassSlug) headers['X-Class-Slug'] = selectedClassSlug;
          const res = await fetch(`${API_URL}/auth/forgot-password`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ email: normalizedEmail })
          });
          const data = await res.json();
          if (res.ok) {
            showToast('קוד האיפוס נשלח למייל שלך!');
            promptPasswordResetCode(normalizedEmail, data.expiresInMinutes);
          } else {
            showToast(data.error || 'שגיאה בשחזור הסיסמה', true);
          }
        } catch (err) {
          showToast('תקלת תקשורת מול השרת', true);
        }
      }
    );
  }
});