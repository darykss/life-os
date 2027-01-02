'use strict';

/* ============================================================
   Modifier Google Agenda depuis l'app : ajouter, modifier, supprimer un événement.

   Chaque demande part au script Google de l'utilisateur (même adresse /exec que l'agenda),
   qui l'applique dans Google Agenda. Comme pour la synchro, on ne lit pas la réponse de
   l'envoi (Safari la refuse parfois) : une lecture « ?op=… » donne ensuite le résultat.
   Chaque demande porte un numéro unique : le script ne l'applique jamais deux fois.
   Chargé avant app.js ; ne fait rien si APP.agendaEdit est absent.
   ============================================================ */

const agendaEditOn = () => !!APP.agendaEdit && !!S.settings.gcalUrl;
const agendaReady = () => Array.isArray(S.cal.calendars);   // le script en ligne sait modifier l'agenda
let agendaBusy = false;

async function agendaSend(op) {
  if (navigator.onLine === false) throw new Error('hors ligne');
  const u = syncUrl();
  const id = uid();
  try {
    await fetch(u, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'agenda', op: { ...op, id } }) });
  } catch (e) { /* l'envoi a pu arriver quand même : la lecture qui suit le dira */ }
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1500));
    let data;
    try { data = await (await fetch(u + (u.includes('?') ? '&' : '?') + 'op=' + id, { redirect: 'follow' })).json(); } catch (e) { continue; }
    if (data.events) throw new Error('script Google à mettre à jour');
    if (data.attente) continue;
    if (!data.ok) throw new Error(/not allowed|permission|autoris/i.test(data.error) ? 'cet agenda ne peut pas être modifié' : String(data.error || 'erreur').replace(/^(Error|Exception) ?: ?/, ''));
    return data;
  }
  throw new Error('pas de confirmation de Google. Actualise et vérifie ton agenda avant de recommencer');
}

// Une séance validée ou annulée reste attachée à son événement quand celui-ci change de jour.
function agendaRekey(from, to) {
  if (from === to) return;
  for (const o of [S.wk.done, S.wk.skip, S.pins]) if (o[from]) { o[to] = o[from]; delete o[from]; }
  if (S.pins[to]) S.pins[to].date = to.slice(to.lastIndexOf('|') + 1);
}

const hm = (d) => pad(d.getHours()) + ':' + pad(d.getMinutes());
const at = (day, time) => { const d = parseYmd(day); const [h, m] = time.split(':').map(Number); d.setHours(h, m, 0, 0); return d; };
// Description en texte simple, pour la modifier.
const descText = (raw) => { const el = document.createElement('textarea'); el.innerHTML = descHtml(raw).replace(/<[^>]+>/g, ''); return el.value; };

function agendaButtons(e, k) {
  if (!agendaEditOn() || !e.cal) return '';
  return `<div class="two ev-btns"><button class="btn" data-a="editEvent" data-id="${esc(k)}">${ICON.edit} Modifier</button><button class="btn danger" data-a="delEvent" data-id="${esc(k)}">${ICON.trash} Supprimer</button></div>
    ${e.rec ? `<button class="link danger" data-a="delSerie" data-id="${esc(k)}">Supprimer toute la série</button>` : ''}`;
}

// Bulle d'ajout (k vide) ou de modification d'un événement.
function openEventForm(k) {
  if (!agendaReady()) {
    $('#sheetBody').innerHTML = `
      <div class="grab"></div>
      <h2>Une étape avant</h2>
      <p>Pour ajouter ou modifier des événements depuis l’app, ton script Google doit être mis à jour (une seule fois, sur ordinateur). Les étapes sont dans ⚙︎ Réglages › « Comment modifier mon agenda depuis l’app ? ».</p>
      <p class="hint">Si tu viens de le faire, touche « Actualiser » puis réessaie.</p>
      <button class="btn primary wide" data-a="settings">Ouvrir les réglages</button>
      <button class="link" data-a="closeSheet">Fermer</button>`;
    $('#sheet').hidden = false;
    return;
  }
  const e = k ? S.cal.events.find((x) => evKey(x) === k) : null;
  if (k && !e) return;
  const day = e ? evDay(e) : UI.agendaDay || today();
  let t0 = '09:00', t1 = '10:00', last = '';
  if (e && !e.allDay) {
    t0 = hm(new Date(e.start)); t1 = hm(new Date(e.end));
    last = ymd(new Date(e.end));
  } else if (e) {
    last = e.end && e.end > e.start ? addDays(e.end, -1) : '';
  } else if (day === today()) {
    const h = new Date().getHours() + 1;
    t0 = pad(h % 24) + ':00'; t1 = pad((h + 1) % 24) + ':00';
  }
  if (last === day) last = '';
  const cals = S.cal.calendars;
  const html = e && /<[a-z]/i.test(e.description || '');
  $('#sheetBody').innerHTML = `
    <div class="grab"></div>
    <h2>${e ? 'Modifier l’événement' : 'Nouvel événement'}</h2>
    <form class="stack ev-form" data-f="saveEvent">
      <input type="hidden" name="k" value="${esc(k || '')}">
      <label>Intitulé<input name="title" value="${esc(e ? e.title : '')}" placeholder="Ex. Révisions marketing" autocomplete="off"></label>
      <label class="swrow"><span><b>Toute la journée</b></span><input type="checkbox" name="allDay" ${e && e.allDay ? 'checked' : ''}></label>
      <div class="two"><label>Date<input type="date" name="date" value="${day}"></label><label>Jusqu’au (optionnel)<input type="date" name="last" value="${last}"></label></div>
      <div class="two times"><label>Début<input type="time" name="t0" value="${t0}" data-was="${t0}"></label><label>Fin<input type="time" name="t1" value="${t1}"></label></div>
      ${e || cals.length < 2 ? '' : `<label>Agenda<select name="cal">${cals.map((c) => `<option value="${esc(c.id)}" ${c.def ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`}
      <label>Lieu (optionnel)<input name="loc" value="${esc(e ? e.location : '')}" autocomplete="off"></label>
      <label>Description (optionnelle)<textarea name="desc" rows="3">${esc(e ? descText(e.description) : '')}</textarea></label>
      ${html ? '<p class="hint">Si tu modifies cette description, sa mise en forme (gras, liens) sera remplacée par du texte simple.</p>' : ''}
      ${e && isRed(e) ? '' : '<label class="swrow"><span><b>C’est une échéance</b><small>En rouge dans l’agenda, et dans l’onglet Échéances</small></span><input type="checkbox" name="red"></label>'}
      ${e && e.rec ? '<label class="swrow"><span><b>Appliquer à toute la série</b><small>Intitulé, lieu et description. La date et l’heure ne changent que pour cette fois.</small></span><input type="checkbox" name="serie"></label>' : ''}
      <button class="btn primary wide">${e ? 'Enregistrer' : 'Ajouter à mon agenda'}</button>
    </form>
    <button class="link" data-a="closeSheet">Annuler</button>`;
  $('#sheet').hidden = false;
  $('#sheetBody').scrollTop = 0;
}

// Décaler le début décale la fin d'autant.
document.addEventListener('change', (ev) => {
  const a = ev.target;
  if (a.name !== 't0' || !a.form || a.form.dataset.f !== 'saveEvent' || !a.value) return;
  const min = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  const b = a.form.elements.t1;
  if (b.value) {
    const v = (min(b.value) + min(a.value) - min(a.dataset.was) + 2880) % 1440;
    b.value = pad(Math.floor(v / 60)) + ':' + pad(v % 60);
  }
  a.dataset.was = a.value;
});

// Horaires saisis → { allDay, start, end } au format de l'agenda, ou un message d'erreur.
function eventTimes(f) {
  if (!f.date) return 'Choisis une date';
  if (f.last && f.last < f.date) return 'La fin est avant le début';
  if (f.allDay) return { allDay: true, start: f.date, end: addDays(f.last || f.date, 1) };
  if (!f.t0 || !f.t1) return 'Indique l’heure de début et de fin';
  const s = at(f.date, f.t0);
  let e = at(f.last || f.date, f.t1);
  if (e <= s && !f.last && f.t0 >= '18:00') e = at(addDays(f.date, 1), f.t1);   // soirée qui finit après minuit
  if (e <= s) return 'La fin est avant le début';
  return { allDay: false, start: s.toISOString(), end: e.toISOString() };
}

// Envoie une demande, puis met à jour l'affichage. Le bouton indique l'attente.
async function agendaRun(op, btn, done) {
  if (agendaBusy) return;
  agendaBusy = true;
  const label = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Envoi à Google…'; }
  try {
    const data = await agendaSend(op);
    if (op.serie) await fetchCalendar(); else done(data);
    save();
    closeSheet();
    render(true);
    toast(op.type === 'add' ? 'Ajouté à ton agenda ✓' : op.type === 'del' ? 'Supprimé de ton agenda' : 'Agenda modifié ✓');
  } catch (e) {
    if (btn) { btn.disabled = false; btn.innerHTML = label; }
    toast('Agenda : ' + e.message);
  }
  agendaBusy = false;
}

const evRef = (e) => ({ cal: e.cal, ev: e.id, start: e.start, allDay: e.allDay });

function agendaDelete(k, serie) {
  const e = S.cal.events.find((x) => evKey(x) === k);
  if (!e || !confirm(serie ? `Supprimer « ${e.title} » et toutes ses répétitions, passées et à venir, de ton Google Agenda ?` : `Supprimer « ${e.title} » (${fmtDate(evDay(e))}) de ton Google Agenda ?`)) return;
  agendaRun({ type: 'del', serie: !!serie, ...evRef(e) }, $(`#sheetBody [data-a="${serie ? 'delSerie' : 'delEvent'}"]`), () => {
    S.cal.events = S.cal.events.filter((x) => evKey(x) !== k);
    delete S.pins[k];
  });
}

Object.assign(EXTRA_ACTIONS, {
  newEvent: () => openEventForm(''),
  editEvent: openEventForm,
  delEvent: (k) => agendaDelete(k, false),
  delSerie: (k) => agendaDelete(k, true),
});

Object.assign(EXTRA_FORMS, {
  saveEvent(f) {
    const title = f.title.trim();
    if (!title) { toast('Donne un intitulé'); return false; }
    const when = eventTimes(f);
    if (typeof when === 'string') { toast(when); return false; }
    const btn = $('#sheetBody .ev-form .btn.primary');
    const loc = f.loc.trim(), desc = f.desc.trim();

    if (!f.k) {
      const def = S.cal.calendars.find((c) => c.def) || S.cal.calendars[0] || {};
      agendaRun({ type: 'add', cal: f.cal || def.id || '', data: { title, ...when, location: loc, description: desc, red: !!f.red } }, btn, (r) => {
        S.cal.events.push(r.event);
        const d = evDay(r.event);
        UI.agendaDay = d === today() ? null : d;
      });
      return false;
    }

    // Modification : seuls les champs changés sont envoyés.
    const e = S.cal.events.find((x) => evKey(x) === f.k);
    if (!e) { toast('Événement introuvable, actualise l’app'); return false; }
    const d = {};
    if (title !== e.title.trim()) d.title = title;
    if (loc !== (e.location || '').trim()) d.location = loc;
    if (desc !== descText(e.description).trim()) d.description = desc;
    if (f.red) d.red = true;
    const same = when.allDay === !!e.allDay && (when.allDay ? when.start === e.start && when.end === (e.end > e.start ? e.end : addDays(e.start, 1))
      : Math.abs(new Date(when.start) - new Date(e.start)) < 60e3 && Math.abs(new Date(when.end) - new Date(e.end)) < 60e3);
    if (!same) Object.assign(d, when);
    if (!Object.keys(d).length) { closeSheet(); return false; }
    agendaRun({ type: 'edit', serie: !!f.serie, ...evRef(e), data: d }, btn, (r) => {
      S.cal.events = S.cal.events.map((x) => (evKey(x) === f.k ? r.event : x));
      agendaRekey(f.k, evKey(r.event));
      syncPins();
    });
    return false;
  },
});
