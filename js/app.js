'use strict';

// ════════════════════════════════════════════════════════════════
//  CONSTANTS
// ════════════════════════════════════════════════════════════════

const MEMBER_COLORS = [
  '#e63946','#f4a261','#e9c46a','#a8dadc',
  '#4361ee','#7b2d8b','#2ec4b6','#ff6b6b',
  '#1dd1a1','#ffd166','#6a4c93','#f77f00',
];
const BIRTHDAY_COLOR = '#e040fb';

const DE_MONTHS = ['Januar','Februar','März','April','Mai','Juni',
                   'Juli','August','September','Oktober','November','Dezember'];
const DE_MONTHS_SHORT = ['Jan','Feb','Mär','Apr','Mai','Jun',
                          'Jul','Aug','Sep','Okt','Nov','Dez'];
const DE_WEEKDAYS_SHORT = ['So','Mo','Di','Mi','Do','Fr','Sa'];
const DE_WEEKDAYS = ['Sonntag','Montag','Dienstag','Mittwoch','Donnerstag','Freitag','Samstag'];

const BUNDESLAENDER = {
  BW:'Baden-Württemberg', BY:'Bayern', BE:'Berlin', BB:'Brandenburg',
  HB:'Bremen', HH:'Hamburg', HE:'Hessen', MV:'Mecklenburg-Vorpommern',
  NI:'Niedersachsen', NW:'Nordrhein-Westfalen', RP:'Rheinland-Pfalz',
  SL:'Saarland', SN:'Sachsen', ST:'Sachsen-Anhalt',
  SH:'Schleswig-Holstein', TH:'Thüringen',
};

// ════════════════════════════════════════════════════════════════
//  STATE
// ════════════════════════════════════════════════════════════════

const state = {
  familyId: null,
  family: null,
  events: [],
  currentView: 'monat',
  currentDate: new Date(),
  currentTab: 'kalender',
  todoFilter: 'offen',
  selectedDay: null,
  editingEventId: null,
  editingEventData: null,
  editingMemberId: null,
  recurringAction: null,
  unsubFamily: null,
  unsubEvents: null,
  personFilter: null,
  personFilterTouched: false,
  searchActive: false,
  searchQuery: '',
  holidays: {},
  uid: null,
  notificationStatus: 'unknown',
  hasPushSubscription: false,
  pendingOpenEvent: null,
};

// ════════════════════════════════════════════════════════════════
//  FIREBASE INIT
// ════════════════════════════════════════════════════════════════

let db;
let auth;

async function initFirebase() {
  try {
    firebase.initializeApp(firebaseConfig);
    db = firebase.firestore();
    db.enablePersistence({ synchronizeTabs: true }).catch(() => {});
    auth = firebase.auth();
    // Anonymous Auth: jedes Gerät bekommt eine stabile UID (in IndexedDB persistiert).
    // Wir warten bis sie sicher verfügbar ist, BEVOR Firestore-Calls laufen.
    const user = await new Promise((resolve, reject) => {
      const unsub = auth.onAuthStateChanged(u => {
        if (u) { unsub(); resolve(u); }
      }, err => { unsub(); reject(err); });
      auth.signInAnonymously().catch(err => { unsub(); reject(err); });
    });
    state.uid = user.uid;
    return true;
  } catch (e) {
    console.error('Firebase init failed', e);
    return false;
  }
}

// ════════════════════════════════════════════════════════════════
//  DATE UTILITIES
// ════════════════════════════════════════════════════════════════

function today() {
  return fmt(new Date());
}

function fmt(d) {
  if (!d) return '';
  if (typeof d === 'string') return d;
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  const dd = String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${dd}`;
}

function parseDate(s) {
  if (!s) return null;
  if (s instanceof Date) return s;
  const [y,m,d] = s.split('-').map(Number);
  return new Date(y, m-1, d);
}

function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function relativeDayLabel(d) {
  const t = new Date(); t.setHours(0,0,0,0);
  const target = new Date(d); target.setHours(0,0,0,0);
  const diff = Math.round((target - t) / 86400000);
  switch (diff) {
    case -2: return 'Vorgestern';
    case -1: return 'Gestern';
    case 0:  return 'Heute';
    case 1:  return 'Morgen';
    case 2:  return 'Übermorgen';
    case 3:  return 'In 3 Tagen';
    default: return null;
  }
}

function startOfWeek(d) {
  const day = d.getDay();
  const diff = (day + 6) % 7;
  const r = addDays(d, -diff);
  // Bug 4: Wenn d die aktuelle Tageszeit hat, hatte mon dieselbe Tageszeit.
  // expandEvent vergleicht cur (Mitternacht) mit rangeStart — am Wochen-Montag
  // war Montag-Mitternacht < rangeStart-Mittag, also fielen tägliche Termine raus.
  return new Date(r.getFullYear(), r.getMonth(), r.getDate());
}

// Pt 24: 2-stelliges Jahr
function shortYear(dateStr) {
  if (!dateStr) return '';
  return dateStr.substring(2, 4);
}

function formatDisplay(dateStr) {
  const d = parseDate(dateStr);
  const day = d.getDate();
  const month = DE_MONTHS[d.getMonth()];
  const yr = shortYear(String(d.getFullYear())); // Pt 24
  const todayStr = today();
  if (dateStr === todayStr) return 'Heute';
  if (dateStr === fmt(addDays(parseDate(todayStr), 1))) return 'Morgen';
  if (dateStr === fmt(addDays(parseDate(todayStr), -1))) return 'Gestern';
  return `${DE_WEEKDAYS[d.getDay()]}, ${day}. ${month} ${yr}`;
}

function formatDisplayShort(dateStr) {
  const d = parseDate(dateStr);
  return `${d.getDate()}. ${DE_MONTHS_SHORT[d.getMonth()]} ${shortYear(String(d.getFullYear()))}`; // Pt 24
}

function formatBirthdayDate(dateStr) {
  const d = parseDate(dateStr);
  return `${d.getDate()}. ${DE_MONTHS[d.getMonth()]}`;
}

// ════════════════════════════════════════════════════════════════
//  RECURRING EVENTS
// ════════════════════════════════════════════════════════════════

function expandEvent(event, rangeStart, rangeEnd) {
  if (!event.recurring || event.recurring.type === 'none') {
    const start = parseDate(event.date);
    const end   = event.endDate ? parseDate(event.endDate) : start;
    if (start > rangeEnd || end < rangeStart) return [];

    if (!event.endDate || event.endDate === event.date) {
      return (start >= rangeStart && start <= rangeEnd) ? [{ ...event }] : [];
    }
    // Multi-day: one all-day instance per day — include original start/end for spanning (Pt 12)
    const instances = [];
    let cur = new Date(Math.max(start.getTime(), rangeStart.getTime()));
    const endMs = Math.min(end.getTime(), rangeEnd.getTime());
    while (cur.getTime() <= endMs) {
      instances.push({
        ...event,
        date: fmt(cur),
        startTime: null,
        endTime: null,
        _multiDay: true,
        _multiDayStart: event.date,
        _multiDayEnd: event.endDate,
      });
      cur = addDays(cur, 1);
    }
    return instances;
  }
  const { type, interval = 1, endDate, count } = event.recurring;
  const exceptions = new Set(event.recurring.exceptions || []);
  const instances = [];
  const startDate = parseDate(event.date);
  // #4: Serienende auch respektieren, wenn der User das obere "Enddatum"-Feld
  // (event.endDate) statt "Wiederholen → Endet → Bis Datum" (recurring.endDate)
  // benutzt hat. Bei Serien gibt es keinen legitimen Mehrtages-Span, daher ist
  // event.endDate hier eindeutig als Serienende zu werten.
  const seriesEnd = endDate || event.endDate || null;
  const endLimit  = seriesEnd ? parseDate(seriesEnd) : null;

  // Bug 3: wöchentliche Wiederholung mit daysOfWeek (z.B. Di+Do+Sa).
  // daysOfWeek nutzt JS getDay()-Konventionen (0=So..6=Sa, siehe wday-btn).
  // Wir iterieren in Wochenblöcken (interval Wochen) und rendern in jedem Block
  // alle ausgewählten Wochentage, deren Datum >= event.date liegt.
  if (type === 'weekly' && Array.isArray(event.recurring.daysOfWeek) && event.recurring.daysOfWeek.length) {
    const daysSet = new Set(event.recurring.daysOfWeek);
    let weekStart = startOfWeek(startDate);
    let n = 0;
    while (true) {
      if (weekStart > rangeEnd) break;
      if (endLimit && weekStart > endLimit) break;
      let stop = false;
      for (let i = 0; i < 7; i++) {
        const d = addDays(weekStart, i);
        if (d < startDate) continue;
        if (!daysSet.has(d.getDay())) continue;
        if (endLimit && d > endLimit) { stop = true; break; }
        if (count != null && n >= count) { stop = true; break; }
        if (d > rangeEnd) { stop = true; break; }
        const ds = fmt(d);
        if (d >= rangeStart && !exceptions.has(ds)) {
          instances.push({ ...event, date: ds, _recurringInstance: true });
        }
        n++;
      }
      if (stop) break;
      weekStart = addDays(weekStart, 7 * interval);
    }
    return instances;
  }

  let cur = new Date(startDate);
  let n = 0;

  while (true) {
    if (endLimit && cur > endLimit) break;
    if (count != null && n >= count) break;
    if (cur > rangeEnd) break;

    const ds = fmt(cur);
    if (cur >= rangeStart && !exceptions.has(ds)) {
      instances.push({ ...event, date: ds, _recurringInstance: true });
    }
    n++;

    const nxt = new Date(cur);
    switch (type) {
      case 'daily':   nxt.setDate(nxt.getDate() + interval); break;
      case 'weekly':  nxt.setDate(nxt.getDate() + 7 * interval); break;
      case 'monthly': nxt.setMonth(nxt.getMonth() + interval); break;
      case 'yearly':  nxt.setFullYear(nxt.getFullYear() + interval); break;
      default: return instances;
    }
    if (nxt <= cur) break;
    cur = nxt;
  }
  return instances;
}

// Idee 3: nächstes Datum einer Recurring-Kette nach event.date — null wenn Kette zu Ende.
// Nutzt expandEvent als Single Source of Truth für daysOfWeek/endDate/count/exceptions.
function nextRecurringDate(ev) {
  if (!ev.recurring || ev.recurring.type === 'none') return null;
  const startDate = parseDate(ev.date);
  const rangeStart = addDays(startDate, 1);
  const rangeEnd = new Date(startDate.getFullYear() + 10, 11, 31);
  const instances = expandEvent(ev, rangeStart, rangeEnd);
  return instances.length > 0 ? instances[0].date : null;
}

function getEventsForRange(startDate, endDate) {
  const result = [];
  for (const ev of state.events) {
    if (ev.type === 'geburtstag') {
      for (let y = startDate.getFullYear() - 1; y <= endDate.getFullYear() + 1; y++) {
        const base = parseDate(ev.date);
        const d = new Date(y, base.getMonth(), base.getDate());
        if (d >= startDate && d <= endDate) {
          result.push({ ...ev, date: fmt(d), _birthdayYear: y, _originalDate: ev.date });
        }
      }
    } else {
      result.push(...expandEvent(ev, startDate, endDate));
    }
  }
  return result;
}

function getEventsForDay(dateStr) {
  const d = parseDate(dateStr);
  return getEventsForRange(d, d).sort(sortEvents);
}

function sortEvents(a, b) {
  if (!a.startTime && !b.startTime) return 0;
  if (!a.startTime) return 1;
  if (!b.startTime) return -1;
  return (a.startTime||'').localeCompare(b.startTime||'');
}

// ════════════════════════════════════════════════════════════════
//  FIREBASE DATA OPERATIONS
// ════════════════════════════════════════════════════════════════

function subscribeFamily(familyId) {
  if (state.unsubFamily) state.unsubFamily();
  state.unsubFamily = db.collection('families').doc(familyId)
    .onSnapshot(doc => {
      if (doc.exists) {
        state.family = { id: doc.id, ...doc.data() };
        upsertFamilyInList(doc.id, state.family.name);   // v44 Multikalender
        ensurePushSubscriptionForFamily();               // v44: Push auch in diesem Kalender
        if (!state.personFilterTouched && state.family.uidToMember && state.uid) {
          const myId = state.family.uidToMember[state.uid];
          if (myId) state.personFilter = myId;
        }
        renderAll();
        const land = state.family.bundesland;
        if (land) {
          const yr = new Date().getFullYear();
          fetchHolidays(yr);
          fetchHolidays(yr + 1);
        }
        // Idee 1: UID-Person-Onboarding triggern, falls noch nicht zugeordnet
        maybeShowWhoAmI();
      } else {
        leaveCurrentFamilyAndReload();   // v44: zum nächsten bekannten Kalender statt Setup
      }
    }, err => {
      // Phase 2: Wenn die UID aus allowedUids entfernt wurde, kommt hier ein
      // permission-denied. Dann zurück auf Pairing-Pending — kein Auto-Lockout-Loop.
      if (err && err.code === 'permission-denied') {
        showPairingPending(familyId);
      } else {
        console.error('Family listen error', err);
      }
    });
}

function subscribeEvents(familyId) {
  if (state.unsubEvents) state.unsubEvents();
  state.unsubEvents = db.collection('families').doc(familyId)
    .collection('events').onSnapshot(snap => {
      state.events = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderCalendar();
      renderTodos();
      renderBirthdays();
      // Idee 2: pending Notification-Click öffnen, sobald Event geladen ist
      if (state.pendingOpenEvent) {
        const { eventId, date } = state.pendingOpenEvent;
        if (state.events.some(e => e.id === eventId)) {
          state.pendingOpenEvent = null;
          openEventFromUrl(eventId, date);
        }
      }
    }, err => console.error('Events listen error', err));
}

async function dbCreateFamily(name, firstMemberName, pinHash = null) {
  const code = genCode();
  const member = { id: genId(), name: firstMemberName, color: MEMBER_COLORS[0] };
  const data = {
    name,
    members: [member],
    allowedUids: state.uid ? [state.uid] : [],
    // Idee 1: erstes Gerät wird direkt seinem ersten Member zugeordnet,
    // damit der Onboarding-Modal beim Familien-Ersteller nicht erscheint.
    uidToMember: state.uid ? { [state.uid]: member.id } : {},
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
  };
  if (pinHash) data.pinHash = pinHash;
  await db.collection('families').doc(code).set(data);
  return code;
}

async function dbJoinFamily(code) {
  const upper = code.toUpperCase();
  const ref = db.collection('families').doc(upper);
  // Phase 2: kein automatisches arrayUnion mehr — der Caller muss permission-denied
  // abfangen und die Pairing-Pending-Logik anstoßen.
  const doc = await ref.get();
  if (!doc.exists) throw new Error('Familie nicht gefunden');
  return upper;
}

async function dbSaveEvent(data) {
  const col = db.collection('families').doc(state.familyId).collection('events');
  // hasReminders-Flag: erlaubt dem Server-Reminder-Skript, nur relevante Events zu lesen
  // (statt der kompletten Collection) → spart Firestore-Lesekontingent.
  const hasReminders = Array.isArray(data.reminders) && data.reminders.length > 0;
  if (data.id) {
    const { id, ...rest } = data;
    // Das volle .set() ersetzt das Dokument — Felder, die das Formular nicht kennt
    // (Erstell-Vermerk, ausstehende Zuweisungs-Push), aus dem Bestand übernehmen.
    const existing = state.events.find(e => e.id === id) || {};
    const keep = {};
    for (const k of PRESERVED_EVENT_FIELDS) {
      if (existing[k] != null && rest[k] === undefined) keep[k] = existing[k];
    }
    await col.doc(id).set({ ...keep, ...rest, hasReminders, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
  } else {
    // data darf createdAt/createdBy überschreiben (Serien-Split erbt den Vermerk des Originals).
    await col.add({
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      createdBy: { memberId: getCurrentMemberId(), uid: state.uid || null },
      ...data,
      hasReminders,
    });
  }
}

const PRESERVED_EVENT_FIELDS = ['createdAt', 'createdBy', 'assignNotifyPending', 'assignNotify'];

async function dbDeleteEvent(id) {
  await db.collection('families').doc(state.familyId).collection('events').doc(id).delete();
}

async function dbUpdateFamily(data) {
  await db.collection('families').doc(state.familyId).update(data);
}

async function dbAddException(eventId, dateStr) {
  await db.collection('families').doc(state.familyId).collection('events').doc(eventId)
    .update({ 'recurring.exceptions': firebase.firestore.FieldValue.arrayUnion(dateStr) });
}

async function dbSavePushSubscription(uid, subJson) {
  await db.collection('families').doc(state.familyId).update({
    [`pushSubscriptions.${uid}`]: { ...subJson, createdAt: firebase.firestore.FieldValue.serverTimestamp() }
  });
}

async function dbRemovePushSubscription(uid) {
  await db.collection('families').doc(state.familyId).update({
    [`pushSubscriptions.${uid}`]: firebase.firestore.FieldValue.delete()
  });
}

// Letzter-Login pro Gerät. Throttle via localStorage, damit nicht jeder schnelle
// App-Reopen einen Firestore-Write auslöst.
async function recordLastSeen() {
  if (!state.uid || !state.familyId) return;
  const last = parseInt(localStorage.getItem('lastSeenWrittenAt_' + state.familyId) || '0', 10);
  if (Date.now() - last < 5 * 60 * 1000) return;
  try {
    await commitWrite(dbUpdateFamily({
      [`lastSeen.${state.uid}`]: firebase.firestore.FieldValue.serverTimestamp()
    }));
    localStorage.setItem('lastSeenWrittenAt_' + state.familyId, String(Date.now()));
  } catch (e) {
    console.warn('lastSeen write failed', e);
  }
}

function formatLastSeen(ts) {
  if (!ts) return '—';
  const d = (typeof ts.toDate === 'function') ? ts.toDate() : new Date(ts);
  if (isNaN(d.getTime())) return '—';
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'gerade eben';
  if (diffMin < 60) return `vor ${diffMin} Min.`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `vor ${diffH} Std.`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const todayMid = new Date(); todayMid.setHours(0, 0, 0, 0);
  const dMid = new Date(d); dMid.setHours(0, 0, 0, 0);
  const dayDiff = Math.round((todayMid - dMid) / 86400000);
  if (dayDiff === 1) return `gestern ${hh}:${mm}`;
  if (dayDiff < 7) return `vor ${dayDiff} Tagen`;
  const day = String(d.getDate()).padStart(2, '0');
  const mon = String(d.getMonth() + 1).padStart(2, '0');
  return `${day}.${mon}.${d.getFullYear()} ${hh}:${mm}`;
}

// Bug 1+1b: Firestore-Schreibvorgänge resolven offline NICHT — die Daten landen
// zwar lokal im IndexedDB-Cache (und der lokale Listener feuert sofort), aber das
// Promise wartet bis zur Server-Bestätigung. Beim Speichern eines Termins offline
// blieb das UI deshalb mit „Speichert…" hängen. Fix: Online → await wie bisher;
// Offline → fire-and-forget, das UI darf direkt zurückkehren.
function commitWrite(promise) {
  if (navigator.onLine) return promise;
  Promise.resolve(promise).catch(err => console.warn('Offline-Sync später:', err));
  return Promise.resolve();
}

// ════════════════════════════════════════════════════════════════
//  HELPERS
// ════════════════════════════════════════════════════════════════

function genId() {
  return Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
}

// Pt 17: 12-char code
function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 12 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

// Pt 17: display format XXXX-XXXX-XXXX
function formatCode(code) {
  if (!code) return '';
  if (code.length === 12) return `${code.substr(0,4)}-${code.substr(4,4)}-${code.substr(8,4)}`;
  return code;
}

function getMember(id) {
  if (!state.family) return null;
  return state.family.members.find(m => m.id === id) || null;
}

// Pt 10.1: birthday color; Pt 4: multi-color gradient
function getEventColor(event) {
  if (event.type === 'geburtstag') return BIRTHDAY_COLOR;
  if (event.memberIds && event.memberIds.length > 0 && event.memberIds[0] !== 'all') {
    const m = getMember(event.memberIds[0]);
    if (m) return m.color;
  }
  return '#4361ee';
}

// Pt 4: returns CSS background string (gradient for 2+ members)
function getEventBg(event) {
  if (event.type === 'geburtstag') return BIRTHDAY_COLOR;
  const ids = (event.memberIds || []).filter(id => id !== 'all');
  if (ids.length === 0) return '#1a1a2e';
  const colors = ids.map(id => { const m = getMember(id); return m ? m.color : '#4361ee'; });
  if (colors.length === 1) return colors[0];
  if (colors.length === 2) return `linear-gradient(135deg, ${colors[0]} 50%, ${colors[1]} 50%)`;
  const stop = 100 / colors.length;
  const stops = colors.map((c, i) => `${c} ${(i*stop).toFixed(0)}% ${((i+1)*stop).toFixed(0)}%`);
  return `linear-gradient(135deg, ${stops.join(', ')})`;
}

function initials(name) {
  return name.split(' ').map(w => w[0]).join('').toUpperCase().substr(0,2);
}

// Pt 19: member avatar (photo or colored badge)
function getMemberAvatar(member, size = 'sm') {
  if (!member) return '';
  const sz = size === 'lg' ? '40px' : size === 'md' ? '32px' : '24px';
  const fs = size === 'lg' ? '1.1rem' : size === 'md' ? '.8rem' : '.65rem';
  if (member.photo) {
    return `<img src="${member.photo}" style="width:${sz};height:${sz};border-radius:50%;object-fit:cover;flex-shrink:0;vertical-align:middle" alt="">`;
  }
  return `<div class="member-dot" style="background:${member.color};width:${sz};height:${sz};font-size:${fs};flex-shrink:0">${initials(member.name)}</div>`;
}

function showEl(id)  { const e = document.getElementById(id); if (e) e.classList.remove('hidden'); }
function hideEl(id)  { const e = document.getElementById(id); if (e) e.classList.add('hidden'); }
function setHTML(id, html) { const e = document.getElementById(id); if (e) e.innerHTML = html; }

function showError(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
}
function hideError(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
}

function formatRecurringLabel(recurring) {
  if (!recurring || recurring.type === 'none') return '';
  const intv = recurring.interval || 1;
  const labels = { daily:'täglich', weekly:'wöchentlich', monthly:'monatlich', yearly:'jährlich' };
  const units  = { daily:['Tag','Tage'], weekly:['Woche','Wochen'], monthly:['Monat','Monate'], yearly:['Jahr','Jahre'] };
  if (intv === 1) return `Wiederholt sich ${labels[recurring.type] || recurring.type}`;
  const u = units[recurring.type] || ['',''];
  return `Alle ${intv} ${intv === 1 ? u[0] : u[1]}`;
}

function calcAge(birthdayDateStr, displayYear) {
  const base = parseDate(birthdayDateStr);
  if (!base || base.getFullYear() <= 1900) return null;
  return displayYear - base.getFullYear();
}

function daysUntil(dateStr) {
  const todayD = parseDate(today());
  const d = parseDate(dateStr);
  return Math.round((d - todayD) / 86400000);
}

// Pt 16: person filter check
function matchesPersonFilter(ev) {
  if (!state.personFilter) return true;
  const ids = ev.memberIds || [];
  return ids[0] === 'all' || ids.includes(state.personFilter);
}

// ── Idee 1: Private Termine/Todos ────────────────────────
// UID→Person-Mapping (state.family.uidToMember) ist Single Source of Truth.
// Privat-Anzeige ist UI-only (Variante A) — Daten in Firestore bleiben Klartext.

function getCurrentMemberId() {
  if (!state.uid || !state.family) return null;
  const map = state.family.uidToMember || {};
  return map[state.uid] || null;
}

function getMemberIdForUid(uid) {
  if (!uid || !state.family) return null;
  return (state.family.uidToMember || {})[uid] || null;
}

// Ein Event ist „für mich versteckt" wenn es einen privateMemberId hat,
// der nicht meiner currentMemberId entspricht. Geräte ohne Mapping bekommen
// nur Placeholder zu sehen (gleich wie Nicht-Eigentümer).
function isPrivateForOthers(ev) {
  if (!ev || !ev.privateMemberId) return false;
  const mine = getCurrentMemberId();
  return ev.privateMemberId !== mine;
}

function displayTitle(ev)       { return isPrivateForOthers(ev) ? '🔒 Privat'  : (ev.title || ''); }
function displayLocation(ev)    { return isPrivateForOthers(ev) ? ''          : (ev.location || ''); }
function displayDescription(ev) { return isPrivateForOthers(ev) ? ''          : (ev.description || ''); }

// Edit-/Delete-Schutz: nur Ersteller (privateMemberId-Owner) darf private Events ändern.
function canEditEvent(ev) {
  if (!ev || !ev.privateMemberId) return true;
  return ev.privateMemberId === getCurrentMemberId();
}

// Termine (nicht Todos/Geburtstage) darf nur ändern/löschen, wer zugeordnet ist
// („Alle" zählt für jeden) oder den Termin erstellt hat. Weil Nicht-Zugeordnete auch
// nicht bearbeiten dürfen, kann sich niemand nachträglich selbst eintragen.
// Sonderregel pro Kalender (Familiencode): Termine darf NUR der Ersteller ändern/löschen.
// Termine ohne gespeicherten Ersteller (Altbestand vor v41) fallen auf die normale Regel zurück.
const CREATOR_ONLY_FAMILIES = ['ZGQMHV'];
function isCreatorOnlyFamily() {
  return CREATOR_ONLY_FAMILIES.includes(String(state.familyId || '').toUpperCase());
}
function isCreatorOnlyEvent(ev) {
  return isCreatorOnlyFamily() && (ev.type || 'termin') === 'termin' && !!ev.createdBy?.memberId;
}

function canModifyEvent(ev) {
  if (!canEditEvent(ev)) return false;
  if ((ev.type || 'termin') !== 'termin') return true;
  if (isCreatorOnlyEvent(ev)) {
    const me = getCurrentMemberId();
    return !!me && ev.createdBy.memberId === me;
  }
  const ids = ev.memberIds || [];
  if (ids.length === 0 || ids.includes('all')) return true;
  // Kinder ohne eigenes Gerät: Termine mit mind. einem Kind darf jeder ändern/löschen.
  if (ids.some(id => getMember(id)?.isChild)) return true;
  const me = getCurrentMemberId();
  if (!me) return false;
  return ids.includes(me) || ev.createdBy?.memberId === me;
}

function modifyDeniedMessage(ev, verb) {
  if (canEditEvent(ev) && isCreatorOnlyEvent(ev)) {
    const name = getMember(ev.createdBy.memberId)?.name;
    return `Diesen Termin kann nur ${name ? name + ' (Ersteller)' : 'der Ersteller'} ${verb}.`;
  }
  return canEditEvent(ev)
    ? `Diesen Termin können nur zugeordnete Personen ${verb}.`
    : `Dieser Termin ist privat — nur der Ersteller kann ihn ${verb}.`;
}

// ════════════════════════════════════════════════════════════════
//  Pt 7: FEIERTAGE
// ════════════════════════════════════════════════════════════════

async function fetchHolidays(year) {
  const land = state.family?.bundesland;
  if (!land) return;
  const key = `feiertage_${year}_${land}`;
  const cached = localStorage.getItem(key);
  if (cached) {
    try { state.holidays[year] = JSON.parse(cached); return; } catch {}
  }
  try {
    const res = await fetch(`https://feiertage-api.de/api/?jahr=${year}&nur_land=${land}`);
    const data = await res.json();
    state.holidays[year] = Object.entries(data).map(([name, val]) => ({ date: val.datum, name }));
    localStorage.setItem(key, JSON.stringify(state.holidays[year]));
    renderCalendar();
  } catch {}
}

function getHolidayName(dateStr) {
  const yr = parseInt(dateStr.substring(0, 4));
  const list = state.holidays[yr] || [];
  const h = list.find(h => h.date === dateStr);
  return h ? h.name : null;
}

// ════════════════════════════════════════════════════════════════
//  Pt 18: NIGHT MODE
// ════════════════════════════════════════════════════════════════

function applyTheme() {
  const mode = localStorage.getItem('theme_mode') || 'light';
  if (mode === 'auto') {
    checkAutoTheme();
  } else {
    setThemeAttr(mode);
  }
}

function setThemeAttr(theme) {
  document.documentElement.dataset.theme = theme;
  const tc = document.querySelector('meta[name=theme-color]');
  if (tc) tc.content = theme === 'dark' ? '#1a1a2e' : '#4361ee';
}

function checkAutoTheme() {
  const from = localStorage.getItem('theme_from') || '20:00';
  const to   = localStorage.getItem('theme_to')   || '07:00';
  const now  = new Date();
  const t    = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
  const isDark = from > to ? (t >= from || t < to) : (t >= from && t < to);
  setThemeAttr(isDark ? 'dark' : 'light');
}

function toggleNightMode() {
  const chk = document.getElementById('night-mode-toggle');
  const autoWrap = document.getElementById('night-mode-auto-wrap');
  if (!chk) return;
  const currentMode = localStorage.getItem('theme_mode') || 'light';
  const isNowDark = chk.checked;
  if (!isNowDark) {
    localStorage.setItem('theme_mode', 'light');
    setThemeAttr('light');
    if (autoWrap) autoWrap.classList.add('hidden');
    const autoChk = document.getElementById('night-mode-auto');
    if (autoChk) autoChk.checked = false;
  } else {
    localStorage.setItem('theme_mode', 'dark');
    setThemeAttr('dark');
    if (autoWrap) autoWrap.classList.remove('hidden');
  }
}

function toggleAutoNightMode() {
  const autoChk = document.getElementById('night-mode-auto');
  const schedWrap = document.getElementById('night-mode-schedule');
  if (!autoChk) return;
  if (autoChk.checked) {
    localStorage.setItem('theme_mode', 'auto');
    if (schedWrap) schedWrap.classList.remove('hidden');
    checkAutoTheme();
  } else {
    localStorage.setItem('theme_mode', 'dark');
    if (schedWrap) schedWrap.classList.add('hidden');
    setThemeAttr('dark');
  }
}

function saveNightModeSchedule() {
  const from = document.getElementById('night-mode-from')?.value || '20:00';
  const to   = document.getElementById('night-mode-to')?.value   || '07:00';
  localStorage.setItem('theme_from', from);
  localStorage.setItem('theme_to',   to);
  checkAutoTheme();
}

function renderNightModeSettings() {
  const mode = localStorage.getItem('theme_mode') || 'light';
  const from = localStorage.getItem('theme_from') || '20:00';
  const to   = localStorage.getItem('theme_to')   || '07:00';

  const darkChk  = document.getElementById('night-mode-toggle');
  const autoChk  = document.getElementById('night-mode-auto');
  const autoWrap = document.getElementById('night-mode-auto-wrap');
  const schedWrap= document.getElementById('night-mode-schedule');
  const fromEl   = document.getElementById('night-mode-from');
  const toEl     = document.getElementById('night-mode-to');

  if (darkChk) darkChk.checked = (mode === 'dark' || mode === 'auto');
  if (autoWrap) autoWrap.classList.toggle('hidden', mode === 'light');
  if (autoChk) autoChk.checked = (mode === 'auto');
  if (schedWrap) schedWrap.classList.toggle('hidden', mode !== 'auto');
  if (fromEl) fromEl.value = from;
  if (toEl)   toEl.value   = to;
}

// ════════════════════════════════════════════════════════════════
//  Pt 26: PIN PROTECTION
// ════════════════════════════════════════════════════════════════

// saltB64 = null → neuen Salt generieren (beim Setzen); saltB64 = string → bestehenden Salt nutzen (beim Prüfen)
async function hashPin(pin, saltB64 = null) {
  const saltBytes = saltB64
    ? Uint8Array.from(atob(saltB64), c => c.charCodeAt(0))
    : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 200000, hash: 'SHA-256' }, key, 256
  );
  const hex  = Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2,'0')).join('');
  const salt = btoa(String.fromCharCode(...saltBytes));
  return `${salt}:${hex}`;
}

async function legacySha256Hex(pin) {
  const bits = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
  return Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2,'0')).join('');
}

function isLegacyPinHash(stored) {
  return typeof stored === 'string' && !stored.includes(':') && /^[0-9a-f]{64}$/i.test(stored);
}

function checkPinLockout() {
  const until = parseInt(localStorage.getItem('pin_locked_until') || '0');
  return Date.now() < until ? Math.ceil((until - Date.now()) / 1000) : 0;
}
function recordPinFailure() {
  const n = parseInt(localStorage.getItem('pin_attempts') || '0') + 1;
  localStorage.setItem('pin_attempts', String(n));
  if (n >= 5) {
    localStorage.setItem('pin_locked_until', String(Date.now() + 60000));
    localStorage.removeItem('pin_attempts');
    return true;
  }
  return false;
}
function clearPinLockout() {
  localStorage.removeItem('pin_attempts');
  localStorage.removeItem('pin_locked_until');
}

// v44 Multikalender: PIN-Freigabe gilt pro Kalender (Key mit familyId).
// Fallback auf den alten globalen Key, damit nach dem Update niemand sofort neu eingeben muss.
function pinKey(fid) {
  return 'pin_verified_at_' + (fid || state.family?.id || state.familyId || '');
}
function markPinVerified(fid) {
  localStorage.setItem(pinKey(fid), String(Date.now()));
}
function isPinExpired() {
  const ts = localStorage.getItem(pinKey()) || localStorage.getItem('pin_verified_at');
  return !ts || (Date.now() - parseInt(ts)) > 86400000;
}

let pinCallback = null;

function showPinPrompt(desc, callback) {
  pinCallback = callback;
  const descEl = document.getElementById('pin-desc');
  if (descEl) descEl.textContent = desc || 'Bitte PIN eingeben';
  const inp = document.getElementById('pin-input');
  if (inp) inp.value = '';
  hideError('pin-error');
  hideEl('screen-loading');
  hideEl('screen-setup');
  hideEl('screen-app');
  showEl('screen-pin');
  setTimeout(() => inp?.focus(), 150);
}

async function confirmPin() {
  const secs = checkPinLockout();
  if (secs > 0) { showError('pin-error', `Zu viele Fehlversuche. Bitte noch ${secs}s warten.`); return; }

  const inp = document.getElementById('pin-input');
  const pin = inp?.value.trim();
  if (!pin || pin.length < 4) { showError('pin-error', 'Bitte mindestens 4 Ziffern eingeben'); return; }
  if (!/^\d+$/.test(pin))     { showError('pin-error', 'Nur Ziffern erlaubt'); return; }

  const stored = state.family?.pinHash || '';
  let ok = false;
  let needsMigration = false;

  if (isLegacyPinHash(stored)) {
    const legacyComputed = await legacySha256Hex(pin);
    ok = (legacyComputed === stored);
    needsMigration = ok;
  } else {
    const [saltB64] = stored.split(':');
    const computed  = await hashPin(pin, saltB64);
    ok = (computed === stored);
  }

  if (!ok) {
    const locked = recordPinFailure();
    const remaining = 5 - parseInt(localStorage.getItem('pin_attempts') || '0');
    showError('pin-error', locked
      ? 'Zu viele Fehlversuche. Bitte 60s warten.'
      : `Falscher PIN. Noch ${remaining} Versuch${remaining === 1 ? '' : 'e'}.`);
    if (inp) inp.value = '';
    return;
  }

  if (needsMigration) {
    try {
      const newHash = await hashPin(pin);
      await dbUpdateFamily({ pinHash: newHash });
    } catch (e) {
      console.warn('[PIN] Migration auf neues Format fehlgeschlagen:', e.message);
    }
  }
  clearPinLockout();
  markPinVerified();
  hideEl('screen-pin');
  const cb = pinCallback; pinCallback = null;
  if (cb) cb();
}

function renderPinSettings() {
  const hasPIN    = !!state.family?.pinHash;
  const statusEl  = document.getElementById('pin-settings-status');
  const actionsEl = document.getElementById('pin-settings-actions');
  if (statusEl) statusEl.textContent = hasPIN
    ? 'PIN-Schutz ist aktiv. Wird 1× täglich abgefragt.'
    : 'Kein PIN-Schutz. Kalender ist ohne Abfrage zugänglich.';
  if (!actionsEl) return;
  if (hasPIN) {
    actionsEl.innerHTML =
      `<button class="btn-secondary btn-full" onclick="App.openChangePIN()">PIN ändern</button>
       <button class="btn-danger-outline" onclick="App.openRemovePIN()">PIN entfernen</button>`;
  } else {
    actionsEl.innerHTML =
      `<button class="btn-secondary btn-full" onclick="App.openSetPIN()">PIN einrichten</button>`;
  }
}

let pinManageMode = null;

function openSetPIN() {
  pinManageMode = 'set';
  document.getElementById('pin-manage-title').textContent = 'PIN einrichten';
  document.getElementById('pin-manage-current-group').classList.add('hidden');
  document.getElementById('pin-manage-new-group').classList.remove('hidden');
  document.getElementById('pin-manage-current').value = '';
  document.getElementById('pin-manage-new').value = '';
  hideError('pin-manage-error');
  openSheet('sheet-pin-manage');
}

function openChangePIN() {
  pinManageMode = 'change';
  document.getElementById('pin-manage-title').textContent = 'PIN ändern';
  document.getElementById('pin-manage-current-group').classList.remove('hidden');
  document.getElementById('pin-manage-new-group').classList.remove('hidden');
  document.getElementById('pin-manage-current').value = '';
  document.getElementById('pin-manage-new').value = '';
  hideError('pin-manage-error');
  openSheet('sheet-pin-manage');
}

function openRemovePIN() {
  pinManageMode = 'remove';
  document.getElementById('pin-manage-title').textContent = 'PIN entfernen';
  document.getElementById('pin-manage-current-group').classList.remove('hidden');
  document.getElementById('pin-manage-new-group').classList.add('hidden');
  document.getElementById('pin-manage-current').value = '';
  hideError('pin-manage-error');
  openSheet('sheet-pin-manage');
}

async function savePinManage() {
  const currentVal = document.getElementById('pin-manage-current')?.value.trim();
  const newVal     = document.getElementById('pin-manage-new')?.value.trim();

  if (pinManageMode === 'change' || pinManageMode === 'remove') {
    const secs = checkPinLockout();
    if (secs > 0) { showError('pin-manage-error', `Gesperrt. Bitte noch ${secs}s warten.`); return; }
    if (!currentVal || currentVal.length < 4) {
      showError('pin-manage-error', 'Bitte aktuellen PIN eingeben (mind. 4 Ziffern)'); return;
    }
    const storedCur = state.family.pinHash || '';
    let curOk = false;
    if (isLegacyPinHash(storedCur)) {
      curOk = (await legacySha256Hex(currentVal)) === storedCur;
    } else {
      const [saltB64cur] = storedCur.split(':');
      curOk = (await hashPin(currentVal, saltB64cur)) === storedCur;
    }
    if (!curOk) {
      const locked = recordPinFailure();
      const remaining = 5 - parseInt(localStorage.getItem('pin_attempts') || '0');
      showError('pin-manage-error', locked
        ? 'Zu viele Fehlversuche. Bitte 60s warten.'
        : `Falscher PIN. Noch ${remaining} Versuch${remaining === 1 ? '' : 'e'}.`);
      return;
    }
    clearPinLockout();
  }

  if (pinManageMode === 'remove') {
    try {
      await dbUpdateFamily({ pinHash: null });
      localStorage.removeItem(pinKey());
      localStorage.removeItem('pin_verified_at');
      closeSheet('sheet-pin-manage');
      renderPinSettings();
    } catch(e) { showError('pin-manage-error', 'Fehler: ' + e.message); }
    return;
  }

  if (!newVal || newVal.length < 4) { showError('pin-manage-error', 'Neuer PIN: mind. 4 Ziffern'); return; }
  if (!/^\d+$/.test(newVal))        { showError('pin-manage-error', 'Nur Ziffern erlaubt'); return; }

  try {
    const newHash = await hashPin(newVal);
    await dbUpdateFamily({ pinHash: newHash });
    markPinVerified();
    closeSheet('sheet-pin-manage');
    renderPinSettings();
  } catch(e) { showError('pin-manage-error', 'Fehler: ' + e.message); }
}

// ════════════════════════════════════════════════════════════════
//  RENDER: CALENDAR HEADER TITLE
// ════════════════════════════════════════════════════════════════

function renderHeaderTitle() {
  const d = state.currentDate;
  let title = '';
  let badge = '';
  if (state.currentView === 'monat') {
    title = `${DE_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  } else if (state.currentView === 'woche') {
    const mon = startOfWeek(d);
    const sun = addDays(mon, 6);
    if (mon.getMonth() === sun.getMonth()) {
      title = `${mon.getDate()}. – ${sun.getDate()}. ${DE_MONTHS_SHORT[mon.getMonth()]} ${mon.getFullYear()}`;
    } else {
      title = `${mon.getDate()}. ${DE_MONTHS_SHORT[mon.getMonth()]} – ${sun.getDate()}. ${DE_MONTHS_SHORT[sun.getMonth()]}`;
    }
  } else {
    title = `${d.getDate()}. ${DE_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    const rel = relativeDayLabel(d);
    if (rel) badge = ` <span class="header-today-badge">${rel}</span>`;
  }
  const el = document.getElementById('header-title');
  if (el) el.innerHTML = title + badge;
}

// ════════════════════════════════════════════════════════════════
//  RENDER: PERSON FILTER BAR (Pt 16)
// ════════════════════════════════════════════════════════════════

function renderPersonFilter() {
  const members = state.family?.members || [];
  if (members.length === 0) {
    ['person-filter-bar','person-filter-bar-todos'].forEach(id => hideEl(id));
    return;
  }

  const chips = members.map(m => {
    const active = state.personFilter === m.id;
    return `<button class="person-filter-chip${active?' active':''}" onclick="App.setPersonFilter('${m.id}')" style="${active?`--chip-color:${m.color}`:''}">
      ${getMemberAvatar(m,'sm')}
      <span>${m.name}</span>
    </button>`;
  }).join('');

  const allActive = !state.personFilter;
  const html = `<button class="person-filter-chip${allActive?' active':''}${allActive?' all':''}" onclick="App.setPersonFilter(null)">Alle</button>${chips}`;

  ['person-filter-bar','person-filter-bar-todos'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = html;
    el.classList.remove('hidden');
    // #8: Scroll-Position merken (Listener nur einmal) + nach Re-Render wiederherstellen
    if (!el.dataset.scrollTracked) {
      el.dataset.scrollTracked = '1';
      el.addEventListener('scroll', () => {
        if (el.offsetParent !== null) personFilterScroll[id] = el.scrollLeft;
      }, { passive: true });
    }
  });
  restorePersonFilterScroll();
}

// #8: Scroll-Position der Personenfilter-Leisten (pro Leiste). Bei display:none
// (anderer Tab / Landscape eingeklappt) geht sie im Browser verloren → beim
// Wieder-Einblenden aus diesem Speicher zurückschreiben.
const personFilterScroll = {};
function restorePersonFilterScroll() {
  ['person-filter-bar','person-filter-bar-todos'].forEach(id => {
    const el = document.getElementById(id);
    const x = personFilterScroll[id];
    if (!el || !x || el.offsetParent === null) return;
    el.scrollLeft = x;
  });
}

function setPersonFilter(id) {
  state.personFilter = id || null;
  state.personFilterTouched = true;
  renderPersonFilter();
  renderCalendar();
  renderTodos();
}

// ════════════════════════════════════════════════════════════════
//  RENDER: MONTH VIEW
// ════════════════════════════════════════════════════════════════

function renderMonthView() {
  const d = state.currentDate;
  const year = d.getFullYear();
  const month = d.getMonth();
  const todayStr = today();

  const firstDay = new Date(year, month, 1);
  const lastDay  = new Date(year, month+1, 0);
  const startDow = (firstDay.getDay() + 6) % 7;

  const rangeStart = addDays(firstDay, -startDow);
  const rangeEnd   = addDays(lastDay, 42 - lastDay.getDate() - startDow);

  // Pt 13: exclude todos from calendar
  const eventsInRange = getEventsForRange(rangeStart, rangeEnd).filter(e => e.type !== 'todo');

  const byDate = {};
  for (const ev of eventsInRange) {
    if (!matchesPersonFilter(ev)) continue;
    if (!byDate[ev.date]) byDate[ev.date] = [];
    byDate[ev.date].push(ev);
  }

  let html = '';
  for (let i = 0; i < startDow; i++) {
    const pd = addDays(firstDay, -(startDow - i));
    const ds = fmt(pd);
    html += renderMonthCell(ds, pd.getDate(), true, byDate[ds] || [], todayStr);
  }
  for (let day = 1; day <= lastDay.getDate(); day++) {
    const pd = new Date(year, month, day);
    const ds = fmt(pd);
    html += renderMonthCell(ds, day, false, byDate[ds] || [], todayStr);
  }
  const cellsUsed = startDow + lastDay.getDate();
  const pad = (7 - (cellsUsed % 7)) % 7;
  for (let i = 1; i <= pad; i++) {
    const pd = new Date(year, month+1, i);
    const ds = fmt(pd);
    html += renderMonthCell(ds, pd.getDate(), true, byDate[ds] || [], todayStr);
  }

  setHTML('month-grid', html);
}

// Kappt zu lange Titel in der Monatsansicht (ergänzt das CSS-Ellipsis, das nur breitenabhängig schneidet)
function truncate(str, max) {
  const s = str || '';
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

// Mobile Endgeräte (Touch) → kürzere Monats-Chips. Bleibt pro Gerät stabil
// (Phone = coarse, Desktop = fine), daher kein Re-Render bei Rotation nötig.
function isMobileDevice() {
  return window.matchMedia('(pointer: coarse)').matches;
}

function renderMonthCell(ds, dayNum, otherMonth, events, todayStr) {
  const d = parseDate(ds);
  const dow = d.getDay();
  const isWeekend = dow === 0 || dow === 6;
  const isToday = ds === todayStr;
  const isSelected = ds === state.selectedDay;
  const holiday = getHolidayName(ds); // Pt 7

  let cls = 'month-cell';
  if (otherMonth) cls += ' other-month';
  if (isToday) cls += ' today';
  if (isSelected) cls += ' selected';
  if ((isWeekend || holiday) && !otherMonth) cls += ' weekend';

  // Sort: regular events first, birthdays last
  const sorted = [...events].sort((a,b) => {
    if (a.type === 'geburtstag' && b.type !== 'geburtstag') return 1;
    if (b.type === 'geburtstag' && a.type !== 'geburtstag') return -1;
    return (a.startTime||'').localeCompare(b.startTime||'');
  });

  let chipsHtml = '';
  const MAX = 3;
  for (let i = 0; i < Math.min(sorted.length, MAX); i++) {
    const ev = sorted[i];
    const bg = getEventBg(ev); // Pt 4: multi-color gradient
    const icon = ev.type === 'geburtstag' ? '🎁 ' : '';
    // Idee 1: Privat-Anzeige
    const hidden = isPrivateForOthers(ev);
    const ownPriv = (ev.privateMemberId && !hidden) ? '🔒 ' : '';
    const titleDisp = hidden ? '🔒 Privat' : truncate(ev.title, isMobileDevice() ? 27 : 42);
    const label = hidden ? '🔒 Privat' : `${icon}${ownPriv}${titleDisp}`;

    // Pt 12: multi-day spanning indicator
    let spanCls = '';
    if (ev._multiDay) {
      if (ev._multiDayStart === ds) spanCls = ' span-start';
      else if (ev._multiDayEnd === ds) spanCls = ' span-end';
      else spanCls = ' span-mid';
    }

    chipsHtml += `<div class="cell-event-chip${spanCls}" style="background:${bg}" title="${titleDisp}" onclick="event.stopPropagation();App.openEventDetail('${ev.id}','${ev.date}')">${label}</div>`;
  }
  if (sorted.length > MAX) {
    chipsHtml += `<div class="cell-more">+${sorted.length - MAX}</div>`;
  }

  // Pt 7: Feiertag badge
  const holidayHtml = holiday ? `<div class="cell-holiday" title="${holiday}">${holiday}</div>` : '';

  const weekdayShort = DE_WEEKDAYS_SHORT[dow];
  return `<div class="${cls}" onclick="App.selectDay('${ds}')">
    <div class="cell-day-row">
      <span class="cell-weekday">${weekdayShort}</span>
      <div class="cell-day">${dayNum}</div>
    </div>
    <div class="cell-events">${chipsHtml}</div>
    ${holidayHtml}
  </div>`;
}

function renderDayPanel(dateStr) {
  const d = parseDate(dateStr);
  const label = `${DE_WEEKDAYS[d.getDay()]}, ${d.getDate()}. ${DE_MONTHS[d.getMonth()]}`;
  setHTML('day-detail-label', label);

  // Pt 8: wire up add button with prefilled date
  const addBtn = document.getElementById('day-detail-add-btn');
  if (addBtn) addBtn.onclick = () => openAddEvent('termin', dateStr);

  // Pt 13: exclude todos from day panel
  const events = getEventsForDay(dateStr).filter(e => e.type !== 'todo');
  const filtered = events.filter(matchesPersonFilter);

  if (filtered.length === 0) {
    setHTML('day-detail-events', '<p style="color:var(--text-2);font-size:.9rem;padding:8px 4px">Keine Termine</p>');
  } else {
    setHTML('day-detail-events', filtered.map(ev => renderEventCard(ev)).join(''));
  }
  showEl('day-detail-panel');
}

// ════════════════════════════════════════════════════════════════
//  RENDER: WEEK VIEW
// ════════════════════════════════════════════════════════════════

// Überlappungs-Layout für die Wochenansicht: weist jedem timed-Event eines Tages
// eine Lane (_lane) und die Lane-Anzahl seines Überlappungs-Clusters (_laneCount) zu.
// Gleichmäßige Aufteilung: bei N gleichzeitigen Terminen je 1/N Breite, nebeneinander.
function layoutWeekDayEvents(dayEvents) {
  const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  // Start-/Endminuten (Default-Dauer 60 Min, mind. 15 Min für Überlappungs-Erkennung)
  const items = dayEvents.map(ev => {
    const start = toMin(ev.startTime);
    const end   = ev.endTime ? Math.max(toMin(ev.endTime), start + 15) : start + 60;
    return { ev, start, end };
  }).sort((a, b) => a.start - b.start || a.end - b.end);

  // In Cluster zusammenhängend überlappender Termine gruppieren
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    // Greedy-Coloring: erste Lane, deren letzter Termin schon beendet ist
    const laneEnds = [];
    for (const it of cluster) {
      let lane = laneEnds.findIndex(end => it.start >= end);
      if (lane === -1) { lane = laneEnds.length; laneEnds.push(it.end); }
      else laneEnds[lane] = it.end;
      it.ev._lane = lane;
    }
    for (const it of cluster) it.ev._laneCount = laneEnds.length;
    cluster = [];
    clusterEnd = -1;
  };
  for (const it of items) {
    if (cluster.length && it.start >= clusterEnd) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  if (cluster.length) flush();
}

function renderWeekView() {
  const mon = startOfWeek(state.currentDate);
  const todayStr = today();
  const H = 48;

  let hdrDays = '';
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    const ds = fmt(d);
    const isToday = ds === todayStr;
    hdrDays += `<div class="wg-day wh-cell${isToday?' today':''}">
      <div class="wh-weekday">${DE_WEEKDAYS_SHORT[d.getDay()]}</div>
      <div class="wh-day" onclick="App.goToDay('${ds}')">${d.getDate()}</div>
    </div>`;
  }
  setHTML('week-header',
    `<div class="wg-wrap"><div class="wg-times"></div><div class="wg-days">${hdrDays}</div></div>`);

  const rangeStart = mon;
  const rangeEnd   = addDays(mon, 6);
  // Pt 13: exclude todos
  const allEvents  = getEventsForRange(rangeStart, rangeEnd)
    .filter(e => e.type !== 'todo')
    .filter(matchesPersonFilter);

  const allDay = allEvents.filter(e => !e.startTime);
  // Pt 2.2 Bug fix: only events with valid HH:MM startTime
  const timed  = allEvents.filter(e => e.startTime && e.startTime.length === 5);

  // Dynamischer Zeitbereich: 1 Std. Puffer ober-/unterhalb des frühesten Starts bzw.
  // spätesten Block-Endes (Endzeit oder Start+60 Min). Leere Woche → Fallback 8–20 Uhr.
  let startHour = 8, endHour = 20;
  if (timed.length) {
    const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    let minStart = Infinity, maxEnd = -Infinity;
    for (const ev of timed) {
      const s = toMin(ev.startTime);
      const e = (ev.endTime && ev.endTime.length === 5) ? Math.max(toMin(ev.endTime), s + 15) : s + 60;
      if (s < minStart) minStart = s;
      if (e > maxEnd) maxEnd = e;
    }
    startHour = Math.max(0, Math.floor(minStart / 60) - 1);
    endHour   = Math.min(24, Math.ceil(maxEnd / 60) + 1);
    if (endHour <= startHour) endHour = Math.min(24, startHour + 1);
  }

  // All-day row — Pt 7: Feiertage + Pt 12: mehrtägige Termine.
  // #3: Mehrtägige Ganztags-Termine werden pro Tag als eigener Block-Chip gerendert
  // (span-start/mid/end wie in der Monatsansicht) — NICHT mehr als ein absolut
  // positionierter breiter Chip, der andere Ganztags-Termine/Geburtstage auf den
  // überspannten Tagen verdeckt hätte. expandEvent liefert für Mehrtages-Events
  // bereits eine Instanz pro Tag (date = jeweiliger Tag).
  const alldayByDay = {};
  for (let i = 0; i < 7; i++) {
    const ds = fmt(addDays(mon, i));
    alldayByDay[ds] = [];
  }
  // Feiertage as all-day entries
  for (let i = 0; i < 7; i++) {
    const ds = fmt(addDays(mon, i));
    const hol = getHolidayName(ds);
    if (hol) alldayByDay[ds].push({ _isHoliday: true, title: hol, date: ds });
  }
  for (const ev of allDay) {
    if (!alldayByDay[ev.date]) alldayByDay[ev.date] = [];
    alldayByDay[ev.date].push(ev);
  }

  let alldayDays = '';
  let hasAllday = false;
  for (let i = 0; i < 7; i++) {
    const ds = fmt(addDays(mon, i));
    const evs = alldayByDay[ds] || [];
    if (evs.length) hasAllday = true;
    alldayDays += `<div class="wg-day" style="min-height:${evs.length?28:4}px;overflow:visible">${evs.map(ev => {
      if (ev._isHoliday) {
        return `<div class="cell-event-chip holiday-chip" title="${ev.title}">${ev.title}</div>`;
      }
      const bg = getEventBg(ev);
      const icon = ev.type === 'geburtstag' ? '🎁 ' : '';
      // Pt 12: mehrtägige Termine visuell verbinden (Chip pro Tag, kein Verdecken)
      let spanCls = '';
      if (ev._multiDay) {
        if (ev._multiDayStart === ev.date) spanCls = ' span-start';
        else if (ev._multiDayEnd === ev.date) spanCls = ' span-end';
        else spanCls = ' span-mid';
      }
      // Idee 1: Privat-Anzeige
      const hidden = isPrivateForOthers(ev);
      const ownPriv = (ev.privateMemberId && !hidden) ? '🔒 ' : '';
      const titleHtml = hidden ? '🔒 Privat' : `${icon}${ownPriv}${ev.title}`;
      return `<div class="cell-event-chip${ev._multiDay?' multi-day-chip':''}${spanCls}" style="background:${bg};margin:1px;cursor:pointer" onclick="App.openEventDetail('${ev.id}','${ev.date}')">${titleHtml}</div>`;
    }).join('')}</div>`;
  }

  const alldayEl = document.getElementById('week-allday');
  if (hasAllday) {
    alldayEl.innerHTML = `<div class="wg-wrap"><div class="wg-times"></div><div class="wg-days" style="position:relative">${alldayDays}</div></div>`;
    alldayEl.classList.remove('hidden');
  } else {
    alldayEl.classList.add('hidden');
  }

  // Time grid (dynamischer Bereich startHour..endHour)
  let timesHtml = '';
  for (let h = startHour; h < endHour; h++) {
    timesHtml += `<div class="wg-time-label">${h}:00</div>`;
  }

  let daysHtml = '';
  for (let day = 0; day < 7; day++) {
    const ds = fmt(addDays(mon, day));
    const dayEvents = timed.filter(e => e.date === ds);

    let colHtml = '';
    for (let h = startHour; h < endHour; h++) {
      // Pt 8: click on time slot to create event
      colHtml += `<div class="wg-hour" onclick="App.openAddEvent('termin','${ds}','${String(h).padStart(2,'0')}:00')"></div>`;
    }

    // Überlappende Termine nebeneinander legen (_lane / _laneCount setzen)
    layoutWeekDayEvents(dayEvents);

    for (const ev of dayEvents) {
      const [sh, sm] = ev.startTime.split(':').map(Number);
      const [eh, em] = (ev.endTime || `${String(sh+1).padStart(2,'0')}:00`).split(':').map(Number);
      const top    = (sh - startHour) * H + sm / 60 * H;
      const height = Math.max(22, (eh-sh)*H + (em-sm)/60*H);
      const bg     = getEventBg(ev);
      // Gleichmäßige Lane-Aufteilung bei Überlappung (volle Breite wenn allein)
      const laneCount = ev._laneCount || 1;
      const lane      = ev._lane || 0;
      const laneStyle = laneCount > 1
        ? `left:calc(${lane * 100 / laneCount}% + 2px);width:calc(${100 / laneCount}% - 4px);right:auto;`
        : '';
      // Idee 1: Privat-Anzeige
      const hidden = isPrivateForOthers(ev);
      const descDisp = displayDescription(ev);
      const noteHtml = descDisp ? `<span class="eb-note">${descDisp}</span>` : '';
      const ownPriv = (ev.privateMemberId && !hidden) ? '🔒 ' : '';
      const titleHtml = hidden ? '🔒 Privat' : `${ev.type==='geburtstag'?'🎁 ':''}${ownPriv}${ev.title}`;
      colHtml += `<div class="event-block" style="background:${bg};top:${top}px;height:${height}px;${laneStyle}" onclick="event.stopPropagation();App.openEventDetail('${ev.id}','${ev.date}')">
        <span>${titleHtml}</span>
        <span class="eb-time">${ev.startTime}${ev.endTime?'–'+ev.endTime:''}</span>
        ${noteHtml}
      </div>`;
    }
    daysHtml += `<div class="wg-day">${colHtml}</div>`;
  }

  // Pt 2.1 Bug fix: now-line spans all columns (outside individual column divs)
  let nowLineHtml = '';
  const weekDates = Array.from({length:7}, (_,i) => fmt(addDays(mon,i)));
  if (weekDates.includes(todayStr)) {
    const nowD = new Date();
    const nowHrs = nowD.getHours() + nowD.getMinutes() / 60;
    // Now-Linie nur zeichnen, wenn die aktuelle Zeit im sichtbaren Bereich liegt
    if (nowHrs >= startHour && nowHrs < endHour) {
      const nowTop = (nowHrs - startHour) * H;
      nowLineHtml = `<div class="week-now-line" style="top:${nowTop}px"><div class="now-dot"></div></div>`;
    }
  }

  setHTML('week-grid',
    `<div class="wg-wrap"><div class="wg-times">${timesHtml}</div><div class="wg-days" style="position:relative">${daysHtml}${nowLineHtml}</div></div>`);
  // Kein Auto-Scroll mehr nötig: der Bereich beginnt jetzt 1 Std. vor dem ersten Termin (Top sichtbar).
}

// ════════════════════════════════════════════════════════════════
//  RENDER: DAY VIEW
// ════════════════════════════════════════════════════════════════

function renderDayView() {
  const ds     = fmt(state.currentDate);
  const dayItems = getEventsForDay(ds).filter(matchesPersonFilter);
  // Pt 13: Termine (ohne Todos)
  const events = dayItems.filter(e => e.type !== 'todo');
  // Pt 2.2 / 1 Bug fix: only valid HH:MM startTime
  const timed  = events.filter(e => e.startTime && e.startTime.length === 5)
                       .sort((a, b) => a.startTime.localeCompare(b.startTime));
  const allDay = events.filter(e => !e.startTime);
  const holName = getHolidayName(ds);
  // Sektion 3: offene Todos, die auf diesen Tag fallen
  const todos = dayItems.filter(e => e.type === 'todo' && !e.completed);

  let html = '';

  // Sektion 1: Ganztags (Feiertag + ganztägige Events)
  if (holName || allDay.length > 0) {
    const allDayCount = (holName ? 1 : 0) + allDay.length;
    html += `<div class="day-section-label">Ganztags <span class="day-section-count">· ${allDayCount}</span></div>`;
    if (holName) {
      html += `<div class="day-holiday-card">🎉 ${holName}</div>`;
    }
    html += allDay.map(ev => renderEventCard(ev)).join('');
  }

  // Sektion 2: Mit Uhrzeit
  if (timed.length > 0) {
    html += `<div class="day-section-label">Mit Uhrzeit <span class="day-section-count">· ${timed.length}</span></div>`;
    html += timed.map(ev => renderEventCard(ev)).join('');
  }

  // Sektion 3: Todos
  if (todos.length > 0) {
    html += `<div class="day-section-label">Todos <span class="day-section-count">· ${todos.length}</span></div>`;
    html += todos.map(ev => renderTodoCard(ev, false)).join('');
  }

  // Empty state
  if (!holName && allDay.length === 0 && timed.length === 0 && todos.length === 0) {
    html = `<p style="text-align:center;color:var(--text-2);margin-top:32px;font-size:.95rem">Keine Termine an diesem Tag</p>`;
  }

  setHTML('day-list', html);
}

// Oberer "+"-Button im Header: öffnet je nach aktivem Tab das passende Template
function openAddForCurrentTab() {
  const typeByTab = { todos: 'todo', geburtstage: 'geburtstag' };
  openAddEvent(typeByTab[state.currentTab] || 'termin');
}

function openAddEventForCurrentDay() {
  openAddEvent('termin', fmt(state.currentDate));
}

// ════════════════════════════════════════════════════════════════
//  RENDER: EVENT CARD (for lists)
// ════════════════════════════════════════════════════════════════

function renderEventCard(ev, showDate = false) {
  const bg = getEventBg(ev);
  const members = (ev.memberIds || []).filter(id => id !== 'all');
  const memberChips = members.length > 0
    ? members.map(id => {
        const m = getMember(id);
        if (!m) return '';
        // Pt 19: photo avatar in chip — wie Todo-Karte: immer farbige Pille mit Name (sonst weiße Schrift unsichtbar auf weißer Karte)
        return `<span class="member-chip" style="background:${m.color}">${getMemberAvatar(m,'sm')}<span style="margin-left:3px">${m.name}</span></span>`;
      }).join('')
    : (ev.memberIds?.[0] === 'all'
      ? '<span class="member-chip" style="background:#4361ee">Alle</span>'
      : '');

  // Idee 1: privat — Ort und Notiz für andere ausblenden, Titel als „🔒 Privat"
  const hidden = isPrivateForOthers(ev);
  const locationDisp = displayLocation(ev);

  let meta = '';
  if (ev.endDate && ev.endDate !== ev.date) {
    meta += `${formatDisplayShort(ev.date)} – ${formatDisplayShort(ev.endDate)}`;
  } else if (showDate) {
    meta += formatDisplayShort(ev.date) + ' ';
  }
  if (ev.startTime) meta += ` ${ev.startTime}${ev.endTime ? ' – '+ev.endTime : ''}`;
  if (locationDisp) meta += (meta ? ' · ' : '') + `📍 ${locationDisp}`;
  if (ev.type === 'geburtstag') {
    const birthDateStr = ev._originalDate || ev.date;
    const displayYear  = ev._birthdayYear || new Date().getFullYear();
    const age = calcAge(birthDateStr, displayYear);
    if (age != null && age > 0) meta += ` · ${age} Jahre`;
  }
  // Pt 14: todo endDate
  if (ev.type === 'todo' && ev.endDate) {
    meta += (meta ? ' · ' : '') + `Bis: ${formatDisplayShort(ev.endDate)}`;
  }

  const icon = ev.type === 'geburtstag' ? '🎁 ' : '';
  // Eigener privater Termin: Schloss-Marker zusätzlich anzeigen
  const ownPrivIcon = (ev.privateMemberId && !hidden) ? '🔒 ' : '';
  const titleHtml = hidden ? '🔒 Privat' : (icon + ownPrivIcon + ev.title);

  return `<div class="event-card" onclick="App.openEventDetail('${ev.id}','${ev.date}')">
    <div class="event-card-bar" style="background:${bg}"></div>
    <div class="event-card-body">
      <div class="event-card-title">${titleHtml}</div>
      ${meta ? `<div class="event-card-meta">${meta.trim()}</div>` : ''}
      ${memberChips ? `<div class="event-card-members">${memberChips}</div>` : ''}
    </div>
  </div>`;
}

// ════════════════════════════════════════════════════════════════
//  RENDER: TODOS
// ════════════════════════════════════════════════════════════════

function renderTodos() {
  const filter = state.todoFilter;
  let todos = state.events.filter(e => e.type === 'todo');
  if (filter === 'offen')    todos = todos.filter(e => !e.completed);
  if (filter === 'erledigt') todos = todos.filter(e =>  e.completed);
  todos = todos.filter(matchesPersonFilter); // Pt 16

  todos.sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    const da = a.date || '9999';
    const db2 = b.date || '9999';
    return da.localeCompare(db2);
  });

  if (todos.length === 0) {
    setHTML('todo-list', `<p style="text-align:center;color:var(--text-2);margin-top:32px;font-size:.95rem">
      ${filter === 'offen' ? 'Keine offenen Todos 🎉' : 'Keine erledigten Todos'}
    </p>`);
    return;
  }

  setHTML('todo-list', todos.map(ev => renderTodoCard(ev)).join(''));
}

// Todo-Karte (mit Erledigt-Häkchen) — genutzt von renderTodos und renderDayView.
// showDate=false in der Tagesansicht, wo das Datum redundant ist.
function renderTodoCard(ev, showDate = true) {
  const members = (ev.memberIds || []).filter(id => id !== 'all');
  const memberChips = members.map(id => {
    const m = getMember(id);
    return m ? `<span class="member-chip" style="background:${m.color}">${getMemberAvatar(m,'sm')}<span style="margin-left:3px">${m.name}</span></span>` : '';
  }).join('');

  // Pt 14: show endDate in todo card
  let meta = '';
  if (showDate && ev.date) meta += formatDisplayShort(ev.date);
  if (ev.startTime) meta += (meta ? ' · ' : '') + ev.startTime + (ev.endTime ? '–' + ev.endTime : '');
  if (ev.endDate) meta += (meta ? ' · ' : '') + `Bis: ${formatDisplayShort(ev.endDate)}`;

  // Idee 1: Privat-Anzeige
  const hidden = isPrivateForOthers(ev);
  const ownPrivIcon = (ev.privateMemberId && !hidden) ? '🔒 ' : '';
  const titleHtml = hidden ? '🔒 Privat' : (ownPrivIcon + ev.title);

  return `<div class="event-card${ev.completed ? ' completed' : ''}">
    <div class="todo-check-wrap">
      <div class="todo-check${ev.completed ? ' done' : ''}" onclick="App.toggleTodo('${ev.id}',event,'${ev.date||''}')"></div>
    </div>
    <div class="event-card-body" onclick="App.openEventDetail('${ev.id}','${ev.date||today()}')">
      <div class="event-card-title">${titleHtml}</div>
      ${meta ? `<div class="event-card-meta">${meta}</div>` : ''}
      ${memberChips ? `<div class="event-card-members">${memberChips}</div>` : ''}
    </div>
  </div>`;
}

// ════════════════════════════════════════════════════════════════
//  RENDER: BIRTHDAYS
// ════════════════════════════════════════════════════════════════

function renderBirthdays() {
  const birthdays = state.events.filter(e => e.type === 'geburtstag');
  if (birthdays.length === 0) {
    setHTML('birthday-list', `<p style="text-align:center;color:var(--text-2);margin-top:32px;font-size:.95rem">Noch keine Geburtstage eingetragen</p>`);
    return;
  }

  const todayD = parseDate(today());
  const thisYear = todayD.getFullYear();

  // Pt 10: show ALL birthdays, sorted by next occurrence
  const sorted = birthdays.map(ev => {
    const base = parseDate(ev.date);
    let nextDate = new Date(thisYear, base.getMonth(), base.getDate());
    if (nextDate < todayD) nextDate = new Date(thisYear+1, base.getMonth(), base.getDate());
    const daysLeft = Math.round((nextDate - todayD) / 86400000);
    const age = calcAge(ev.date, nextDate.getFullYear());
    return { ...ev, nextDate: fmt(nextDate), daysLeft, age };
  }).sort((a,b) => a.daysLeft - b.daysLeft);

  setHTML('birthday-list', sorted.map(ev => {
    const members = (ev.memberIds || []).filter(id => id !== 'all');
    const firstMember = members.length > 0 ? getMember(members[0]) : null;

    // Pt 10.1: birthday color + 🎁 icon
    let avatarHtml;
    if (ev.photo) {   // v48: eigenes Geburtstagsfoto hat Vorrang
      avatarHtml = `<div class="birthday-avatar" style="background:none;padding:0"><img src="${ev.photo}" style="width:40px;height:40px;border-radius:50%;object-fit:cover" alt=""></div>`;
    } else if (firstMember?.photo) {
      avatarHtml = `<div class="birthday-avatar" style="background:none;padding:0">${getMemberAvatar(firstMember,'lg')}</div>`;
    } else {
      const initial = ev.title ? ev.title[0].toUpperCase() : '?';
      avatarHtml = `<div class="birthday-avatar" style="background:${BIRTHDAY_COLOR}">${initial}</div>`;
    }

    const ageStr = ev.age ? ` · ${ev.age} Jahre` : '';
    const soonStr = ev.daysLeft <= 7
      ? `<span class="birthday-soon">${ev.daysLeft === 0 ? 'Heute! 🎉' : 'In '+ev.daysLeft+' Tagen'}</span>`
      : '';
    const daysBadge = ev.daysLeft === 0 ? '🎂' : ev.daysLeft+'d';

    return `<div class="birthday-card" onclick="App.openEventDetail('${ev.id}','${ev.date}')">
      ${avatarHtml}
      <div class="birthday-info">
        <div class="birthday-name">🎁 ${ev.title}${ageStr}</div>
        <div class="birthday-date">${formatBirthdayDate(ev.date)}</div>
        ${soonStr}
      </div>
      <div class="birthday-age" style="color:${BIRTHDAY_COLOR}">${daysBadge}</div>
    </div>`;
  }).join(''));
}

// ════════════════════════════════════════════════════════════════
//  RENDER: SETTINGS
// ════════════════════════════════════════════════════════════════

function renderSettings() {
  if (!state.family) return;

  // Pt 17: format code with hyphens
  const displayCode = formatCode(state.familyId);
  setHTML('family-code-display', displayCode);
  const pairingEl = document.getElementById('pairing-code-big');
  if (pairingEl) pairingEl.textContent = displayCode;

  setHTML('family-name-display', state.family.name || '');
  renderCalendarsSettings();   // v44 Multikalender

  // Members — Pt 19: show photo
  const members = state.family.members || [];
  if (members.length === 0) {
    setHTML('members-list', '<p style="color:var(--text-2);font-size:.9rem">Noch keine Mitglieder</p>');
  } else {
    // v45: Reihenfolge per ↑/↓ änderbar (bestimmt Reihenfolge in Filter, Auswahl, Liste)
    const multi = members.length > 1;
    setHTML('members-list', members.map((m, i) => `
      <div class="member-row">
        ${getMemberAvatar(m,'md')}
        <div class="member-name-text">${m.name}${m.isChild ? ' <span class="member-child-badge">Kind</span>' : ''}</div>
        ${multi ? `<div class="member-order-btns">
          <button class="member-order-btn" aria-label="Nach oben" ${i === 0 ? 'disabled' : ''} onclick="App.moveMember('${m.id}',-1)">↑</button>
          <button class="member-order-btn" aria-label="Nach unten" ${i === members.length - 1 ? 'disabled' : ''} onclick="App.moveMember('${m.id}',1)">↓</button>
        </div>` : ''}
        <button class="member-edit-btn" onclick="App.openEditMember('${m.id}')">Bearbeiten</button>
      </div>
    `).join(''));
  }

  // Pt 7: Bundesland dropdown
  const blEl = document.getElementById('settings-bundesland');
  if (blEl) blEl.value = state.family.bundesland || '';

  // Pt 18: Night mode toggles
  renderNightModeSettings();
  // Pt 26: PIN settings
  renderPinSettings();
  // Phase 2: Geräte-Liste
  renderDevicesSettings();
  // Idee 2: Notifications-Status
  refreshPushStatus();
}

// ════════════════════════════════════════════════════════════════
//  Pt 7: SAVE BUNDESLAND
// ════════════════════════════════════════════════════════════════

async function saveBundesland() {
  const val = document.getElementById('settings-bundesland')?.value || '';
  try {
    await dbUpdateFamily({ bundesland: val });
    if (val) {
      const yr = new Date().getFullYear();
      fetchHolidays(yr);
      fetchHolidays(yr + 1);
    }
  } catch {}
}

// ════════════════════════════════════════════════════════════════
//  RENDER: ALL
// ════════════════════════════════════════════════════════════════

function renderCalendar() {
  if (state.currentTab !== 'kalender') return;
  renderHeaderTitle();
  if (state.currentView === 'monat') {
    renderMonthView();
    if (state.selectedDay) renderDayPanel(state.selectedDay); // Bug #3 fix
  } else if (state.currentView === 'woche') {
    renderWeekView();
  } else {
    renderDayView();
  }
}

function renderAll() {
  renderCalendar();
  renderTodos();
  renderBirthdays();
  renderSettings();
  renderPersonFilter(); // Pt 16
}

// ════════════════════════════════════════════════════════════════
//  Pt 11: SEARCH
// ════════════════════════════════════════════════════════════════

function toggleSearch() {
  state.searchActive = !state.searchActive;
  const bar = document.getElementById('search-bar');
  const inp = document.getElementById('search-input');
  if (!bar) return;
  if (state.searchActive) {
    bar.classList.remove('hidden');
    setTimeout(() => inp?.focus(), 100);
  } else {
    bar.classList.add('hidden');
    state.searchQuery = '';
    if (inp) inp.value = '';
    hideEl('search-results');
  }
}

function onSearchInput(val) {
  state.searchQuery = val;
  if (!val.trim()) {
    hideEl('search-results');
    return;
  }
  const q = val.toLowerCase();
  // Idee 1: Suche matcht nur eigene private Termine — fremde Klartexte werden ignoriert.
  const results = state.events.filter(e => {
    if (isPrivateForOthers(e)) return false;
    return (e.title || '').toLowerCase().includes(q) ||
           (e.description || '').toLowerCase().includes(q) ||
           (e.location || '').toLowerCase().includes(q);
  }).slice(0, 20);

  const el = document.getElementById('search-results');
  if (!el) return;
  if (results.length === 0) {
    el.innerHTML = '<p style="padding:16px;color:var(--text-2);font-size:.9rem;text-align:center">Keine Ergebnisse</p>';
  } else {
    el.innerHTML = results.map(ev => renderEventCard(ev, true)).join('');
  }
  el.classList.remove('hidden');
}

// ════════════════════════════════════════════════════════════════
//  BOTTOM SHEETS
// ════════════════════════════════════════════════════════════════

function openSheet(id) {
  showEl('overlay-backdrop');
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden');
  requestAnimationFrame(() => el.classList.add('open'));
  document.body.style.overflow = 'hidden';
}

function closeSheet(id) {
  const el = document.getElementById(id);
  if (!el) return;
  // Phase 2: Kamera-Stream sicher stoppen, falls das Add-Device-Sheet schließt
  if (id === 'sheet-add-device' && typeof stopScanner === 'function') stopScanner();
  el.classList.remove('open');
  el.addEventListener('transitionend', () => el.classList.add('hidden'), { once: true });
  const anyOpen = document.querySelectorAll('.bottom-sheet.open').length > 0;
  if (!anyOpen) {
    hideEl('overlay-backdrop');
    document.body.style.overflow = '';
  }
}

function closeAllSheets() {
  if (typeof stopScanner === 'function') stopScanner();
  document.querySelectorAll('.bottom-sheet.open').forEach(el => {
    el.classList.remove('open');
    el.addEventListener('transitionend', () => el.classList.add('hidden'), { once: true });
  });
  hideEl('overlay-backdrop');
  document.body.style.overflow = '';
}

// ════════════════════════════════════════════════════════════════
//  MEMBER FORM — Pt 19: photo upload
// ════════════════════════════════════════════════════════════════

let selectedColor = MEMBER_COLORS[0];
let currentMemberPhoto = null; // null = unchanged, '' = removed, base64 = new photo

function openAddMember() {
  state.editingMemberId = null;
  currentMemberPhoto = null;
  document.getElementById('sheet-member-title').textContent = 'Mitglied hinzufügen';
  document.getElementById('member-name').value = '';
  selectedColor = MEMBER_COLORS[0];
  renderColorPicker();
  updateMemberPhotoPreview(null);
  const childChk0 = document.getElementById('member-is-child');
  if (childChk0) childChk0.checked = false;
  document.getElementById('member-lastseen-group')?.classList.add('hidden');
  hideError('member-form-error');
  openSheet('sheet-member');
}

function openEditMember(id) {
  const m = getMember(id);
  if (!m) return;
  state.editingMemberId = id;
  currentMemberPhoto = m.photo || null;
  document.getElementById('sheet-member-title').textContent = 'Mitglied bearbeiten';
  document.getElementById('member-name').value = m.name;
  selectedColor = m.color;
  renderColorPicker();
  updateMemberPhotoPreview(m.photo || null);
  const childChk = document.getElementById('member-is-child');
  if (childChk) childChk.checked = !!m.isChild;
  renderMemberLastSeen(id);
  hideError('member-form-error');
  openSheet('sheet-member');
}

function renderMemberLastSeen(memberId) {
  const group = document.getElementById('member-lastseen-group');
  const list  = document.getElementById('member-lastseen-list');
  if (!group || !list) return;
  group.classList.remove('hidden');

  const map      = state.family?.uidToMember || {};
  const lastSeen = state.family?.lastSeen    || {};
  const uids = Object.keys(map).filter(uid => map[uid] === memberId);

  if (uids.length === 0) {
    list.innerHTML = `<div style="color:var(--text-muted);font-size:.9rem">Kein Gerät verknüpft</div>`;
    return;
  }

  // Neueste zuerst (UIDs ohne lastSeen ans Ende)
  uids.sort((a, b) => {
    const ta = lastSeen[a]?.toMillis ? lastSeen[a].toMillis() : 0;
    const tb = lastSeen[b]?.toMillis ? lastSeen[b].toMillis() : 0;
    return tb - ta;
  });

  list.innerHTML = uids.map(uid => {
    const isMe   = (uid === state.uid);
    const when   = formatLastSeen(lastSeen[uid]);
    const meTag  = isMe ? ' · <span style="color:var(--accent)">Dieses Gerät</span>' : '';
    return `
      <div style="padding:8px 0;border-bottom:1px solid var(--border)">
        <div style="font-size:.95rem">${when}</div>
        <div style="font-size:.8rem;color:var(--text-muted);font-family:monospace">${uid.slice(0,8)}…${meTag}</div>
      </div>
    `;
  }).join('');
}

function renderColorPicker() {
  const html = MEMBER_COLORS.map(c =>
    `<div class="color-swatch${c === selectedColor ? ' selected' : ''}"
          style="background:${c}"
          onclick="App.selectColor('${c}')"></div>`
  ).join('');
  setHTML('member-color-picker', html);
}

function selectColor(color) {
  selectedColor = color;
  renderColorPicker();
}

function updateMemberPhotoPreview(src) {
  const wrap = document.getElementById('member-photo-preview-wrap');
  const img  = document.getElementById('member-photo-preview');
  if (!wrap || !img) return;
  if (src) {
    img.src = src;
    wrap.classList.remove('hidden');
  } else {
    img.src = '';
    wrap.classList.add('hidden');
  }
}

function handleMemberPhotoInput(evt) {
  const file = evt.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const imgEl = new Image();
    imgEl.onload = () => {
      const canvas = document.createElement('canvas');
      const MAX = 300;   // v48: vorher 150 — schärfer als Detail-Hintergrund
      const size = Math.min(imgEl.width, imgEl.height);
      const sx = (imgEl.width - size) / 2;
      const sy = (imgEl.height - size) / 2;
      canvas.width = MAX; canvas.height = MAX;
      canvas.getContext('2d').drawImage(imgEl, sx, sy, size, size, 0, 0, MAX, MAX);
      currentMemberPhoto = canvas.toDataURL('image/jpeg', 0.7);
      updateMemberPhotoPreview(currentMemberPhoto);
    };
    imgEl.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function removeMemberPhoto() {
  currentMemberPhoto = '';
  updateMemberPhotoPreview(null);
  const inp = document.getElementById('member-photo-input');
  if (inp) inp.value = '';
}

// ── v48: eigenes Foto für Geburtstage ─────────────────────────────
// Gespeichert direkt im Event-Doc (ev.photo), 300px quadratisch → als
// Detail-Hintergrund schärfer als die 150px-Mitgliederfotos.
const BIRTHDAY_PHOTO_MAX = 300;
let currentBirthdayPhoto = '';   // '' = kein Foto, sonst data-URL

function resizeImageFileToSquare(file, max, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = (e) => {
      const imgEl = new Image();
      imgEl.onerror = () => reject(new Error('Bild konnte nicht gelesen werden'));
      imgEl.onload = () => {
        const size = Math.min(imgEl.width, imgEl.height);
        const out = Math.min(max, size);
        const canvas = document.createElement('canvas');
        canvas.width = out; canvas.height = out;
        canvas.getContext('2d').drawImage(imgEl,
          (imgEl.width - size) / 2, (imgEl.height - size) / 2, size, size, 0, 0, out, out);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      imgEl.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function setBirthdayPhoto(src) {
  currentBirthdayPhoto = src || '';
  const wrap = document.getElementById('birthday-photo-preview-wrap');
  const img  = document.getElementById('birthday-photo-preview');
  const inp  = document.getElementById('birthday-photo-input');
  if (inp) inp.value = '';
  if (!wrap || !img) return;
  img.src = currentBirthdayPhoto;
  wrap.classList.toggle('hidden', !currentBirthdayPhoto);
}

async function handleBirthdayPhotoInput(evt) {
  const file = evt.target.files?.[0];
  if (!file) return;
  try {
    const url = await resizeImageFileToSquare(file, BIRTHDAY_PHOTO_MAX, 0.75);
    setBirthdayPhoto(url);
  } catch (e) {
    showError('event-form-error', 'Foto konnte nicht geladen werden');
  }
}

function removeBirthdayPhoto() { setBirthdayPhoto(''); }

// ── v48: Personenbilder als Milchglas-Hintergrund in der Detailansicht ──
// Liefert die Bild-URLs für den Hintergrund: Geburtstag mit eigenem Foto → dieses;
// sonst Fotos der zugeordneten Personen (nebeneinander). „Alle" und fremd-private
// Einträge bekommen kein Bild (Marco-Wahl / Privatschutz).
function getDetailBgPhotos(ev) {
  if (!ev || isPrivateForOthers(ev)) return [];
  if (ev.type === 'geburtstag' && ev.photo) return [ev.photo];
  const ids = (ev.memberIds || []).filter(id => id && id !== 'all');
  return ids.map(id => getMember(id)?.photo).filter(Boolean);
}

function renderDetailBackground(ev) {
  const bg    = document.getElementById('detail-bg');
  const sheet = document.getElementById('sheet-event-detail');
  if (!bg || !sheet) return;
  const photos = getDetailBgPhotos(ev);
  sheet.classList.toggle('has-detail-bg', photos.length > 0);
  if (!photos.length) { bg.innerHTML = ''; bg.classList.add('hidden'); return; }
  bg.innerHTML = `<div class="detail-bg-inner">${
    photos.map(p => `<div class="detail-bg-slice" style="background-image:url('${p}')"></div>`).join('')
  }</div>`;
  bg.classList.remove('hidden');
}

async function saveMember() {
  const name = document.getElementById('member-name').value.trim();
  if (!name) { showError('member-form-error', 'Bitte Namen eingeben'); return; }
  const isChild = !!document.getElementById('member-is-child')?.checked;

  const btn = document.getElementById('btn-save-member');
  if (btn) { btn.textContent = 'Speichert…'; btn.disabled = true; }

  try {
    const members = [...(state.family.members || [])];
    if (state.editingMemberId) {
      const idx = members.findIndex(m => m.id === state.editingMemberId);
      if (idx >= 0) {
        members[idx] = { ...members[idx], name, color: selectedColor, isChild };
        if (currentMemberPhoto !== null) {
          if (currentMemberPhoto === '') {
            delete members[idx].photo;
          } else if (currentMemberPhoto.startsWith('data:')) {
            members[idx].photo = currentMemberPhoto;
          }
        }
      }
    } else {
      const memberId = genId();
      const newMember = { id: memberId, name, color: selectedColor, isChild };
      if (currentMemberPhoto?.startsWith('data:')) {
        newMember.photo = currentMemberPhoto;
      }
      members.push(newMember);
    }
    await commitWrite(dbUpdateFamily({ members }));
    closeSheet('sheet-member');
  } catch (e) {
    showError('member-form-error', 'Fehler beim Speichern: ' + e.message);
  } finally {
    if (btn) { btn.textContent = 'Speichern'; btn.disabled = false; }
  }
}

// v45: Mitglied in der Reihenfolge verschieben (dir = -1 hoch, +1 runter)
let memberMoveBusy = false;
async function moveMember(id, dir) {
  if (memberMoveBusy) return;
  const members = [...(state.family?.members || [])];
  const idx = members.findIndex(m => m.id === id);
  const target = idx + dir;
  if (idx < 0 || target < 0 || target >= members.length) return;
  [members[idx], members[target]] = [members[target], members[idx]];
  memberMoveBusy = true;
  try {
    await commitWrite(dbUpdateFamily({ members }));
  } catch (e) {
    alert('Reihenfolge konnte nicht gespeichert werden: ' + e.message);
  } finally {
    memberMoveBusy = false;
  }
}

// ════════════════════════════════════════════════════════════════
//  EVENT FORM
// ════════════════════════════════════════════════════════════════

let currentEventType = 'termin';

// Pt 8: prefillTime parameter added
function openAddEvent(type = 'termin', prefillDate = null, prefillTime = null) {
  state.editingEventId = null;
  currentEventType = type;

  // In der Tagesansicht ohne explizites Datum: ausgewählten Tag vorbelegen (nicht "heute").
  // Betrifft den oberen "+"-Button; Monats-/Wochenansicht bleiben auf today().
  if (!prefillDate && state.currentView === 'tag') prefillDate = fmt(state.currentDate);

  document.getElementById('sheet-event-title').textContent =
    type === 'todo' ? 'Todo hinzufügen' :
    type === 'geburtstag' ? 'Geburtstag hinzufügen' : 'Termin hinzufügen';

  document.getElementById('event-title').value = '';
  document.getElementById('event-date').value = prefillDate || today();
  const endDateEl = document.getElementById('event-end-date');
  if (endDateEl) endDateEl.value = ''; // Bug 23 fix: always reset
  document.getElementById('event-has-time').checked = false;
  document.getElementById('event-time').value = '';
  document.getElementById('event-end-time').value = '';
  document.getElementById('event-location').value = '';
  document.getElementById('event-recurring').value = 'none';
  document.getElementById('event-description').value = '';
  document.getElementById('event-birthday-person').value = '';
  // Idee 1: Privat-Checkbox zurücksetzen
  const privChk0 = document.getElementById('event-private');
  if (privChk0) privChk0.checked = false;
  document.getElementById('recurring-interval').value = '1';
  document.getElementById('recurring-end-type').value = 'never';
  // Pt 6: reset no-year checkbox
  const noYearChk = document.getElementById('event-no-year');
  if (noYearChk) noYearChk.checked = false;
  setBirthdayPhoto('');   // v48
  hideEl('time-inputs');
  hideEl('recurring-options');
  hideEl('recurring-end-date-wrap');
  hideEl('recurring-end-count-wrap');
  hideError('event-form-error');

  // Pt 8: prefill time if provided
  if (prefillTime) {
    document.getElementById('event-has-time').checked = true;
    showEl('time-inputs');
    document.getElementById('event-time').value = prefillTime;
  }

  document.querySelectorAll('.type-btn').forEach(b => b.classList.toggle('active', b.dataset.type === type));
  applyEventTypeUI(type);
  renderMembersSelector([]);
  applyPrivateLock(false);
  renderReminders([]);

  if (prefillDate) {
    const d = parseDate(prefillDate);
    const dow = (d.getDay() + 6) % 7 + 1;
    document.querySelectorAll('.wday-btn').forEach(b => {
      const bDay = parseInt(b.dataset.day);
      b.classList.toggle('selected', bDay === (dow === 7 ? 0 : dow));
    });
  }

  openSheet('sheet-event');
}

function openEditEvent(eventId, dateStr) {
  const ev = state.events.find(e => e.id === eventId);
  if (!ev) return;
  state.editingEventId = eventId;
  currentEventType = ev.type;

  document.getElementById('sheet-event-title').textContent =
    ev.type === 'todo' ? 'Todo bearbeiten' :
    ev.type === 'geburtstag' ? 'Geburtstag bearbeiten' : 'Termin bearbeiten';

  document.getElementById('event-title').value = ev.title || '';
  document.getElementById('event-date').value = ev.date || today();

  // Bug 15/23 fix: always load endDate from the specific event being edited
  const endDateEl2 = document.getElementById('event-end-date');
  if (endDateEl2) endDateEl2.value = (ev.type !== 'geburtstag' ? ev.endDate || '' : '');

  document.getElementById('event-location').value = ev.location || '';
  document.getElementById('event-description').value = ev.description || '';
  document.getElementById('event-birthday-person').value = ev.birthdayPerson || '';
  // Idee 1: Privat-Checkbox setzen wenn der Termin als privat markiert ist
  const privChk = document.getElementById('event-private');
  if (privChk) privChk.checked = !!ev.privateMemberId;

  // Pt 6: no-year checkbox
  const noYearChk = document.getElementById('event-no-year');
  if (noYearChk) {
    const base = parseDate(ev.date);
    noYearChk.checked = base && base.getFullYear() <= 1900;
  }
  setBirthdayPhoto(ev.type === 'geburtstag' ? (ev.photo || '') : '');   // v48

  const hasTime = !!ev.startTime;
  document.getElementById('event-has-time').checked = hasTime;
  if (hasTime) {
    showEl('time-inputs');
    document.getElementById('event-time').value = ev.startTime || '';
    document.getElementById('event-end-time').value = ev.endTime || '';
  } else {
    hideEl('time-inputs');
  }

  const rec = ev.recurring;
  if (rec && rec.type !== 'none') {
    document.getElementById('event-recurring').value = rec.type;
    document.getElementById('recurring-interval').value = rec.interval || 1;
    showEl('recurring-options');
    updateRecurringUnitLabel(rec.type);
    if (rec.endDate) {
      document.getElementById('recurring-end-type').value = 'date';
      document.getElementById('recurring-end-date').value = rec.endDate;
      showEl('recurring-end-date-wrap');
    } else if (rec.count) {
      document.getElementById('recurring-end-type').value = 'count';
      document.getElementById('recurring-count').value = rec.count;
      showEl('recurring-end-count-wrap');
    } else {
      document.getElementById('recurring-end-type').value = 'never';
    }
    if (rec.type === 'weekly') {
      showEl('recurring-weekdays');
      const days = new Set(rec.daysOfWeek || []);
      document.querySelectorAll('.wday-btn').forEach(b => {
        b.classList.toggle('selected', days.has(parseInt(b.dataset.day)));
      });
    }
  } else {
    document.getElementById('event-recurring').value = 'none';
    hideEl('recurring-options');
  }

  document.querySelectorAll('.type-btn').forEach(b => b.classList.toggle('active', b.dataset.type === ev.type));
  applyEventTypeUI(ev.type);
  renderMembersSelector(ev.memberIds || []);
  applyPrivateLock(!!ev.privateMemberId);
  renderReminders(ev.reminders || []);
  hideError('event-form-error');
  openSheet('sheet-event');
}

function applyEventTypeUI(type) {
  currentEventType = type;
  const isBirthday = type === 'geburtstag';
  const isTodo     = type === 'todo';

  hideEl('birthday-person-group');
  const titleInput = document.getElementById('event-title');
  if (titleInput) {
    titleInput.placeholder = isBirthday ? 'Name der Person' : (isTodo ? 'Aufgabe' : 'Titel');
  }
  document.getElementById('time-group').classList.toggle('hidden', isBirthday);
  document.getElementById('location-group').classList.toggle('hidden', isBirthday || isTodo);
  document.getElementById('recurring-group').classList.toggle('hidden', isBirthday);
  document.getElementById('event-type-group').classList.toggle('hidden', !!state.editingEventId);

  // Pt 10.2 / #4 UX: Enddatum-Feld ("für Zeitraum") ausblenden bei Geburtstagen
  // UND bei Serien (dort zählt das Serienende unter "Endet → Bis Datum").
  updateEndDateVisibility();

  // Pt 6: show no-year checkbox only for birthdays
  const noYearGroup = document.getElementById('no-year-group');
  if (noYearGroup) noYearGroup.classList.toggle('hidden', !isBirthday);
  // v48: eigenes Foto nur bei Geburtstagen
  const bdPhotoGroup = document.getElementById('birthday-photo-group');
  if (bdPhotoGroup) bdPhotoGroup.classList.toggle('hidden', !isBirthday);

  // Idee 1: Privat-Checkbox nur für Termine und Todos sichtbar — UND nur wenn
  // dieses Gerät einer Person zugeordnet ist (sonst gibt's keinen Owner zum Setzen).
  const privGroup = document.getElementById('event-private-group');
  if (privGroup) {
    const allowed = !isBirthday && !!getCurrentMemberId();
    privGroup.classList.toggle('hidden', !allowed);
    if (!allowed) {
      const privChk2 = document.getElementById('event-private');
      if (privChk2) privChk2.checked = false;
      applyPrivateLock(false);
    }
  }
}

function setEventType(type) {
  currentEventType = type;
  document.querySelectorAll('.type-btn').forEach(b => b.classList.toggle('active', b.dataset.type === type));
  applyEventTypeUI(type);
}

function toggleTime() {
  const checked = document.getElementById('event-has-time').checked;
  document.getElementById('time-inputs').classList.toggle('hidden', !checked);
}

function toggleRecurringOptions() {
  const val = document.getElementById('event-recurring').value;
  document.getElementById('recurring-options').classList.toggle('hidden', val === 'none');
  if (val !== 'none') updateRecurringUnitLabel(val);
  document.getElementById('recurring-weekdays').classList.toggle('hidden', val !== 'weekly');
  updateEndDateVisibility();
}

// #4 UX: Das obere "Enddatum (für Zeitraum)" hat bei Serien keine Bedeutung — dort
// wird das Serienende über "Endet → Bis Datum" gesetzt. Feld daher bei aktivem Turnus
// (und bei Geburtstagen) ausblenden, damit die zwei Enddatum-Felder nicht verwechselt
// werden. Steht oben noch ein Wert (Altbestand, der das obere Feld als Serienende
// missbraucht hat), diesen ins sichtbare Serienende migrieren, BEVOR wir ausblenden —
// sonst löscht Mobile den Wert beim display:none.
function updateEndDateVisibility() {
  const edg = document.getElementById('end-date-group');
  if (!edg) return;
  const endInp     = document.getElementById('event-end-date');
  const isBirthday = currentEventType === 'geburtstag';
  const recActive  = (document.getElementById('event-recurring')?.value || 'none') !== 'none';

  if (recActive && !isBirthday && endInp && endInp.value) {
    const endTypeEl = document.getElementById('recurring-end-type');
    // Nur echtes Enddatum (> Start) migrieren — ein bloß vorbelegtes (= Start) nicht,
    // sonst endete die neue Serie sofort am ersten Tag.
    const startVal = document.getElementById('event-date')?.value || '';
    if (endTypeEl && endTypeEl.value === 'never' && endInp.value > startVal) {
      endTypeEl.value = 'date';
      document.getElementById('recurring-end-date').value = endInp.value;
      toggleRecurringEnd();
    }
    endInp.value = '';
  }

  const savedEnd = endInp ? endInp.value : '';
  edg.classList.toggle('hidden', isBirthday || recActive);
  // Wert nur zurückschreiben, solange das Feld sichtbar bleibt (sonst Mobile-Clear).
  if (endInp && savedEnd && !edg.classList.contains('hidden')) endInp.value = savedEnd;
}

function updateRecurringUnitLabel(type) {
  const units = { daily:'Tage', weekly:'Wochen', monthly:'Monate', yearly:'Jahre' };
  const el = document.getElementById('recurring-unit-label');
  if (el) el.textContent = units[type] || '';
}

function toggleRecurringEnd() {
  const val = document.getElementById('recurring-end-type').value;
  document.getElementById('recurring-end-date-wrap').classList.toggle('hidden', val !== 'date');
  document.getElementById('recurring-end-count-wrap').classList.toggle('hidden', val !== 'count');
}

function renderMembersSelector(selectedIds) {
  const members = state.family?.members || [];
  const isAll = selectedIds.length === 0 || selectedIds[0] === 'all';
  let html = '';

  html += `<button type="button" class="member-chip-select${isAll ? ' checked' : ''}" id="check-all"
      style="--chip-color:#4361ee" onclick="App.toggleAllMembers()">
    <span class="mcs-avatar" style="background:#4361ee">A</span>
    <span class="mcs-name">Alle</span>
  </button>`;

  for (const m of members) {
    const sel = !isAll && selectedIds.includes(m.id);
    html += `<button type="button" class="member-chip-select${sel ? ' checked' : ''}" id="check-${m.id}"
        style="--chip-color:${m.color}" onclick="App.toggleMember('${m.id}')">
      ${getMemberAvatar(m,'sm')}
      <span class="mcs-name">${m.name}</span>
    </button>`;
  }
  setHTML('event-members-selector', html);
}

function getSelectedMemberIds() {
  const allCheck = document.getElementById('check-all');
  if (allCheck && allCheck.classList.contains('checked')) return ['all'];
  const members = state.family?.members || [];
  return members.filter(m => {
    const el = document.getElementById(`check-${m.id}`);
    return el && el.classList.contains('checked');
  }).map(m => m.id);
}

function toggleAllMembers() {
  const allCheck = document.getElementById('check-all');
  if (!allCheck) return;
  const wasAll = allCheck.classList.contains('checked');
  if (!wasAll) {
    allCheck.classList.add('checked');
    (state.family?.members || []).forEach(m => {
      const el = document.getElementById(`check-${m.id}`);
      if (el) el.classList.remove('checked');
    });
  }
}

function toggleMember(id) {
  const el = document.getElementById(`check-${id}`);
  if (!el) return;
  const allCheck = document.getElementById('check-all');
  if (allCheck) allCheck.classList.remove('checked');
  el.classList.toggle('checked');
  const anySelected = (state.family?.members || []).some(m => {
    const c = document.getElementById(`check-${m.id}`);
    return c && c.classList.contains('checked');
  });
  if (!anySelected && allCheck) allCheck.classList.add('checked');
}

// Bugfix: bei aktiver Privat-Checkbox wird die Personen-Auswahl auf den
// aktiven User gezwungen; alle anderen Reihen werden ausgegraut/blockiert.
// Beim Deaktivieren wird die Sperre wieder gelöst (Auswahl bleibt stehen).
function applyPrivateLock(locked) {
  const selector = document.getElementById('event-members-selector');
  if (!selector) return;
  const memberRows = selector.querySelectorAll('.member-chip-select');

  if (locked) {
    const myId = getCurrentMemberId();
    if (!myId) return; // kein Owner zum Setzen → still no-op
    const allCheck = document.getElementById('check-all');
    if (allCheck) allCheck.classList.remove('checked');
    (state.family?.members || []).forEach(m => {
      const c = document.getElementById(`check-${m.id}`);
      if (c) c.classList.toggle('checked', m.id === myId);
    });
    memberRows.forEach(row => {
      const isMine = row.getAttribute('onclick') === `App.toggleMember('${myId}')`;
      row.classList.toggle('disabled', !isMine);
    });
  } else {
    memberRows.forEach(row => row.classList.remove('disabled'));
  }
}

function onPrivateToggle() {
  const chk = document.getElementById('event-private');
  applyPrivateLock(!!(chk && chk.checked));
}

async function saveEvent() {
  const title = document.getElementById('event-title').value.trim();
  if (!title) { showError('event-form-error', 'Bitte Titel eingeben'); return; }

  const dateVal = document.getElementById('event-date').value;
  if (!dateVal) { showError('event-form-error', 'Bitte Datum wählen'); return; }

  const hasTime  = document.getElementById('event-has-time').checked;
  const startTime= hasTime ? document.getElementById('event-time').value || null : null;
  const endTime  = hasTime ? document.getElementById('event-end-time').value || null : null;
  const location = document.getElementById('event-location').value.trim() || null;
  const desc     = document.getElementById('event-description').value.trim() || null;
  const memberIds= getSelectedMemberIds();

  const recType = (currentEventType !== 'geburtstag')
    ? document.getElementById('event-recurring').value : 'none';
  let recurring = null;
  if (recType !== 'none') {
    const interval = parseInt(document.getElementById('recurring-interval').value) || 1;
    const endType  = document.getElementById('recurring-end-type').value;
    recurring = { type: recType, interval };
    if (recType === 'weekly') {
      const days = [];
      document.querySelectorAll('.wday-btn.selected').forEach(b => days.push(parseInt(b.dataset.day)));
      if (days.length > 0) recurring.daysOfWeek = days;
    }
    if (endType === 'date') {
      const ed = document.getElementById('recurring-end-date').value;
      if (ed) recurring.endDate = ed;
    } else if (endType === 'count') {
      recurring.count = parseInt(document.getElementById('recurring-count').value) || 10;
    }
  }

  // Bug 23 fix: endDate default is empty → null
  const endDateVal = document.getElementById('event-end-date')?.value || null;

  let finalDate = dateVal;
  // Pt 6: no-year birthday handling
  if (currentEventType === 'geburtstag') {
    const noYear = document.getElementById('event-no-year')?.checked;
    if (noYear && dateVal) {
      finalDate = `1900-${dateVal.substring(5)}`;
    }
  }

  // Idee 1: privateMemberId setzen, wenn Privat-Checkbox aktiv ist und das Gerät
  // einer Person zugeordnet ist. Für Geburtstage bleibt privateMemberId immer null.
  let privateMemberId = null;
  const privChkSave = document.getElementById('event-private');
  if (currentEventType !== 'geburtstag' && privChkSave?.checked) {
    privateMemberId = getCurrentMemberId();
  }
  // Beim Edit: wenn ein bestehender privater Eintrag von jemand anders geöffnet wurde
  // (defensive — der Button wird unten ausgeblendet), den ursprünglichen Owner respektieren.
  if (state.editingEventId) {
    const existing = state.events.find(e => e.id === state.editingEventId);
    if (existing?.privateMemberId && existing.privateMemberId !== getCurrentMemberId()) {
      // Fremder privater Termin → wir hätten gar nicht hier sein dürfen.
      showError('event-form-error', 'Fremde private Termine können nicht geändert werden.');
      return;
    }
    if (existing && !canModifyEvent(existing)) {
      showError('event-form-error', modifyDeniedMessage(existing, 'ändern'));
      return;
    }
    // Wenn Checkbox aus, aber bestehend privat: User entfernt die Privat-Markierung — OK.
  }

  const data = {
    type: currentEventType,
    title,
    date: finalDate,
    endDate: (currentEventType !== 'geburtstag' && endDateVal && endDateVal > finalDate) ? endDateVal : null,
    startTime: startTime || null,
    endTime: endTime || null,
    location,
    description: desc,
    memberIds,
    recurring: recurring || { type: 'none' },
    completed: false,
    privateMemberId,
    reminders: collectRemindersFromForm(),
  };

  if (currentEventType === 'geburtstag') {
    data.recurring = { type: 'yearly', interval: 1 };
    data.endDate = null; // Pt 10.2
    data.privateMemberId = null;
    data.photo = currentBirthdayPhoto || null;   // v48: eigenes Geburtstagsfoto
  }

  // Zuweisungs-Push: bei NEUanlage eines Termins/Todos, der ausschließlich anderen
  // Personen zugewiesen ist (nicht „Alle", nicht privat), bekommen diese eine einmalige
  // Benachrichtigung. Der Server-Cron (send-reminders.js) liest assignNotifyPending,
  // verschickt den Push und löscht das Flag → feuert genau einmal (~5 Min Verzögerung).
  if (!state.editingEventId
      && (currentEventType === 'termin' || currentEventType === 'todo')
      && !privateMemberId
      && Array.isArray(memberIds) && memberIds[0] !== 'all') {
    const myMemberId = getCurrentMemberId();
    const targets = memberIds.filter(id => id && id !== 'all' && id !== myMemberId);
    if (targets.length > 0) {
      data.assignNotifyPending = true;
      data.assignNotify = { fromMemberId: myMemberId || null, targetMemberIds: targets };
    }
  }

  if (state.editingEventId) data.id = state.editingEventId;

  const btn = document.getElementById('btn-save-event');
  if (btn) { btn.textContent = 'Speichert…'; btn.disabled = true; }
  try {
    if (state.editingEventId) {
      const existing = state.events.find(e => e.id === state.editingEventId);
      if (existing?.recurring?.type && existing.recurring.type !== 'none') {
        state.editingEventData = data;
        state.recurringAction = 'edit';
        document.getElementById('recurring-action-title').textContent = 'Serientermin bearbeiten';
        document.getElementById('recurring-action-question').textContent = 'Welche Termine sollen geändert werden?';
        closeSheet('sheet-event');
        openSheet('sheet-recurring-action');
        return;
      }
    }
    await commitWrite(dbSaveEvent(data));
    closeSheet('sheet-event');
  } catch (e) {
    showError('event-form-error', 'Fehler: ' + e.message);
  } finally {
    if (btn) { btn.textContent = 'Speichern'; btn.disabled = false; }
  }
}

// ════════════════════════════════════════════════════════════════
//  EVENT DETAIL — Pt 25.a+b: vollständige Detailansicht
// ════════════════════════════════════════════════════════════════

let detailEventId = null;
let detailEventDate = null;

function openEventDetail(id, dateStr) {
  const ev = state.events.find(e => e.id === id);
  if (!ev) return;

  detailEventId = id;
  detailEventDate = dateStr || ev.date;

  const typeLabels = { termin:'Termin', todo:'Todo', geburtstag:'Geburtstag' };
  document.getElementById('detail-sheet-title').textContent = typeLabels[ev.type] || 'Termin';

  const bg = getEventBg(ev);
  const icon = ev.type === 'geburtstag' ? '🎁 ' : '';
  // Edit/Delete-Buttons im Header ausblenden, wenn Termin fremd-privat ist (Idee 1)
  // oder der User dem Termin nicht zugeordnet ist
  const editable = canModifyEvent(ev);
  const editBtn  = document.querySelector('#sheet-event-detail .hdr-actions');
  if (editBtn) editBtn.style.visibility = editable ? '' : 'hidden';
  renderDetailBackground(ev);   // v48

  const hidden = isPrivateForOthers(ev);
  const ownPrivIcon = (ev.privateMemberId && !hidden) ? '🔒 ' : '';
  const titleDisp = hidden ? '🔒 Privat' : `${icon}${ownPrivIcon}${ev.title}`;
  let html = `<div class="detail-color-bar" style="background:${bg}"></div>`;
  html += `<div class="detail-title">${titleDisp}</div>`;

  // Date row
  // #2: Bei Geburtstagen den KOMMENDEN Geburtstag (nächste Jahresinstanz) mit
  // korrektem Wochentag zeigen — nicht das Geburtsdatum/-jahr, dessen Wochentag
  // in der Vergangenheit liegt. Im Kalender ist das schon korrekt (Jahres-Instanz).
  let dateRangeLabel;
  if (ev.type === 'geburtstag') {
    const todayD = parseDate(today());
    const base = parseDate(ev._originalDate || ev.date);
    let next = new Date(todayD.getFullYear(), base.getMonth(), base.getDate());
    if (next < todayD) next = new Date(todayD.getFullYear() + 1, base.getMonth(), base.getDate());
    dateRangeLabel = `${DE_WEEKDAYS[next.getDay()]}, ${next.getDate()}. ${DE_MONTHS[next.getMonth()]}`;
  } else {
    dateRangeLabel = (ev.endDate && ev.endDate !== ev.date)
      ? `${formatDisplay(ev.date)} – ${formatDisplay(ev.endDate)}`
      : formatDisplay(detailEventDate);
  }
  html += `<div class="detail-meta-row">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
    ${dateRangeLabel}
  </div>`;

  // Pt 25.a: birthday age + note
  if (ev.type === 'geburtstag') {
    const birthDateStr = ev._originalDate || ev.date;
    const thisYear = new Date().getFullYear();
    const age = calcAge(ev.date, thisYear);
    if (age != null && age > 0) {
      html += `<div class="detail-meta-row">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M6 20v-2a6 6 0 0 1 12 0v2"/></svg>
        Wird ${age} Jahre
      </div>`;
    }
    if (ev.description) {
      html += `<div class="detail-meta-row">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        ${ev.description}
      </div>`;
    }
  }

  // Time
  if (ev.startTime) {
    html += `<div class="detail-meta-row">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      ${ev.startTime}${ev.endTime ? ' – ' + ev.endTime : ''}
    </div>`;
  }

  // Pt 25.b: todo endDate
  if (ev.type === 'todo' && ev.endDate) {
    html += `<div class="detail-meta-row">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="14" x2="16" y2="14"/></svg>
      Fällig: ${formatDisplay(ev.endDate)}
    </div>`;
  }

  // Location (Idee 1: bei fremd-privat ausblenden)
  const locDisp = displayLocation(ev);
  if (locDisp) {
    html += `<div class="detail-meta-row">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
      <span class="detail-loc-text">${locDisp}</span>
      <span class="detail-loc-actions">
        <button type="button" class="detail-loc-btn" id="detail-loc-copy" onclick="App.copyDetailLocation()">Kopieren</button>
        <button type="button" class="detail-loc-btn" onclick="App.openDetailLocationInMaps()">Karte</button>
      </span>
    </div>`;
  }

  // Recurring
  if (ev.recurring && ev.recurring.type !== 'none') {
    html += `<div class="detail-meta-row">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-6.59"/></svg>
      ${formatRecurringLabel(ev.recurring)}
    </div>`;
  }

  // Members
  const members = (ev.memberIds || []);
  if (members.length > 0) {
    const chips = members[0] === 'all'
      ? '<span class="member-chip" style="background:#4361ee">Alle</span>'
      : members.map(mid => {
          const m = getMember(mid);
          return m ? `<span class="member-chip" style="background:${m.color}">${getMemberAvatar(m,'sm')}<span style="margin-left:4px">${m.name}</span></span>` : '';
        }).join('');
    html += `<div class="detail-members-section">
      <div class="detail-members-label">Personen</div>
      <div class="event-card-members">${chips}</div>
    </div>`;
  }

  // Pt 25.b: todo/termin description/note (Idee 1: bei fremd-privat ausblenden)
  const descDisp2 = displayDescription(ev);
  if (descDisp2 && ev.type !== 'geburtstag') {
    html += `<div style="margin-top:14px;padding:12px;background:var(--bg);border-radius:8px;font-size:.9rem;color:var(--text-2);white-space:pre-wrap">${descDisp2}</div>`;
  }

  // Todo status
  if (ev.type === 'todo') {
    html += `<div style="margin-top:14px">
      <button style="display:flex;align-items:center;gap:8px;color:${ev.completed?'var(--success)':'var(--text-2)'};font-size:.95rem;padding:10px;background:var(--bg);border-radius:8px;width:100%"
              onclick="App.toggleTodoFromDetail('${ev.id}')">
        <span>${ev.completed ? '✅ Erledigt' : '○ Als erledigt markieren'}</span>
      </button>
    </div>`;
  }

  // v44 Multikalender: in anderen Kalender kopieren (nicht bei fremd-privaten Einträgen)
  if (!isPrivateForOthers(ev) && getFamilyList().some(f => f.id !== state.familyId)) {
    html += `<button class="btn-add-dashed" style="margin-top:14px" onclick="App.openCopyEvent()">⧉ In anderen Kalender kopieren</button>`;
  }

  // Erstell-Vermerk + Hinweis auf fehlende Änderungsrechte, ganz unten
  const createdLine = formatCreatedLine(ev);
  const lockedLine = (!editable && canEditEvent(ev))
    ? (isCreatorOnlyEvent(ev)
        ? 'Nur der Ersteller kann diesen Termin ändern oder löschen.'
        : 'Nur zugeordnete Personen können diesen Termin ändern oder löschen.')
    : '';
  if (createdLine || lockedLine) {
    html += `<div class="detail-created">${[createdLine, lockedLine].filter(Boolean).join('<br>')}</div>`;
  }

  html += '<div class="sheet-spacer"></div>';
  setHTML('event-detail-body', html);
  openSheet('sheet-event-detail');
}

// „Erstellt am 23.10.2026, 14:12 Uhr von Marco" — Altbestand hat oft keinen Ersteller
// und (wenn je bearbeitet) auch kein createdAt mehr; dann nur das Vorhandene bzw. nichts.
function formatCreatedLine(ev) {
  const d = ev.createdAt?.toDate ? ev.createdAt.toDate() : null;
  const name = getMember(ev.createdBy?.memberId)?.name || '';
  const pad = n => String(n).padStart(2, '0');
  const when = d ? `am ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())} Uhr` : '';
  if (!when && !name) return '';
  return ['Erstellt', when, name ? `von ${name}` : ''].filter(Boolean).join(' ');
}

function editCurrentEvent() {
  if (!detailEventId) return;
  const ev = state.events.find(e => e.id === detailEventId);
  // Idee 1: defensiver Edit-Schutz für fremde private Termine
  if (ev && !canModifyEvent(ev)) {
    alert(modifyDeniedMessage(ev, 'ändern'));
    return;
  }
  closeSheet('sheet-event-detail');
  setTimeout(() => openEditEvent(detailEventId, detailEventDate), 350);
}

function deleteCurrentEvent() {
  if (!detailEventId) return;
  const ev = state.events.find(e => e.id === detailEventId);
  if (!ev) return;
  // Idee 1: defensiver Delete-Schutz
  if (!canModifyEvent(ev)) {
    alert(modifyDeniedMessage(ev, 'löschen'));
    return;
  }

  if (ev.recurring && ev.recurring.type !== 'none') {
    // Idee 3: Wiederkehrende Todos haben keinen one/following/all-Scope —
    // Löschen beendet die Kette komplett. Termine zeigen weiterhin das Sheet.
    if (ev.type === 'todo') {
      if (confirm(`Wiederkehrendes Todo "${displayTitle(ev)}" komplett löschen?`)) {
        commitWrite(dbDeleteEvent(detailEventId)).then(() => closeSheet('sheet-event-detail'));
      }
      return;
    }
    state.editingEventData = { id: detailEventId, date: detailEventDate };
    state.recurringAction = 'delete';
    document.getElementById('recurring-action-title').textContent = 'Serientermin löschen';
    document.getElementById('recurring-action-question').textContent = 'Welche Termine sollen gelöscht werden?';
    closeSheet('sheet-event-detail');
    openSheet('sheet-recurring-action');
    return;
  }

  if (confirm(`"${displayTitle(ev)}" löschen?`)) {
    commitWrite(dbDeleteEvent(detailEventId)).then(() => closeSheet('sheet-event-detail'));
  }
}

async function applyRecurringAction(scope) {
  closeSheet('sheet-recurring-action');
  const action = state.recurringAction;
  const evId = state.editingEventData?.id || state.editingEventId;
  const ev = state.events.find(e => e.id === evId);
  if (!ev) return;
  if (!canModifyEvent(ev)) {
    alert(modifyDeniedMessage(ev, action === 'delete' ? 'löschen' : 'ändern'));
    return;
  }
  // Abgespaltene Serienteile sind derselbe Termin → Erstell-Vermerk des Originals erben
  const inherited = {};
  if (ev.createdAt) inherited.createdAt = ev.createdAt;
  if (ev.createdBy) inherited.createdBy = ev.createdBy;

  if (action === 'delete') {
    const instanceDate = state.editingEventData?.date;
    if (scope === 'one') {
      await commitWrite(dbAddException(evId, instanceDate));
    } else if (scope === 'following') {
      const endDate = fmt(addDays(parseDate(instanceDate), -1));
      await commitWrite(db.collection('families').doc(state.familyId).collection('events').doc(evId)
        .update({ 'recurring.endDate': endDate }));
    } else {
      await commitWrite(dbDeleteEvent(evId));
    }
  } else if (action === 'edit') {
    const newData = state.editingEventData;
    if (scope === 'all') {
      await commitWrite(dbSaveEvent(newData));
    } else if (scope === 'one') {
      await commitWrite(dbAddException(evId, newData.date));
      const { id: _, ...rest } = { ...newData, ...inherited };
      rest.recurring = { type: 'none' };
      await commitWrite(dbSaveEvent(rest));
    } else {
      const endDate = fmt(addDays(parseDate(newData.date), -1));
      await commitWrite(db.collection('families').doc(state.familyId).collection('events').doc(evId)
        .update({ 'recurring.endDate': endDate }));
      const { id: _, ...rest } = { ...newData, ...inherited };
      await commitWrite(dbSaveEvent(rest));
    }
  }

  state.recurringAction = null;
  state.editingEventData = null;
}

// Idee 3: Recurring-Todo erledigen — Original wandert, erledigte Instanz als Standalone-Doc.
// v44: instanceDate = Datum der angeklickten Instanz (z.B. aus der Tagesansicht).
// Liegt es NACH dem aktuellen Kettendatum (ältere Instanzen noch offen), wird nur genau
// diese Instanz erledigt (Standalone-Doc + Ausnahme in der Kette) — vorher wurde
// fälschlich die älteste offene Instanz erledigt und die angeklickte blieb stehen.
async function advanceRecurringTodo(ev, instanceDate) {
  const evRef = db.collection('families').doc(state.familyId).collection('events').doc(ev.id);
  const completedBase = (date) => {
    const { id: _id, ...rest } = ev;
    const d = { ...rest, date, recurring: { type: 'none' }, completed: true,
                completedAt: firebase.firestore.FieldValue.serverTimestamp() };
    delete d.assignNotifyPending;
    delete d.assignNotify;
    if (ev.endDate) {
      const diff = Math.round((parseDate(ev.endDate) - parseDate(ev.date)) / 86400000);
      d.endDate = fmt(addDays(parseDate(date), diff));
    }
    return d;
  };

  if (instanceDate && instanceDate > ev.date) {
    await commitWrite(dbSaveEvent(completedBase(instanceDate)));
    await commitWrite(evRef.update({
      'recurring.exceptions': firebase.firestore.FieldValue.arrayUnion(instanceDate),
    }));
    return;
  }

  const nextDate = nextRecurringDate(ev);

  if (!nextDate) {
    // Letzte Instanz der Kette — nur completed markieren, kein Doc-Splitting.
    return commitWrite(db.collection('families').doc(state.familyId).collection('events')
      .doc(ev.id).update({
        completed: true,
        completedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }));
  }

  // 1) Standalone-Erledigt-Doc anlegen (Kopie ohne Recurring-Bindung)
  const { id: _id, ...rest } = ev;
  const completedDoc = {
    ...rest,
    date: ev.date,
    recurring: { type: 'none' },
    completed: true,
    completedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };
  // exceptions des Originals nicht mit kopieren — gehören zur Kette, nicht zur Einzelinstanz
  delete completedDoc.recurring.exceptions;
  // Zuweisungs-Push gehört zur ursprünglichen Anlage, nicht zur erledigten Folgeinstanz
  delete completedDoc.assignNotifyPending;
  delete completedDoc.assignNotify;

  // 2) Original-Doc auf die nächste Instanz weiterschieben
  const update = { date: nextDate };
  if (ev.endDate) {
    const oldStart = parseDate(ev.date);
    const oldEnd = parseDate(ev.endDate);
    const diffDays = Math.round((oldEnd - oldStart) / 86400000);
    update.endDate = fmt(addDays(parseDate(nextDate), diffDays));
  }
  // v44: übersprungene Ausnahmen (bereits einzeln erledigte Instanzen) zwischen altem und
  // neuem Datum aus der Kette entfernen und bei count mitzählen.
  const exc = (ev.recurring && ev.recurring.exceptions) || [];
  const skipped = exc.filter(d => d > ev.date && d < nextDate);
  if (exc.length) update['recurring.exceptions'] = exc.filter(d => d >= nextDate);
  if (ev.recurring && ev.recurring.count != null) {
    update['recurring.count'] = Math.max(0, ev.recurring.count - 1 - skipped.length);
  }

  await commitWrite(dbSaveEvent(completedDoc));
  await commitWrite(evRef.update(update));
}

// #1: Optische Belohnung beim Erledigen — Häkchen-Pop + grüne Welle, als transientes
// Overlay an der Klick-Position (überlebt das Neu-Rendern der Liste).
function celebrateTodo(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return;
  const r = el.getBoundingClientRect();
  const burst = document.createElement('div');
  burst.className = 'todo-celebrate';
  burst.style.left = (r.left + r.width / 2) + 'px';
  burst.style.top  = (r.top + r.height / 2) + 'px';
  burst.innerHTML = '<div class="tc-ring"></div><div class="tc-ring tc-ring2"></div><div class="tc-check">✓</div>';
  document.body.appendChild(burst);
  setTimeout(() => burst.remove(), 800);
}

async function toggleTodo(id, e, instanceDate) {
  if (e) e.stopPropagation();
  const ev = state.events.find(e2 => e2.id === id);
  if (!ev) return;
  // Idee 1: fremd-private Todos darf niemand außer dem Ersteller togglen
  if (!canEditEvent(ev)) return;

  // #1: Belohnung nur beim Erledigen (nicht beim Wieder-Öffnen); Element synchron erfassen
  if (!ev.completed && e) celebrateTodo(e.currentTarget);

  const isRecurringActive = ev.type === 'todo' && !ev.completed
    && ev.recurring && ev.recurring.type !== 'none';
  if (isRecurringActive) {
    return advanceRecurringTodo(ev, instanceDate);
  }

  const update = ev.completed
    ? { completed: false, completedAt: firebase.firestore.FieldValue.delete() }
    : { completed: true,  completedAt: firebase.firestore.FieldValue.serverTimestamp() };
  await commitWrite(db.collection('families').doc(state.familyId).collection('events')
    .doc(id).update(update));
}

async function toggleTodoFromDetail(id) {
  const ev = state.events.find(e => e.id === id);
  if (!ev) return;
  if (!canEditEvent(ev)) return;

  const isRecurringActive = ev.type === 'todo' && !ev.completed
    && ev.recurring && ev.recurring.type !== 'none';
  if (isRecurringActive) {
    await advanceRecurringTodo(ev, detailEventDate);
    closeSheet('sheet-event-detail');
    return;
  }

  const update = ev.completed
    ? { completed: false, completedAt: firebase.firestore.FieldValue.delete() }
    : { completed: true,  completedAt: firebase.firestore.FieldValue.serverTimestamp() };
  await commitWrite(db.collection('families').doc(state.familyId).collection('events')
    .doc(id).update(update));
  closeSheet('sheet-event-detail');
}

// ════════════════════════════════════════════════════════════════
//  Pt 9: ICAL IMPORT
// ════════════════════════════════════════════════════════════════

function parseICS(text) {
  const events = [];
  const vevents = text.replace(/\r\n /g, '').replace(/\r\n\t/g, '').split('BEGIN:VEVENT').slice(1);

  for (const block of vevents) {
    const get = (key) => {
      const rx = new RegExp(`${key}[^:\n]*:([^\r\n]+)`);
      const m = block.match(rx);
      return m ? m[1].trim() : null;
    };

    const dtstartRaw = get('DTSTART');
    if (!dtstartRaw) continue;

    const dtParse = (raw) => {
      const clean = raw.replace(/[TZtz]/g, ' ').trim().replace(/\s+/, ' ');
      const d = clean.replace(/-/g, '');
      const date = `${d.substr(0,4)}-${d.substr(4,2)}-${d.substr(6,2)}`;
      const time = d.length > 8 ? `${d.substr(9,2)}:${d.substr(11,2)}` : null;
      return { date, time };
    };

    const start  = dtParse(dtstartRaw);
    const dtendRaw = get('DTEND');
    let endDate = null, endTime = null;
    if (dtendRaw) {
      const end = dtParse(dtendRaw);
      endTime = end.time;
      if (end.date !== start.date) {
        // All-day DTEND is exclusive (day after), subtract one
        if (!end.time) {
          const ed = addDays(parseDate(end.date), -1);
          endDate = fmt(ed);
          if (endDate === start.date) endDate = null;
        } else {
          endDate = end.date;
        }
      }
    }

    const rrule = get('RRULE');
    let recurring = { type: 'none' };
    if (rrule) {
      const freq     = (rrule.match(/FREQ=(\w+)/)?.[1] || '').toLowerCase();
      const interval = parseInt(rrule.match(/INTERVAL=(\d+)/)?.[1] || '1');
      const untilRaw = rrule.match(/UNTIL=(\d{8})/)?.[1];
      const countN   = parseInt(rrule.match(/COUNT=(\d+)/)?.[1] || '0');
      const freqMap  = { daily:'daily', weekly:'weekly', monthly:'monthly', yearly:'yearly' };
      if (freqMap[freq]) {
        recurring = { type: freqMap[freq], interval };
        if (untilRaw) recurring.endDate = `${untilRaw.substr(0,4)}-${untilRaw.substr(4,2)}-${untilRaw.substr(6,2)}`;
        if (countN)   recurring.count = countN;
      }
    }

    const clean = (s) => (s || '').replace(/\\n/g,' ').replace(/\\,/g,',').replace(/\\;/g,';').trim();

    events.push({
      type:       'termin',
      title:      clean(get('SUMMARY')) || 'Importierter Termin',
      date:       start.date,
      endDate:    endDate,
      startTime:  start.time,
      endTime:    endTime,
      location:   clean(get('LOCATION')) || null,
      description:clean(get('DESCRIPTION')) || null,
      memberIds:  ['all'],
      recurring,
      completed:  false,
    });
  }
  return events;
}

async function importICSFromInput(evt) {
  const file = evt.target.files?.[0];
  if (!file) return;
  const statusEl = document.getElementById('ical-import-status');
  if (statusEl) statusEl.classList.add('hidden');
  try {
    const text = await file.text();
    const events = parseICS(text);
    evt.target.value = '';
    if (events.length === 0) {
      if (statusEl) {
        statusEl.textContent = 'Keine Termine in der Datei gefunden';
        statusEl.classList.remove('hidden');
        setTimeout(() => statusEl.classList.add('hidden'), 4000);
      }
      return;
    }
    state.icalPending = events;
    openIcalImportSheet(events);
  } catch (e) {
    if (statusEl) {
      statusEl.textContent = 'Fehler beim Lesen der Datei';
      statusEl.classList.remove('hidden');
      setTimeout(() => statusEl.classList.add('hidden'), 4000);
    }
  }
}

function openIcalImportSheet(events) {
  const info = document.getElementById('ical-import-info');
  if (info) info.textContent = `${events.length} Termin${events.length === 1 ? '' : 'e'} gefunden. Wähle Personen für die Zuordnung — Standard: Alle.`;
  renderIcalMembersSelector(['all']);
  openSheet('sheet-ical-import');
}

function renderIcalMembersSelector(selectedIds) {
  const members = state.family?.members || [];
  const isAll = selectedIds.length === 0 || selectedIds[0] === 'all';
  let html = '';
  html += `<button type="button" class="member-chip-select${isAll ? ' checked' : ''}" id="ical-check-all"
      style="--chip-color:#4361ee" onclick="App.toggleIcalAllMembers()">
    <span class="mcs-avatar" style="background:#4361ee">A</span>
    <span class="mcs-name">Alle</span>
  </button>`;
  for (const m of members) {
    const sel = !isAll && selectedIds.includes(m.id);
    html += `<button type="button" class="member-chip-select${sel ? ' checked' : ''}" id="ical-check-${m.id}"
        style="--chip-color:${m.color}" onclick="App.toggleIcalMember('${m.id}')">
      ${getMemberAvatar(m,'sm')}
      <span class="mcs-name">${m.name}</span>
    </button>`;
  }
  setHTML('ical-members-selector', html);
}

function toggleIcalAllMembers() {
  const allCheck = document.getElementById('ical-check-all');
  if (!allCheck) return;
  const wasAll = allCheck.classList.contains('checked');
  if (!wasAll) {
    allCheck.classList.add('checked');
    (state.family?.members || []).forEach(m => {
      const el = document.getElementById(`ical-check-${m.id}`);
      if (el) el.classList.remove('checked');
    });
  }
}

function toggleIcalMember(id) {
  const el = document.getElementById(`ical-check-${id}`);
  if (!el) return;
  const allCheck = document.getElementById('ical-check-all');
  if (allCheck) allCheck.classList.remove('checked');
  el.classList.toggle('checked');
  const anySelected = (state.family?.members || []).some(m => {
    const c = document.getElementById(`ical-check-${m.id}`);
    return c && c.classList.contains('checked');
  });
  if (!anySelected && allCheck) allCheck.classList.add('checked');
}

function getIcalSelectedMemberIds() {
  const allCheck = document.getElementById('ical-check-all');
  if (allCheck && allCheck.classList.contains('checked')) return ['all'];
  const members = state.family?.members || [];
  const ids = members.filter(m => {
    const el = document.getElementById(`ical-check-${m.id}`);
    return el && el.classList.contains('checked');
  }).map(m => m.id);
  return ids.length > 0 ? ids : ['all'];
}

async function confirmIcalImport() {
  const events = state.icalPending || [];
  const statusEl = document.getElementById('ical-import-status');
  if (events.length === 0) { closeSheet('sheet-ical-import'); return; }
  const memberIds = getIcalSelectedMemberIds();
  closeSheet('sheet-ical-import');
  if (statusEl) {
    statusEl.textContent = 'Importiere...';
    statusEl.classList.remove('hidden');
  }
  let count = 0;
  for (const ev of events) {
    try { await dbSaveEvent({ ...ev, memberIds }); count++; } catch {}
  }
  state.icalPending = null;
  if (statusEl) {
    statusEl.textContent = `✓ ${count} Termin${count === 1 ? '' : 'e'} importiert`;
    setTimeout(() => statusEl.classList.add('hidden'), 4000);
  }
}

function cancelIcalImport() {
  state.icalPending = null;
  closeSheet('sheet-ical-import');
}

// ════════════════════════════════════════════════════════════════
//  EXCEL-EXPORT (nur Termine)
// ════════════════════════════════════════════════════════════════

// SheetJS lazy-load (~250 KB, nur beim ersten Export)
let _xlsxLibPromise = null;
function loadXlsxLib() {
  if (_xlsxLibPromise) return _xlsxLibPromise;
  _xlsxLibPromise = new Promise((resolve, reject) => {
    if (window.XLSX) return resolve(window.XLSX);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.mini.min.js';
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => { _xlsxLibPromise = null; reject(new Error('Excel-Bibliothek konnte nicht geladen werden')); };
    document.head.appendChild(s);
  });
  return _xlsxLibPromise;
}

function initExportRange() {
  const y = new Date().getFullYear();
  const from = document.getElementById('export-from');
  const to   = document.getElementById('export-to');
  if (from && !from.value) from.value = `${y}-01-01`;
  if (to && !to.value)     to.value   = `${y}-12-31`;
}

// Excel-Datumswert (Tage seit 30.12.1899) — ohne Zeitzonen-Umrechnung
function excelDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
}

// Eine Zeile pro Vorkommen im Zeitraum: Serien werden aufgelöst,
// mehrtägige Termine bleiben eine Zeile (von–bis). Fremd-private nur als „🔒 Privat".
function buildExportRows(fromStr, toStr) {
  const rangeStart = parseDate(fromStr);
  const rangeEnd   = parseDate(toStr);
  const rows = [];
  for (const ev of state.events) {
    if ((ev.type || 'termin') !== 'termin') continue;
    const isSeries = ev.recurring && ev.recurring.type !== 'none';
    let instances;
    if (isSeries) {
      instances = expandEvent(ev, rangeStart, rangeEnd).map(i => ({ date: i.date, endDate: i.date }));
    } else {
      const end = ev.endDate && ev.endDate > ev.date ? ev.endDate : ev.date;
      instances = (ev.date <= toStr && end >= fromStr) ? [{ date: ev.date, endDate: end }] : [];
    }
    const ids = ev.memberIds || [];
    const persons = (ids.length === 0 || ids[0] === 'all')
      ? 'Alle'
      : ids.map(id => getMember(id)?.name).filter(Boolean).join(', ');
    for (const inst of instances) {
      rows.push({
        date: inst.date,
        endDate: inst.endDate,
        weekday: DE_WEEKDAYS[parseDate(inst.date).getDay()],
        from: ev.startTime || 'ganztägig',
        to: ev.startTime ? (ev.endTime || '') : '',
        title: displayTitle(ev),
        persons,
        location: displayLocation(ev),
        description: displayDescription(ev),
        recurring: isSeries ? formatRecurringLabel(ev.recurring) : '',
        private: ev.privateMemberId ? 'ja' : '',
        sortTime: ev.startTime || '',
      });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.sortTime.localeCompare(b.sortTime) || a.title.localeCompare(b.title));
  return rows;
}

let _pendingExportFile = null;

async function exportTermine() {
  const statusEl = document.getElementById('export-status');
  const btn = document.getElementById('btn-export');
  const setStatus = (html, isError) => {
    if (!statusEl) return;
    statusEl.innerHTML = html;
    statusEl.style.color = isError ? 'var(--danger)' : '';
    statusEl.classList.remove('hidden');
  };
  initExportRange();
  const fromStr = document.getElementById('export-from').value;
  const toStr   = document.getElementById('export-to').value;
  if (fromStr > toStr) { setStatus('„Von" liegt nach „Bis".', true); return; }

  if (btn) { btn.disabled = true; btn.textContent = 'Exportiert…'; }
  try {
    const XLSX = await loadXlsxLib();
    const rows = buildExportRows(fromStr, toStr);
    const header = ['Datum von', 'Datum bis', 'Wochentag', 'Uhrzeit von', 'Uhrzeit bis', 'Titel',
                    'Personen', 'Ort', 'Beschreibung', 'Wiederholung', 'Privat'];
    const aoa = [header, ...rows.map(r => [
      excelDate(r.date), excelDate(r.endDate), r.weekday, r.from, r.to, r.title,
      r.persons, r.location, r.description, r.recurring, r.private,
    ])];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    for (let i = 1; i <= rows.length; i++) {
      for (const c of [0, 1]) {
        const cell = ws[XLSX.utils.encode_cell({ r: i, c })];
        if (cell) cell.z = 'dd.mm.yyyy';
      }
    }
    ws['!cols'] = [12, 12, 11, 11, 11, 32, 22, 22, 40, 22, 7].map(wch => ({ wch }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: header.length - 1 } }) };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Termine');
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });

    const name = `Familienkalender_Termine_${fromStr.replace(/-/g, '')}-${toStr.replace(/-/g, '')}.xlsx`;
    const file = new File([buf], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const label = `${rows.length} Termin${rows.length === 1 ? '' : 'e'}`;

    if (isMobileDevice() && navigator.canShare && navigator.canShare({ files: [file] })) {
      _pendingExportFile = file;
      try {
        await navigator.share({ files: [file], title: name });
        setStatus(`✓ ${label} exportiert`);
      } catch (e) {
        if (e.name === 'AbortError') { setStatus(`${label} bereit — Teilen abgebrochen`); return; }
        // iOS: Teilen nach dem Laden der Bibliothek ohne „frischen" Tap blockiert → zweiter Tap
        setStatus(`${label} bereit. <button class="btn-text" onclick="App.sharePendingExport()">Datei teilen</button>`);
      }
      return;
    }
    downloadFile(file);
    setStatus(`✓ ${label} exportiert`);
  } catch (e) {
    setStatus('Fehler: ' + e.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Als Excel exportieren (.xlsx)'; }
  }
}

async function sharePendingExport() {
  if (!_pendingExportFile) return;
  try {
    await navigator.share({ files: [_pendingExportFile], title: _pendingExportFile.name });
  } catch (e) {
    if (e.name !== 'AbortError') downloadFile(_pendingExportFile);
  }
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ════════════════════════════════════════════════════════════════
//  NAVIGATION
// ════════════════════════════════════════════════════════════════

function setView(view) {
  state.currentView = view;
  document.querySelectorAll('.view-tab').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('view-monat').classList.toggle('hidden', view !== 'monat');
  document.getElementById('view-woche').classList.toggle('hidden', view !== 'woche');
  document.getElementById('view-tag').classList.toggle('hidden', view !== 'tag');

  if (state.selectedDay && view !== 'monat') {
    hideEl('day-detail-panel');
    state.selectedDay = null;
  }
  renderCalendar();
}

// Task 2: Im Handy-Querformat Navigation (Ansichts-Tabs/Personenfilter/Bottom-Nav)
// ein-/ausklappen. Wirkt nur innerhalb der Landscape-Media-Query; in Portrait/Desktop
// ist die Klasse inert. Chevron im Header dreht sich je nach Zustand.
function toggleLandscapeNav() {
  document.body.classList.toggle('ls-nav-collapsed');
  restorePersonFilterScroll(); // #8
}

function setTab(tab) {
  state.currentTab = tab;
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.add('hidden'));
  showEl(`tab-${tab}`);

  const showViewTabs = tab === 'kalender';
  document.getElementById('view-tabs').classList.toggle('hidden', !showViewTabs);

  // Monatsnavigation (Pfeile + Datumstitel) nur im Kalender-Tab anzeigen
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const titleBtn = document.querySelector('.header-title-btn');
  if (btnPrev) btnPrev.style.display = showViewTabs ? '' : 'none';
  if (btnNext) btnNext.style.display = showViewTabs ? '' : 'none';
  if (titleBtn) titleBtn.style.display = showViewTabs ? '' : 'none';

  if (tab === 'kalender') renderCalendar();
  else if (tab === 'todos') renderTodos();
  else if (tab === 'geburtstage') renderBirthdays();
  else if (tab === 'einstellungen') renderSettings();
  restorePersonFilterScroll(); // #8
}

function navigatePrev() {
  const d = state.currentDate;
  if (state.currentView === 'monat') {
    state.currentDate = new Date(d.getFullYear(), d.getMonth()-1, 1);
  } else if (state.currentView === 'woche') {
    state.currentDate = addDays(d, -7);
  } else {
    state.currentDate = addDays(d, -1);
  }
  renderCalendar();
}

function navigateNext() {
  const d = state.currentDate;
  if (state.currentView === 'monat') {
    state.currentDate = new Date(d.getFullYear(), d.getMonth()+1, 1);
  } else if (state.currentView === 'woche') {
    state.currentDate = addDays(d, 7);
  } else {
    state.currentDate = addDays(d, 1);
  }
  renderCalendar();
}

// Letzte Ansicht merken: nur bewusste Klicks auf die Tag/Woche/Monat-Buttons
// (App.setView) werden gespeichert — goToDay (Wochenkopf) und Push-Öffnen nicht.
const LAST_VIEW_KEY = 'lastCalendarView';
const VALID_VIEWS = ['tag', 'woche', 'monat'];
function selectView(view) {
  try { localStorage.setItem(LAST_VIEW_KEY, view); } catch (e) {}
  setView(view);
}
function getSavedView() {
  try {
    const v = localStorage.getItem(LAST_VIEW_KEY);
    return VALID_VIEWS.includes(v) ? v : null;
  } catch (e) { return null; }
}

function goToToday() {
  state.currentDate = new Date();
  renderCalendar();
}

function goToDay(dateStr) {
  state.currentDate = parseDate(dateStr);
  setView('tag');
}

function selectDay(dateStr) {
  if (state.selectedDay === dateStr) {
    hideEl('day-detail-panel');
    state.selectedDay = null;
    renderMonthView();
    return;
  }
  state.selectedDay = dateStr;
  renderMonthView();
  renderDayPanel(dateStr);
}

function closeDayPanel() {
  state.selectedDay = null;
  hideEl('day-detail-panel');
  renderMonthView();
}

function setTodoFilter(filter) {
  state.todoFilter = filter;
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === filter));
  renderTodos();
}

// ════════════════════════════════════════════════════════════════
//  PAIRING
// ════════════════════════════════════════════════════════════════

function openPairing() {
  setHTML('pairing-code-big', formatCode(state.familyId) || '------');
  openSheet('sheet-pairing');
}

async function copyFamilyCode() {
  try {
    await navigator.clipboard.writeText(state.familyId);
    const btn = document.querySelector('#sheet-pairing .btn-secondary');
    if (btn) { btn.textContent = 'Kopiert! ✓'; setTimeout(() => btn.textContent = 'Code kopieren', 2000); }
  } catch {
    alert('Code: ' + formatCode(state.familyId));
  }
}

async function copyFamilyUrl() {
  const url = 'https://hermannmarco.github.io/Familienkalender/';
  const btn = document.querySelectorAll('#sheet-pairing .btn-secondary')[1];
  try {
    await navigator.clipboard.writeText(url);
    if (btn) { btn.textContent = 'Kopiert! ✓'; setTimeout(() => btn.textContent = 'URL kopieren', 2000); }
  } catch {
    alert('URL: ' + url);
  }
}

// Ort aus Termin-Detail kopieren / in Navigation öffnen
function getDetailLocation() {
  const ev = state.events.find(e => e.id === detailEventId);
  return ev ? displayLocation(ev).trim() : '';
}

async function copyDetailLocation() {
  const loc = getDetailLocation();
  if (!loc) return;
  const btn = document.getElementById('detail-loc-copy');
  try {
    await navigator.clipboard.writeText(loc);
    if (btn) { btn.textContent = 'Kopiert ✓'; setTimeout(() => btn.textContent = 'Kopieren', 2000); }
  } catch {
    prompt('Ort kopieren:', loc);
  }
}

function openDetailLocationInMaps() {
  const loc = getDetailLocation();
  if (!loc) return;
  const q = encodeURIComponent(loc);
  // Android: geo:-Intent → Auswahl der installierten Navi-App (Google Maps, Waze, …)
  // iPhone/PC: Google-Maps-Universal-Link (öffnet App falls installiert, sonst Browser)
  if (/android/i.test(navigator.userAgent)) {
    location.href = `geo:0,0?q=${q}`;
  } else {
    window.open(`https://www.google.com/maps/search/?api=1&query=${q}`, '_blank', 'noopener');
  }
}

function confirmLeave() {
  const name = state.family?.name ? `„${state.family.name}“` : 'diesem Kalender';
  if (confirm(`Dieses Gerät von ${name} trennen? Der Kalender wird nicht gelöscht.`)) {
    if (state.unsubFamily) state.unsubFamily();
    if (state.unsubEvents) state.unsubEvents();
    leaveCurrentFamilyAndReload();
  }
}

// ════════════════════════════════════════════════════════════════
//  PHASE 2: PAIRING (UID-basierter Zugriff via allowedUids)
// ════════════════════════════════════════════════════════════════

// Firebase-Auth-UIDs sind 28-stellige alphanumerische Strings.
function isValidUid(s) {
  return typeof s === 'string' && /^[A-Za-z0-9]{20,40}$/.test(s.trim());
}

let _pairingPollTimer = null;
let _pairingFamilyId  = null;

function showPairingPending(familyId) {
  _pairingFamilyId = familyId;
  // Listener stoppen, falls einer aus dem alten startApp-Pfad noch läuft.
  if (state.unsubFamily) { state.unsubFamily(); state.unsubFamily = null; }
  if (state.unsubEvents) { state.unsubEvents(); state.unsubEvents = null; }

  hideEl('screen-loading');
  hideEl('screen-setup');
  hideEl('screen-pin');
  hideEl('screen-app');
  showEl('screen-pairing-pending');

  const uidEl  = document.getElementById('pairing-pending-uid');
  const codeEl = document.getElementById('pairing-pending-code');
  if (uidEl)  uidEl.textContent  = state.uid || '(keine UID — Auth fehlgeschlagen)';
  if (codeEl) codeEl.textContent = formatCode(familyId) || '';

  renderPairingPendingQR();

  if (_pairingPollTimer) clearInterval(_pairingPollTimer);
  _pairingPollTimer = setInterval(() => pollPairingAccess(familyId), 3000);
}

async function pollPairingAccess(familyId) {
  if (!state.uid) return;
  try {
    const doc = await db.collection('families').doc(familyId).get();
    if (!doc.exists) return;
    const allowed = doc.data().allowedUids || [];
    if (allowed.includes(state.uid)) {
      clearInterval(_pairingPollTimer);
      _pairingPollTimer = null;
      hideEl('screen-pairing-pending');
      const familyData = doc.data();
      state.family = { id: familyId, ...familyData };
      localStorage.setItem('familyId', familyId);
      if (familyData.pinHash && isPinExpired()) {
        showPinPrompt('Bitte PIN eingeben', () => startApp(familyId));
      } else {
        startApp(familyId);
      }
    }
  } catch (e) {
    // permission-denied weiterhin → ignorieren, wir warten.
  }
}

async function copyOwnUid() {
  if (!state.uid) return;
  try {
    await navigator.clipboard.writeText(state.uid);
    const btn = document.getElementById('btn-copy-own-uid');
    if (btn) { btn.textContent = 'Kopiert ✓'; setTimeout(() => btn.textContent = 'UID kopieren', 2000); }
  } catch {
    alert('UID:\n' + state.uid);
  }
}

function leaveFromPairing() {
  const others = getFamilyList().filter(f => f.id !== _pairingFamilyId);
  const msg = others.length
    ? `Pairing abbrechen und zurück zu „${others[0].name || 'Kalender'}“?`
    : 'Pairing abbrechen und zurück zur Familienauswahl?';
  if (confirm(msg)) {
    if (_pairingPollTimer) { clearInterval(_pairingPollTimer); _pairingPollTimer = null; }
    leaveCurrentFamilyAndReload(_pairingFamilyId);
  }
}

// QR-Lib lazy-load (~5 KB, gstatic-Cache → nach 1× online verfügbar)
let _qrLibPromise = null;
function loadQrLib() {
  if (_qrLibPromise) return _qrLibPromise;
  _qrLibPromise = new Promise((resolve, reject) => {
    if (typeof window.qrcode === 'function') return resolve(window.qrcode);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
    s.onload = () => resolve(window.qrcode);
    s.onerror = () => reject(new Error('QR-Bibliothek konnte nicht geladen werden'));
    document.head.appendChild(s);
  });
  return _qrLibPromise;
}

async function renderPairingPendingQR() {
  const wrap = document.getElementById('pairing-pending-qr');
  if (!wrap || !state.uid) return;
  wrap.innerHTML = '<div style="color:var(--text-2);font-size:.85rem">QR wird geladen…</div>';
  try {
    const qrcode = await loadQrLib();
    const qr = qrcode(0, 'M');
    qr.addData(state.uid);
    qr.make();
    wrap.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2 });
    const svg = wrap.querySelector('svg');
    if (svg) {
      svg.style.width  = '180px';
      svg.style.height = '180px';
      svg.style.background = '#fff';
      svg.style.borderRadius = '8px';
      svg.style.padding = '6px';
    }
  } catch (e) {
    wrap.innerHTML = '<div style="color:var(--danger);font-size:.85rem">QR konnte nicht geladen werden (offline?)</div>';
  }
}

// Geräte-Verwaltung in Settings ────────────────────────────

function renderDevicesSettings() {
  const list = document.getElementById('devices-list');
  if (!list) return;
  const allowed = state.family?.allowedUids || [];
  const map     = state.family?.uidToMember || {};
  const members = state.family?.members || [];
  if (!allowed.length) {
    list.innerHTML = '<p style="color:var(--text-2);font-size:.9rem">Noch keine Geräte registriert.</p>';
    return;
  }
  list.innerHTML = allowed.map(u => {
    const isMe   = (u === state.uid);
    const short  = u.slice(0, 8) + '…' + u.slice(-4);
    const mappedId = map[u];
    const mappedMember = mappedId ? members.find(m => m.id === mappedId) : null;

    let personLine;
    if (mappedMember) {
      // Idee 1: Zuordnung ist immutable — als gesperrte Anzeige zeigen.
      personLine = `<div class="device-person-locked">→ ${mappedMember.name} <span class="device-locked-hint">(festgelegt)</span></div>`;
    } else if (members.length) {
      const opts = members.map(m => `<option value="${m.id}">${m.name}</option>`).join('');
      personLine = `<select class="device-person-select"
                          onchange="App.assignDeviceToMember('${u}', this.value)">
        <option value="">– Person zuordnen –</option>
        ${opts}
      </select>`;
    } else {
      personLine = `<div class="device-person-locked" style="color:var(--text-2)">– keine Personen vorhanden –</div>`;
    }

    return `<div class="device-row">
      <div class="device-row-main">
        <div class="device-uid"><code>${short}</code>${isMe ? ' <span class="device-self">(dieses Gerät)</span>' : ''}</div>
        ${personLine}
      </div>
      ${isMe ? '' : `<button class="member-edit-btn" onclick="App.removeDevice('${u}')">Entfernen</button>`}
    </div>`;
  }).join('');
}

async function unlockDevice(uidToAdd, memberId = null) {
  const uid = (uidToAdd || '').trim();
  if (!isValidUid(uid)) {
    return { ok: false, msg: 'Ungültige UID (28 Zeichen, Buchstaben + Zahlen erwartet).' };
  }
  // Idee 1: Wenn beim Pairing direkt eine Person ausgewählt wurde, schreiben wir
  // allowedUids + uidToMember in einem Update, damit das neue Gerät sofort einsatzbereit ist.
  const update = {
    allowedUids: firebase.firestore.FieldValue.arrayUnion(uid),
  };
  if (memberId) {
    const member = (state.family?.members || []).find(m => m.id === memberId);
    if (!member) return { ok: false, msg: 'Person nicht gefunden.' };
    update[`uidToMember.${uid}`] = memberId;
  }
  try {
    await commitWrite(db.collection('families').doc(state.familyId).update(update));
    return { ok: true, msg: 'Gerät freigeschaltet.' };
  } catch (e) {
    return { ok: false, msg: 'Fehler: ' + (e.message || 'unbekannt') };
  }
}

async function removeDevice(uidToRemove) {
  if (uidToRemove === state.uid) {
    alert('Dieses Gerät kannst du nicht selbst entfernen — sonst sperrst du dich aus. Verwende stattdessen „Dieses Gerät trennen".');
    return;
  }
  if (!confirm(`Gerät ${uidToRemove.slice(0,8)}… wirklich entfernen? Es verliert ab sofort den Zugriff.`)) return;
  try {
    // Beim Entfernen auch das uidToMember-Mapping aufräumen, sonst bleiben tote Einträge stehen.
    const update = {
      allowedUids: firebase.firestore.FieldValue.arrayRemove(uidToRemove),
    };
    update[`uidToMember.${uidToRemove}`] = firebase.firestore.FieldValue.delete();
    update[`lastSeen.${uidToRemove}`] = firebase.firestore.FieldValue.delete();
    await commitWrite(db.collection('families').doc(state.familyId).update(update));
  } catch (e) {
    alert('Fehler beim Entfernen: ' + (e.message || 'unbekannt'));
  }
}

// Onboarding-Modal: zeigt sich automatisch wenn das aktuelle Gerät noch keiner Person zugeordnet ist.
let _whoamiShown = false;
function maybeShowWhoAmI() {
  if (_whoamiShown) return;
  if (!state.uid || !state.family) return;
  // App-Screen muss schon offen sein — sonst überlagert das Sheet einen Setup-Screen.
  if (document.getElementById('screen-app').classList.contains('hidden')) return;
  const map = state.family.uidToMember || {};
  if (map[state.uid]) return; // schon zugeordnet
  const members = state.family.members || [];
  if (!members.length) return; // keine Personen vorhanden → später nochmal probieren
  _whoamiShown = true;
  renderWhoAmI();
  openSheet('sheet-whoami');
}

function renderWhoAmI() {
  const members = state.family?.members || [];
  const list = document.getElementById('whoami-members');
  if (!list) return;
  list.innerHTML = members.map(m => `
    <div class="whoami-row" onclick="App.confirmWhoAmI('${m.id}')">
      ${getMemberAvatar(m,'md')}
      <div class="whoami-name">${m.name}</div>
    </div>
  `).join('');
  hideError('whoami-error');
}

async function confirmWhoAmI(memberId) {
  if (!confirm('Diese Zuordnung kann nicht mehr geändert werden. Fortfahren?')) return;
  try {
    const update = {};
    update[`uidToMember.${state.uid}`] = memberId;
    await commitWrite(db.collection('families').doc(state.familyId).update(update));
    closeSheet('sheet-whoami');
  } catch (e) {
    showError('whoami-error', 'Fehler: ' + (e.message || 'unbekannt'));
  }
}

// Erstmalige Zuordnung einer UID → Person. Immutable: wenn bereits gesetzt, abbrechen.
async function assignDeviceToMember(uid, memberId) {
  if (!uid || !memberId) return;
  const map = state.family?.uidToMember || {};
  if (map[uid]) {
    alert('Dieses Gerät ist bereits einer Person zugeordnet und kann nicht geändert werden.');
    return;
  }
  if (!isValidUid(uid)) { alert('Ungültige UID.'); return; }
  const member = (state.family?.members || []).find(m => m.id === memberId);
  if (!member) { alert('Person nicht gefunden.'); return; }
  try {
    const update = {};
    update[`uidToMember.${uid}`] = memberId;
    await commitWrite(db.collection('families').doc(state.familyId).update(update));
  } catch (e) {
    alert('Fehler beim Zuordnen: ' + (e.message || 'unbekannt'));
  }
}

// Sheet „Gerät freischalten" ───────────────────────────────

let _scannerStream = null;
let _scannerRaf    = null;

function openAddDevice() {
  document.getElementById('add-device-uid-input').value = '';
  hideError('add-device-error');
  // Idee 1: Member-Dropdown füllen (Person für das neue Gerät)
  const sel = document.getElementById('add-device-member');
  if (sel) {
    const members = state.family?.members || [];
    sel.innerHTML = '<option value="">– Person wählen –</option>' +
      members.map(m => `<option value="${m.id}">${m.name}</option>`).join('');
    sel.value = '';
  }
  switchAddDeviceTab('paste');
  openSheet('sheet-add-device');
}

function _getAddDeviceMemberId() {
  const sel = document.getElementById('add-device-member');
  return sel ? sel.value : '';
}

function switchAddDeviceTab(which) {
  const isPaste = which === 'paste';
  document.getElementById('tab-add-device-paste').classList.toggle('active',  isPaste);
  document.getElementById('tab-add-device-scan').classList.toggle('active', !isPaste);
  document.getElementById('add-device-paste-pane').classList.toggle('hidden', !isPaste);
  document.getElementById('add-device-scan-pane').classList.toggle('hidden',   isPaste);
  if (!isPaste) startScanner();
  else stopScanner();
}

async function saveAddDevicePaste() {
  hideError('add-device-error');
  const val = document.getElementById('add-device-uid-input').value;
  const memberId = _getAddDeviceMemberId();
  if (!memberId) { showError('add-device-error', 'Bitte zuerst eine Person auswählen.'); return; }
  const res = await unlockDevice(val, memberId);
  if (!res.ok) { showError('add-device-error', res.msg); return; }
  closeSheet('sheet-add-device');
}

// Scanner-Lib lazy-load (~40 KB, einmalig).
let _jsqrPromise = null;
function loadJsQR() {
  if (_jsqrPromise) return _jsqrPromise;
  _jsqrPromise = new Promise((resolve, reject) => {
    if (typeof window.jsQR === 'function') return resolve(window.jsQR);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js';
    s.onload = () => resolve(window.jsQR);
    s.onerror = () => reject(new Error('Scanner-Bibliothek konnte nicht geladen werden'));
    document.head.appendChild(s);
  });
  return _jsqrPromise;
}

async function startScanner() {
  const video = document.getElementById('add-device-video');
  const status = document.getElementById('add-device-scan-status');
  const errEl  = document.getElementById('add-device-error');
  if (errEl) errEl.classList.add('hidden');
  if (status) status.textContent = 'Kamera wird gestartet…';

  try {
    const jsQR = await loadJsQR();
    _scannerStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
    });
    video.srcObject = _scannerStream;
    video.setAttribute('playsinline', 'true');
    await video.play();
    if (status) status.textContent = 'Halte den QR-Code des neuen Geräts in die Kamera.';

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const tick = () => {
      if (!_scannerStream) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width  = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (code && code.data) {
          const candidate = code.data.trim();
          const memberId = _getAddDeviceMemberId();
          if (!memberId) {
            // Person muss vor dem Scan gewählt sein — sonst nicht freischalten
            stopScanner();
            showError('add-device-error', 'Bitte zuerst eine Person auswählen, dann erneut scannen.');
            return;
          }
          stopScanner();
          unlockDevice(candidate, memberId).then(res => {
            if (res.ok) closeSheet('sheet-add-device');
            else        showError('add-device-error', res.msg);
          });
          return;
        }
      }
      _scannerRaf = requestAnimationFrame(tick);
    };
    tick();
  } catch (e) {
    if (status) status.textContent = '';
    showError('add-device-error',
      'Kamera nicht verfügbar: ' + (e.message || 'Berechtigung verweigert'));
  }
}

function stopScanner() {
  if (_scannerRaf) { cancelAnimationFrame(_scannerRaf); _scannerRaf = null; }
  if (_scannerStream) {
    _scannerStream.getTracks().forEach(t => t.stop());
    _scannerStream = null;
  }
  const video = document.getElementById('add-device-video');
  if (video) video.srcObject = null;
}


// ════════════════════════════════════════════════════════════════
//  SETUP FLOW
// ════════════════════════════════════════════════════════════════

function showSetupChoice() {
  // v44: Rückweg zum bisherigen Kalender, wenn man nur einen weiteren hinzufügen wollte
  const back = document.getElementById('setup-back-wrap');
  const cur = localStorage.getItem('familyId');
  const known = getFamilyList().find(f => f.id === cur) || getFamilyList()[0];
  if (back) {
    back.classList.toggle('hidden', !known);
    const lbl = document.getElementById('setup-back-label');
    if (lbl && known) lbl.textContent = `Zurück zu „${known.name || 'Kalender'}“`;
  }
  showEl('setup-choice');
  hideEl('setup-create-form');
  hideEl('setup-join-form');
  hideError('setup-error');
  hideError('join-error');
}

function showSetupCreate() {
  hideEl('setup-choice');
  showEl('setup-create-form');
  hideEl('setup-join-form');
  setTimeout(() => document.getElementById('input-family-name').focus(), 100);
}

function showSetupJoin() {
  hideEl('setup-choice');
  hideEl('setup-create-form');
  showEl('setup-join-form');
  setTimeout(() => document.getElementById('input-join-code').focus(), 100);
}

async function createFamily() {
  const name   = document.getElementById('input-family-name').value.trim();
  const member = document.getElementById('input-first-member-name').value.trim();
  const pinVal = document.getElementById('input-setup-pin')?.value.trim() || '';
  if (!name)   { showError('setup-error', 'Bitte Familienname eingeben'); return; }
  if (!member) { showError('setup-error', 'Bitte deinen Namen eingeben'); return; }
  if (pinVal && (pinVal.length < 4 || !/^\d+$/.test(pinVal))) {
    showError('setup-error', 'PIN: mind. 4 Ziffern (nur Zahlen)'); return;
  }
  try {
    const pinHash = (pinVal.length >= 4) ? await hashPin(pinVal) : null;
    const code = await dbCreateFamily(name, member, pinHash);
    localStorage.setItem('familyId', code);
    if (pinHash) markPinVerified(code);
    startApp(code);
  } catch (e) {
    showError('setup-error', 'Fehler: ' + e.message);
  }
}

async function joinFamily() {
  // Pt 17: accept 6 or 12 chars (strip hyphens)
  const code = document.getElementById('input-join-code').value.trim().toUpperCase().replace(/-/g, '');
  if (code.length !== 6 && code.length !== 12) {
    showError('join-error', 'Bitte gültigen Code eingeben (6 oder 12 Zeichen)');
    return;
  }
  try {
    const doc = await db.collection('families').doc(code).get();
    if (!doc.exists) throw new Error('Familie nicht gefunden');
    const familyData = doc.data();
    const doJoin = () => {
      localStorage.setItem('familyId', code);
      startApp(code);
    };
    if (familyData.pinHash) {
      state.family = { id: code, ...familyData };
      showPinPrompt('PIN für diesen Kalender eingeben', () => {
        markPinVerified(code);
        doJoin();
      });
    } else {
      doJoin();
    }
  } catch (e) {
    // Phase 2: Wenn das Family-Doc unter den neuen Rules nicht lesbar ist
    // (eigene UID nicht in allowedUids), zeigen wir den Pairing-Pending-Screen.
    if (e && e.code === 'permission-denied') {
      localStorage.setItem('familyId', code);
      showPairingPending(code);
      return;
    }
    showError('join-error', e.message || 'Fehler beim Beitreten');
  }
}

// ════════════════════════════════════════════════════════════════
//  APP START
// ════════════════════════════════════════════════════════════════

let _offlineBannerTimer = null;
function setupOfflineBanner() {
  const banner = document.getElementById('offline-banner');
  if (!banner) return;
  const hide = () => {
    banner.classList.add('hidden');
    if (_offlineBannerTimer) { clearTimeout(_offlineBannerTimer); _offlineBannerTimer = null; }
  };
  const show = () => {
    banner.classList.remove('hidden');
    if (_offlineBannerTimer) clearTimeout(_offlineBannerTimer);
    _offlineBannerTimer = setTimeout(hide, 5000);
  };
  window.addEventListener('online',  hide);
  window.addEventListener('offline', show);
  // iOS Safari verliert nach Rotation manchmal den Text durch stale env(safe-area-inset-top).
  // Falls Banner gerade sichtbar: kurzer Reflow erzwingen.
  const reflow = () => {
    if (banner.classList.contains('hidden')) return;
    banner.style.display = 'none';
    void banner.offsetHeight;
    banner.style.display = '';
  };
  window.addEventListener('orientationchange', reflow);
  window.addEventListener('resize', reflow);
  if (!navigator.onLine) show();
}

// #7: Horizontale Swipe-Gesten in Tag-/Wochenansicht → vor/zurück blättern
function setupSwipeNav() {
  ['view-tag', 'view-woche'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    let x0 = 0, y0 = 0, t0 = 0, tracking = false;
    el.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) { tracking = false; return; }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now(); tracking = true;
    }, { passive: true });
    el.addEventListener('touchend', e => {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - x0, dy = t.clientY - y0, dt = Date.now() - t0;
      // Eindeutig horizontal (mind. 60px, doppelt so stark wie vertikal, < 600ms)
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 2 && dt < 600) {
        if (dx < 0) { navigateNext(); animateViewSlide('next'); }
        else        { navigatePrev(); animateViewSlide('prev'); }
      }
    }, { passive: true });
  });
}

// #2: Slide-In-Feedback nach Swipe — neue Ansicht fährt von rechts (next) bzw. links (prev) herein.
// Ziel ist ein Element OHNE position:fixed-Kind (in der Tagesansicht die Liste, nicht #view-tag mit FAB).
function animateViewSlide(dir) {
  const targetId = state.currentView === 'tag' ? 'day-list'
                 : state.currentView === 'woche' ? 'view-woche' : null;
  if (!targetId) return;
  const el = document.getElementById(targetId);
  if (!el) return;
  const cls = dir === 'next' ? 'slide-in-right' : 'slide-in-left';
  el.classList.remove('slide-in-right', 'slide-in-left');
  void el.offsetWidth; // Reflow erzwingen → Animation startet neu
  el.classList.add(cls);
  el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
}

function startApp(familyId) {
  state.familyId = familyId;
  localStorage.setItem('familyId', familyId);
  upsertFamilyInList(familyId, state.family && state.family.id === familyId ? state.family.name : null);
  sessionStorage.removeItem('fk_add_family');
  hideEl('screen-loading');
  hideEl('screen-setup');
  hideEl('screen-pin');
  showEl('screen-app');
  subscribeFamily(familyId);
  subscribeEvents(familyId);
  recordLastSeen();
  // Zuletzt gewählte Ansicht wiederherstellen (setView rendert selbst) —
  // außer ein Push-Link hat schon auf 'tag' umgestellt
  const savedView = getSavedView();
  if (savedView && state.currentView === 'monat' && !state.pendingOpenEvent) setView(savedView);
  else setView(state.currentView);
  renderHeaderTitle();
}

// ════════════════════════════════════════════════════════════════
//  IDEE 2: PUSH-ERINNERUNGEN
// ════════════════════════════════════════════════════════════════

function isPushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function refreshPushStatus() {
  if (!isPushSupported()) {
    state.notificationStatus = 'unsupported';
    state.hasPushSubscription = false;
  } else {
    state.notificationStatus = Notification.permission;
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      state.hasPushSubscription = !!sub;
    } catch {
      state.hasPushSubscription = false;
    }
  }
  renderNotificationsSettings();
}

function renderNotificationsSettings() {
  const statusEl = document.getElementById('notifications-status');
  const btn = document.getElementById('notifications-toggle-btn');
  if (!statusEl || !btn) return;

  if (state.notificationStatus === 'unsupported') {
    statusEl.textContent = 'Dieses Gerät unterstützt keine Push-Benachrichtigungen.';
    btn.style.display = 'none';
    return;
  }
  btn.style.display = '';

  if (state.hasPushSubscription && state.notificationStatus === 'granted') {
    statusEl.textContent = '✅ Aktiv auf diesem Gerät';
    btn.textContent = 'Deaktivieren';
  } else if (state.notificationStatus === 'denied') {
    statusEl.textContent = '❌ Vom Browser blockiert. In den Browser-/iOS-Einstellungen Benachrichtigungen für diese App erlauben, dann erneut aktivieren.';
    btn.textContent = 'Aktivieren';
  } else {
    statusEl.textContent = 'Nicht aktiviert';
    btn.textContent = 'Aktivieren';
  }
}

async function toggleNotifications() {
  if (state.hasPushSubscription) {
    await disableNotifications();
  } else {
    await enableNotifications();
  }
}

async function enableNotifications() {
  if (!isPushSupported()) {
    alert('Dieses Gerät unterstützt keine Push-Benachrichtigungen.');
    return;
  }
  if (!state.familyId || !state.uid) {
    alert('Familie noch nicht geladen. Bitte kurz warten.');
    return;
  }
  try {
    const perm = await Notification.requestPermission();
    state.notificationStatus = perm;
    if (perm !== 'granted') {
      renderNotificationsSettings();
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    await dbSavePushSubscription(state.uid, sub.toJSON());
    // v44: Abo auch in den anderen Kalendern dieses Geräts hinterlegen
    await savePushSubscriptionInOtherFamilies(sub.toJSON());
    state.hasPushSubscription = true;
    renderNotificationsSettings();
  } catch (err) {
    console.error('enableNotifications failed:', err);
    alert('Aktivieren fehlgeschlagen: ' + (err.message || err));
  }
}

async function disableNotifications() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
    if (state.uid && state.familyId) await dbRemovePushSubscription(state.uid);
    // v44: auch aus den anderen Kalendern entfernen
    for (const f of getFamilyList()) {
      if (f.id === state.familyId) continue;
      try {
        await db.collection('families').doc(f.id).update({
          [`pushSubscriptions.${state.uid}`]: firebase.firestore.FieldValue.delete()
        });
      } catch (e) { console.warn('Push-Abo entfernen fehlgeschlagen in', f.id, e); }
    }
    state.hasPushSubscription = false;
    renderNotificationsSettings();
  } catch (err) {
    console.error('disableNotifications failed:', err);
  }
}

// — Reminder-UI im Event-Form ─────────────────────────────────────

const REMINDER_PRESETS = [
  { value: 5,     label: '5 Minuten vorher' },
  { value: 15,    label: '15 Minuten vorher' },
  { value: 30,    label: '30 Minuten vorher' },
  { value: 60,    label: '1 Stunde vorher' },
  { value: 120,   label: '2 Stunden vorher' },
  { value: 1440,  label: '1 Tag vorher' },
  { value: 2880,  label: '2 Tage vorher' },
  { value: 10080, label: '1 Woche vorher' },
  { value: 20160, label: '2 Wochen vorher' },
];
const REMINDER_MAX = 3;

function decomposeOffset(min) {
  const w = Math.floor(min / 10080); min -= w * 10080;
  const d = Math.floor(min / 1440);  min -= d * 1440;
  const h = Math.floor(min / 60);    min -= h * 60;
  return { w, d, h, m: min };
}

function renderReminders(list) {
  const container = document.getElementById('reminders-list');
  if (!container) return;
  container.innerHTML = '';
  (list || []).forEach(r => addReminderRow(r.offsetMinutes));
  updateReminderAddBtn();
}

function updateReminderAddBtn() {
  const btn = document.getElementById('reminders-add-btn');
  const list = document.getElementById('reminders-list');
  if (!btn || !list) return;
  btn.disabled = list.children.length >= REMINDER_MAX;
}

function addReminderRow(offsetMinutes) {
  const list = document.getElementById('reminders-list');
  if (!list || list.children.length >= REMINDER_MAX) return;

  const row = document.createElement('div');
  row.className = 'reminder-row-wrap';

  const isPreset = offsetMinutes != null && REMINDER_PRESETS.some(p => p.value === offsetMinutes);
  const isCustom = offsetMinutes != null && !isPreset;
  const selectedVal = offsetMinutes == null ? 15 : (isCustom ? 'custom' : offsetMinutes);

  const presetOptions = REMINDER_PRESETS.map(p =>
    `<option value="${p.value}"${p.value === selectedVal ? ' selected' : ''}>${p.label}</option>`
  ).join('');

  row.innerHTML = `
    <div class="reminder-row">
      <select class="reminder-select" onchange="App.onReminderSelectChange(this)">
        ${presetOptions}
        <option value="custom"${isCustom ? ' selected' : ''}>Benutzerdefiniert…</option>
      </select>
      <button type="button" class="reminder-remove-btn" onclick="App.removeReminderRow(this)" aria-label="Entfernen">×</button>
    </div>
    <div class="reminder-custom" style="display:none">
      <div><input type="number" min="0" class="rc-w" placeholder="0"><div class="reminder-custom-label">Wochen</div></div>
      <div><input type="number" min="0" class="rc-d" placeholder="0"><div class="reminder-custom-label">Tage</div></div>
      <div><input type="number" min="0" class="rc-h" placeholder="0"><div class="reminder-custom-label">Stunden</div></div>
      <div><input type="number" min="0" class="rc-m" placeholder="0"><div class="reminder-custom-label">Minuten</div></div>
    </div>
  `;
  list.appendChild(row);

  if (isCustom) {
    const parts = decomposeOffset(offsetMinutes);
    row.querySelector('.rc-w').value = parts.w || '';
    row.querySelector('.rc-d').value = parts.d || '';
    row.querySelector('.rc-h').value = parts.h || '';
    row.querySelector('.rc-m').value = parts.m || '';
    row.querySelector('.reminder-custom').style.display = '';
  }
  updateReminderAddBtn();
}

function onReminderSelectChange(selectEl) {
  const wrap = selectEl.closest('.reminder-row-wrap');
  const customBox = wrap.querySelector('.reminder-custom');
  customBox.style.display = (selectEl.value === 'custom') ? '' : 'none';
}

function removeReminderRow(btnEl) {
  const wrap = btnEl.closest('.reminder-row-wrap');
  if (wrap) wrap.remove();
  updateReminderAddBtn();
}

function openEventFromUrl(eventId, dateStr, familyId) {
  if (!eventId) return;
  // v44: Push aus einem anderen Kalender → dorthin wechseln und dort öffnen
  if (familyId && familyId !== state.familyId && getFamilyList().some(f => f.id === familyId)) {
    const q = new URLSearchParams({ openEvent: eventId, family: familyId });
    if (dateStr) q.set('date', dateStr);
    localStorage.setItem('familyId', familyId);
    location.href = './?' + q.toString();
    return;
  }
  const ev = state.events.find(e => e.id === eventId);
  if (!ev) {
    state.pendingOpenEvent = { eventId, date: dateStr };
    return;
  }
  const target = dateStr || ev.date;
  const d = parseDate(target);
  if (d) {
    state.currentDate = d;
    state.currentTab = 'kalender';
    setView('tag'); // schaltet auch die sichtbare Ansicht um (wird NICHT als letzte Ansicht gemerkt)
    setTab('kalender');
  }
  setTimeout(() => openEventDetail(eventId, target), 100);
}

function collectRemindersFromForm() {
  const list = document.getElementById('reminders-list');
  if (!list) return [];
  const out = [];
  for (const wrap of list.children) {
    const sel = wrap.querySelector('.reminder-select');
    if (!sel) continue;
    let off;
    if (sel.value === 'custom') {
      const w = parseInt(wrap.querySelector('.rc-w').value) || 0;
      const d = parseInt(wrap.querySelector('.rc-d').value) || 0;
      const h = parseInt(wrap.querySelector('.rc-h').value) || 0;
      const m = parseInt(wrap.querySelector('.rc-m').value) || 0;
      off = w * 10080 + d * 1440 + h * 60 + m;
      if (off <= 0) continue;
    } else {
      off = parseInt(sel.value);
      if (!off || off <= 0) continue;
    }
    out.push({ offsetMinutes: off });
  }
  return out;
}

// ════════════════════════════════════════════════════════════════
//  v44: MULTIKALENDER — mehrere Familien pro Gerät, Umschalten, Kopieren
// ════════════════════════════════════════════════════════════════
// Das Gerät merkt sich alle Kalender, denen es angehört (localStorage `familyList`).
// Zugriff regelt weiterhin allowedUids je Familie — dieselbe Geräte-UID darf in mehreren stehen.
// Umschalten = familyId setzen + Neuladen (sauberer Neustart aller Listener/Filter/Feiertage).

function getFamilyList() {
  try {
    const l = JSON.parse(localStorage.getItem('familyList') || '[]');
    return Array.isArray(l) ? l.filter(f => f && f.id) : [];
  } catch { return []; }
}
function saveFamilyList(list) {
  try { localStorage.setItem('familyList', JSON.stringify(list)); } catch {}
}
function upsertFamilyInList(id, name) {
  if (!id) return;
  const list = getFamilyList();
  const f = list.find(x => x.id === id);
  if (f) {
    if (name && f.name !== name) { f.name = name; saveFamilyList(list); }
  } else {
    list.push({ id, name: name || '' });
    saveFamilyList(list);
  }
}
function removeFamilyFromList(id) {
  saveFamilyList(getFamilyList().filter(f => f.id !== id));
}

// Aktuellen (oder angegebenen) Kalender vom Gerät entfernen → nächsten bekannten öffnen, sonst Setup.
function leaveCurrentFamilyAndReload(fid) {
  const id = fid || state.familyId || localStorage.getItem('familyId');
  if (id) removeFamilyFromList(id);
  sessionStorage.removeItem('fk_add_family');
  const next = getFamilyList()[0];
  if (next) localStorage.setItem('familyId', next.id);
  else localStorage.removeItem('familyId');
  location.href = './';
}

function switchFamily(id) {
  if (!id || id === state.familyId) return;
  localStorage.setItem('familyId', id);
  location.href = './';
}

function addAnotherFamily() {
  sessionStorage.setItem('fk_add_family', '1');
  location.href = './';
}

function cancelAddFamily() {
  sessionStorage.removeItem('fk_add_family');
  const cur = localStorage.getItem('familyId');
  const list = getFamilyList();
  if (!list.some(f => f.id === cur) && list[0]) localStorage.setItem('familyId', list[0].id);
  location.href = './';
}

function renderCalendarsSettings() {
  const list = getFamilyList();
  const html = list.map(f => {
    const active = f.id === state.familyId;
    return `<button type="button" class="calendar-row${active ? ' active' : ''}" ${active ? '' : `onclick="App.switchFamily('${f.id}')"`}>
      <span class="calendar-row-dot"></span>
      <span class="calendar-row-name">${escapeHtml(f.name || formatCode(f.id))}</span>
      <span class="calendar-row-state">${active ? 'Aktiv' : 'Wechseln'}</span>
    </button>`;
  }).join('');
  setHTML('calendars-list', html);
  const head = document.getElementById('header-family-name');
  if (head) {
    head.textContent = list.length > 1 ? (state.family?.name || '') : '';
    head.classList.toggle('hidden', list.length <= 1);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

// Push-Abo dieses Geräts in einem Kalender nachtragen, wenn es dort fehlt oder veraltet ist.
let _pushSyncedFor = null;
async function ensurePushSubscriptionForFamily() {
  if (_pushSyncedFor === state.familyId || !state.uid || !isPushSupported()) return;
  _pushSyncedFor = state.familyId;
  try {
    if (Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    const have = state.family?.pushSubscriptions?.[state.uid];
    if (have && have.endpoint === sub.endpoint) return;
    await dbSavePushSubscription(state.uid, sub.toJSON());
  } catch (e) { console.warn('Push-Sync fehlgeschlagen', e); }
}

async function savePushSubscriptionInOtherFamilies(subJson) {
  for (const f of getFamilyList()) {
    if (f.id === state.familyId) continue;
    try {
      await db.collection('families').doc(f.id).update({
        [`pushSubscriptions.${state.uid}`]: { ...subJson, createdAt: firebase.firestore.FieldValue.serverTimestamp() }
      });
    } catch (e) { console.warn('Push-Abo speichern fehlgeschlagen in', f.id, e); }
  }
}

// ── Kopieren in anderen Kalender ────────────────────────────────
// Kopie = eigenständiger neuer Eintrag im Ziel (keine Verknüpfung). Serien werden komplett kopiert.
const copyState = { ev: null, targetId: null, target: null };

function openCopyEvent() {
  const ev = state.events.find(e => e.id === detailEventId);
  if (!ev || isPrivateForOthers(ev)) return;
  copyState.ev = ev;
  copyState.targetId = null;
  copyState.target = null;
  const others = getFamilyList().filter(f => f.id !== state.familyId);
  const kind = ev.type === 'todo' ? 'Todo' : ev.type === 'geburtstag' ? 'Geburtstag' : 'Termin';
  const series = ev.recurring && ev.recurring.type && ev.recurring.type !== 'none' && ev.type !== 'geburtstag';
  setHTML('copy-event-info', `${kind} „${escapeHtml(ev.title || '')}“${series ? ' — die ganze Serie wird kopiert' : ''}. Die Kopie ist danach eigenständig.`);
  setHTML('copy-target-list', others.map(f => `
    <button type="button" class="calendar-row" id="copy-target-${f.id}" onclick="App.selectCopyTarget('${f.id}')">
      <span class="calendar-row-dot"></span>
      <span class="calendar-row-name">${escapeHtml(f.name || formatCode(f.id))}</span>
    </button>`).join(''));
  setHTML('copy-members-selector', '');
  hideEl('copy-members-group');
  hideError('copy-error');
  closeSheet('sheet-event-detail');
  setTimeout(() => {
    openSheet('sheet-copy-event');
    if (others.length === 1) selectCopyTarget(others[0].id);
  }, 300);
}

async function selectCopyTarget(id) {
  copyState.targetId = id;
  copyState.target = null;
  document.querySelectorAll('#copy-target-list .calendar-row').forEach(el =>
    el.classList.toggle('active', el.id === `copy-target-${id}`));
  hideError('copy-error');
  showEl('copy-members-group');
  setHTML('copy-members-selector', '<p class="settings-hint">Lade Personen…</p>');
  try {
    const doc = await db.collection('families').doc(id).get();
    if (copyState.targetId !== id) return;
    if (!doc.exists) throw new Error('Kalender nicht gefunden');
    copyState.target = doc.data();
    renderCopyMembersSelector();
  } catch (e) {
    setHTML('copy-members-selector', '');
    showError('copy-error', e.code === 'permission-denied'
      ? 'Dieses Gerät ist in dem Kalender nicht (mehr) freigeschaltet.'
      : 'Kalender konnte nicht geladen werden: ' + (e.message || e));
  }
}

// Ziel-Person für einen privaten Eintrag: wer dieses Gerät im Zielkalender ist.
function copyTargetOwnMemberId() {
  return copyState.target?.uidToMember?.[state.uid] || null;
}

function renderCopyMembersSelector() {
  const ev = copyState.ev, tgt = copyState.target;
  const members = tgt.members || [];
  const ownPrivate = !!ev.privateMemberId;
  const myTarget = copyTargetOwnMemberId();
  if (ownPrivate && myTarget) {
    setHTML('copy-members-selector', `<p class="settings-hint">🔒 Wird als privater Eintrag für dich kopiert.</p>`);
    return;
  }
  // Vorauswahl: gleiche Namen wie im Original, sonst „Alle"
  const srcNames = (ev.memberIds || []).filter(x => x !== 'all')
    .map(id => (getMember(id)?.name || '').trim().toLowerCase()).filter(Boolean);
  const pre = members.filter(m => srcNames.includes((m.name || '').trim().toLowerCase())).map(m => m.id);
  const isAll = pre.length === 0;
  let html = ownPrivate ? `<p class="settings-hint">Hinweis: Dieses Gerät ist im Zielkalender keiner Person zugeordnet — die Kopie wird nicht privat.</p>` : '';
  html += `<div class="members-selector">`;
  html += `<button type="button" class="member-chip-select${isAll ? ' checked' : ''}" id="copy-check-all"
      style="--chip-color:#4361ee" onclick="App.toggleCopyMember('all')">
    <span class="mcs-avatar" style="background:#4361ee">A</span><span class="mcs-name">Alle</span></button>`;
  for (const m of members) {
    const sel = !isAll && pre.includes(m.id);
    html += `<button type="button" class="member-chip-select${sel ? ' checked' : ''}" id="copy-check-${m.id}"
        style="--chip-color:${m.color}" onclick="App.toggleCopyMember('${m.id}')">
      ${getMemberAvatar(m,'sm')}<span class="mcs-name">${escapeHtml(m.name)}</span></button>`;
  }
  html += `</div>`;
  setHTML('copy-members-selector', html);
}

function toggleCopyMember(id) {
  const members = copyState.target?.members || [];
  const allEl = document.getElementById('copy-check-all');
  if (id === 'all') {
    if (allEl) allEl.classList.add('checked');
    members.forEach(m => document.getElementById(`copy-check-${m.id}`)?.classList.remove('checked'));
    return;
  }
  const el = document.getElementById(`copy-check-${id}`);
  if (!el) return;
  if (allEl) allEl.classList.remove('checked');
  el.classList.toggle('checked');
  const any = members.some(m => document.getElementById(`copy-check-${m.id}`)?.classList.contains('checked'));
  if (!any && allEl) allEl.classList.add('checked');
}

function getCopySelectedMemberIds() {
  const allEl = document.getElementById('copy-check-all');
  if (!allEl || allEl.classList.contains('checked')) return ['all'];
  const ids = (copyState.target?.members || [])
    .filter(m => document.getElementById(`copy-check-${m.id}`)?.classList.contains('checked'))
    .map(m => m.id);
  return ids.length ? ids : ['all'];
}

// Reine Datenaufbereitung (ohne Firestore) — separat testbar.
function buildCopyDoc(ev, targetFamily, uid, selectedMemberIds) {
  const SKIP = ['id', 'createdAt', 'createdBy', 'updatedAt', 'assignNotifyPending', 'assignNotify',
                'completedAt', 'privateMemberId', 'memberIds', 'hasReminders',
                '_recurringInstance', '_multiDay', '_multiDayStart', '_multiDayEnd', '_birthdayYear', '_originalDate'];
  const out = {};
  for (const k of Object.keys(ev)) if (!SKIP.includes(k)) out[k] = ev[k];
  if (out.recurring) out.recurring = { ...out.recurring, ...(out.recurring.exceptions ? { exceptions: [...out.recurring.exceptions] } : {}) };
  const myTarget = (targetFamily.uidToMember || {})[uid] || null;
  if (ev.privateMemberId && myTarget) {
    out.privateMemberId = myTarget;
    out.memberIds = [myTarget];
  } else {
    out.privateMemberId = null;
    out.memberIds = selectedMemberIds && selectedMemberIds.length ? selectedMemberIds : ['all'];
  }
  out.hasReminders = Array.isArray(out.reminders) && out.reminders.length > 0;
  out.createdBy = { memberId: myTarget, uid: uid || null };
  out.copiedFrom = { familyId: state.familyId || null, eventId: ev.id || null };
  return out;
}

async function confirmCopyEvent() {
  const ev = copyState.ev;
  if (!ev) return closeSheet('sheet-copy-event');
  if (!copyState.targetId) return showError('copy-error', 'Bitte Zielkalender wählen');
  if (!copyState.target) return showError('copy-error', 'Zielkalender wird noch geladen …');
  const btn = document.getElementById('btn-confirm-copy');
  if (btn) { btn.disabled = true; btn.textContent = 'Kopiert…'; }
  try {
    const data = buildCopyDoc(ev, copyState.target, state.uid, getCopySelectedMemberIds());
    data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    if (data.completed) data.completedAt = firebase.firestore.FieldValue.serverTimestamp();
    await commitWrite(db.collection('families').doc(copyState.targetId).collection('events').add(data));
    const name = getFamilyList().find(f => f.id === copyState.targetId)?.name || 'anderen Kalender';
    closeSheet('sheet-copy-event');
    setTimeout(() => alert(`✓ Nach „${name}“ kopiert`), 250);
  } catch (e) {
    showError('copy-error', e.code === 'permission-denied'
      ? 'Keine Berechtigung im Zielkalender.'
      : 'Kopieren fehlgeschlagen: ' + (e.message || e));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Kopieren'; }
  }
}

// ════════════════════════════════════════════════════════════════
//  PUBLIC API
// ════════════════════════════════════════════════════════════════

const App = {
  showSetupChoice, showSetupCreate, showSetupJoin,
  createFamily, joinFamily,
  setView: selectView, setTab, toggleLandscapeNav,
  navigatePrev, navigateNext, goToToday, goToDay,
  selectDay, closeDayPanel,
  openAddEvent, openAddForCurrentTab, openAddEventForCurrentDay, openEditEvent, saveEvent,
  openEventDetail, editCurrentEvent, deleteCurrentEvent,
  applyRecurringAction,
  toggleTodo, toggleTodoFromDetail,
  setTodoFilter,
  openAddMember, openEditMember, saveMember, moveMember,
  selectColor,
  toggleAllMembers, toggleMember,
  onPrivateToggle,
  toggleTime, toggleRecurringOptions, toggleRecurringEnd,
  setEventType,
  openPairing, copyFamilyCode, copyFamilyUrl, confirmLeave,
  copyDetailLocation, openDetailLocationInMaps,
  closeSheet, closeAllSheets,
  // Pt 11: search
  toggleSearch, onSearchInput,
  // Pt 16: person filter
  setPersonFilter,
  // Pt 18: night mode
  toggleNightMode, toggleAutoNightMode, saveNightModeSchedule,
  // Pt 7: bundesland
  saveBundesland,
  // Pt 9: iCal
  importICSFromInput,
  toggleIcalMember, toggleIcalAllMembers, confirmIcalImport, cancelIcalImport,
  // Excel-Export
  exportTermine, sharePendingExport,
  // Pt 19: member photo
  handleMemberPhotoInput, removeMemberPhoto,
  // v48: Geburtstagsfoto
  handleBirthdayPhotoInput, removeBirthdayPhoto,
  // Pt 26: PIN
  confirmPin,
  openSetPIN, openChangePIN, openRemovePIN, savePinManage,
  // Phase 2: Pairing / Geräte
  copyOwnUid, leaveFromPairing,
  openAddDevice, switchAddDeviceTab, saveAddDevicePaste,
  unlockDevice, removeDevice,
  // Idee 1: Privat-Termine
  assignDeviceToMember, confirmWhoAmI,
  // Idee 2: Push-Erinnerungen
  toggleNotifications,
  addReminderRow, removeReminderRow, onReminderSelectChange,
  // v44: Multikalender
  switchFamily, addAnotherFamily, cancelAddFamily,
  openCopyEvent, selectCopyTarget, toggleCopyMember, confirmCopyEvent,
};

// ════════════════════════════════════════════════════════════════
//  INIT
// ════════════════════════════════════════════════════════════════

// Enddatum leer → beim Antippen Startdatum vorbelegen, damit der Picker dort öffnet
// (sonst springt er auf heute). Ein Enddatum ≤ Startdatum verwirft saveEvent ohnehin.
// Zusätzlich min = Startdatum; späteres Startdatum zieht ein zu frühes Enddatum mit.
function setupEndDateDefault() {
  const startEl = document.getElementById('event-date');
  const endEl   = document.getElementById('event-end-date');
  if (!startEl || !endEl) return;
  const prefill = () => {
    endEl.min = startEl.value || '';
    if (!endEl.value && startEl.value) endEl.value = startEl.value;
  };
  endEl.addEventListener('pointerdown', prefill);
  endEl.addEventListener('focus', prefill);
  startEl.addEventListener('change', () => {
    endEl.min = startEl.value || '';
    if (endEl.value && startEl.value && endEl.value < startEl.value) endEl.value = startEl.value;
  });
}
setupEndDateDefault();

(async function init() {
  const ok = await initFirebase();
  if (!ok) {
    const offline = !navigator.onLine || typeof firebase === 'undefined';
    const msg = offline
      ? 'App ist offline und konnte nicht starten.<br>Bitte mit dem Internet verbinden und Seite neu laden.'
      : 'Anmeldung fehlgeschlagen.<br>Bitte Seite neu laden.';
    document.getElementById('screen-loading').innerHTML =
      `<p style="color:white;padding:24px;text-align:center">${msg}</p>`;
    return;
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
    // Idee 2: Notification-Click vom SW empfangen
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'open-event') {
        openEventFromUrl(event.data.eventId, event.data.date, event.data.familyId);
      }
    });
  }

  // Idee 2: ?openEvent=&date= aus URL übernehmen (öffnet Termin-Detail nach Events-Load)
  try {
    const params = new URLSearchParams(location.search);
    const evId = params.get('openEvent');
    const evDate = params.get('date');
    const evFamily = params.get('family');
    // v44: Push aus anderem Kalender → vor dem Laden auf diesen Kalender umstellen
    if (evFamily && getFamilyList().some(f => f.id === evFamily)) {
      localStorage.setItem('familyId', evFamily);
    }
    if (evId) {
      state.pendingOpenEvent = { eventId: evId, date: evDate };
      history.replaceState(null, '', location.pathname);
    }
  } catch {}

  setupOfflineBanner();
  setupSwipeNav();        // #7: Swipe Tag/Woche
  initExportRange();      // Export-Zeitraum: aktuelles Jahr

  // Pt 18: apply saved theme immediately
  applyTheme();
  setInterval(() => {
    if (localStorage.getItem('theme_mode') === 'auto') checkAutoTheme();
  }, 60000);

  // Pt 21: portrait/landscape zoom reset
  window.addEventListener('orientationchange', () => {
    const mv = document.querySelector('meta[name=viewport]');
    if (mv) {
      mv.content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0';
      setTimeout(() => { mv.content = 'width=device-width, initial-scale=1.0, viewport-fit=cover'; }, 400);
    }
    // Task 2: Beim Wechsel ins Querformat Navigation eingeklappt starten.
    if (window.matchMedia('(orientation: landscape)').matches) {
      document.body.classList.add('ls-nav-collapsed');
    }
  });

  const savedId = localStorage.getItem('familyId');
  if (savedId && sessionStorage.getItem('fk_add_family')) {
    showSetup();
  } else if (savedId) {
    db.collection('families').doc(savedId).get().then(doc => {
      if (doc.exists) {
        const familyData = doc.data();
        state.family = { id: savedId, ...familyData };
        if (familyData.pinHash && isPinExpired()) {
          showPinPrompt('Bitte PIN eingeben', () => startApp(savedId));
        } else {
          startApp(savedId);
        }
      } else {
        localStorage.removeItem('familyId');
        showSetup();
      }
    }).catch(err => {
      // Phase 2: permission-denied → Pairing-Pending. Bei anderen Fehlern (z.B. offline)
      // optimistisch starten und auf den Listener vertrauen — wie vorher.
      if (err && err.code === 'permission-denied') {
        showPairingPending(savedId);
      } else {
        startApp(savedId);
      }
    });
  } else {
    showSetup();
  }

  function showSetup() {
    hideEl('screen-loading');
    showEl('screen-setup');
    showSetupChoice();
  }

  // Weekday buttons toggle
  document.querySelectorAll('.wday-btn').forEach(btn => {
    btn.addEventListener('click', function() {
      this.classList.toggle('selected');
    });
  });
})();
