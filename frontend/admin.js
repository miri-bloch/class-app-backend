// אזור הניהול — קריאה בלבד.
//
// הזהות אינה עוברת هنا: הטוקן נשלח בכותרת, והשרת טוען ממנו את המשתמשת
// ובודק אותה מול רשימת מנהלות-העל (app_meta.super_admins). כל תשובה שאינה
// 200 מובילה למסך "אין הרשאה" — אין שום בדיקה של הרשאה בדפדפן.
//
// הכיתה נשלחת כפרמטר ?class=<slug> (אחרי בחירת כיתה במסך הכיתות) ונשמרת
// ב-localStorage, כדי שהטוקן לבדו לא יקבע איזו כיתה מוצגת.

const API = '/api/admin';
const TOKEN_KEY = 'class_app_token';
const CLASS_KEY = 'admin_selected_class';

const token = localStorage.getItem(TOKEN_KEY) || '';
let classSlug = new URLSearchParams(window.location.search).get('class')
  || localStorage.getItem(CLASS_KEY)
  || null;

let me = null;
let users = [];
let filesData = { files: [], bySubject: [], orphans: [] };
let currentUserId = null;

const $ = (id) => document.getElementById(id);

// ---------- עזרים ----------
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('he-IL', {
    day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function relativeSeen(user) {
  if (!user.last_seen) return 'טרם התחברה';
  const days = user.days_since_last_seen;
  if (days === null || days === undefined) return fmtDate(user.last_seen);
  if (days === 0) return 'היום';
  if (days === 1) return 'אתמול';
  if (days < 30) return `לפני ${days} ימים`;
  return fmtDate(user.last_seen);
}

// ---------- תקשורת ----------
async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (classSlug) headers.set('X-Class-Slug', classSlug);

  const res = await fetch(`${API}${path}`, { ...options, headers });

  if (res.status === 401 || res.status === 403) {
    const err = new Error(res.status === 401 ? 'לא מחוברת' : 'אין הרשאה');
    err.status = res.status;
    throw err;
  }
  if (res.status === 400) {
    // השרת לא הצליח לשייך את הבקשה לכיתה (טוקן חסר או לא מזוהה) —
    // צריך לעבור דרך מסך הכיתות ולהתחבר מחדש.
    const err = new Error('נא לבחור כיתה');
    err.status = 400;
    throw err;
  }

  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    throw new Error(data?.error || `שגיאת שרת (${res.status})`);
  }
  return data;
}

function toast(message, isError = false) {
  const el = $('toast');
  el.textContent = message;
  el.classList.toggle('is-error', !!isError);
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 3200);
}

function showGate() { $('admin-gate').hidden = false; $('admin-denied').hidden = true; $('admin-app').hidden = true; }

function showDenied(status) {
  $('admin-gate').hidden = true;
  $('admin-app').hidden = true;
  $('admin-denied').hidden = false;
  if (status === 401) {
    $('denied-icon').textContent = '👋';
    $('denied-title').textContent = 'צריך להתחבר קודם';
    $('denied-text').textContent = 'אזור הניהול זמין רק לחשבון המחובר של מנהלת-העל.';
  } else if (status === 400) {
    // 400 מגיע מ-tenantAttach כשאין טוקן חתום בכלל (אין ממי לגזור כיתה).
    $('denied-icon').textContent = '🏫';
    $('denied-title').textContent = 'נא לבחור כיתה ולהתחבר';
    $('denied-text').textContent = 'אזור הניהול מציג את הנתונים של כיתה אחת בכל פעם. היכנסי בדף הראשי, בחרי כיתה והתחברי בחשבון המנהלת — ואז חזרי לכאן.';
  } else {
    $('denied-icon').textContent = '🔒';
    $('denied-title').textContent = 'אין הרשאה לאזור הניהול';
    $('denied-text').textContent = 'אזור זה פתוח למנהלת-העל בלבד.';
  }
}

// ---------- טעינה ----------
async function boot() {
  showGate();
  if (classSlug) localStorage.setItem(CLASS_KEY, classSlug);

  try {
    me = await api('/me');
  } catch (err) {
    showDenied(err.status);
    return;
  }

  if (me.classSlug) {
    classSlug = me.classSlug;
    localStorage.setItem(CLASS_KEY, classSlug);
  }
  const url = new URL(window.location.href);
  if (classSlug && url.searchParams.get('class') !== classSlug) {
    url.searchParams.set('class', classSlug);
    window.history.replaceState({}, '', url);
  }

  $('admin-email').textContent = me.email || '';
  $('admin-class-name').textContent = me.classDisplayName
    ? `כיתה: ${me.classDisplayName}`
    : (me.classSlug ? `כיתה: ${me.classSlug}` : '');

  $('admin-gate').hidden = true;
  $('admin-app').hidden = false;

  await loadUsers();
}

async function loadUsers() {
  try {
    const data = await api('/users');
    users = Array.isArray(data.users) ? data.users : [];
    renderStats();
    renderUsers();
  } catch (err) {
    if (err.status) return showDenied(err.status);
    toast(err.message || 'שגיאה בטעינת המשתמשות', true);
  }
}

// ---------- מסך המשתמשות ----------
function renderStats() {
  const total = users.length;
  const students = users.filter((u) => u.is_student).length;
  const active = users.filter((u) => u.days_since_last_seen === 0).length;
  const never = users.filter((u) => !u.last_seen).length;
  const files = users.reduce((sum, u) => sum + (u.file_count || 0), 0);
  const bytes = users.reduce((sum, u) => sum + (u.total_bytes || 0), 0);

  const card = (label, value, sub = '') => `
    <div class="stat">
      <div class="stat-label">${esc(label)}</div>
      <div class="stat-value">${esc(value)}</div>
      ${sub ? `<div class="stat-sub">${esc(sub)}</div>` : ''}
    </div>`;

  $('users-stats').innerHTML = [
    card('סה"כ משתמשות', total, `${students} בכיתה`),
    card('פעילות היום', active),
    card('טרם התחברו', never),
    card('קבצים אישיים', files, fmtBytes(bytes))
  ].join('');
}

function statusTag(u) {
  if (!u.last_seen) return '<span class="tag tag-never">טרם התחברה</span>';
  if (u.days_since_last_seen === 0) return '<span class="tag tag-online">פעילה</span>';
  if (u.days_since_last_seen >= 7) return `<span class="tag tag-dormant">${u.days_since_last_seen} ימים</span>`;
  return `<span class="tag">${u.days_since_last_seen === 1 ? 'אתמול' : `לפני ${u.days_since_last_seen} ימים`}</span>`;
}

function filteredUsers() {
  const q = $('users-search').value.trim().toLowerCase();
  const filter = $('users-filter').value;
  const sort = $('users-sort').value;

  let list = users.filter((u) => {
    if (q && !`${u.full_name || ''} ${u.email || ''}`.toLowerCase().includes(q)) return false;
    switch (filter) {
      case 'active': return u.days_since_last_seen === 0;
      case 'students': return !!u.is_student;
      case 'dormant': return !!u.last_seen && u.days_since_last_seen >= 7;
      case 'never': return !u.last_seen;
      default: return true;
    }
  });

  const byTime = (a, b) => {
    const ta = a.last_seen ? new Date(a.last_seen).getTime() : -1;
    const tb = b.last_seen ? new Date(b.last_seen).getTime() : -1;
    return tb - ta;
  };

  list = list.sort((a, b) => {
    switch (sort) {
      case 'name': return String(a.full_name || '').localeCompare(String(b.full_name || ''), 'he');
      case 'files': return (b.file_count || 0) - (a.file_count || 0);
      case 'created': return new Date(b.created_at || 0) - new Date(a.created_at || 0);
      default: return byTime(a, b) || a.id - b.id;
    }
  });
  return list;
}

function renderUsers() {
  const list = filteredUsers();
  const tbody = $('users-table').querySelector('tbody');
  $('users-empty').hidden = list.length > 0;

  tbody.innerHTML = list.map((u) => `
    <tr class="is-clickable" data-user-id="${u.id}">
      <td>
        <div class="cell-main">${esc(u.full_name || '—')}</div>
        ${u.is_student ? '<span class="tag tag-student">בכיתה</span>' : '<span class="tag">לא פעילה</span>'}
      </td>
      <td dir="ltr" style="text-align:right">${esc(u.email || '—')}</td>
      <td>${statusTag(u)}</td>
      <td>
        <div>${esc(relativeSeen(u))}</div>
        ${u.last_seen ? `<div class="cell-sub">${esc(fmtDate(u.last_seen))}</div>` : ''}
      </td>
      <td class="num">${u.file_count || 0}</td>
      <td class="num">${esc(fmtBytes(u.total_bytes))}</td>
      <td class="num">${u.completed_count || 0}</td>
      <td class="muted">${esc(u.created_at ? fmtDate(u.created_at) : '—')}</td>
    </tr>`).join('');
}

// ---------- מסך הקבצים ----------
async function loadFiles() {
  try {
    const limit = Number($('files-limit').value) || 500;
    filesData = await api(`/files?limit=${limit}`);
    renderFilesStats();
    renderBySubject();
    renderOrphans();
    renderFiles();
  } catch (err) {
    if (err.status) return showDenied(err.status);
    toast(err.message || 'שגיאה בטעינת הקבצים', true);
  }
}

function renderFilesStats() {
  const files = filesData.files || [];
  const subjects = filesData.bySubject || [];
  const bytes = files.reduce((s, f) => s + (Number(f.size_bytes) || 0), 0);
  const owners = new Set(files.map((f) => f.user_id)).size;

  const card = (label, value, sub = '') => `
    <div class="stat">
      <div class="stat-label">${esc(label)}</div>
      <div class="stat-value">${esc(value)}</div>
      ${sub ? `<div class="stat-sub">${esc(sub)}</div>` : ''}
    </div>`;

  $('files-stats').innerHTML = [
    card('קבצים בתצוגה', files.length, 'לפי תאריך העלאה — החדשים ראשונים'),
    card('בעלות הקובץ', owners),
    card('מקצועות', subjects.length),
    card('נפח', fmtBytes(bytes))
  ].join('');
}

function renderBySubject() {
  const subjects = filesData.bySubject || [];
  const el = $('by-subject');
  if (!subjects.length) {
    el.innerHTML = '<p class="empty">אין קבצים עדיין.</p>';
    return;
  }
  el.innerHTML = subjects.map((s) => `
    <div class="subject-card">
      <div class="subject-name">${esc(s.subject || 'ללא מקצוע')}</div>
      <div class="subject-meta">
        ${s.file_count} קבצים · ${s.user_count} בעלות<br>
        ${esc(fmtBytes(s.total_bytes))} · אחרון: ${esc(fmtDate(s.last_upload_at))}
      </div>
    </div>`).join('');
}

function renderOrphans() {
  const orphans = filesData.orphans || [];
  const el = $('orphans-warning');
  if (!orphans.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = `שים לב: ${orphans.length} רשומות קובץ מצביעות על משתמשת שאינה קיימת בכיתה. `
    + 'בדרך כלל אין אמורות להיות כאלה — כדאי לבדוק במסד.';
}

function renderFiles() {
  const q = $('files-search').value.trim().toLowerCase();
  const list = (filesData.files || []).filter((f) => {
    if (!q) return true;
    return `${f.file_name || ''} ${f.full_name || ''} ${f.email || ''} ${f.subject || ''}`
      .toLowerCase().includes(q);
  });

  $('files-empty').hidden = list.length > 0;
  $('files-table').querySelector('tbody').innerHTML = list.map((f) => `
    <tr>
      <td><div class="cell-main">${esc(f.file_name || '—')}</div><div class="cell-sub">${esc(f.mime_type || '')}</div></td>
      <td>
        <div>${esc(f.full_name || '—')}</div>
        <div class="cell-sub" dir="ltr" style="text-align:right">${esc(f.email || '')}</div>
      </td>
      <td>${esc(f.subject || '—')}</td>
      <td class="num">${esc(fmtBytes(f.size_bytes))}</td>
      <td class="muted">${esc(fmtDate(f.created_at))}</td>
      <td>${f.drive_url
        ? `<a class="btn btn-outline" style="padding:4px 10px;font-size:.8rem" href="${esc(f.drive_url)}" target="_blank" rel="noopener noreferrer">פתיחה</a>`
        : '<span class="muted">—</span>'}</td>
    </tr>`).join('');
}

// ---------- כרטיס משתמשת ----------
function openDrawer(userId) {
  currentUserId = userId;
  $('drawer').hidden = false;
  $('drawer-overlay').hidden = false;
  switchTab('details');
  loadUserCard(userId);
}

function closeDrawer() {
  currentUserId = null;
  $('drawer').hidden = true;
  $('drawer-overlay').hidden = true;
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('is-active', p.dataset.panel === name));
}

async function loadUserCard(userId) {
  $('panel-details').innerHTML = '<p class="empty">טוענת...</p>';
  $('panel-logins').innerHTML = '';
  $('panel-files').innerHTML = '<p class="empty">טוענת...</p>';
  $('panel-assignments').innerHTML = '<p class="empty">טוענת...</p>';

  try {
    const [detail, files] = await Promise.all([
      api(`/users/${userId}`),
      api(`/users/${userId}/files`)
    ]);
    const u = detail.user;
    $('drawer-name').textContent = u.full_name || '—';
    $('drawer-email').textContent = u.email || '';
    renderDetails(u);
    renderLogins(u);
    renderUserFiles(files.files || []);
    renderUserAssignments(files.assignmentFiles || []);
  } catch (err) {
    if (err.status) return showDenied(err.status);
    $('panel-details').innerHTML = `<p class="empty">${esc(err.message || 'שגיאה בטעינה')}</p>`;
  }
}

function renderDetails(u) {
  const notes = u.notes || {};
  const milk = u.milk || {};
  const files = u.files || {};
  const uploads = u.assignment_uploads || {};

  $('panel-details').innerHTML = `
    <dl class="kv">
      <dt>שם</dt><dd>${esc(u.full_name || '—')}</dd>
      <dt>מייל</dt><dd dir="ltr" style="text-align:right">${esc(u.email || '—')}</dd>
      <dt>בכיתה</dt><dd>${u.is_student ? '<span class="tag tag-student">כן</span>' : '<span class="tag">לא פעילה</span>'}</dd>
      <dt>הרשמה</dt><dd>${esc(fmtDate(u.created_at))}</dd>
      <dt>התחברות אחרונה</dt><dd>${esc(fmtDate(u.last_seen))}</dd>
      <dt>אמצעי כניסה</dt><dd>${u.has_google ? 'גוגל ' : ''}${u.has_password ? 'סיסמה' : ''}${!u.has_google && !u.has_password ? '—' : ''}</dd>
      <dt>טלפון</dt><dd dir="ltr" style="text-align:right">${esc(u.phone_number || '—')}</dd>
    </dl>

    <h3 class="section-title">מטלות</h3>
    <dl class="kv">
      <dt>סה"כ</dt><dd>${notes.total || 0}</dd>
      <dt>הושלמו</dt><dd>${notes.completed || 0}</dd>
      <dt>הוסתרו</dt><dd>${notes.hidden || 0}</dd>
      <dt>הוצאו מהרשימה</dt><dd>${notes.dismissed || 0}</dd>
      <dt>השלמה אחרונה</dt><dd>${esc(fmtDate(notes.last_completed_at))}</dd>
      <dt>קבצים על מטלות</dt><dd>${uploads.assignment_count || 0}</dd>
    </dl>

    <h3 class="section-title">שינה והתראות</h3>
    <dl class="kv">
      <dt>רישום לקו השינה</dt><dd>${u.sleep_opt_in ? 'כן' : 'לא'}</dd>
      <dt>שעת יעד</dt><dd>${esc(u.sleep_target_time || '—')}</dd>
      <dt>תזכורת שינה</dt><dd>${u.sleep_reminder_enabled ? `פעילה (${esc(u.sleep_reminder_time || '—')})` : 'כבויה'}</dd>
      <dt>מיילים</dt><dd>${u.email_notifications ? `פעילים (${esc(u.notification_time || '—')})` : 'כבויים'}</dd>
    </dl>

    <h3 class="section-title">תור החלב</h3>
    <dl class="kv">
      <dt>תורנויות</dt><dd>${milk.duty_count || 0}</dd>
      <dt>מקום בתור</dt><dd>${milk.rotation_position ?? '—'}</dd>
    </dl>

    <h3 class="section-title">קבצים</h3>
    <dl class="kv">
      <dt>קבצים אישיים</dt><dd>${files.file_count || 0}</dd>
      <dt>מקצועות</dt><dd>${files.subject_count || 0}</dd>
      <dt>נפח</dt><dd>${esc(fmtBytes(files.total_bytes))}</dd>
      <dt>העלאה אחרונה</dt><dd>${esc(fmtDate(files.last_upload_at))}</dd>
    </dl>`;
}

function renderLogins(u) {
  // אין טבלת היסטוריית התחברויות: המסד שומר רק את ההתחברות האחרונה.
  // מציגים את מה שקיים, ומבהירים שאין פירוט ימים — כדי לא להשלות.
  const days = u.days_since_last_seen;
  let state;
  if (!u.last_seen) state = 'טרם התחברה';
  else if (days === 0) state = 'פעילה היום';
  else if (days === 1) state = 'התחברה אתמול';
  else state = `התחברה לפני ${days} ימים`;

  $('panel-logins').innerHTML = `
    <dl class="kv">
      <dt>מצב</dt><dd>${esc(state)}</dd>
      <dt>התחברות אחרונה</dt><dd>${esc(fmtDate(u.last_seen))}</dd>
      <dt>נרשמה בתאריך</dt><dd>${esc(fmtDate(u.created_at))}</dd>
    </dl>
    <p class="empty" style="text-align:right">המסד שומר את מועד ההתחברות האחרונה (מתעדכן בכל טעינת האפליקציה), ולא רשימה מלאה של כל הכניסות.</p>`;
}

function renderUserFiles(files) {
  $('panel-files').innerHTML = files.length
    ? `<div class="list">${files.map((f) => `
      <div class="list-item">
        <div class="row"><span class="cell-main">${esc(f.file_name || '—')}</span><span class="muted">${esc(fmtBytes(f.size_bytes))}</span></div>
        <div class="cell-sub">${esc(f.subject || 'ללא מקצוע')} · ${esc(fmtDate(f.created_at))}</div>
        ${f.drive_url ? `<div style="margin-top:6px"><a class="btn btn-outline" style="padding:4px 10px;font-size:.8rem" href="${esc(f.drive_url)}" target="_blank" rel="noopener noreferrer">פתיחה בדרייב</a></div>` : ''}
      </div>`).join('')}</div>`
    : '<p class="empty">אין קבצים אישיים.</p>';
}

function renderUserAssignments(items) {
  $('panel-assignments').innerHTML = items.length
    ? `<div class="list">${items.map((f) => `
      <div class="list-item">
        <div class="row"><span class="cell-main">${esc(f.original_name || '—')}</span><span class="muted">${esc(fmtDate(f.created_at))}</span></div>
        <div class="cell-sub">מטלה: ${esc(f.title || '—')} · ${esc(f.subject || '')}</div>
        ${f.drive_web_view_link ? `<div style="margin-top:6px"><a class="btn btn-outline" style="padding:4px 10px;font-size:.8rem" href="${esc(f.drive_web_view_link)}" target="_blank" rel="noopener noreferrer">פתיחה בדרייב</a></div>` : ''}
      </div>`).join('')}</div>`
    : '<p class="empty">לא הועלו קבצים למטלות.</p>';
}

// ---------- חיווט ----------
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
    const view = btn.dataset.view;
    $('view-users').hidden = view !== 'users';
    $('view-files').hidden = view !== 'files';
    if (view === 'files' && !filesData.files.length) loadFiles();
  });
});

$('users-search').addEventListener('input', renderUsers);
$('users-filter').addEventListener('change', renderUsers);
$('users-sort').addEventListener('change', renderUsers);

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

$('users-table').querySelector('tbody').addEventListener('click', (e) => {
  const row = e.target.closest('tr[data-user-id]');
  if (row) openDrawer(Number(row.dataset.userId));
});

$('files-search').addEventListener('input', renderFiles);
$('files-limit').addEventListener('change', loadFiles);
$('files-refresh').addEventListener('click', loadFiles);

$('drawer-close').addEventListener('click', closeDrawer);
$('drawer-overlay').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer();
});

$('denied-retry').addEventListener('click', () => window.location.reload());

boot();
