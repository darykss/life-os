'use strict';

/* ============================================================
   Life OS — toute la logique de l'app.
   Les données restent sur l'iPhone (localStorage). Seul l'agenda
   vient de l'extérieur, via le script Google Apps Script.
   ============================================================ */

// Garde-fou de mise à jour : si la page en cache est plus ancienne que ce fichier
// (config.js absent), on recharge une fois la page depuis le réseau au lieu de rester bloqué.
if (typeof APP === 'undefined') {
  if (!sessionStorage.getItem('reloadedOnce')) {
    sessionStorage.setItem('reloadedOnce', '1');
    fetch('index.html', { cache: 'reload' }).finally(() => location.reload());
  }
  throw new Error('Page en cache périmée : rechargement.');
}

const KEY = APP.key;   // voir config.js
const DAY_START_HOUR = 5; // la « journée » des habitudes change à 05h00

const DEFAULTS = {
  settings: {
    gcalUrl: '',
    sportKw: 'sport, muscu, musculation, running, run, footing, course à pied, entraînement, entrainement, training, foot, football, natation, vélo, tennis, padel, boxe, crossfit, salle, gym, basket, rugby, yoga, fractionné, sortie longue',
    name: '',
    pitch: APP.pitch,
    sector: APP.sector,
  },
  cal: { events: [], at: 0, error: '' },
  pins: {},
  tasks: [],
  wk: { done: {}, manual: [], skip: {} },   // skip : séances annulées ou non faites
  dlCats: [{ id: 'work', label: 'Travail / cours' }, { id: 'pro', label: 'Stage / pro' }, { id: 'fin', label: 'Finances' }, { id: 'admin', label: 'Administratif' }, { id: 'perso', label: 'Perso' }],   // catégories d'échéances (modifiables)
  evCat: {},                           // catégorie donnée à une échéance de l'agenda : { idÉvénement: idCatégorie }
  newsOff: {},                         // sites d'info masqués dans Actualités (réglages)
  newsSrc: '',                         // site d'info choisi dans Actualités ('' = tous)
  li: { history: [], offset: 0 },
  habits: {},
  fin: { entries: [], subs: [], pending: [], paySeen: {}, catMemo: {} },   // pending : paiements Apple Pay à valider ; paySeen : déjà traités ; catMemo : catégorie retenue par libellé
  habitList: [],                       // habitudes modifiables (remplies au premier lancement)
  work: { days: {} },                  // { 'AAAA-MM-JJ': { pomos, manual } }
  pomo: { phase: 'work', running: false, endAt: 0, left: 25 * 60e3 },
  apps: [],                            // candidatures
  recapSeen: '',
  modules: {},                         // { onglet ou b_bloc: false } = masqué
  tabOrder: [],                        // ordre des onglets choisi dans les réglages
  sync: { on: false, seq: 0, t: {}, dirty: {}, mh: '', at: 0, error: '' },   // synchronisation entre appareils (sync.js)
  news: { data: null, at: 0 },
  quoteSeen: '',
  onboarded: false,
  lastRefresh: 0,
};

const GCAL_COLORS = { 1: '#7986cb', 2: '#33b679', 3: '#8e24aa', 4: '#e67c73', 5: '#f6bf26', 6: '#f4511e', 7: '#039be5', 8: '#9e9e9e', 9: '#3f51b5', 10: '#0b8043', 11: '#d50000' };

/* ---------- État ---------- */

let S = loadState();
const UI = { queue: [], qi: 0, newsSec: null, habitEditId: null, tab: 'home', habitDay: null, habitWeek: 0, habitEdit: false, chartMode: 'w', agendaDay: null, finMonth: null, appsClosed: false, recapWeek: null, finType: 'out', liMsg: 'note', refreshing: false, pendingRender: false, showDone: false, allDeadlines: false };

function loadState() {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { raw = {}; }
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  for (const k of Object.keys(DEFAULTS)) {
    if (raw[k] == null) continue;
    const plain = typeof DEFAULTS[k] === 'object' && !Array.isArray(DEFAULTS[k]);
    out[k] = plain ? Object.assign(out[k], raw[k]) : raw[k];
  }
  // Migrations depuis la première version
  if (!raw.habitList) out.habitList = APP.habits.map((h) => ({ ...h }));
  if (raw.settings || !APP.onboarding) out.onboarded = true;   // déjà installé : pas d'écran de bienvenue
  for (const sub of out.fin.subs) {
    if (!sub.from) { const ts = parseInt(String(sub.id).slice(0, -5), 36); const d = new Date(ts > 1e12 ? ts : Date.now()); sub.from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
  }
  return out;
}
function save() {
  syncTrack();
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Sauvegarde impossible (stockage plein ?)'); }
}

/* ---------- Outils ---------- */

const $ = (s, r = document) => r.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => ymd(new Date());
const logicalDay = () => ymd(new Date(Date.now() - DAY_START_HOUR * 3600e3));
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const mondayOf = (s) => { const d = parseYmd(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
const dayDiff = (a, b) => Math.round((parseYmd(a) - parseYmd(b)) / 864e5);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fmtDate = (s, opt) => parseYmd(s).toLocaleDateString('fr-FR', opt || { weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const DOW = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

function countdown(date) {
  const n = dayDiff(date, today());
  if (n === 0) return "Aujourd'hui";
  if (n === 1) return 'Demain';
  if (n > 1) return 'J-' + n;
  return n === -1 ? 'Hier' : 'En retard';
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, 2200);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e2) { /* rien */ }
    ta.remove();
  }
  toast('Copié ✓');
}

const ICON = {
  pin: '<svg viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M8 3h8l-1 6 3 3v2H6v-2l3-3z"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/></svg>',
};

/* ============================================================
   Agenda Google
   ============================================================ */

const evDay = (e) => (e.allDay ? e.start : ymd(new Date(e.start)));
function evOnDay(e, d) {
  if (!e.allDay) return evDay(e) === d;
  const end = e.end && e.end > e.start ? e.end : addDays(e.start, 1); // fin exclusive
  return e.start <= d && d < end;
}
const evKey = (e) => 'e:' + e.id + '|' + evDay(e);
const evColor = (e) => GCAL_COLORS[e.color] || e.calColor || '#7c5cff';

function isRedHex(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16));
  return r >= 195 && g < 95 && b < 95;
}
// Rouge = couleur d'événement « Tomate » (11), ou événement sans couleur propre dans un agenda rouge.
const isRed = (e) => String(e.color) === '11' || (!e.color && isRedHex(e.calColor));

function sportRegex() {
  const kws = S.settings.sportKw.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!kws.length) return null;
  return new RegExp('(^|[^a-zà-ÿ0-9])(' + kws.join('|') + ')([^a-zà-ÿ0-9]|$)', 'i');
}

async function fetchCalendar() {
  const url = S.settings.gcalUrl.trim();
  if (!url) return;
  try {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    if (!Array.isArray(data.events)) throw new Error('Réponse inattendue du script');
    S.cal = { events: data.events, at: Date.now(), error: '', calendars: data.calendars };
    syncPins();
    if (payOn() && Array.isArray(data.payments)) syncPayments(data.payments);
  } catch (e) {
    S.cal.error = navigator.onLine === false ? 'Hors ligne' : (e.message || 'Erreur');
  }
}

// Apple Pay : présent dans cette version (config.js) et activé dans les réglages.
const payOn = () => !!APP.applePay && S.modules.applePay !== false;

// Paiements Apple Pay reçus par le script Google : les nouveaux attendent une validation dans Finances.
function syncPayments(list) {
  const F = S.fin;
  let added = 0;
  for (const p of list) {
    const amount = Number(p.amount);
    if (!p.id || !(amount > 0) || F.paySeen[p.id] || F.pending.some((x) => x.id === p.id)) continue;
    const d = new Date(p.at);
    const label = String(p.merchant || '').trim();
    F.pending.push({ id: String(p.id), amount: Math.round(amount * 100) / 100, label, card: String(p.card || '').trim(), date: isNaN(d) ? today() : ymd(d), cat: catGuess(label), by: '' });
    added++;
  }
  F.pending.sort((a, b) => b.date.localeCompare(a.date));
  // Le script ne renvoie que 60 jours : au-delà, inutile de se souvenir d'un paiement déjà traité.
  const limit = addDays(today(), -90);
  for (const [id, day] of Object.entries(F.paySeen)) if (day < limit) delete F.paySeen[id];
  if (added) UI.payNew = added;
}

// Si une échéance épinglée a été déplacée dans l'agenda, l'épingle la suit.
function syncPins() {
  const t = today();
  for (const [k, p] of Object.entries(S.pins)) {
    const exact = S.cal.events.find((e) => evKey(e) === k);
    if (exact) { p.title = exact.title; continue; }
    const moved = S.cal.events.filter((e) => e.id === p.id && evDay(e) >= t).sort((a, b) => evDay(a).localeCompare(evDay(b)))[0];
    if (moved && !S.pins[evKey(moved)]) {
      delete S.pins[k];
      S.pins[evKey(moved)] = { id: moved.id, title: moved.title, date: evDay(moved) };
    }
  }
}

/* ============================================================
   Actualisation : à l'ouverture, à 05h00, et sur le bouton
   ============================================================ */

async function refresh(manual) {
  if (UI.refreshing) return;
  UI.refreshing = true;
  $('#refreshBtn').classList.add('spin');
  await syncNow();                 // d'abord les changements faits sur les autres appareils
  await Promise.all([fetchCalendar(), fetchNews()]);
  S.lastRefresh = Date.now();
  cleanup();
  save();
  UI.refreshing = false;
  $('#refreshBtn').classList.remove('spin');
  render(true);
  const n = UI.payNew; UI.payNew = 0;
  if (n) toast(n > 1 ? `${n} paiements Apple Pay à valider 💳` : '1 paiement Apple Pay à valider 💳');
  else if (manual) toast(S.cal.error && S.settings.gcalUrl ? 'Agenda : ' + S.cal.error : 'À jour ✓');
}

function cleanup() {
  const t = today();
  for (const [k, p] of Object.entries(S.pins)) if (p.date && p.date < t) delete S.pins[k];
}

function scheduleDailyRefresh() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(DAY_START_HOUR, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  setTimeout(() => { refresh(); scheduleDailyRefresh(); }, next - now + 1000);
}

/* ============================================================
   Éléments épinglés (l'écran de lancement est dans shell.js)
   ============================================================ */

function pinnedItems() {
  const t = today();
  const out = [];
  for (const p of Object.values(S.pins)) if (!p.date || p.date >= t) out.push({ title: p.title, date: p.date });
  for (const x of S.tasks) if (x.pinned && !x.done) out.push({ title: x.title, date: x.due || '' });
  if (appsOn()) for (const a of S.apps) if (a.pinned && (appOpen(a) || appWaiting(a))) out.push({ title: a.title, date: a.due || '' });
  return out.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
}

/* ============================================================
   Rendu
   ============================================================ */

function render(fromRefresh) {
  // Ne pas effacer un champ que l'on est en train de remplir.
  const a = document.activeElement;
  if (fromRefresh && a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { UI.pendingRender = true; return; }
  UI.pendingRender = false;

  if (!enabledTabs().includes(UI.tab)) UI.tab = 'home';
  $('#title').textContent = tabTitle(UI.tab);
  $('#subtitle').textContent = S.lastRefresh ? 'Actualisé à ' + new Date(S.lastRefresh).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
  renderTabs();
  $('#view').innerHTML = viewHtml(UI.tab);
}
const tabTitle = (tab) => (tab === 'home' ? cap(new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' })) : TAB_DEFS[tab].title);
const viewHtml = (tab) => ({ home: viewHome, dl: viewDeadlines, li: viewLinkedIn, habits: viewHabits, fin: viewFinance, work: viewWork, news: viewNews }[tab]());

const card = (title, body, extra) => `<section class="card"><div class="card-h"><h2>${title}</h2>${extra || ''}</div>${body}</section>`;
const empty = (txt) => `<p class="empty">${txt}</p>`;

/* ---------- Onglet 1 : Dashboard ---------- */

function viewHome() {
  const t = today();
  const evs = S.cal.events;
  let html = '';

  const wantCal = blockOn('agenda') || blockOn('deadlines');
  if (!wantCal) { /* agenda masqué */ } else if (!S.settings.gcalUrl) {
    html += `<section class="card connect">
      <h2>Connecte ton Google Agenda</h2>
      <p>Pour afficher ton emploi du temps et tes échéances en rouge, relie ton agenda (3 minutes, une seule fois). Le guide est dans les réglages.</p>
      <button class="btn primary" data-a="settings">Connecter</button>
    </section>`;
  } else if (S.cal.error) {
    html += `<div class="banner">Agenda non actualisé (${esc(S.cal.error)}) — affichage des dernières données connues.</div>`;
  }

  if (parseYmd(t).getDay() === 0) {
    html += `<section class="card connect recap-card">
      <h2>Ton récap de la semaine est prêt 🗓️</h2>
      <p>Habitudes, sport, travail, tâches, candidatures, finances et LinkedIn : le bilan de ta semaine.</p>
      <button class="btn primary" data-a="recap">Voir mon récap</button>
    </section>`;
  }

  if (blockOn('agenda')) {
  /* Emploi du temps : navigation par jour et par semaine */
  const day = UI.agendaDay || t;
  const wmon = mondayOf(day);
  const dayEvs = evs.filter((e) => evOnDay(e, day)).sort((a, b) => (a.allDay ? 0 : 1) - (b.allDay ? 0 : 1) || String(a.start).localeCompare(String(b.start)));
  const now = Date.now();
  const strip = navBar('agendaWeek', weekLabel(wmon), weekRange(wmon), true) + `<div class="days cal">${DOW.map((l, i) => {
    const d = addDays(wmon, i);
    return `<button class="${d === day ? 'on' : ''} ${d === t ? 'today' : ''}" data-a="agendaDay" data-id="${d}">
        <span>${l}</span><i>${parseYmd(d).getDate()}</i><u class="${evs.some((e) => evOnDay(e, d)) ? 'has' : ''}"></u>
      </button>`;
  }).join('')}</div>`;
  html += card(day === t ? "Aujourd'hui" : esc(cap(fmtDate(day, { weekday: 'long', day: 'numeric', month: 'long' }))), strip + (dayEvs.length ? `<ul class="agenda">${dayEvs.map((e) => {
    const past = day < t || (day === t && !e.allDay && new Date(e.end) < now);
    const live = day === t && !e.allDay && new Date(e.start) <= now && new Date(e.end) >= now;
    return `<li class="tap ${past ? 'past' : ''} ${live ? 'live' : ''}" data-a="event" data-id="${esc(evKey(e))}">
      <div class="when">${e.allDay ? '<span>Journée</span>' : `<span>${fmtTime(e.start)}</span><small>${fmtTime(e.end)}</small>`}</div>
      <i style="background:${esc(evColor(e))}"></i>
      <div class="what"><b>${esc(e.title)}</b>${e.location ? `<small>${esc(e.location)}</small>` : ''}${live ? '<em>En cours</em>' : ''}</div>
      ${e.description ? '<span class="more" aria-hidden="true">›</span>' : ''}
    </li>`;
  }).join('')}</ul>` : empty(!S.settings.gcalUrl ? 'Ton programme apparaîtra ici.' : day === t ? 'Rien de prévu aujourd’hui.' : 'Rien de prévu ce jour-là.')),
  `<span class="hd-r">${day === t ? `<span class="count">${dayEvs.length || ''}</span>` : '<button class="chipbtn" data-a="agendaToday">Aujourd’hui</button>'}${agendaEditOn() ? `<button class="chipbtn sq" data-a="newEvent" aria-label="Ajouter un événement">${ICON.plus}</button>` : ''}</span>`);

  }
  if (blockOn('today')) html += viewDueToday(t);
  if (seancesOn()) {
    html += `<button class="seance-btn" data-a="openSeances">
      <span class="ico"><svg viewBox="0 0 24 24"><path d="M6.5 6.5v11M17.500 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11"/></svg></span>
      <span class="txt"><b>Ma séance de sport</b><small>Programmes, séance guidée et progression</small></span>
      <span class="chev">›</span>
    </button>`;
  }
  if (blockOn('sport')) html += viewWorkouts(t, evs);
  if (blockOn('toc')) html += viewToc(t);
  if (parseYmd(t).getDay() !== 0) html += '<button class="link" data-a="recap" data-id="last">Voir le récap de la semaine dernière</button>';
  return html;
}

// Ce qui est à finir aujourd'hui : échéances rouges de l'agenda, tâches, travaux de groupe et candidatures
// dont la date est aujourd'hui, plus les tâches en retard pas encore terminées.
function viewDueToday(t) {
  const rows = [];
  for (const e of S.cal.events) {
    if (!isRed(e) || !evOnDay(e, t)) continue;
    rows.push(`<li>
      <span class="due-dot"></span>
      <div class="what tap" data-a="event" data-id="${esc(evKey(e))}"><b>${esc(e.title)}</b><small>Agenda${e.allDay ? '' : ' · ' + fmtTime(e.start)}</small></div>
    </li>`);
  }
  const tasks = S.tasks.filter((x) => !x.done && x.due && x.due <= t).sort((a, b) => a.due.localeCompare(b.due));
  for (const x of tasks) {
    rows.push(`<li>
      <button class="check" data-a="toggleTask" data-id="${x.id}" aria-label="Terminer">${ICON.check}</button>
      <div class="what tap" data-a="openTask" data-id="${x.id}"><b>${esc(x.title)}</b><small>${taskKind(x) === 'group' ? 'Travail de groupe' : 'To-do'}${x.due < t ? ` · <span class="late">en retard (${esc(fmtDate(x.due, { day: 'numeric', month: 'short' }))})</span>` : ''}</small></div>
    </li>`);
  }
  if (appsOn()) for (const a of S.apps) {
    if (!appOpen(a) || !a.due || a.due > t) continue;
    rows.push(`<li>
      <span class="due-dot"></span>
      <div class="what tap" data-a="goto" data-id="dl"><b>${esc(a.title)}</b><small>Candidature${a.due < t ? ' · <span class="late">en retard</span>' : ''}</small></div>
    </li>`);
  }
  return card('À finir aujourd’hui', rows.length ? `<ul class="rows">${rows.join('')}</ul>` : empty('Rien à rendre aujourd’hui. 🎉'),
    rows.length ? `<span class="count hot">${rows.length}</span>` : '<button class="chipbtn" data-a="goto" data-id="dl">Échéances</button>');
}

// Sommaire : un raccourci vers chaque onglet, avec ce qui attend dedans.
function viewToc(t) {
  const info = {
    dl: () => { const n = dlOpenCount(t); return n ? `${n} à venir` : 'Rien en attente'; },
    work: () => 'Série et Pomodoro',
    habits: () => { const st = habitStat(logicalDay()); return st.total ? `${st.n}/${st.total} aujourd’hui` : 'Routine du soir'; },
    li: () => 'Contact de la semaine',
    news: () => 'Les titres du jour',
    fin: () => { const n = payOn() ? S.fin.pending.length : 0; return n ? `${n} paiement${n > 1 ? 's' : ''} à valider` : 'Dépenses et revenus'; },
  };
  const tabs = enabledTabs().filter((x) => x !== 'home');
  if (!tabs.length) return '';
  return card('Sommaire', `<div class="toc">${tabs.map((x) => `<button data-a="goto" data-id="${x}">
      <svg viewBox="0 0 24 24">${TAB_DEFS[x].icon}</svg><span><b>${TAB_DEFS[x].title}</b><small>${info[x] ? esc(info[x]()) : ''}</small></span>
    </button>`).join('')}</div>`);
}

// Description d'un événement Google : parfois du HTML. On n'en garde que le texte, avec ses retours à la ligne et ses liens.
function descHtml(raw) {
  const txt = String(raw || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
  return esc(txt).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
}
function openEvent(k) {
  const e = S.cal.events.find((x) => evKey(x) === k);
  if (!e) return;
  let when;
  if (e.allDay) {
    const last = e.end && e.end > e.start ? addDays(e.end, -1) : e.start;
    const long = { weekday: 'long', day: 'numeric', month: 'long' };
    when = last > e.start ? `Du ${fmtDate(e.start, long)} au ${fmtDate(last, long)}` : cap(fmtDate(e.start, long)) + ' · toute la journée';
  } else {
    when = cap(fmtDate(evDay(e), { weekday: 'long', day: 'numeric', month: 'long' })) + ` · ${fmtTime(e.start)} – ${fmtTime(e.end)}`;
  }
  const desc = e.description ? `<div class="ev-desc">${descHtml(e.description)}</div>`
    : `<p class="hint">${e.description === undefined ? 'Pour voir les descriptions, mets à jour le script Google (⚙︎ Réglages › Copier le script, puis nouvelle version du déploiement).' : 'Pas de description pour cet événement.'}</p>`;
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <p class="over"><i class="ev-dot" style="background:${esc(evColor(e))}"></i>${esc(e.calendar || 'Agenda')}</p>
    <h2>${esc(e.title)}</h2>
    <ul class="ev-meta">
      <li>🗓️ <span>${esc(when)}</span></li>
      ${e.location ? `<li>📍 <a href="https://maps.apple.com/?q=${encodeURIComponent(e.location)}" target="_blank" rel="noopener">${esc(e.location)}</a></li>` : ''}
    </ul>
    ${desc}
    ${isRed(e) ? `<label class="ev-cat">Catégorie de cette échéance<select data-c="evCat" data-id="${esc(e.id)}">${dlCatOptions(S.evCat[e.id])}</select></label>` : ''}
    ${agendaButtons(e, k)}
    <button class="link" data-a="closeSheet">Fermer</button>`;
  $('#sheet').hidden = false;
  $('#sheetBody').scrollTop = 0;
}

function workoutList(evs) {
  const re = sportRegex();
  const list = [];
  if (re) for (const e of evs) if (re.test(e.title)) list.push({ key: evKey(e), title: e.title, date: evDay(e), time: e.allDay ? '' : fmtTime(e.start), manual: false, desc: !!e.description });
  for (const m of S.wk.manual) list.push({ key: 'm:' + m.id, title: m.title, date: m.date, time: '', manual: true });
  return list;
}

function viewWorkouts(t, evs) {
  const mon = mondayOf(t);
  const all = workoutList(evs);
  const todays = all.filter((w) => w.date === t);
  const week = all.filter((w) => w.date >= mon && w.date <= addDays(mon, 6));
  const done = week.filter((w) => S.wk.done[w.key]).sort((a, b) => a.date.localeCompare(b.date));
  const skip = (k) => !!S.wk.skip[k] && !S.wk.done[k];
  const skipBtn = (w) => (S.wk.done[w.key] ? '' : `<button class="ghost skip ${skip(w.key) ? 'on' : ''}" data-a="skipWorkout" data-id="${esc(w.key)}" aria-label="${skip(w.key) ? 'Rétablir la séance' : 'Séance annulée ou non faite'}">${ICON.close}</button>`);

  let body = todays.length ? `<ul class="rows">${todays.map((w) => `<li>
      <button class="check ${S.wk.done[w.key] ? 'on' : ''}" data-a="toggleWorkout" data-id="${esc(w.key)}" aria-label="Fait">${ICON.check}</button>
      <div class="what ${S.wk.done[w.key] || skip(w.key) ? 'struck' : ''} ${w.manual ? '' : 'tap'}" ${w.manual ? '' : `data-a="event" data-id="${esc(w.key)}"`}><b>${esc(w.title)}</b><small>${skip(w.key) ? 'Annulée / non faite' : (w.time ? 'Prévu à ' + w.time : 'Séance du jour') + (w.desc ? ' · voir le détail ›' : '')}</small></div>
      ${skipBtn(w)}
      ${w.manual ? `<button class="ghost" data-a="delWorkout" data-id="${esc(w.key)}" aria-label="Supprimer">${ICON.trash}</button>` : ''}
    </li>`).join('')}</ul>` : empty('Pas de séance prévue aujourd’hui.');

  body += `<form class="inline" data-f="addWorkout"><input name="title" placeholder="Ajouter une séance aujourd’hui…" autocomplete="off" enterkeyhint="done"><button class="add" aria-label="Ajouter">${ICON.plus}</button></form>`;

  body += `<div class="week">${DOW.map((l, i) => {
    const d = addDays(mon, i);
    const day = week.filter((w) => w.date === d);
    const nDone = day.filter((w) => S.wk.done[w.key]).length;
    const nPlan = day.filter((w) => !skip(w.key)).length;
    const nSkip = day.length - nPlan;
    return `<div class="${d === t ? 'today' : ''}"><span>${l}</span><i class="${nDone ? 'done' : nPlan ? 'plan' : nSkip ? 'skip' : ''}">${nDone ? ICON.check : !nPlan && nSkip ? ICON.close : ''}</i></div>`;
  }).join('')}</div>`;

  // Récap de la semaine : séances faites, annulées, et séances passées encore à valider.
  const recap = week.filter((w) => S.wk.done[w.key] || skip(w.key) || w.date < t).sort((a, b) => a.date.localeCompare(b.date));
  body += recap.length
    ? `<ul class="rows recap">${recap.map((w) => `<li>
        <button class="check ${S.wk.done[w.key] ? 'on' : ''}" data-a="toggleWorkout" data-id="${esc(w.key)}" aria-label="Fait">${ICON.check}</button>
        <div class="what ${skip(w.key) ? 'struck' : ''}"><b>${esc(w.title)}</b><small>${esc(cap(fmtDate(w.date, { weekday: 'long' })))}${S.wk.done[w.key] ? ' · fait' : skip(w.key) ? ' · annulée / non faite' : ' · à valider si fait'}</small></div>
        ${skipBtn(w)}
      </li>`).join('')}</ul>`
    : '<p class="hint">Aucune séance validée cette semaine pour l’instant.</p>';

  const nSkipped = week.filter((w) => skip(w.key)).length;
  return card('Sport', body, `<span class="count">${done.length} faite${done.length > 1 ? 's' : ''}${nSkipped ? ` · ${nSkipped} annulée${nSkipped > 1 ? 's' : ''}` : ''}</span>`);
}

/* ---------- Onglet : Échéances ----------
   Tout ce qui a une date limite, au même endroit : échéances de l'agenda (événements rouges),
   travaux de groupe, candidatures et to-do. Des catégories (modifiables) filtrent l'ensemble. */

const dlCatOf = (id) => S.dlCats.find((c) => c.id === id) || null;
const dlCatLabel = (id) => (dlCatOf(id) ? dlCatOf(id).label : '');
const dlMatch = (cat) => !UI.dlCat || (cat || '') === UI.dlCat;
const dlCatOptions = (cur) => `<option value="">Sans catégorie</option>${S.dlCats.map((c) => `<option value="${esc(c.id)}" ${c.id === cur ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}`;
const redEvents = (t) => S.cal.events.filter((e) => isRed(e) && (evDay(e) >= t || evOnDay(e, t))).sort((a, b) => evDay(a).localeCompare(evDay(b)));
const dlOpenCount = (t) => redEvents(t).length + S.tasks.filter((x) => !x.done).length + (appsOn() ? S.apps.filter(appOpen).length : 0);

function viewDeadlines() {
  const t = today();
  if (UI.dlCat && !dlCatOf(UI.dlCat)) UI.dlCat = '';
  let html = `<div class="chips"><button class="${UI.dlCat ? '' : 'on'}" data-a="dlCat" data-id="">Tout</button>${S.dlCats.map((c) => `<button class="${c.id === UI.dlCat ? 'on' : ''}" data-a="dlCat" data-id="${esc(c.id)}">${esc(c.label)}</button>`).join('')}<button class="edit" data-a="dlCats" aria-label="Gérer les catégories">${ICON.edit}</button></div>`;

  html += `<button class="btn primary wide add-dl" data-a="newTask">${ICON.plus}<span>Ajouter une échéance</span></button>`;

  /* 1. Échéances de l'agenda (événements rouges) */
  const reds = redEvents(t).filter((e) => dlMatch(S.evCat[e.id]));
  const shown = UI.allDeadlines ? reds : reds.slice(0, 6);
  html += card('Échéances de l’agenda', reds.length ? `<ul class="rows">${shown.map((e) => {
    const d = evDay(e) < t ? t : evDay(e);
    const k = evKey(e);
    const n = dayDiff(d, t);
    return `<li>
      <div class="datebox ${n <= 3 ? 'hot' : ''}"><b>${parseYmd(d).getDate()}</b><small>${parseYmd(d).toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '')}</small></div>
      <div class="what tap" data-a="event" data-id="${esc(k)}"><b>${esc(e.title)}</b><small>${esc(countdown(d))}${e.allDay ? '' : ' · ' + fmtTime(e.start)}${dlCatLabel(S.evCat[e.id]) ? ' · ' + esc(dlCatLabel(S.evCat[e.id])) : ''}</small></div>
      <button class="pin ${S.pins[k] ? 'on' : ''}" data-a="pinEvent" data-id="${esc(k)}" aria-label="Épingler">${ICON.pin}</button>
    </li>`;
  }).join('')}</ul>${reds.length > 6 ? `<button class="link" data-a="toggleDeadlines">${UI.allDeadlines ? 'Voir moins' : `Voir les ${reds.length} échéances`}</button>` : ''}`
    : empty(!S.settings.gcalUrl ? 'Les événements en rouge de ton agenda apparaîtront ici.' : UI.dlCat ? 'Aucune échéance de l’agenda dans cette catégorie. Touche une échéance pour lui donner une catégorie.' : 'Aucun événement rouge à venir dans ton agenda.'),
  '<span class="dot red"></span>');

  /* 2. Travaux de groupe */
  html += viewTasks(t, 'group');

  /* 3. Candidatures (rangées dans « Stage / pro ») */
  if (appsOn() && (!UI.dlCat || UI.dlCat === 'pro')) html += `<h3 class="sec">Candidatures</h3>` + viewApps();

  /* 4. To-do */
  html += viewTasks(t, 'todo');
  return html;
}

const taskKind = (x) => (x.kind === 'group' ? 'group' : 'todo');
function viewTasks(t, kind) {
  const mine = S.tasks.filter((x) => taskKind(x) === kind && dlMatch(x.cat));
  const open = mine.filter((x) => !x.done).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (a.due || '9999').localeCompare(b.due || '9999') || a.at - b.at);
  const done = mine.filter((x) => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  const showDone = kind === 'group' ? UI.showDoneG : UI.showDone;
  const row = (x) => {
    const bits = [];
    if (x.due) bits.push(`<span class="${!x.done && x.due < t ? 'late' : ''}">${esc(countdown(x.due))} · ${esc(fmtDate(x.due))}</span>`);
    if (dlCatLabel(x.cat)) bits.push(esc(dlCatLabel(x.cat)));
    return `<li>
      <button class="check ${x.done ? 'on' : ''}" data-a="toggleTask" data-id="${x.id}" aria-label="Terminer">${ICON.check}</button>
      <div class="what tap ${x.done ? 'struck' : ''}" data-a="openTask" data-id="${x.id}"><b>${esc(x.title)}</b>${bits.length ? `<small>${bits.join(' · ')}</small>` : ''}${x.desc ? `<small class="desc">${esc(x.desc)}</small>` : ''}</div>
      ${x.done ? '' : `<button class="pin ${x.pinned ? 'on' : ''}" data-a="pinTask" data-id="${x.id}" aria-label="Épingler">${ICON.pin}</button>`}
      <button class="ghost" data-a="openTask" data-id="${x.id}" aria-label="Modifier">${ICON.edit}</button>
    </li>`;
  };
  let body = open.length ? `<ul class="rows">${open.map(row).join('')}</ul>` : empty(kind === 'group' ? 'Aucun travail de groupe en cours.' : 'Aucune tâche en cours. 🎉');
  if (done.length) {
    body += `<button class="link" data-a="toggleDone" data-id="${kind}">${showDone ? 'Masquer' : 'Afficher'} les ${done.length} terminé${kind === 'group' ? '' : 'e'}${done.length > 1 ? 's' : ''}</button>`;
    if (showDone) body += `<ul class="rows">${done.map(row).join('')}</ul><button class="link danger" data-a="clearDone" data-id="${kind}">Effacer les ${kind === 'group' ? 'travaux terminés' : 'tâches terminées'}</button>`;
  }
  return card(kind === 'group' ? 'Travaux de groupe' : 'To-do', body, `<span class="count">${open.length || ''}</span>`);
}

// Fiche d'une tâche ou d'un travail de groupe : intitulé, date de rendu, type, catégorie, description.
function openTask(id) {
  const x = S.tasks.find((y) => y.id === id);
  if (!x) return;
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>${taskKind(x) === 'group' ? 'Travail de groupe' : 'Tâche'}</h2>
    <form class="stack" data-f="editTask">
      <input type="hidden" name="id" value="${x.id}">
      <label>Intitulé<input name="title" value="${esc(x.title)}" autocomplete="off"></label>
      <div class="two"><label>Date de rendu<input type="date" name="due" value="${esc(x.due || '')}"></label><label>Type<select name="kind"><option value="todo" ${taskKind(x) === 'todo' ? 'selected' : ''}>To-do</option><option value="group" ${taskKind(x) === 'group' ? 'selected' : ''}>Travail de groupe</option></select></label></div>
      <label>Catégorie<select name="cat">${dlCatOptions(x.cat)}</select></label>
      <label>Description (optionnelle)<textarea name="desc" rows="4" placeholder="Consignes, lien, répartition du travail…">${esc(x.desc || '')}</textarea></label>
      <button class="btn primary wide">Enregistrer</button>
    </form>
    <button class="link danger" data-a="delTask" data-id="${x.id}">Supprimer</button>
    <button class="link" data-a="closeSheet">Fermer</button>`;
  $('#sheet').hidden = false;
  $('#sheetBody').scrollTop = 0;
}

// Bulle d'ajout d'une échéance (to-do ou travail de groupe).
function openNewTask() {
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>Nouvelle échéance</h2>
    <form class="stack" data-f="addTask">
      <label>Type<select name="kind"><option value="todo">To-do</option><option value="group">Travail de groupe</option></select></label>
      <label>Intitulé<input name="title" placeholder="Ex. Rendre le dossier de marketing" autocomplete="off"></label>
      <div class="two"><label>Date de rendu (optionnelle)<input type="date" name="due"></label><label>Catégorie<select name="cat">${dlCatOptions(UI.dlCat)}</select></label></div>
      <label>Description (optionnelle)<textarea name="desc" rows="3" placeholder="Consignes, lien, répartition du travail…"></textarea></label>
      <button class="btn primary wide">Ajouter</button>
    </form>
    <button class="link" data-a="closeSheet">Annuler</button>`;
  $('#sheet').hidden = false;
  $('#sheetBody').scrollTop = 0;
}

// Gestion des catégories d'échéances.
function openDlCats() {
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>Catégories</h2>
    <p class="hint">Elles servent à trier les échéances, les travaux de groupe et les tâches. Supprimer une catégorie ne supprime pas ce qui était rangé dedans.</p>
    <ul class="toggles cats-list">${S.dlCats.map((c) => `<li><div><b>${esc(c.label)}</b></div><button class="ghost" data-a="dlCatDel" data-id="${esc(c.id)}" aria-label="Supprimer">${ICON.trash}</button></li>`).join('') || '<li><div><small>Aucune catégorie.</small></div></li>'}</ul>
    <form class="inline" data-f="addDlCat"><input name="label" placeholder="Nouvelle catégorie (ex. Association)" autocomplete="off" enterkeyhint="done"><button class="add" aria-label="Ajouter">${ICON.plus}</button></form>
    <button class="link" data-a="closeSheet">Fermer</button>`;
  $('#sheet').hidden = false;
}

/* ---------- Onglet 2 : LinkedIn ---------- */

const weekIndex = (mon) => Math.round((parseYmd(mon) - new Date(2024, 0, 1)) / (7 * 864e5));
// Cible de la semaine parmi les profils du secteur choisi (tous les profils défilent avant de revenir).
function weekTarget() {
  const mon = mondayOf(today());
  const pool = LI_TARGETS.filter((x) => S.settings.sector === 'all' || x.cat === S.settings.sector);
  const list = pool.length ? pool : LI_TARGETS;
  const n = list.length;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const step = [13, 11, 7, 5, 1].find((k) => gcd(k, n) === 1);
  const i = (((weekIndex(mon) + S.li.offset) * step) % n + n) % n;
  return { mon, target: list[i] };
}
function isoWeek(s) {
  const d = parseYmd(s); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
}

function liMessages(tg) {
  const me = S.settings.name.trim() || '[Ton prénom]';
  const pitch = S.settings.pitch.trim();
  const role = tg.role;
  const note = `Bonjour [Prénom], votre parcours en tant que ${role} m'inspire beaucoup. Auriez-vous 15 min pour échanger sur votre métier ? Merci d'avance ! ${me}`;
  const long = `Bonjour [Prénom],

Je m'appelle ${me}${pitch ? ', ' + pitch : ''}. Je m'intéresse de près à ${LI_CATS[tg.cat].topic}, et votre parcours en tant que ${role} a retenu mon attention.

${tg.ask}

Auriez-vous 15 minutes à m'accorder, par téléphone ou en visio, au moment qui vous arrange ? Votre retour d'expérience me serait très précieux pour affiner mon projet professionnel.

Merci d'avance pour votre temps,
${me}`;
  return { note, long };
}

function liStreak() {
  let n = 0;
  let mon = mondayOf(today());
  const has = (m) => S.li.history.some((h) => h.week === m);
  if (!has(mon)) mon = addDays(mon, -7);
  while (has(mon)) { n++; mon = addDays(mon, -7); }
  return n;
}

function viewLinkedIn() {
  const { mon, target: tg } = weekTarget();
  const doneEntry = S.li.history.find((h) => h.week === mon);
  const shownTg = doneEntry ? (LI_TARGETS.find((x) => x.role === doneEntry.role) || tg) : tg;
  const url = 'https://www.linkedin.com/search/results/people/?keywords=' + encodeURIComponent(shownTg.kw) + '&origin=GLOBAL_SEARCH_HEADER';
  const msgs = liMessages(shownTg);
  const text = UI.liMsg === 'note' ? msgs.note : msgs.long;
  const streak = liStreak();

  let html = `<section class="card slim"><label class="sector">Secteur ciblé
      <select data-c="liSector">
        <option value="all" ${S.settings.sector === 'all' ? 'selected' : ''}>Tous les secteurs</option>
        ${Object.keys(LI_CATS).map((k) => `<option value="${k}" ${S.settings.sector === k ? 'selected' : ''}>${esc(LI_CATS[k].label)}</option>`).join('')}
      </select></label></section>`;
  html += `<section class="card hero ${doneEntry ? 'ok' : ''}">
      <div class="hero-top"><span class="chip">Semaine ${isoWeek(mon)}</span><span class="chip soft">${esc(LI_CATS[shownTg.cat].label)}</span>${doneEntry ? '<span class="chip green">Contact fait ✓</span>' : ''}</div>
      <p class="over">Ta cible de la semaine</p>
      <h2 class="big">${esc(shownTg.role)}</h2>
      <p class="ask">${esc(shownTg.ask)}</p>
      <a class="btn primary wide" href="${esc(url)}" target="_blank" rel="noopener">${ICON.ext} Ouvrir la recherche LinkedIn</a>
      ${doneEntry ? '' : '<button class="link" data-a="liSkip">Proposer une autre cible</button>'}
    </section>`;

  html += card('Message prêt à envoyer', `
      <div class="seg"><button class="${UI.liMsg === 'note' ? 'on' : ''}" data-a="liMsg" data-id="note">Note d’invitation</button><button class="${UI.liMsg === 'long' ? 'on' : ''}" data-a="liMsg" data-id="long">Message complet</button></div>
      <pre class="msg">${esc(text)}</pre>
      <div class="msg-foot"><small class="${UI.liMsg === 'note' && text.length > 200 ? 'late' : ''}">${text.length} caractères${UI.liMsg === 'note' ? ' · limite LinkedIn gratuit : 200' : ''}</small>
      <button class="btn" data-a="liCopy">${ICON.copy} Copier</button></div>
      <p class="hint">Remplace [Prénom] par celui de la personne.${S.settings.name ? '' : ' Renseigne ton prénom dans les réglages ⚙︎ pour signer automatiquement.'}</p>`);

  html += doneEntry
    ? card('Validation', `<p class="okline">${ICON.check}<span>Bravo, contact de la semaine validé${doneEntry.who ? ' : <b>' + esc(doneEntry.who) + '</b>' : ''}.</span></p><button class="link danger" data-a="liUndo">Annuler la validation</button>`)
    : card('Validation', `<form class="stack" data-f="liDone"><input name="who" placeholder="Nom de la personne contactée (optionnel)" autocomplete="off"><button class="btn primary wide">${ICON.check} J’ai contacté quelqu’un cette semaine</button></form>`);

  const hist = S.li.history.slice().sort((a, b) => b.week.localeCompare(a.week));
  html += card('Historique', hist.length ? `<ul class="mini tall">${hist.map((h) => `<li><span>Sem. ${isoWeek(h.week)} · ${esc(fmtDate(h.week, { day: 'numeric', month: 'short' }))}</span><b>${esc(h.who || h.role)}</b>${h.who ? `<small>${esc(h.role)}</small>` : ''}</li>`).join('')}</ul>` : empty('Tes contacts validés apparaîtront ici.'),
  `<span class="count">${streak ? '🔥 ' + streak + ' sem. d’affilée' : hist.length ? hist.length + ' contact' + (hist.length > 1 ? 's' : '') : ''}</span>`);
  return html;
}

/* ---------- Onglet : Habitudes ---------- */

// Une habitude compte pour un jour donné si elle existait déjà et n'avait pas encore été retirée.
const activeHabits = (d) => S.habitList.filter((h) => (!h.from || h.from <= d) && (!h.end || d < h.end));
function habitStat(d) {
  const list = activeHabits(d); const st = S.habits[d] || {};
  return { n: list.filter((h) => st[h.id]).length, total: list.length };
}
const habitFull = (d) => { const s = habitStat(d); return s.total > 0 && s.n === s.total; };
function habitStreak() {
  let d = logicalDay(); let n = 0;
  if (!habitFull(d)) d = addDays(d, -1);
  while (habitFull(d)) { n++; d = addDays(d, -1); }
  return n;
}
function habitFirstDay() {
  const days = Object.keys(S.habits).filter((d) => Object.values(S.habits[d]).some(Boolean)).sort();
  return days[0] || logicalDay();
}
// Taux de réussite entre deux dates incluses ; null si aucune journée suivie sur la période.
function habitRate(a, b, first) {
  first = first || habitFirstDay();
  const cur = logicalDay();
  let n = 0, total = 0;
  for (let d = a < first ? first : a; d <= b && d <= cur; d = addDays(d, 1)) { const s = habitStat(d); n += s.n; total += s.total; }
  return total ? n / total : null;
}
function habitBest() {
  const cur = logicalDay(); let best = 0, run = 0;
  for (let d = habitFirstDay(); d <= cur; d = addDays(d, 1)) { run = habitFull(d) ? run + 1 : 0; best = Math.max(best, run); }
  return best;
}
const habitWeekMon = () => addDays(mondayOf(logicalDay()), 7 * UI.habitWeek);
const habitDefaultDay = () => (UI.habitWeek === 0 ? logicalDay() : addDays(habitWeekMon(), 6));
const habitSelDay = () => UI.habitDay || habitDefaultDay();
const pctTxt = (r) => (r == null ? '—' : Math.round(r * 100) + ' %');

function viewHabits() {
  const cur = logicalDay();
  const mon = habitWeekMon();
  const day = habitSelDay();
  const state = S.habits[day] || {};
  const list = activeHabits(day);
  const { n, total } = habitStat(day);
  const pct = total ? n / total : 0;
  const C = 2 * Math.PI * 52;
  const streak = habitStreak();
  const first = habitFirstDay();

  let html = `<section class="card ring-card">
      <svg class="ring" viewBox="0 0 120 120"><circle cx="60" cy="60" r="52"/><circle class="fill ${pct === 1 ? 'full' : ''}" cx="60" cy="60" r="52" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct)}"/></svg>
      <div class="ring-num"><b>${n}</b><span>/ ${total}</span></div>
      <div class="ring-side">
        <h2>${day === cur ? 'Ce soir' : esc(cap(fmtDate(day, { weekday: 'long', day: 'numeric', month: 'long' })))}</h2>
        <p>${!total ? 'Aucune habitude suivie ce jour-là.' : pct === 1 ? 'Routine complète, bien joué 👏' : n === 0 ? (day === cur ? 'Coche tes habitudes du jour.' : 'Rien de coché ce jour-là.') : `${day === cur ? 'Encore' : 'Il manquait'} ${total - n} pour une journée parfaite.`}</p>
        <span class="chip ${streak ? 'green' : 'soft'}">🔥 ${streak} jour${streak > 1 ? 's' : ''} parfait${streak > 1 ? 's' : ''} d’affilée</span>
      </div>
    </section>`;

  /* Semaine affichée : navigation vers les semaines passées */
  html += `<section class="card">${navBar('habitWeek', weekLabel(mon), weekRange(mon) + ' · ' + pctTxt(habitRate(mon, addDays(mon, 6), first)), UI.habitWeek < 0)}
    <div class="days">${DOW.map((l, i) => {
      const d = addDays(mon, i);
      const s = habitStat(d);
      const future = d > cur;
      return `<button class="${d === day ? 'on' : ''}" data-a="habitDay" data-id="${d}" ${future ? 'disabled' : ''}>
        <span>${l}</span>
        <i class="${future ? '' : habitFull(d) ? 'full' : s.n ? 'part' : ''}" style="--p:${s.total ? s.n / s.total : 0}">${parseYmd(d).getDate()}</i>
      </button>`;
    }).join('')}</div></section>`;

  html += list.length ? `<ul class="habits ${UI.habitEdit ? 'edit' : ''}">${list.map((h) => `<li class="${state[h.id] ? 'on' : ''}" data-a="toggleHabit" data-id="${h.id}">
      <span class="emoji">${esc(h.icon)}</span>
      <div><b>${esc(h.title)}</b>${h.desc ? `<small>${esc(h.desc)}</small>` : ''}</div>
      ${UI.habitEdit ? `<button class="ghost edit" data-a="habitModify" data-id="${h.id}" aria-label="Modifier">${ICON.edit}</button><button class="ghost del" data-a="delHabit" data-id="${h.id}" aria-label="Retirer">${ICON.trash}</button>` : `<span class="tick">${ICON.check}</span>`}
    </li>`).join('')}</ul>` : `<section class="card">${empty('Aucune habitude pour ce jour. Ajoute-en une ci-dessous.')}</section>`;

  const eh = UI.habitEditId ? S.habitList.find((h) => h.id === UI.habitEditId) : null;
  html += UI.habitEdit
    ? card(eh ? 'Modifier l’habitude' : 'Ajouter une habitude', `<form class="stack" data-f="addHabit">
        <div class="emoji-row"><input name="icon" placeholder="🙂" maxlength="4" autocomplete="off" aria-label="Emoji" value="${eh ? esc(eh.icon) : ''}"><input name="title" placeholder="Nom (ex. Lecture)" autocomplete="off" value="${eh ? esc(eh.title) : ''}"></div>
        <input name="desc" placeholder="Objectif (ex. 20 pages) — optionnel" autocomplete="off" enterkeyhint="done" value="${eh ? esc(eh.desc || '') : ''}">
        <button class="btn primary wide">${eh ? 'Enregistrer' : 'Ajouter'}</button>
      </form>
      <p class="hint">✎ modifie une habitude, la corbeille la retire à partir d’aujourd’hui (elle reste dans ton historique).</p>
      <button class="link" data-a="habitEdit">Terminer</button>`)
    : '<button class="link" data-a="habitEdit">Ajouter, modifier ou retirer des habitudes</button>';

  /* La semaine en un coup d'œil */
  const days = DOW.map((_, i) => addDays(mon, i));
  const rowsH = S.habitList.filter((h) => days.some((d) => d <= cur && activeHabits(d).includes(h)));
  if (rowsH.length) {
    html += card('La semaine en un coup d’œil', `<div class="matrix tap" data-a="habitZoom">
        <div class="mrow head"><span></span>${DOW.map((l) => `<i>${l}</i>`).join('')}</div>
        ${rowsH.map((h) => `<div class="mrow"><span>${esc(h.icon)} ${esc(h.title)}</span>${days.map((d) => {
          const on = (S.habits[d] || {})[h.id];
          const off = d > cur || !activeHabits(d).includes(h);
          return `<i class="${off ? 'na' : on ? 'on' : 'miss'}"></i>`;
        }).join('')}</div>`).join('')}
      </div>`, '<button class="chipbtn" data-a="habitZoom">Mois, année ›</button>');
  }

  /* Courbe de progression */
  let pts;
  if (UI.chartMode === 'w') {
    const m0 = mondayOf(cur);
    pts = Array.from({ length: 12 }, (_, i) => {
      const m = addDays(m0, -7 * (11 - i));
      return { v: addDays(m, 6) < first ? null : habitRate(m, addDays(m, 6), first), label: i === 0 || i === 11 || i === 6 ? fmtDate(m, { day: 'numeric', month: 'short' }) : '' };
    });
  } else {
    pts = Array.from({ length: 30 }, (_, i) => {
      const d = addDays(cur, -(29 - i));
      return { v: d < first ? null : habitRate(d, d, first), label: i === 0 || i === 29 || i === 15 ? fmtDate(d, { day: 'numeric', month: 'short' }) : '' };
    });
  }
  const best = Math.max(habitBest(), streak);
  html += card('Progression', `
      <div class="seg"><button class="${UI.chartMode === 'w' ? 'on' : ''}" data-a="chartMode" data-id="w">12 semaines</button><button class="${UI.chartMode === 'd' ? 'on' : ''}" data-a="chartMode" data-id="d">30 jours</button></div>
      ${lineChart(pts)}
      <div class="stats3 flat">
        <div><b>${pctTxt(habitRate(addDays(cur, -6), cur, first))}</b><small>7 derniers jours</small></div>
        <div><b>${pctTxt(habitRate(addDays(cur, -29), cur, first))}</b><small>30 derniers jours</small></div>
        <div><b>${best} j</b><small>record de jours parfaits</small></div>
      </div>
      <p class="hint">Part des habitudes cochées ${UI.chartMode === 'w' ? 'chaque semaine' : 'chaque jour'}, en %.</p>`);
  html += '<p class="hint center">La journée se termine à 05h00 : tu peux cocher ta routine après minuit.</p>';
  return html;
}

// Bulle « En un coup d'œil » : chaque habitude en cases de couleur sur une semaine, un mois, un an ou depuis le début.
const HZ_MODES = { w: 'Semaine', m: 'Mois', y: 'Année', all: 'Tout' };
function openHabitZoom() {
  const z = UI.hz = UI.hz || { mode: 'm', off: 0 };
  const cur = logicalDay(), first = habitFirstDay();
  const long = { day: 'numeric', month: 'short', year: 'numeric' };
  let a, b, title, sub = '';
  if (z.mode === 'w') {
    a = addDays(mondayOf(cur), 7 * z.off); b = addDays(a, 6); title = weekLabel(a); sub = weekRange(a);
  } else if (z.mode === 'm') {
    const ym = addMonths(cur.slice(0, 7), z.off);
    a = ym + '-01'; b = ym + '-' + pad(monthLast(ym));
    title = cap(parseYmd(a).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }));
  } else {
    b = z.mode === 'y' ? addDays(cur, 364 * z.off) : cur;
    a = mondayOf(z.mode === 'y' ? addDays(b, -363) : first);   // colonnes = semaines, du lundi au dimanche
    title = z.mode === 'all' ? 'Depuis le début' : z.off ? 'Année glissante' : '12 derniers mois';
    sub = `${fmtDate(z.mode === 'all' ? first : a, long)} → ${fmtDate(b, long)}`;
  }
  const days = [];
  for (let d = a; d <= b; d = addDays(d, 1)) days.push(d);
  const active = (h, d) => d >= first && d <= cur && (!h.from || h.from <= d) && (!h.end || d < h.end);
  const calendar = z.mode === 'y' || z.mode === 'all';

  // Une ligne de cases (semaine, mois), ou une grille dont chaque colonne est une semaine (année, tout).
  const grid = (cell, marks) => {
    if (!calendar) {
      const lab = marks ? `<div class="hz-lab">${days.map((d, i) => `<span>${z.mode === 'w' ? DOW[i] : i === 0 || (i + 1) % 5 === 0 ? i + 1 : ''}</span>`).join('')}</div>` : '';
      return `<div class="hz-grid ${z.mode}" style="--n:${days.length}">${lab}<div class="hz-cells">${days.map(cell).join('')}</div></div>`;
    }
    let out = '';
    for (let i = 0; i < days.length; i += 53 * 7) {
      const part = days.slice(i, i + 53 * 7), n = Math.ceil(part.length / 7);
      const lab = marks ? `<div class="hz-lab">${Array.from({ length: n }, (_, w) => {
        const m = part.slice(w * 7, w * 7 + 7).find((d) => d.endsWith('-01'));
        return `<span>${m ? parseYmd(m).toLocaleDateString('fr-FR', { month: 'short' }).slice(0, n > 30 ? 1 : 4).toUpperCase() : ''}</span>`;
      }).join('')}</div>` : '';
      out += `<div class="hz-grid cal" style="--n:${n}">${lab}<div class="hz-cells">${part.map(cell).join('')}</div></div>`;
    }
    return out;
  };

  const rows = S.habitList.map((h) => {
    let n = 0, total = 0;
    const cells = grid((d) => {
      if (!active(h, d)) return '<i class="na"></i>';
      total++;
      if (!(S.habits[d] || {})[h.id]) return '<i></i>';
      n++; return '<i class="on"></i>';
    });
    return total ? `<div class="hz-row"><div class="hz-h"><b>${esc(h.icon)} ${esc(h.title)}</b><small>${n}/${total} · ${pctTxt(n / total)}</small></div>${cells}</div>` : '';
  }).join('');
  const all = grid((d) => {
    const s = d >= first && d <= cur ? habitStat(d) : { total: 0 };
    return s.total ? `<i class="${s.n ? 'heat' : ''}" style="--p:${(s.n / s.total).toFixed(2)}"></i>` : '<i class="na"></i>';
  }, true);

  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>En un coup d’œil</h2>
    <div class="seg four">${Object.entries(HZ_MODES).map(([k, l]) => `<button class="${k === z.mode ? 'on' : ''}" data-a="hzMode" data-id="${k}">${l}</button>`).join('')}</div>
    <div class="hz-nav">${z.mode === 'all' ? `<div class="nav"><div><b>${title}</b><small>${esc(sub)}</small></div></div>` : navBar('hzNav', title, sub, z.off < 0)}</div>
    ${rows ? `<div class="hz-row total"><div class="hz-h"><b>Toutes les habitudes</b><small>${pctTxt(habitRate(a, b, first))}</small></div>${all}</div>${rows}
    <p class="hint">${calendar ? 'Une colonne = une semaine, du lundi (en haut) au dimanche. ' : ''}Première ligne : plus le vert est vif, plus tu as coché d’habitudes ce jour-là.</p>` : empty('Aucune habitude suivie sur cette période.')}
    <button class="link" data-a="closeSheet">Fermer</button>`;
  $('#sheet').hidden = false;
}

/* ---------- Onglet : Finances ---------- */

const curMonth = () => today().slice(0, 7);
const monthLast = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
// Un abonnement compte à partir du mois où il a été créé, jusqu'au mois où il a été arrêté (exclu).
const subActive = (s, ym) => (!s.from || s.from <= ym) && (!s.end || ym < s.end);
const subDate = (s, ym) => ym + '-' + pad(Math.min(s.day, monthLast(ym)));

// Catégories de dépenses.
const FIN_CATS = [
  { id: 'food', icon: '🛒', label: 'Courses', kw: 'carrefour|monoprix|franprix|lidl|auchan|leclerc|intermarch|casino|picard|aldi|super u|naturalia|biocoop|boulang' },
  { id: 'resto', icon: '🍔', label: 'Restos & sorties', kw: 'restaurant|resto|mcdo|mcdonald|burger|kfc|pizza|sushi|kebab|uber eats|ubereats|deliveroo|starbucks|café|cafe|bar |brasserie|bistro|tacos' },
  { id: 'transport', icon: '🚆', label: 'Transport', kw: 'sncf|ratp|navigo|uber|bolt|blablacar|flixbus|ouigo|tgv|total|essence|station|parking|péage|peage|lime|velib|taxi|train' },
  { id: 'home', icon: '🏠', label: 'Logement', kw: 'loyer|edf|engie|ikea|leroy|castorama|assurance hab' },
  { id: 'study', icon: '📚', label: 'Études', kw: 'fnac|librairie|cultura|gibert|concours|tage|inscription|papeterie' },
  { id: 'sport', icon: '💪', label: 'Sport', kw: 'decathlon|basic fit|basic-fit|fitness|salle de sport|go sport|intersport' },
  { id: 'shop', icon: '🛍️', label: 'Shopping', kw: 'zara|h&m|uniqlo|nike|adidas|amazon|zalando|vinted|shein|apple store|sephora|action' },
  { id: 'health', icon: '💊', label: 'Santé', kw: 'pharmac|médecin|medecin|doctolib|dentiste|opticien' },
  { id: 'fun', icon: '🎮', label: 'Loisirs', kw: 'cinéma|cinema|ugc|pathé|pathe|gaumont|concert|steam|playstation|netflix|spotify|billet' },
  { id: 'other', icon: '🏷️', label: 'Autre', kw: '' },
];
const catOf = (id) => FIN_CATS.find((c) => c.id === id) || null;
const catKey = (label) => String(label || '').trim().toLowerCase();
// Catégorie proposée pour un libellé : celle que tu as déjà choisie pour ce libellé, sinon un mot-clé connu.
function catGuess(label) {
  const k = catKey(label);
  if (!k) return '';
  if (S.fin.catMemo[k]) return S.fin.catMemo[k];
  const hit = FIN_CATS.find((c) => c.kw && new RegExp(c.kw, 'i').test(k));
  return hit ? hit.id : '';
}
const catSelect = (attrs, cur, emptyLabel) => `<label class="pill ${cur ? 'set' : ''}"><select ${attrs} aria-label="Catégorie"><option value="">${emptyLabel}</option>${FIN_CATS.map((c) => `<option value="${c.id}" ${c.id === cur ? 'selected' : ''}>${c.icon} ${c.label}</option>`).join('')}</select></label>`;
// Dépense avancée pour les parents : comptée dans mes dépenses comme les autres, et suivie en plus dans le tableau des remboursements.
const isAdv = (e) => e.type === 'out' && e.by === 'parents';

// Totaux entre deux dates incluses (au plus deux mois à cheval), abonnements compris.
function finRange(a, b) {
  const r = { in: 0, out: 0, subs: 0, adv: 0 };
  for (const e of S.fin.entries) if (e.date >= a && e.date <= b) { r[e.type] += e.amount; if (isAdv(e)) r.adv += e.amount; }
  for (const ym of new Set([a.slice(0, 7), b.slice(0, 7)])) for (const s of S.fin.subs) {
    const d = subDate(s, ym);
    if (subActive(s, ym) && d >= a && d <= b) { r.out += s.amount; r.subs += s.amount; if (s.by === 'parents') r.adv += s.amount; }
  }
  return r;
}

// Petit point à côté d'une dépense avancée pour les parents : orange = à rembourser, vert = remboursé.
const parDot = (by, paid) => (by === 'parents' && parentsOn() ? `<i class="pdot ${paid ? 'ok' : ''}" role="img" aria-label="${paid ? 'Remboursé par les parents' : 'À rembourser par les parents'}"></i>` : '');
const noteHtml = (x) => (x.note ? `<small class="desc">${esc(x.note)}</small>` : '');

// Fiche d'une dépense, d'un revenu, d'un abonnement ou d'un paiement à valider. ref : « entry:id », « sub:id » ou « pay:id ».
function finFind(ref) {
  const i = ref.indexOf(':'), kind = ref.slice(0, i), id = ref.slice(i + 1);
  const x = { entry: S.fin.entries, sub: S.fin.subs, pay: S.fin.pending }[kind].find((y) => y.id === id);
  return { kind, x };
}
function openFin(ref) {
  const { kind, x } = finFind(ref);
  if (!x) return;
  const income = kind === 'entry' && x.type === 'in';
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>${{ sub: 'Abonnement', pay: 'Paiement à valider', entry: income ? 'Revenu' : 'Dépense' }[kind]}</h2>
    <form class="stack" data-f="finEdit">
      <input type="hidden" name="ref" value="${esc(ref)}">
      <label>Intitulé<input name="label" value="${esc(x.label || '')}" autocomplete="off"></label>
      <label>Description (optionnelle)<textarea name="note" rows="2" placeholder="Ex. cadeau pour Léa, à partager avec…">${esc(x.note || '')}</textarea></label>
      ${kind === 'entry' ? `<div class="two"><label>Montant €<input name="amount" inputmode="decimal" value="${String(x.amount).replace('.', ',')}" autocomplete="off"></label><label>Date<input type="date" name="date" value="${esc(x.date)}"></label></div>`
      : `<p class="hint">${eur(x.amount)}${kind === 'sub' ? ` par mois, le ${x.day}` : ` · ${esc(fmtDate(x.date))}${x.card ? ' · ' + esc(x.card) : ''}`}</p>`}
      ${income || kind === 'sub' ? '' : `<label>Catégorie<select name="cat"><option value="">Non classé</option>${FIN_CATS.map((c) => `<option value="${c.id}" ${c.id === x.cat ? 'selected' : ''}>${c.icon} ${c.label}</option>`).join('')}</select></label>`}
      ${income || !parentsOn() ? '' : `<label class="swrow"><span><b>Pris en charge par les parents</b><small>${kind === 'sub' ? 'Chaque mois, il s’ajoute aux remboursements à recevoir' : 'S’ajoute au tableau des remboursements'}</small></span><input type="checkbox" name="parents" ${x.by === 'parents' ? 'checked' : ''}></label>`}
      <button class="btn primary wide">Enregistrer</button>
    </form>
    ${kind === 'pay' ? '' : `<button class="link danger" data-a="${kind === 'sub' ? 'delSub' : 'delEntry'}" data-id="${esc(x.id)}">${kind === 'sub' ? 'Arrêter l’abonnement' : 'Supprimer'}</button>`}
    <button class="link" data-a="closeSheet">Fermer</button>`;
  $('#sheet').hidden = false;
  $('#sheetBody').scrollTop = 0;
}

function viewFinance() {
  const t = today();
  const ym = UI.finMonth || curMonth();
  const isCur = ym === curMonth();
  const m0 = ym + '-01', m1 = ym + '-' + pad(monthLast(ym));
  const block = (label, sub, x) => {
    const bal = x.in - x.out;
    const max = Math.max(x.in, x.out, 1);
    return `<section class="card fin">
      <div class="card-h"><h2>${label}</h2><span class="count">${sub}</span></div>
      <div class="bal ${bal < 0 ? 'neg' : 'pos'}">${bal > 0 ? '+' : ''}${eur(bal)}</div>
      <div class="bars">
        <div><span>Gagné</span><i><u class="g" style="width:${(x.in / max) * 100}%"></u></i><b>${eur(x.in)}</b></div>
        <div><span>Dépensé</span><i><u class="r" style="width:${(x.out / max) * 100}%"></u></i><b>${eur(x.out)}</b></div>
      </div>
    </section>`;
  };
  const monthName = cap(parseYmd(m0).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }));
  const M = finRange(m0, m1);
  const prev = finRange(addMonths(ym, -1) + '-01', addMonths(ym, -1) + '-' + pad(monthLast(addMonths(ym, -1))));
  const hasPrev = prev.in || prev.out;

  let html = '';
  const show = UI.finShow || '';               // '' = tout, 'out' = dépenses, 'in' = revenus
  const pend = payOn() && show !== 'in' ? S.fin.pending : [];
  if (pend.length) {
    html += `<section class="card pay">
      <div class="card-h"><h2>Apple Pay à valider</h2><span class="count">${eur(pend.reduce((x, p) => x + p.amount, 0))}</span></div>
      <ul class="rows">${pend.map((p) => `<li class="wrap">
        <div class="what tap" data-a="openFin" data-id="pay:${esc(p.id)}"><b>${esc(p.label || 'Paiement Apple Pay')}${parDot(p.by)}</b><small>${esc(fmtDate(p.date))}${p.card ? ' · ' + esc(p.card) : ''}</small>${noteHtml(p)}</div>
        <b class="amt out">−${eur(p.amount)}</b>
        <button class="round no" data-a="payNo" data-id="${esc(p.id)}" aria-label="Ignorer">${ICON.close}</button>
        <button class="round yes" data-a="payOk" data-id="${esc(p.id)}" aria-label="Valider">${ICON.check}</button>
        <div class="tags">${catSelect(`data-c="payCat" data-id="${esc(p.id)}"`, p.cat, 'Catégorie')}</div>
      </li>`).join('')}</ul>
      ${pend.length > 1 ? '<button class="btn wide" data-a="payAll">Tout valider</button>' : ''}
      <p class="hint">Touche un paiement pour changer son intitulé ou ajouter une description. Validé, il devient une dépense ; ignoré, il n’est pas compté et ne reviendra pas.</p>
    </section>`;
  }
  html += `<section class="card slim">${navBar('finMonth', monthName, isCur ? 'Mois en cours' : 'Historique', !isCur)}</section>`;
  html += `<div class="fin-bar"><div class="seg three">${[['', 'Tout'], ['out', 'Dépenses'], ['in', 'Revenus']].map(([k, l]) => `<button class="${k === show ? 'on' + (k === 'out' ? ' red' : k === 'in' ? ' green' : '') : ''}" data-a="finShow" data-id="${k}">${l}</button>`).join('')}</div>
    <button class="add" data-a="newEntry" aria-label="Ajouter une dépense ou un revenu">${ICON.plus}</button></div>`;
  if (!show) {
    if (isCur) {
      const mon = mondayOf(t);
      html += block('Cette semaine', weekRange(mon), finRange(mon, addDays(mon, 6)));
    }
    html += block(isCur ? 'Ce mois-ci' : 'Bilan du mois', M.subs ? `dont ${eur(M.subs)} d’abonnements` : '', M);
    if (M.adv && parentsOn()) html += `<p class="hint center">Dont ${eur(M.adv)} avancés pour tes parents ce mois-ci.</p>`;
    if (hasPrev) html += `<p class="hint center">Mois précédent : ${eur(prev.in)} gagnés, ${eur(prev.out)} dépensés.</p>`;
  } else {
    html += `<section class="card fin">
      <div class="card-h"><h2>${show === 'in' ? 'Revenus du mois' : 'Dépenses du mois'}</h2>${hasPrev ? `<span class="count">mois précédent : ${eur(prev[show])}</span>` : ''}</div>
      <div class="bal ${show === 'in' ? 'pos' : ''}">${eur(M[show])}</div>
      ${show === 'out' && M.adv && parentsOn() ? `<p class="hint">Dont ${eur(M.adv)} avancés pour tes parents.</p>` : ''}
    </section>`;
  }

  const moves = S.fin.entries.filter((e) => e.date >= m0 && e.date <= m1).map((e) => ({ ...e }))
    .concat(S.fin.subs.filter((s) => subActive(s, ym)).map((s) => ({ id: s.id, type: 'out', amount: s.amount, label: s.label, note: s.note, date: subDate(s, ym), sub: true, by: s.by, paid: (s.paid || {})[ym] })))
    .filter((e) => !show || e.type === show)
    .sort((a, b) => b.date.localeCompare(a.date));
  html += show === 'in' ? finSources(m0, m1) : finCats(ym, m0, m1);
  const shown = moves.slice(0, UI.finN || FIN_PAGE);
  const needCat = (e) => e.type === 'out' && !e.sub && !catOf(e.cat);   // le menu de catégorie n'apparaît que s'il manque
  html += card({ '': 'Mouvements du mois', out: 'Détail des dépenses', in: 'Détail des revenus' }[show], moves.length ? `<ul class="rows">${shown.map((e) => `<li class="${needCat(e) ? 'wrap' : ''}">
      <div class="sign ${e.type}">${e.type === 'in' ? '+' : '−'}</div>
      <div class="what tap" data-a="openFin" data-id="${e.sub ? 'sub' : 'entry'}:${esc(e.id)}"><b>${esc(e.label || (e.type === 'in' ? 'Revenu' : 'Dépense'))}${parDot(e.by, e.paid)}</b><small>${esc(fmtDate(e.date))}${e.sub ? ' · abonnement' : ''}${e.src === 'applepay' ? ' · Apple Pay' : ''}${catOf(e.cat) && !e.sub ? ` · ${catOf(e.cat).icon} ${catOf(e.cat).label}` : ''}</small>${noteHtml(e)}</div>
      <b class="amt ${e.by === 'parents' && parentsOn() ? 'adv' : e.type}">${e.type === 'in' ? '+' : '−'}${eur(e.amount)}</b>
      ${e.sub ? '' : `<button class="ghost" data-a="delEntry" data-id="${e.id}" aria-label="Supprimer">${ICON.trash}</button>`}
      ${!needCat(e) ? '' : `<div class="tags">${catSelect(`data-c="finCat" data-id="${e.id}"`, e.cat, 'Catégorie')}</div>`}
    </li>`).join('')}</ul>${moreBtn('finMore', shown.length, moves.length)}${shown.length === moves.length && hasPrev ? '<button class="link" data-a="finMonth" data-id="-1">Voir le mois précédent ›</button>' : ''}<p class="hint">Touche une ligne pour la modifier ou ajouter une description.${parentsOn() && shown.some((e) => e.by === 'parents') ? '<br><i class="pdot"></i> à rembourser par tes parents &nbsp; <i class="pdot ok"></i> remboursé' : ''}</p>` : empty(`${show === 'in' ? 'Aucun revenu' : show === 'out' ? 'Aucune dépense' : 'Aucun mouvement'} ${isCur ? 'ce mois-ci' : 'ce mois-là'}.`) + (hasPrev ? '<button class="link" data-a="finMonth" data-id="-1">Voir le mois précédent ›</button>' : ''), `<span class="count">${moves.length || ''}</span>`);

  if (isCur && show !== 'in') {
    const subs = S.fin.subs.filter((s) => subActive(s, ym));
    const subsTotal = subs.reduce((x, s) => x + s.amount, 0);
    html += card('Abonnements mensuels', `${subs.length ? `<ul class="rows">${subs.map((s) => `<li>
        <div class="datebox"><b>${s.day}</b><small>/ mois</small></div>
        <div class="what tap" data-a="openFin" data-id="sub:${esc(s.id)}"><b>${esc(s.label)}${parDot(s.by, (s.paid || {})[ym])}</b><small>Compté automatiquement chaque mois</small>${noteHtml(s)}</div>
        <b class="amt ${s.by === 'parents' && parentsOn() ? 'adv' : 'out'}">${eur(s.amount)}</b>
        <button class="ghost" data-a="delSub" data-id="${s.id}" aria-label="Arrêter">${ICON.trash}</button>
      </li>`).join('')}</ul>` : empty('Ajoute tes abonnements fixes (Spotify, salle, forfait…) avec le +.')}`, `<span class="hd-r"><span class="count">${subsTotal ? eur(subsTotal) + ' / mois' : ''}</span><button class="chipbtn sq" data-a="newSub" aria-label="Ajouter un abonnement">${ICON.plus}</button></span>`);
  }
  if (show !== 'in') html += finParents();
  return html;
}

const FIN_PAGE = 10;   // lignes affichées au départ dans les longues listes
const moreBtn = (action, n, total) => (n < total ? `<button class="btn wide more" data-a="${action}">Voir plus ancien (${total - n})</button>` : total > FIN_PAGE ? `<button class="link" data-a="${action}" data-id="0">Réduire la liste</button>` : '');

// Sources de revenus du mois, regroupées par intitulé.
function finSources(m0, m1) {
  const sums = {};
  for (const e of S.fin.entries) {
    if (e.type !== 'in' || e.date < m0 || e.date > m1) continue;
    const s = sums[catKey(e.label)] = sums[catKey(e.label)] || { label: e.label || 'Sans intitulé', v: 0 };
    s.v += e.amount;
  }
  const rows = Object.values(sums).sort((a, b) => b.v - a.v);
  if (!rows.length) return '';
  const total = rows.reduce((x, r) => x + r.v, 0);
  return card('Par source', `<div class="bars cats">${rows.map((r) => `<div><span>${esc(r.label)}</span><i><u class="g" style="width:${(r.v / rows[0].v) * 100}%"></u></i><b>${eur(r.v)}</b><em>${Math.round((r.v / total) * 100)} %</em></div>`).join('')}</div>`, `<span class="count">${eur(total)}</span>`);
}

// Bulle d'ajout d'une dépense ou d'un revenu.
function openNewEntry() {
  const out = UI.finType !== 'in';
  const ym = UI.finMonth || curMonth();
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>Ajouter</h2>
    <form class="stack" data-f="addEntry">
      <div class="seg"><button type="button" class="${out ? 'on red' : ''}" data-a="finType" data-id="out">Dépense</button><button type="button" class="${out ? '' : 'on green'}" data-a="finType" data-id="in">Revenu</button></div>
      <div class="two"><label>Montant €<input name="amount" inputmode="decimal" placeholder="0,00" autocomplete="off"></label><label>Date<input type="date" name="date" value="${ym === curMonth() ? today() : ym + '-' + pad(monthLast(ym))}"></label></div>
      <label>Intitulé<input name="label" placeholder="${out ? 'Ex. Courses' : 'Ex. Uber Eats, vente, salaire'}" autocomplete="off"></label>
      ${out ? `<label>Catégorie<select name="cat"><option value="">Automatique</option>${FIN_CATS.map((c) => `<option value="${c.id}">${c.icon} ${c.label}</option>`).join('')}</select></label>` : ''}
      <label>Description (optionnelle)<textarea name="note" rows="2"></textarea></label>
      ${out && parentsOn() ? '<label class="swrow"><span><b>Pris en charge par les parents</b><small>S’ajoute au tableau des remboursements</small></span><input type="checkbox" name="parents"></label>' : ''}
      <button class="btn primary wide">Enregistrer ${out ? 'la dépense' : 'le revenu'}</button>
    </form>
    <button class="link" data-a="closeSheet">Annuler</button>`;
  $('#sheet').hidden = false;
  $('#sheetBody').scrollTop = 0;
}

// Bulle d'ajout d'un abonnement.
function openNewSub() {
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>Nouvel abonnement</h2>
    <form class="stack" data-f="addSub">
      <label>Nom<input name="label" placeholder="Ex. Spotify, salle, forfait" autocomplete="off"></label>
      <div class="two"><label>Montant € / mois<input name="amount" inputmode="decimal" autocomplete="off"></label><label>Jour du prélèvement<input name="day" inputmode="numeric" placeholder="1 à 31" autocomplete="off"></label></div>
      ${parentsOn() ? '<label class="swrow"><span><b>Pris en charge par les parents</b><small>Chaque mois, il s’ajoute aux remboursements à recevoir</small></span><input type="checkbox" name="parents"></label>' : ''}
      <button class="btn primary wide">Ajouter l’abonnement</button>
    </form>
    <button class="link" data-a="closeSheet">Annuler</button>`;
  $('#sheet').hidden = false;
  $('#sheetBody').scrollTop = 0;
}

// Répartition des dépenses du mois par catégorie.
function finCats(ym, m0, m1) {
  const sums = {};
  for (const e of S.fin.entries) if (e.type === 'out' && e.date >= m0 && e.date <= m1) sums[e.cat || ''] = (sums[e.cat || ''] || 0) + e.amount;
  const subs = S.fin.subs.filter((s) => subActive(s, ym)).reduce((x, s) => x + s.amount, 0);
  const rows = FIN_CATS.filter((c) => sums[c.id]).map((c) => ({ label: `${c.icon} ${c.label}`, v: sums[c.id] }));
  if (subs) rows.push({ label: '🔁 Abonnements', v: subs });
  if (sums['']) rows.push({ label: '❔ Non classé', v: sums[''], none: true });
  if (!rows.length) return '';
  rows.sort((a, b) => b.v - a.v);
  const total = rows.reduce((x, r) => x + r.v, 0);
  return card('Par catégorie', `<div class="bars cats">${rows.map((r) => `<div><span>${r.label}</span><i><u class="${r.none ? 'n' : 'a'}" style="width:${(r.v / rows[0].v) * 100}%"></u></i><b>${eur(r.v)}</b><em>${Math.round((r.v / total) * 100)} %</em></div>`).join('')}</div>
    ${sums[''] ? '<p class="hint">Classe une dépense avec le menu « Catégorie » sous son nom, dans les mouvements du mois. L’app retient ton choix pour les prochaines dépenses du même nom.</p>' : ''}`, `<span class="count">${eur(total)}</span>`);
}

// Tout ce qui est à rembourser par les parents : les dépenses marquées, et chaque mensualité déjà
// prélevée des abonnements pris en charge (une ligne par mois, identifiée « sub:idAbonnement:AAAA-MM »).
function advItems() {
  const out = S.fin.entries.filter(isAdv).map((e) => ({ id: e.id, label: e.label, note: e.note, date: e.date, cat: e.cat, amount: e.amount, paid: e.paid }));
  const t = today(), cur = curMonth();
  for (const s of S.fin.subs) {
    if (s.by !== 'parents') continue;
    for (let ym = s.from || cur; ym <= cur; ym = addMonths(ym, 1)) {
      if (!subActive(s, ym)) continue;
      const date = subDate(s, ym);
      if (date > t) continue;
      out.push({ id: `sub:${s.id}:${ym}`, label: `${s.label} (abonnement)`, note: s.note, date, amount: s.amount, paid: (s.paid || {})[ym] });
    }
  }
  return out;
}
// Marque une ligne comme remboursée (ou annule).
function advSetPaid(id, paid) {
  if (id.startsWith('sub:')) {
    const [, sid, ym] = id.split(':');
    const s = S.fin.subs.find((x) => x.id === sid); if (!s) return;
    s.paid = s.paid || {};
    if (paid) s.paid[ym] = paid; else delete s.paid[ym];
    return;
  }
  const e = S.fin.entries.find((x) => x.id === id); if (!e) return;
  if (paid) e.paid = paid; else delete e.paid;
}

// Tableau des dépenses avancées pour les parents, en bas de l'onglet : le solde, puis l'état de chaque dépense.
function finParents() {
  if (!parentsOn()) return '';
  const adv = advItems();
  const due = adv.filter((e) => !e.paid).sort((a, b) => b.date.localeCompare(a.date));
  const got = adv.filter((e) => e.paid).sort((a, b) => b.paid.localeCompare(a.paid) || b.date.localeCompare(a.date));
  const lines = [...due, ...got];            // en attente d'abord, puis les dépenses déjà remboursées
  const shown = lines.slice(0, UI.refN || FIN_PAGE);
  const sum = (l) => l.reduce((x, e) => x + e.amount, 0);
  const row = (e) => `<tr class="${e.paid ? 'ok' : ''}">
      <td><button class="check ${e.paid ? 'on' : ''}" data-a="finPaid" data-id="${e.id}" aria-label="${e.paid ? 'Annuler le remboursement' : 'Marquer comme remboursé'}">${ICON.check}</button></td>
      <td><b>${esc(e.label || 'Dépense')}</b><small>${esc(fmtDate(e.date, { day: 'numeric', month: 'short' }))}${e.cat && catOf(e.cat) ? ' · ' + catOf(e.cat).label : ''}</small>${e.note ? `<small>${esc(e.note)}</small>` : ''}</td>
      <td class="st">${e.paid ? 'Remboursé<small>le ' + esc(fmtDate(e.paid, { day: 'numeric', month: 'short' })) + '</small>' : 'En attente'}</td>
      <td class="amt">${eur(e.amount)}</td>
    </tr>`;
  const body = adv.length ? `
      <div class="stats3">
        <div class="${due.length ? 'due' : ''}"><b>${eur(sum(due))}</b><small>reste à me rembourser</small></div>
        <div class="got"><b>${eur(sum(got))}</b><small>déjà remboursé</small></div>
        <div><b>${eur(sum(adv))}</b><small>avancé au total</small></div>
      </div>
      <table class="refunds"><thead><tr><th></th><th>Dépense</th><th>État</th><th>Montant</th></tr></thead>
        <tbody>${shown.map(row).join('')}</tbody></table>
      ${moreBtn('refMore', shown.length, lines.length)}
      ${due.length > 1 ? '<button class="btn wide" data-a="finPaidAll">Tout marquer comme remboursé</button>' : ''}
      <p class="hint">Coche une ligne quand tes parents t’ont remboursé. Ces dépenses comptent dans tes totaux comme les autres.</p>`
    : empty('Touche une dépense ou un abonnement, puis active « Pris en charge par les parents » pour le suivre ici.');
  return card('Remboursements parents', body, `<span class="count">${due.length ? due.length + ' en attente' : ''}</span>`);
}

/* ============================================================
   Actions
   ============================================================ */

const num = (v) => { const n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.')); return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; };

// Valide un paiement Apple Pay en attente : il devient une dépense.
function payAccept(id) {
  const p = S.fin.pending.find((x) => x.id === id);
  if (!p) return false;
  S.fin.pending = S.fin.pending.filter((x) => x.id !== id);
  S.fin.paySeen[id] = p.date;
  const e = { id: uid(), type: 'out', amount: p.amount, label: p.label || 'Apple Pay', date: p.date, src: 'applepay' };
  if (p.cat) e.cat = p.cat;
  if (p.note) e.note = p.note;
  if (p.by === 'parents' && parentsOn()) e.by = 'parents';
  S.fin.entries.push(e);
  return true;
}

const ACTIONS = {
  refresh: () => refresh(true),
  settings: openSettings,
  event: openEvent,
  closeSheet,
  toggleDeadlines: () => { UI.allDeadlines = !UI.allDeadlines; },
  toggleDone: (kind) => { if (kind === 'group') UI.showDoneG = !UI.showDoneG; else UI.showDone = !UI.showDone; },
  openTask,
  newTask: openNewTask,
  dlCats: openDlCats,
  dlCat(id) { UI.dlCat = id || ''; },
  dlKind(id) { UI.dlKind = id; },
  dlCatDel(id) {
    const c = dlCatOf(id);
    if (!c || !confirm(`Supprimer la catégorie « ${c.label} » ?`)) return;
    S.dlCats = S.dlCats.filter((x) => x.id !== id);
    for (const x of S.tasks) if (x.cat === id) delete x.cat;
    for (const k of Object.keys(S.evCat)) if (S.evCat[k] === id) delete S.evCat[k];
    openDlCats();
  },

  pinEvent(k) {
    if (S.pins[k]) { delete S.pins[k]; toast('Épingle retirée'); return; }
    const e = S.cal.events.find((x) => evKey(x) === k);
    if (!e) return;
    S.pins[k] = { id: e.id, title: e.title, date: evDay(e) < today() ? today() : evDay(e) };
    toast('Épinglé 📌 — affiché à chaque ouverture');
  },
  pinTask(id) {
    const x = S.tasks.find((y) => y.id === id); if (!x) return;
    x.pinned = !x.pinned;
    toast(x.pinned ? 'Épinglé 📌 — affiché à chaque ouverture' : 'Épingle retirée');
  },
  toggleTask(id) {
    const x = S.tasks.find((y) => y.id === id); if (!x) return;
    x.done = !x.done; x.doneAt = x.done ? Date.now() : 0;
  },
  delTask(id) {
    const x = S.tasks.find((y) => y.id === id);
    if (!x || !confirm(`Supprimer « ${x.title} » ?`)) return;
    S.tasks = S.tasks.filter((y) => y.id !== id);
    closeSheet();
  },
  clearDone(kind) { S.tasks = S.tasks.filter((y) => !(y.done && taskKind(y) === (kind === 'group' ? 'group' : 'todo'))); UI.showDone = UI.showDoneG = false; },

  skipWorkout(k) {
    if (S.wk.skip[k]) { delete S.wk.skip[k]; return; }
    const info = workoutList(S.cal.events).find((x) => x.key === k) || {};
    S.wk.skip[k] = { at: Date.now(), date: info.date || today() };
    delete S.wk.done[k];
    toast('Séance marquée comme annulée');
  },
  toggleWorkout(k) {
    if (S.wk.done[k]) { delete S.wk.done[k]; return; }
    delete S.wk.skip[k];
    const info = workoutList(S.cal.events).find((x) => x.key === k) || {};
    S.wk.done[k] = { at: Date.now(), title: info.title || 'Séance', date: info.date || today() };
    // Une séance faite aujourd'hui coche aussi l'habitude « Sport ».
    if (info.date === today() && S.habitList.some((h) => h.id === 'sport' && !h.end)) { const d = logicalDay(); (S.habits[d] = S.habits[d] || {}).sport = true; }
  },
  delWorkout(k) { S.wk.manual = S.wk.manual.filter((m) => 'm:' + m.id !== k); delete S.wk.done[k]; delete S.wk.skip[k]; },

  liMsg(id) { UI.liMsg = id; },
  liSkip() { S.li.offset++; },
  liCopy() {
    const { mon, target } = weekTarget();
    const d = S.li.history.find((h) => h.week === mon);
    const tg = d ? (LI_TARGETS.find((x) => x.role === d.role) || target) : target;
    copyText(liMessages(tg)[UI.liMsg]);
  },
  liUndo() { const { mon } = weekTarget(); S.li.history = S.li.history.filter((h) => h.week !== mon); },

  habitDay(d) { UI.habitDay = d === habitDefaultDay() ? null : d; },
  habitWeek(delta) { UI.habitWeek = Math.min(0, UI.habitWeek + Number(delta)); UI.habitDay = null; },
  habitZoom() { UI.hz = null; openHabitZoom(); $('#sheetBody').scrollTop = 0; },
  hzMode(id) { UI.hz = { mode: id, off: 0 }; openHabitZoom(); },
  hzNav(delta) { UI.hz.off = Math.min(0, UI.hz.off + Number(delta)); openHabitZoom(); },
  habitEdit() { UI.habitEdit = !UI.habitEdit; UI.habitEditId = null; },
  habitModify(id) { UI.habitEditId = UI.habitEditId === id ? null : id; },
  chartMode(id) { UI.chartMode = id; },
  toggleHabit(id) {
    const d = habitSelDay();
    const st = (S.habits[d] = S.habits[d] || {});
    st[id] = !st[id];
    if (st[id] && habitFull(d)) toast('Routine complète 👏');
  },
  delHabit(id) {
    const h = S.habitList.find((x) => x.id === id);
    if (!h || !confirm(`Retirer l’habitude « ${h.title} » ?`)) return;
    const cur = logicalDay();
    // Créée aujourd'hui : on l'efface. Sinon on l'arrête à partir d'aujourd'hui pour garder l'historique.
    if (h.from === cur) S.habitList = S.habitList.filter((x) => x.id !== id); else h.end = cur;
    toast('Habitude retirée');
  },

  agendaDay(d) { UI.agendaDay = d === today() ? null : d; },
  agendaWeek(delta) { const d = addDays(UI.agendaDay || today(), 7 * Number(delta)); UI.agendaDay = d === today() ? null : d; },
  agendaToday() { UI.agendaDay = null; },
  finMonth(delta) { const m = addMonths(UI.finMonth || curMonth(), Number(delta)); UI.finMonth = m >= curMonth() ? null : m; UI.finN = 0; },

  finType(id) { UI.finType = id; openNewEntry(); },
  openFin,
  finPaid(id) {
    const e = advItems().find((x) => x.id === id); if (!e) return;
    advSetPaid(id, e.paid ? '' : today());
    if (!e.paid) toast('Remboursement reçu ✓');
  },
  finShow(id) { UI.finShow = id || ''; UI.finN = 0; if (id) UI.finType = id; },
  finMore(id) { UI.finN = id === '0' ? 0 : (UI.finN || FIN_PAGE) + FIN_PAGE; },
  refMore(id) { UI.refN = id === '0' ? 0 : (UI.refN || FIN_PAGE) + FIN_PAGE; },
  newEntry: openNewEntry,
  newSub: openNewSub,
  finPaidAll() {
    const due = advItems().filter((e) => !e.paid);
    if (!due.length || !confirm(`Marquer ${due.length} dépenses comme remboursées ?`)) return;
    for (const e of due) advSetPaid(e.id, today());
  },
  payOk(id) { if (payAccept(id)) toast('Dépense ajoutée'); },
  payNo(id) {
    const p = S.fin.pending.find((x) => x.id === id); if (!p) return;
    S.fin.pending = S.fin.pending.filter((x) => x.id !== id);
    S.fin.paySeen[id] = p.date;
  },
  payAll() {
    const n = S.fin.pending.length;
    for (const p of [...S.fin.pending]) payAccept(p.id);
    toast(`${n} dépenses ajoutées`);
  },
  delEntry(id) {
    const e = S.fin.entries.find((x) => x.id === id);
    if (!e || !confirm(`Supprimer « ${e.label || 'ce mouvement'} » (${eur(e.amount)}) ?`)) return;
    S.fin.entries = S.fin.entries.filter((x) => x.id !== id);
    closeSheet();
  },
  delSub(id) {
    const s = S.fin.subs.find((e) => e.id === id);
    if (!s || !confirm(`Arrêter l’abonnement « ${s.label} » ?`)) return;
    // Créé ce mois-ci : on l'efface. Sinon il reste compté dans les mois passés.
    if (s.from === curMonth()) S.fin.subs = S.fin.subs.filter((e) => e.id !== id); else s.end = curMonth();
    closeSheet();
  },

  export() {
    let muscu = null;
    try { muscu = JSON.parse(localStorage.getItem(KEY + '.muscu')); } catch (e) { /* rien */ }
    const blob = new Blob([JSON.stringify({ ...S, _muscu: muscu }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${APP.name.toLowerCase().replace(/\s+/g, '-')}-${today()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  },
};
Object.assign(ACTIONS, EXTRA_ACTIONS);
const NO_RENDER = new Set(['refresh', 'settings', 'closeSheet', 'liCopy', 'export', 'recap', 'recapWeek', 'copyScript', 'copyExec', 'copyRappel', 'event', 'bgClear', 'openSeances', 'closeSeances', 'goto', 'openTask', 'newTask', 'newApp', 'dlCats', 'openFin', 'newEntry', 'newSub', 'habitZoom', 'hzMode', 'hzNav', 'newEvent', 'editEvent', 'delEvent', 'delSerie']);

const FORMS = {
  addTask(f) {
    const title = f.title.trim(); if (!title) return false;
    const x = { id: uid(), title, due: f.due || '', done: false, pinned: false, at: Date.now() };
    if (f.kind === 'group') x.kind = 'group';
    if (f.cat) x.cat = f.cat;
    if (f.desc && f.desc.trim()) x.desc = f.desc.trim();
    S.tasks.push(x);
    closeSheet();
    toast(x.kind === 'group' ? 'Travail de groupe ajouté' : 'Tâche ajoutée');
  },
  editTask(f) {
    const x = S.tasks.find((y) => y.id === f.id);
    const title = f.title.trim();
    if (!x) return false;
    if (!title) { toast('Donne un intitulé'); return false; }
    x.title = title; x.due = f.due || '';
    if (f.kind === 'group') x.kind = 'group'; else delete x.kind;
    if (f.cat) x.cat = f.cat; else delete x.cat;
    if (f.desc.trim()) x.desc = f.desc.trim(); else delete x.desc;
    closeSheet();
    toast('Modifié ✓');
  },
  addDlCat(f) {
    const label = f.label.trim();
    if (!label) return false;
    if (S.dlCats.some((c) => c.label.toLowerCase() === label.toLowerCase())) { toast('Cette catégorie existe déjà'); return false; }
    S.dlCats.push({ id: uid(), label });
    openDlCats();
  },
  addWorkout(f) {
    const title = f.title.trim(); if (!title) return false;
    S.wk.manual.push({ id: uid(), title, date: today() });
  },
  liDone(f) {
    const { mon, target } = weekTarget();
    S.li.history.push({ week: mon, role: target.role, who: f.who.trim(), at: Date.now() });
    toast('Contact validé 🤝');
  },
  addEntry(f) {
    const amount = num(f.amount);
    if (!amount) { toast('Indique un montant'); return false; }
    const e = { id: uid(), type: UI.finType, amount, label: f.label.trim(), date: f.date || today() };
    if (e.type === 'out') {
      const cat = f.cat || catGuess(e.label);
      if (cat) e.cat = cat;
      if (f.cat && e.label) S.fin.catMemo[catKey(e.label)] = f.cat;
      if (f.parents && parentsOn()) e.by = 'parents';
    }
    if (f.note && f.note.trim()) e.note = f.note.trim();
    S.fin.entries.push(e);
    closeSheet();
    toast(UI.finType === 'out' ? 'Dépense ajoutée' : 'Revenu ajouté');
  },
  finEdit(f) {
    const { kind, x } = finFind(f.ref);
    if (!x) { closeSheet(); return false; }
    const label = f.label.trim(), note = f.note.trim();
    if (kind === 'sub' && !label) { toast('Donne un nom à l’abonnement'); return false; }
    if (kind === 'entry') {
      const amount = num(f.amount);
      if (!amount) { toast('Indique un montant'); return false; }
      x.amount = amount; x.date = f.date || x.date;
    }
    // La catégorie est retenue pour l'ancien intitulé (celui qu'enverra Apple Pay la prochaine fois) et pour le nouveau.
    if (f.cat && f.cat !== x.cat) for (const l of [x.label, label]) if (l) S.fin.catMemo[catKey(l)] = f.cat;
    if (f.cat) x.cat = f.cat; else if (f.cat === '') delete x.cat;
    x.label = label;
    if (note) x.note = note; else delete x.note;
    if (parentsOn() && x.type !== 'in') {
      if (f.parents) x.by = 'parents';
      else if (x.by === 'parents') { delete x.by; if (kind === 'entry') delete x.paid; }
    }
    closeSheet();
    toast('Modifié ✓');
  },
  addSub(f) {
    const amount = num(f.amount); const label = f.label.trim();
    if (!label || !amount) { toast('Nom et montant requis'); return false; }
    const day = Math.min(31, Math.max(1, parseInt(f.day, 10) || 1));
    const sub = { id: uid(), label, amount, day, from: curMonth() };
    if (f.parents && parentsOn()) sub.by = 'parents';
    S.fin.subs.push(sub);
    closeSheet();
    toast('Abonnement ajouté');
  },
  addHabit(f) {
    const title = f.title.trim();
    if (!title) { toast('Donne un nom à l’habitude'); return false; }
    const eh = UI.habitEditId && S.habitList.find((h) => h.id === UI.habitEditId);
    if (eh) { Object.assign(eh, { icon: f.icon.trim() || eh.icon, title, desc: f.desc.trim() }); UI.habitEditId = null; toast('Habitude modifiée'); return; }
    S.habitList.push({ id: uid(), icon: f.icon.trim() || '✅', title, desc: f.desc.trim(), from: logicalDay() });
    toast('Habitude ajoutée');
  },
  saveSettings(f) {
    const changed = f.gcalUrl.trim() !== S.settings.gcalUrl;
    Object.assign(S.settings, { gcalUrl: f.gcalUrl.trim(), name: f.name.trim(), pitch: f.pitch.trim(), sportKw: f.sportKw.trim() });
    closeSheet();
    toast('Réglages enregistrés');
    if (changed) setTimeout(() => refresh(true), 50);
  },
};

Object.assign(FORMS, EXTRA_FORMS);

// Menus déroulants de catégorie. Choisir une catégorie la retient pour les prochaines dépenses du même nom.
Object.assign(EXTRA_CHANGES, {
  finCat(id, value) {
    const e = S.fin.entries.find((x) => x.id === id); if (!e) return;
    if (value) { e.cat = value; if (e.label) S.fin.catMemo[catKey(e.label)] = value; } else delete e.cat;
  },
  evCat(id, value) { if (value) S.evCat[id] = value; else delete S.evCat[id]; },
  newsSrc(_, value) { S.newsSrc = value; },
  payCat(id, value) { const p = S.fin.pending.find((x) => x.id === id); if (p) p.cat = value; },
});

document.addEventListener('click', (ev) => {
  const tab = ev.target.closest('#tabs button');
  if (tab) { slideTo(tab.dataset.tab); return; }
  if (ev.target.closest('#splash')) { nextSplash(); return; }
  const el = ev.target.closest('[data-a]');
  if (!el) return;
  const a = el.dataset.a;
  if (!ACTIONS[a]) return;
  if (el.tagName === 'BUTTON' && el.type !== 'button' && el.closest('form')) ev.preventDefault();
  // Un bouton placé dans un formulaire (ex. Dépense / Revenu) ne doit pas effacer ce qui est déjà saisi.
  const form = el.closest('form[data-f]');
  const typed = form ? Object.fromEntries(new FormData(form).entries()) : null;
  ACTIONS[a](el.dataset.id);
  if (NO_RENDER.has(a)) return;
  save(); render();
  if (typed) {
    const again = $(`form[data-f="${form.dataset.f}"]`);
    if (again) for (const [k, v] of Object.entries(typed)) { const f = again.elements[k]; if (!f) continue; if (f.type === 'checkbox') f.checked = true; else f.value = v; }
  }
});

document.addEventListener('submit', (ev) => {
  const form = ev.target.closest('form[data-f]');
  if (!form) return;
  ev.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  if (document.activeElement) document.activeElement.blur();
  if (FORMS[form.dataset.f](data) === false) return;
  save(); render();
});

document.addEventListener('change', (ev) => {
  const c = ev.target.dataset && ev.target.dataset.c;
  if (c && EXTRA_CHANGES[c]) { EXTRA_CHANGES[c](ev.target.dataset.id, ev.target.value); save(); render(); return; }
  if (ev.target.dataset && ev.target.dataset.bg) { if (ev.target.files[0]) setBg(ev.target.dataset.bg, ev.target.files[0]); ev.target.value = ''; return; }
  if (ev.target.id !== 'importFile' || !ev.target.files[0]) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || typeof data !== 'object' || !data.settings) throw new Error('format');
      if (!confirm('Remplacer toutes les données de l’app par cette sauvegarde ?')) return;
      if (data._muscu) localStorage.setItem(KEY + '.muscu', JSON.stringify(data._muscu));
      delete data._muscu;
      localStorage.setItem(KEY, JSON.stringify(data));
      S = loadState(); syncAfterImport(); closeSheet(); render(); toast('Sauvegarde importée');
    } catch (e) { toast('Fichier de sauvegarde invalide'); }
  };
  reader.readAsText(ev.target.files[0]);
});

document.addEventListener('focusout', () => { setTimeout(() => { if (UI.pendingRender) render(true); }, 100); });

/* ============================================================
   Cycle de vie : ouverture, retour au premier plan, 05h00
   ============================================================ */

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const away = Date.now() - hiddenAt;
  if (pomoSync()) { save(); render(true); }  // le minuteur a pu se terminer pendant l'absence
  if (S.pomo.running) keepAwake(true);
  if (away > 20000 && S.onboarded && $('#sheet').hidden) showSplash();   // l'app est rouverte : on réaffiche l'échéance épinglée
  if (away > 5000) refresh();       // et on actualise
  maybeSundayRecap();
});

syncInit();
applyBg();
cleanup();
if (pomoSync()) save();
document.title = APP.name;
render();
if (S.onboarded) showSplash(); else openOnboarding();
refresh();
scheduleDailyRefresh();
maybeSundayRecap();
setInterval(pomoTick, 500);
bindSwipe();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
