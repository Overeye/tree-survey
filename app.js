'use strict';
const APP_VERSION = 12; // keep in step with VERSION in sw.js
/* Tree Survey: first test version. Everything is stored on the phone (IndexedDB). No server. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = d => (d ? d.split('-').reverse().join('/') : '');
const label = r => r.kind + r.num;
const TILE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const tileUrl = (z, x, y) => TILE.replace('{z}', z).replace('{x}', x).replace('{y}', y);

/* ---------- pin colours ---------- */
const GREEN = '#17603A', ORANGE = '#B8470A', GREY = '#7A857D';
const COLOUR_MODES = { work: 'work needed', cond: 'condition', priority: 'work priority', zone: 'risk zone' };
const COND_COL = { Good: GREEN, Fair: '#C99A00', Poor: '#D9480F', Dead: '#1B1B1B' };
const PRI_COL = ['#B00020', '#D9480F', '#E8890C', '#C99A00', '#2B7A9E', '#5B6FB5'];
const ZONE_COL = { High: '#B00020', Medium: '#E8890C', Low: GREEN };
const worstCond = r => { const i = Math.max(CONDS.indexOf(r.phys), CONDS.indexOf(r.struct)); return i < 0 ? '' : CONDS[i]; };
function pinCol(r, m) {
  if (m === 'cond') return COND_COL[worstCond(r)] || GREY;
  if (m === 'priority') return r.work ? PRI_COL[PRIORITIES.indexOf(r.work.priority)] || GREY : GREEN;
  if (m === 'zone') return ZONE_COL[r.zone] || GREY;
  return r.work ? ORANGE : GREEN;
}
// The key for the current colours: only the entries that are in use, with how many.
function colourKey(m, recs) {
  const rows = m === 'cond' ? [...CONDS.map(c => [c, COND_COL[c]]), ['Not recorded', GREY]]
    : m === 'priority' ? [...PRIORITIES.map((p, i) => [p, PRI_COL[i]]), ['No work', GREEN]]
    : m === 'zone' ? [...ZONES.map(z => [z, ZONE_COL[z]]), ['Not recorded', GREY]]
    : [['No work', GREEN], ['Work', ORANGE]];
  return rows.map(([t, c]) => [t, c, recs.filter(r => pinCol(r, m) === c).length]).filter(x => x[2])
    .map(([t, c, n]) => `<span class="keyi"><i style="background:${c}"></i>${esc(t)} ${n}</span>`).join('');
}

const S = { survey: null, tab: 'map', records: [], sel: null, place: null, D: null, form: null, isNew: false, openObs: null, photos: [], delArm: false, gps: null, store: null, surveys: [], addr: null, profile: JSON.parse(localStorage.getItem('profile') || 'null') };

/* ---------- storage ---------- */
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('treesurvey', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('surveys', { keyPath: 'id' });
      d.createObjectStore('records', { keyPath: 'id' }).createIndex('survey', 'surveyId');
      const p = d.createObjectStore('photos', { keyPath: 'id' });
      p.createIndex('record', 'recordId');
      p.createIndex('survey', 'surveyId');
    };
    r.onsuccess = () => { const d = r.result; d.onclose = () => { if (db === d) db = null; }; d.onversionchange = () => { d.close(); if (db === d) db = null; }; res(d); };
    r.onerror = () => rej(r.error);
  });
}
// Phones (iPhones especially) can drop the database connection when the app goes to the background.
// So every read and write reconnects and tries once more if the connection has gone.
async function tx(store, mode, fn) {
  for (let attempt = 0; ; attempt++) {
    try { if (!db) db = await openDB(); return await txOnce(store, mode, fn); }
    catch (e) {
      const lost = e && (e.name === 'InvalidStateError' || e.name === 'UnknownError' || /clos|connection/i.test(e.message || ''));
      if (attempt > 0 || !lost) throw e;
      try { if (db) db.close(); } catch (x) {}
      db = null;
    }
  }
}
function txOnce(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    let out;
    const rq = fn(t.objectStore(store));
    if (rq) rq.onsuccess = () => { out = rq.result; };
    t.oncomplete = () => res(out);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
const getAll = store => tx(store, 'readonly', s => s.getAll());
const byIndex = (store, idx, key) => tx(store, 'readonly', s => s.index(idx).getAll(key));
const put = (store, v) => tx(store, 'readwrite', s => s.put(v));
const del = (store, k) => tx(store, 'readwrite', s => s.delete(k));

async function checkStorage() {
  if (!navigator.storage || !navigator.storage.estimate) return;
  const e = await navigator.storage.estimate();
  const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
  const free = (e.quota || 0) - (e.usage || 0);
  S.store = { used: e.usage || 0, quota: e.quota || 0, persisted, low: free < 150e6 || (e.quota && e.usage / e.quota > 0.8) };
}
const mb = n => (n / 1e6 < 1000 ? Math.round(n / 1e6) + ' MB' : (n / 1e9).toFixed(1) + ' GB');
function saveFailed(err) {
  console.error(err);
  toast(err && err.name === 'QuotaExceededError' ? 'Not saved: the phone is out of space. Make a backup file, then free some space.' : 'Not saved: ' + (err && err.message || 'unknown error'), 6000);
}

/* ---------- small UI helpers ---------- */
let toastT;
function toast(msg, ms = 2500, act, actLabel) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  if (act) t.insertAdjacentHTML('beforeend', ` <button class="link" style="color:#fff;min-height:32px" data-act="${act}">${actLabel}</button>`);
  clearTimeout(toastT); if (ms) toastT = setTimeout(() => { t.hidden = true; }, ms);
}
function download(name, blob) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
const custom = () => JSON.parse(localStorage.getItem('custom') || '{}');
function withCustom(f, base, cur) { const c = custom()[f] || []; const extra = (Array.isArray(cur) ? cur : [cur]).filter(v => v && !base.includes(v) && !c.includes(v)); return [...base, ...c, ...extra]; }
const otherBtn = (f, m) => `<button type="button" data-act="addOpt" data-f="${f}" data-m="${m}" style="border-style:dashed;color:var(--mute)">+ Other</button>`;
const seg = (f, opts, cols, cls = '', add = false) => `<div class="seg ${cls}" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${(add ? withCustom(f, opts, getPath(S.D, f)) : opts).map(o => `<button type="button" data-act="set" data-f="${f}" data-v="${esc(o)}" aria-pressed="${getPath(S.D, f) === o}">${esc(o)}</button>`).join('')}${add ? otherBtn(f, 'one') : ''}</div>`;
const multi = (f, opts, cols) => `<div class="seg" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${withCustom(f, opts, S.D[f] || []).map(o => `<button type="button" data-act="tog" data-f="${f}" data-v="${esc(o)}" aria-pressed="${(S.D[f] || []).includes(o)}">${esc(o)}</button>`).join('')}${otherBtn(f, 'many')}</div>`;
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => a[k], o); t[last] = v; }
const obsText = (r, k) => ((r[k] || []).length ? r[k].join(', ') : OBS[k].none);
// Standard report wording. The surveyor can change it in My details. {client} and {site} are filled in per survey.
const DEF_TEXT = {
  intro: '{client} asked for a condition survey of the trees at {site}. The aim is to record the condition of each tree or group, and to recommend work where a tree could harm people or damage property.\n\nPeople who own or manage land have a duty to take reasonable care that their trees do not put others at risk. Regular inspection, and acting on what is found, is how that duty is normally met.',
  method: 'Each tree was inspected from the ground by eye. No climbing, digging or internal testing was done. Where a tree could not be seen properly, for example because of ivy or fencing, this is noted in the schedule.\n\nFor each record the surveyor noted species, height band, stem diameter, life stage, physiological and structural condition, and any defects at the base, on the trunk and in the crown. Groups are recorded as one entry with an approximate number of trees.',
  limits: 'This report records what could be seen on the day. Trees change, so the findings should be treated as valid for no more than 12 months, and trees should be checked again after severe weather. The client should check that the survey area and risk zones match their own understanding of the site.'
};
const CONSTRAINTS = ['Tree Preservation Order', 'Conservation area', 'Nesting birds', 'Possible bat roost', 'Overhead cables', 'Underground services'];
const REINSPECT = ['6 months', '12 months', '18 months', '2 years', '3 years'];
const dueDate = sv => { const m = { '6 months': 6, '12 months': 12, '18 months': 18, '2 years': 24, '3 years': 36 }[sv.reinspect]; if (!m || !sv.date) return ''; const d = new Date(sv.date + 'T12:00:00'); d.setMonth(d.getMonth() + m); return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }); };
const FIELD_NAMES = { constraints: 'Constraints', height: 'Height', stage: 'Life stage', access: 'Access', owner: 'Ownership', 'work.task': 'Work task', root: 'Root or base', trunk: 'Trunk', crown: 'Crown', pests: 'Pests and diseases', targets: 'Targets' };
// Choose a side for each label (right, left, below, above) so labels do not sit on pins or on each other.
function placeLabels(items, r, cw, pad, lh, hide) {
  const pinB = items.map(p => [p.x - r, p.y - r, p.x + r, p.y + r]), placed = [], out = items.map(() => '');
  const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  const order = items.map((p, i) => i).sort((a, b) => (items[b].pri || 0) - (items[a].pri || 0));
  for (const i of order) {
    const p = items[i], w = p.text.length * cw + pad, g = r + 5;
    const cand = { '': [p.x + g, p.y - lh / 2, p.x + g + w, p.y + lh / 2], l: [p.x - g - w, p.y - lh / 2, p.x - g, p.y + lh / 2], b: [p.x - w / 2, p.y + r + 3, p.x + w / 2, p.y + r + 3 + lh], t: [p.x - w / 2, p.y - r - 3 - lh, p.x + w / 2, p.y - r - 3] };
    let best = '', bestN = Infinity;
    for (const k of ['', 'l', 'b', 't']) { const c = cand[k], n = pinB.filter((b, j) => j !== i && hit(c, b)).length + placed.filter(b => hit(c, b)).length * 2; if (n < bestN) { bestN = n; best = k; } if (!n) break; }
    if (bestN && hide && !p.keep) { out[i] = 'h'; continue; }
    out[i] = best; placed.push(cand[best]);
  }
  return out;
}

/* ---------- map ---------- */
let map, pins, bnd, gpsDot, gpsRing;
function initMap() {
  map = L.map('map', { zoomControl: false, maxZoom: 22 }).setView([54, -2], 6);
  L.tileLayer(TILE, { maxNativeZoom: 19, maxZoom: 22, crossOrigin: true, attribution: 'Imagery &copy; Esri, Maxar' }).addTo(map);
  bnd = L.layerGroup().addTo(map);
  pins = L.layerGroup().addTo(map);
  map.on('click', () => { if (!S.place && S.sel) { S.sel = null; render(); } });
  map.on('zoomend', () => { if (S.survey && S.tab === 'map') drawPins(); });
  map.on('moveend', () => { if (S.survey) localStorage.setItem('view:' + S.survey.id, JSON.stringify([map.getCenter().lat, map.getCenter().lng, map.getZoom()])); });
}
function drawPins() {
  pins.clearLayers(); bnd.clearLayers();
  const drawing = S.place && S.place.mode === 'boundary', sb = S.survey.boundary || [], cm = S.survey.colourBy || 'work';
  if (drawing && S.place.rec && sb.length) L.polygon(sb, { color: '#fff', weight: 2, dashArray: '8 7', fill: false, interactive: false }).addTo(bnd);
  const bp = drawing ? S.place.pts : sb;
  if (bp.length) {
    const mk = st => (drawing ? L.polyline(bp, st) : L.polygon(bp, st)).addTo(bnd);
    mk({ color: '#14261C', weight: 6, fill: false, interactive: false }); mk({ color: '#fff', weight: 3, dashArray: '8 7', fill: false, interactive: false });
    if (drawing) bp.forEach(p => L.circleMarker(p, { radius: 5, color: '#14261C', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(bnd));
  }
  for (const r of S.records) if (r.area && r.area.length > 2 && !(drawing && S.place.rec === r.id)) L.polygon(r.area, { color: '#fff', weight: 2, dashArray: '4 4', fillColor: pinCol(r, cm), fillOpacity: 0.25, interactive: false }).addTo(bnd);
  const vis = S.records.filter(r => r.lat != null), pt = vis.map(r => map.latLngToContainerPoint([r.lat, r.lng]));
  // Labels that would overlap are hidden until you zoom in. The selected tree always shows its label.
  const side = placeLabels(vis.map((r, i) => ({ x: pt[i].x, y: pt[i].y, text: label(r), pri: (S.sel === r.id ? 2 : 0) + (r.work ? 1 : 0), keep: S.sel === r.id })), 10, 7.5, 12, 20, true);
  vis.forEach((r, i) => {
    const html = `<div class="pin ${r.work ? 'work' : ''} ${r.recheck ? 'todo' : ''} ${S.sel === r.id ? 'sel' : ''} ${side[i]}" style="--c:${pinCol(r, cm)}"><i></i><span>${esc(label(r))}</span></div>`;
    L.marker([r.lat, r.lng], { icon: L.divIcon({ className: '', html, iconSize: [0, 0] }), zIndexOffset: S.sel === r.id ? 1000 : 0 })
      .on('click', e => { L.DomEvent.stopPropagation(e); if (S.place) return; S.sel = r.id; render(); }).addTo(pins);
  });
}
function showGps() {
  if (!map || !S.gps) return;
  const ll = [S.gps.lat, S.gps.lng];
  if (!gpsDot) {
    gpsRing = L.circle(ll, { radius: S.gps.acc, color: '#1D5FBF', weight: 1, fillOpacity: 0.15, interactive: false }).addTo(map);
    gpsDot = L.circleMarker(ll, { radius: 7, color: '#fff', weight: 3, fillColor: '#1D5FBF', fillOpacity: 1, interactive: false }).addTo(map);
  } else { gpsRing.setLatLng(ll).setRadius(S.gps.acc); gpsDot.setLatLng(ll); }
}
function startGps() {
  if (!navigator.geolocation) return;
  navigator.geolocation.watchPosition(p => {
    const first = !S.gps;
    S.gps = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
    showGps();
    if (first && S.survey && !S.records.length && !localStorage.getItem('view:' + S.survey.id)) map.setView([S.gps.lat, S.gps.lng], 19);
    const g = $('#gpsacc'); if (g) g.textContent = 'GPS ±' + Math.round(S.gps.acc) + ' m';
  }, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
}

/* ---------- rendering ---------- */
async function render() {
  const inSurvey = !!S.survey;
  $('#nav').hidden = !inSurvey;
  const onMap = inSurvey && S.tab === 'map';
  $('#map').style.visibility = onMap ? 'visible' : 'hidden';
  $('#overlay').hidden = !onMap;
  $('#page').hidden = onMap;
  $('#cross').hidden = !(onMap && S.place);
  if (!inSurvey) return renderHome();
  const works = S.records.filter(r => r.work).length;
  const t = S.records.filter(r => r.kind === 'T').length, g = S.records.length - t;
  $('#head').innerHTML = `<button class="link" data-act="home" aria-label="Back to surveys">‹</button>
    <h1 data-act="editSurvey" role="button" title="Edit survey details">${esc(S.survey.site || 'Untitled site')} ✎<small>${t} tree${t === 1 ? '' : 's'} · ${g} group${g === 1 ? '' : 's'} · ${works} with work${S.records.some(r => r.recheck) ? ' · ' + S.records.filter(r => r.recheck).length + ' to recheck' : ''}</small></h1>
    ${pillHTML()}`;
  $('#nav').innerHTML = [['map', 'Map'], ['trees', 'Trees'], ['works', 'Works' + (works ? ' · ' + works : '')], ['report', 'Report']]
    .map(([k, n]) => `<button data-act="tab" data-v="${k}" ${S.tab === k ? 'aria-current="page"' : ''}>${n}</button>`).join('');
  if (onMap) { renderMapOverlay(); drawPins(); setTimeout(() => map.invalidateSize(), 0); }
  else if (S.tab === 'trees') renderTrees();
  else if (S.tab === 'works') renderList(S.records.filter(r => r.work).sort((a, b) => PRIORITIES.indexOf(a.work.priority) - PRIORITIES.indexOf(b.work.priority)), 'No work recorded yet.');
  else renderReportTab();
}
function unbacked() { const t = +localStorage.getItem('backup:' + S.survey.id) || 0; return S.records.filter(r => (r.updated || r.created) > t).length; }
function pillHTML() {
  const n = unbacked(), low = S.store && S.store.low;
  const txt = low ? 'Storage low' : !navigator.onLine ? 'No signal · saved' : n ? `Saved · ${n} to back up` : S.records.length ? 'Saved · backed up' : 'Saved on phone';
  return `<button class="pill ${low || n ? 'warn' : ''}" style="border:0" data-act="tab" data-v="report" aria-label="${txt}. Open status">${txt}</button>`;
}
async function mapStatus() {
  if (!('caches' in window)) return { n: 0, site: false };
  const c = await caches.open('tiles-v1'), n = (await c.keys()).length;
  const pts = [...S.records.filter(r => r.lat != null).map(r => [r.lat, r.lng]), ...(S.survey.boundary || [])]; if (S.survey.lat != null) pts.push([S.survey.lat, S.survey.lng]);
  let site = pts.length > 0;
  for (const p of pts.slice(0, 60)) { const [x, y] = tileXY(p[0], p[1], 19); if (!(await c.match(tileUrl(19, x, y)))) { site = false; break; } }
  return { n, site };
}
const fmtWhen = t => { const d = new Date(t), same = d.toDateString() === new Date().toDateString(); return (same ? 'today' : d.toLocaleDateString('en-GB')) + ' at ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
function renderHome() {
  const p = S.profile, initials = p && p.name ? p.name.trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() : '?';
  $('#head').innerHTML = `<h1>Tree Survey</h1><button class="who" data-act="profile" aria-label="My details"><span class="av">${esc(initials)}</span><span>${p && p.name ? esc(p.name.split(' ')[0]) : 'Add your details'}</span></button>`;
  const list = S.surveys.sort((a, b) => b.created - a.created);
  const card = s => { const c = (S.counts || {})[s.id] || { n: 0, w: 0 }; return `<button class="item sv" data-act="open" data-id="${s.id}">
      <span class="grow" style="display:flex;flex-direction:column;gap:3px"><b style="font-size:17px">${esc(s.site || 'Untitled site')}</b>
      <span class="muted">${[s.client && 'Client: ' + s.client, s.ref && 'Ref: ' + s.ref].filter(Boolean).map(esc).join(' · ') || 'No client or reference yet'}</span>
      <span class="muted">${fmtDate(s.date)} · ${c.n} record${c.n === 1 ? '' : 's'}${c.w ? ' · ' + c.w + ' with work' : ''}${s.prev ? ' · resurvey' : ''}</span>
      ${c.u ? `<span style="color:#8F3608;font-weight:600;font-size:14px">${c.u} not in a backup yet</span>` : ''}</span><span class="chev">›</span></button>`; };
  const tot = Object.values(S.counts || {}).reduce((a, c) => a + (c.u || 0), 0), ios = /iPad|iPhone|iPod/.test(navigator.userAgent), installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#page').innerHTML = `
    ${ios && !installed ? '<div class="warnbox"><b style="color:#8F3608">Add this app to your home screen</b><span>In Safari tap the Share button, then Add to Home Screen, and open the app from there. Otherwise an iPhone can clear saved surveys after about a week without use.</span></div>' : ''}
    ${tot ? `<div class="warnbox"><b style="color:#8F3608">${tot} record${tot === 1 ? ' is' : 's are'} only on this phone</b><span>Open the survey, go to Report and send a backup, so a lost or broken phone does not lose the work.</span></div>` : ''}
    ${p ? '' : '<button class="warnbox" style="text-align:left" data-act="profile"><b style="color:#8F3608">Add your details first</b><span>Your name and company go on every report. Enter them once and they are remembered.</span></button>'}
    <div class="sect"><h2>Surveys on this phone</h2><span class="muted">${list.length || ''}</span></div>
    <button class="btn pri" data-act="newSurvey">+ Start a new survey</button>
    <div class="list">${list.map(card).join('') || '<p class="muted" style="margin:0">None yet. Start a new survey above.</p>'}</div>
    <div class="sect" style="margin-top:10px"><h2>This phone</h2></div>
    <div class="card">
      ${S.store ? `<span>Using ${mb(S.store.used)} of about ${mb(S.store.quota)} of space.</span>` : ''}
      ${!installed && !ios ? '<span class="muted" style="font-size:14px">Tip: add this app to your home screen (browser menu, then Install or Add to Home screen) so the phone keeps its data.</span>' : ''}
      <label class="btn small" style="align-self:flex-start">Bring back a survey from a backup file<input type="file" accept=".json,.txt,application/json,text/plain" data-file="restore" hidden></label>
      <span class="muted" style="font-size:13px">App version ${APP_VERSION}${navigator.onLine ? '' : ' · no signal'}</span>
    </div>`;
}
function renderMapOverlay() {
  const r = S.records.find(x => x.id === S.sel);
  let h = '';
  if (S.place && S.place.mode === 'boundary') {
    const n = S.place.pts.length, gr = S.place.rec && S.records.find(x => x.id === S.place.rec);
    h = `<div class="hint">Move the map so the ring is on a corner of ${gr ? 'group ' + label(gr) : 'the survey area'}, then tap Add corner. Go round the edge in order. ${n} corner${n === 1 ? '' : 's'} so far.</div>
      <div class="row"><button class="btn pri" style="flex:2" data-act="corner">+ Add corner</button><button class="btn grow" data-act="undoCorner">Undo</button></div>
      <div class="row"><button class="btn grow" data-act="cancelPlace">Cancel</button>${(gr ? gr.area : S.survey.boundary) ? '<button class="btn grow danger" data-act="clearBoundary">Remove</button>' : ''}<button class="btn grow" data-act="doneBoundary">Finish</button></div>`;
  } else if (S.place) {
    h = `<div class="hint">Move the map until the ring sits on the ${S.place.kind === 'G' ? 'group' : 'tree'}</div>
      <div class="row"><button class="btn grow" data-act="cancelPlace">Cancel</button><button class="btn pri" style="flex:2" data-act="placeHere">${S.place.mode === 'move' ? 'Move here' : 'Place here'}</button></div>`;
  } else {
    h = `<div class="row" style="justify-content:space-between;align-items:flex-end;pointer-events:none"><span class="hint" id="gpsacc" style="pointer-events:auto">${S.gps ? 'GPS ±' + Math.round(S.gps.acc) + ' m' : 'Waiting for GPS'}</span><span class="grow"></span><button class="hint" data-act="boundary" style="pointer-events:auto;border:0;min-height:44px;align-self:flex-end">${S.survey.boundary ? 'Edit survey area' : 'Draw survey area'}</button><button class="fab" data-act="locate" aria-label="Go to my position" style="pointer-events:auto">◎</button></div>`;
    if (r) h += `<div class="card">
        <div class="row"><span class="id" style="font-size:20px">${esc(label(r))}</span><b class="grow">${esc(r.species || 'No species yet')}</b>${r.kind === 'G' ? `<button class="link" data-act="boundary" data-id="${r.id}">${r.area ? 'Edit outline' : 'Draw outline'}</button>` : ''}<button class="link" data-act="move">Move pin</button></div>
        <div class="chips">${[r.stem && r.stem + ' mm', r.height, r.phys && r.phys + ' / ' + (r.struct || '?'), r.zone && r.zone + ' risk zone'].filter(Boolean).map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>
        ${r.work ? `<div class="workline">${esc(r.work.task || 'Work')}${r.work.desc ? ': ' + esc(r.work.desc) : ''} · ${esc(r.work.priority)}</div>` : ''}
        <button class="btn small" data-act="edit" data-id="${r.id}">Open record</button></div>`;
    if (!r && S.records.length) { const cm = S.survey.colourBy || 'work'; h += `<button class="hint keybtn" data-act="colour"><span>Colours show ${COLOUR_MODES[cm]} · tap to change</span><span class="key">${colourKey(cm, S.records)}</span></button>`; }
    const nb = unbacked();
    if (nb >= 15 && !r) h += `<button class="hint" style="border:0;min-height:44px;background:var(--workbg);color:#8F3608;text-align:left" data-act="backup">${nb} records are only on this phone. Tap to send a backup.</button>`;
    h += `<div class="row"><button class="btn pri" style="flex:2" data-act="add" data-v="T">+ Add tree</button><button class="btn grow" data-act="add" data-v="G">Add group</button></div>`;
  }
  $('#overlay').innerHTML = h;
}
const listRows = (recs, empty) => recs.map(r => `<button class="item" data-act="edit" data-id="${r.id}">
      <span><span class="id">${esc(label(r))}</span> · <b>${esc(r.species || 'No species yet')}</b> ${r.tag ? '<span class="muted">· tag ' + esc(r.tag) + '</span>' : ''}${r.recheck ? ' <span class="chip" style="padding:2px 7px">to recheck</span>' : ''}</span>
      <span class="muted">${[r.stem && r.stem + ' mm', r.height, r.stage, r.phys].filter(Boolean).map(esc).join(' · ')}</span>
      ${r.work ? `<span class="workline">${esc(r.work.task)} · ${esc(r.work.priority)}</span>` : ''}</button>`).join('') || `<p class="muted">${empty}</p>`;
function renderList(recs, empty) { $('#page').innerHTML = `<div class="list">${listRows(recs, empty)}</div>`; }
// Records with something missing, leaving out the photo check (that one needs the photo store).
const fixIds = () => new Set(reportChecks(S.records, S.records.map(r => ({ recordId: r.id }))).map(c => c.id));
function filtered() {
  const q = (S.q || '').toLowerCase().trim(), fix = S.filt === 'fix' ? fixIds() : null;
  return S.records.filter(r => (!q || [label(r), r.species, r.sci, r.tag, r.comment].join(' ').toLowerCase().includes(q)) && (S.filt === 'work' ? r.work : S.filt === 'fix' ? fix.has(r.id) : S.filt === 'todo' ? r.recheck : true));
}
function renderTrees() {
  if (!S.records.length) return renderList([], 'No trees yet. Go to the map and tap Add tree.');
  const n = { all: S.records.length, work: S.records.filter(r => r.work).length, fix: fixIds().size, todo: S.records.filter(r => r.recheck).length };
  if (!n[S.filt || 'all']) S.filt = '';
  const chip = (k, t) => `<button class="chip" style="border:0;min-height:40px" data-act="filt" data-v="${k}" aria-pressed="${(S.filt || 'all') === k}">${t} · ${n[k]}</button>`;
  $('#page').innerHTML = `<input class="box" type="search" data-q placeholder="Search by number, species or tag" value="${esc(S.q || '')}" aria-label="Search records">
    <div class="chips">${chip('all', 'All')}${n.work ? chip('work', 'With work') : ''}${n.fix ? chip('fix', 'Something missing') : ''}${n.todo ? chip('todo', 'To recheck') : ''}</div>
    <div class="list" id="rows">${listRows(filtered(), 'Nothing matches.')}</div>`;
}
async function renderReportTab() {
  const photos = await byIndex('photos', 'survey', S.survey.id);
  const checks = reportChecks(S.records, photos);
  const works = S.records.filter(r => r.work);
  const max = Math.max(1, ...PRIORITIES.map(p => works.filter(r => r.work.priority === p).length));
  await checkStorage();
  if (S.tab !== 'report' || !S.survey) return; // user moved on while this was loading
  const ms = await mapStatus(), nb = unbacked(), lastB = +localStorage.getItem('backup:' + S.survey.id) || 0, offlineReady = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  if (S.tab !== 'report' || !S.survey) return;
  const line = (ok, t) => `<div class="row" style="align-items:flex-start"><b style="flex:none;width:22px;color:${ok ? 'var(--green)' : '#8F3608'}">${ok ? '✓' : '!'}</b><span class="grow">${t}</span></div>`;
  $('#page').innerHTML = `
    <div class="tiles"><div class="tile"><b>${S.records.length}</b><span>records</span></div><div class="tile"><b>${works.length}</b><span>work actions</span></div><div class="tile"><b>${works.filter(r => r.work.priority === 'Urgent').length}</b><span>urgent</span></div></div>
    ${works.length ? `<div class="card"><div class="lab">Work by priority</div>${PRIORITIES.filter(p => works.some(r => r.work.priority === p)).map(p => { const n = works.filter(r => r.work.priority === p).length; return `<div class="bar"><span>${p}</span><div><i style="width:${n / max * 100}%"></i></div><span>${n}</span></div>`; }).join('')}</div>` : ''}
    ${checks.length ? `<div class="warnbox"><b style="color:#8F3608">${checks.length} thing${checks.length === 1 ? '' : 's'} to fix before sending</b>${checks.slice(0, 12).map(c => `<div class="row"><span class="grow"><span class="id">${esc(c.label)}</span> ${esc(c.msg)}</span><button class="link" data-act="edit" data-id="${c.id}">Fix</button></div>`).join('')}${checks.length > 12 ? `<span class="muted">and ${checks.length - 12} more</span>` : ''}</div>` : (S.records.length ? '<div class="card"><b>Nothing missing. Ready to create the report.</b></div>' : '')}
    <button class="btn pri" data-act="report" data-v="full">Create PDF report</button>
    <button class="btn" data-act="report" data-v="jobs">Contractor job sheet</button>
    <button class="btn small" data-act="colour">Colours on the map and plan: ${COLOUR_MODES[S.survey.colourBy || 'work']} (tap to change)</button>
    <button class="btn small" data-act="allPhotos" aria-pressed="${!!S.survey.allPhotos}">Photos in the report: ${S.survey.allPhotos ? 'every tree that has photos' : 'trees with work only'} (tap to change)</button>
    <p class="muted" style="margin:0;font-size:14px">Both open the print screen. Choose "Save as PDF" as the printer.</p>
    <div class="card"><div class="lab">Where things stand</div>
      ${line(true, `${S.records.length} record${S.records.length === 1 ? '' : 's'} and ${photos.length} photo${photos.length === 1 ? '' : 's'} are saved on this phone.`)}
      ${line(lastB && !nb, lastB ? `Last backup file made ${fmtWhen(lastB)}.${nb ? ` ${nb} record${nb === 1 ? ' has' : 's have'} changed since.` : ' Nothing has changed since.'}` : 'No backup file made yet. The phone holds the only copy.')}
      ${line(ms.site, ms.site ? 'The map for this site is saved for use without signal.' : 'The map for this site is not fully saved. Go to the map, zoom to the site, then tap the download button below.')}
      ${line(offlineReady, offlineReady ? 'The app itself opens without signal.' : 'The app is not saved for offline yet. Open it once more while you have signal.')}
      ${line(navigator.onLine, navigator.onLine ? 'Signal: connected.' : 'No signal. Everything still saves on the phone.')}
      <span class="muted" style="font-size:14px">Nothing is uploaded by itself in this test version. Sending a backup file is how a copy gets off the phone.</span></div>
    <div class="card"><div class="lab">Keep it safe</div>
      <button class="btn small" data-act="backup">Send a backup (email, Drive, WhatsApp)</button>
      <button class="btn small" data-act="backup" data-v="file">Save the backup on this phone instead</button>
      <button class="btn small" data-act="csv">Download the schedule as a spreadsheet</button>
      <button class="btn small" data-act="kml">Download a map file (KML, for Google Earth and mapping software)</button>
      <button class="btn small" data-act="tiles">Download this map area for use without signal</button>
      <button class="btn small" data-act="editSurvey">Edit survey details</button>
      ${S.store ? `<span class="muted" style="font-size:14px">Using ${mb(S.store.used)} of about ${mb(S.store.quota)}. ${photos.length} photo${photos.length === 1 ? '' : 's'} stored.${S.store.low ? ' Space is running low: save a backup file.' : ''}</span>` : ''}
    </div>`;
}
function reportChecks(recs, photos) {
  const has = new Set(photos.map(p => p.recordId)), out = [];
  for (const r of recs) {
    const add = msg => out.push({ id: r.id, label: label(r), msg });
    if (!r.species) add('has no species');
    if (!r.phys || !r.struct) add('has no condition');
    if (r.kind === 'T' && !r.stem) add('has no stem diameter');
    if (r.work && !r.work.task) add('has work with no task chosen');
    if (r.work && !has.has(r.id)) add('has work but no photo');
    if (r.work && r.work.task && !r.work.priority) add('has work with no priority');
    if (r.lat == null) add('has no position on the map');
    if (r.recheck) add('has not been rechecked yet');
    if (r.tag && recs.some(o => o !== r && o.tag === r.tag)) add('shares tag ' + r.tag + ' with another tree');
  }
  return out;
}

/* ---------- forms ---------- */
function newRecord(kind, c) {
  const last = [...S.records].sort((a, b) => b.created - a.created)[0];
  const num = Math.max(0, ...S.records.filter(r => r.kind === kind).map(r => r.num)) + 1;
  return { id: uid(), surveyId: S.survey.id, kind, num, tag: '', species: '', sci: '', height: '', stem: '', stage: '', phys: '', struct: '', count: '',
    root: [], trunk: [], crown: [], pests: [], constraints: last ? (last.constraints || []).filter(c => c === CONSTRAINTS[0] || c === CONSTRAINTS[1]) : [], targets: last ? [...last.targets] : [], zone: last ? last.zone : '', access: last ? last.access : 'Good', owner: last ? last.owner : 'Client',
    comment: '', lat: c.lat, lng: c.lng, work: null, created: Date.now() };
}
async function openForm(rec, isNew) {
  S.D = JSON.parse(JSON.stringify(rec)); S.form = 'record'; S.isNew = isNew; S.openObs = null; S.delArm = false; S.openMore = isNew && !S.records.length; // first tree of a survey: show the surroundings choices
  const ph = await byIndex('photos', 'record', rec.id);
  if (!S.D || S.D.id !== rec.id) return;
  S.photos = ph.map(p => ({ id: p.id, url: URL.createObjectURL(p.blob) }));
  renderForm();
}
function renderForm() {
  const sh = $('#sheet'), body = $('#sheet .body'), y = body ? body.scrollTop : 0, D = S.D;
  sh.hidden = false;
  if (S.form === 'profile') {
    const f = (k, n, ph = '', t = 'text') => `<div class="grp"><label class="lab" for="f_${k}">${n}</label><input class="box" id="f_${k}" type="${t}" data-in="${k}" value="${esc(D[k])}" placeholder="${ph}"></div>`;
    sh.innerHTML = `<div class="top"><button class="link" data-act="closeForm">Cancel</button><h2>My details</h2></div>
      <div class="body"><p class="muted" style="margin:0">These are remembered on this phone and filled in on every new survey and report.</p>${f('name', 'Your name')}${f('quals', 'Qualifications', 'for example TechArborA')}${f('role', 'Job title')}${f('company', 'Company name')}${f('phone', 'Phone', '', 'tel')}${f('email', 'Email', '', 'email')}
      <div class="grp"><div class="lab">Company logo (printed on the report cover and job sheet)</div>
        ${D.logo ? `<div class="row"><img src="${D.logo}" alt="Your logo" style="max-height:64px;max-width:170px;background:#fff;border:1px solid var(--line);border-radius:8px;padding:4px"><button type="button" class="link" data-act="noLogo">Remove</button></div>` : ''}
        <label class="btn small" style="align-self:flex-start">${D.logo ? 'Change the logo' : 'Choose a logo image'}<input type="file" accept="image/*" data-file="logo" hidden></label></div>
      <div class="sect" style="margin-top:6px"><h2>Report wording</h2><button type="button" class="link" data-act="stdText">Use standard wording</button></div>
      <p class="muted" style="margin:0;font-size:14px">Change these to your own words. {client} and {site} are filled in for each survey. Leave an empty line between paragraphs.</p>
      ${[['intro', 'Introduction', 7], ['method', 'How the survey was done', 8], ['limits', 'Limits of the survey', 5]].map(([k, n, rows]) => `<div class="grp"><label class="lab" for="f_${k}">${n}</label><textarea class="box" id="f_${k}" data-in="${k}" rows="${rows}" style="font-size:15px">${esc(D[k])}</textarea></div>`).join('')}
      ${(() => { const all = Object.entries(custom()).flatMap(([k, vs]) => vs.map(v => [k, v])); return all.length ? `<div class="sect" style="margin-top:6px"><h2>Options you added</h2></div><p class="muted" style="margin:0;font-size:14px">Tap × to remove one from the pick lists. Records that already use it keep it.</p><div class="list">${all.map(([k, v]) => `<div class="item" style="flex-direction:row;align-items:center"><span class="grow"><b>${esc(v)}</b> <span class="muted">· ${esc(FIELD_NAMES[k] || k)}</span></span><button type="button" class="link" data-act="delOpt" data-f="${esc(k)}" data-v="${esc(v)}" aria-label="Remove ${esc(v)}">×</button></div>`).join('')}</div>` : ''; })()}</div>
      <div class="foot"><button class="btn pri grow" data-act="saveProfile">Save</button></div>`;
    $('#sheet .body').scrollTop = y;
    return;
  }
  if (S.form === 'survey') {
    const f = (k, n, ph = '') => `<div class="grp"><label class="lab" for="f_${k}">${n}</label><input class="box" id="f_${k}" data-in="${k}" value="${esc(D[k])}" placeholder="${ph}"></div>`;
    sh.innerHTML = `<div class="top"><button class="link" data-act="closeForm">Cancel</button><h2>Survey details</h2></div>
      <div class="body">${f('site', 'Site name')}
      <div class="grp"><label class="lab" for="f_address">Site address or postcode</label><input class="box" id="f_address" data-in="address" value="${esc(D.address)}">
        <div class="row"><button type="button" class="btn small grow" data-act="findAddr">Search address</button><button type="button" class="btn small grow" data-act="useGps">Use my position</button></div>
        ${S.addr ? (S.addr.length ? `<div class="list">${S.addr.map((a, i) => `<button type="button" class="item" data-act="pickAddr" data-v="${i}">${esc(a.display_name)}</button>`).join('')}</div>` : '<span class="muted">No match. Try a postcode, or type the address yourself.</span>') : ''}
        <span class="muted" style="font-size:14px">${D.lat != null ? 'Site found. The map will open here.' : 'Searching needs signal. You can also just type the address.'}</span></div>
      ${f('client', 'Client')}${f('ref', 'Reference', 'for example J231064')}${f('surveyor', 'Surveyor name and qualifications')}${f('company', 'Company name')}
      <div class="grp"><label class="lab" for="f_date">Survey date</label><input class="box" type="date" id="f_date" data-in="date" value="${esc(D.date)}"></div>
      <div class="grp"><div class="lab">Inspect the trees again in</div>${seg('reinspect', REINSPECT, 3)}</div>
      ${S.isNew ? '' : `<div class="grp"><label class="btn small" style="align-self:flex-start">Add trees from a spreadsheet (CSV)<input type="file" accept=".csv,text/csv" data-file="csv" hidden></label><span class="muted" style="font-size:14px">For a site you already have records for. The file needs columns for latitude and longitude; species, tag and stem diameter are picked up if present. Each tree comes in flagged to recheck.</span></div>`}
      ${!S.isNew && ['T', 'G'].some(k => { const a = S.records.filter(r => r.kind === k); return a.length && Math.max(...a.map(r => r.num)) > a.length; }) ? `<button type="button" class="btn small" style="align-self:flex-start" data-act="renumber">${S.numArm ? 'Tap again to renumber' : 'Renumber records to close gaps'}</button>` : ''}
      ${S.isNew ? '' : `<div class="grp"><button type="button" class="btn small" style="align-self:flex-start" data-act="resurvey">${S.reArm ? 'Tap again to copy ' + S.records.length + ' records into a new survey' : 'Start a resurvey from this one'}</button><span class="muted" style="font-size:14px">Copies every tree, its details and its position into a new survey dated today, ready to recheck. Work and photos are not copied.</span></div>`}
      ${S.isNew ? '' : `<button type="button" class="btn small danger" style="align-self:flex-start" data-act="deleteSurvey">${S.delArm ? 'Tap again to delete this survey and its photos' : 'Delete this survey'}</button>`}</div>
      <div class="foot"><button class="btn pri grow" data-act="saveSurvey">Save</button></div>`;
    $('#sheet .body').scrollTop = y;
    return;
  }
  const recent = JSON.parse(localStorage.getItem('recent') || '[]');
  const last = [...S.records].filter(r => r.id !== D.id).sort((a, b) => b.created - a.created)[0];
  const obsRow = k => `<button type="button" class="obs ${(D[k] || []).length ? 'on' : ''} ${S.openObs === k ? 'open' : ''}" data-act="obs" data-f="${k}" aria-expanded="${S.openObs === k}"><b>${OBS[k].label}</b><span>${esc(obsText(D, k))}</span><em>${S.openObs === k ? '▾' : '▸'}</em></button>${S.openObs === k ? `<div class="obsopts"><div class="lab">Tap all that apply to the ${OBS[k].label.toLowerCase()}</div>${multi(k, OBS[k].opts, 2)}<button type="button" class="btn small" data-act="obs" data-f="${k}">Done</button></div>` : ''}`;
  sh.innerHTML = `<div class="top"><button class="link" data-act="closeForm">Cancel</button><h2>${esc(label(D))}${S.isNew ? ' · new ' + (D.kind === 'G' ? 'group' : 'tree') : ''}</h2>${!S.isNew ? `<button class="link" style="color:#B3261E" data-act="delete">${S.delArm ? 'Tap again to delete' : 'Delete'}</button>` : ''}</div>
  <div class="body">
    ${D.recheck ? `<div class="warnbox"><b style="color:#8F3608">${D.last ? 'Carried over from the survey of ' + fmtDate(D.last.date) : 'Brought in from a spreadsheet'}</b><span>${D.last ? 'Last time: ' : ''}${esc(!D.last ? 'Nothing here has been checked on site yet.' : [D.last && D.last.phys && 'physiological ' + D.last.phys.toLowerCase(), D.last && D.last.struct && 'structural ' + D.last.struct.toLowerCase(), D.last && D.last.stem && D.last.stem + ' mm stem', D.last && D.last.work ? 'work: ' + D.last.work : 'no work'].filter(Boolean).join(' · '))}</span><span>Check it, change what is different, then Save.</span></div>` : ''}
    ${S.isNew && last ? `<button type="button" class="btn small" data-act="copyLast">Same as last (${esc(label(last))}, ${esc(last.species || 'no species')})</button>` : ''}
    <div class="grp"><label class="lab" for="f_species">Species</label>
      <input class="box" id="f_species" data-in="species" value="${esc(D.species)}" placeholder="Start typing" autocomplete="off" style="font-size:18px;font-weight:700">
      <div class="muted" id="sci" style="font-style:italic;font-size:14px;min-height:18px">${esc(D.sci)}</div><div id="spsug" class="list"></div>
      ${recent.length ? `<div class="seg" style="grid-template-columns:repeat(2,minmax(0,1fr))">${recent.slice(0, 4).map(s => `<button type="button" data-act="species" data-v="${esc(s)}" aria-pressed="${D.species === s}">${esc(s)}</button>`).join('')}</div>` : ''}</div>
    <div style="display:grid;grid-template-columns:3fr 2fr;gap:12px">
      <div class="grp"><label class="lab" for="f_stem">Stem diameter (mm)</label><div class="row" style="gap:6px"><button type="button" class="step" data-act="stem" data-v="-10" aria-label="Minus 10">−</button><input class="box" id="f_stem" data-in="stem" inputmode="numeric" value="${esc(D.stem)}" style="text-align:center;font-size:20px;font-weight:600;padding:10px 4px"><button type="button" class="step" data-act="stem" data-v="10" aria-label="Plus 10">+</button></div></div>
      <div class="grp"><label class="lab" for="f_tag">${D.kind === 'G' ? 'Number of trees' : 'Tag no.'}</label><input class="box" id="f_tag" data-in="${D.kind === 'G' ? 'count' : 'tag'}" inputmode="numeric" value="${esc(D.kind === 'G' ? D.count : D.tag)}" style="text-align:center;font-size:20px;font-weight:600;padding:10px 4px"></div>
    </div>
    <div class="grp"><div class="lab">Height</div>${seg('height', HEIGHTS, 3, '', true)}</div>
    <div class="grp"><div class="lab">Life stage</div>${seg('stage', STAGES, 3, '', true)}</div>
    <div class="grp"><div class="lab">Physiological condition</div>${seg('phys', CONDS, 4)}</div>
    <div class="grp"><div class="lab">Structural condition</div>${seg('struct', CONDS, 4)}</div>
    <div class="grp"><div class="lab">Observations (tap only if something is wrong)</div>${['root', 'trunk', 'crown', 'pests'].map(obsRow).join('')}</div>
    <div class="grp"><div class="lab">Surroundings${last ? ' (kept from the last tree)' : ''}</div><button type="button" class="obs ${S.openMore ? 'open' : ''}" data-act="more" aria-expanded="${!!S.openMore}"><span style="text-align:left;color:var(--ink)">${esc([(D.targets || []).length ? D.targets.join(', ') : 'No targets', D.zone ? D.zone + ' risk zone' : 'No risk zone', D.access && D.access + ' access', D.owner, ...(D.constraints || [])].filter(Boolean).join(' · '))}</span><em>${S.openMore ? '▾' : 'Change ▸'}</em></button>
      ${S.openMore ? `<div class="obsopts"><div class="lab">Targets</div>${multi('targets', TARGETS, 3)}<div class="lab">Risk zone</div>${seg('zone', ZONES, 3)}<div class="lab">Access</div>${seg('access', ACCESS, 2, '', true)}<div class="lab">Ownership</div>${seg('owner', OWNERS, 2, '', true)}<div class="lab">Constraints on work (tap any that apply)</div>${multi('constraints', CONSTRAINTS, 2)}<button type="button" class="btn small" data-act="more">Done</button></div>` : ''}</div>
    <div class="grp"><label class="lab" for="f_comment">Comment</label><div class="row" style="align-items:stretch"><textarea class="box" id="f_comment" data-in="comment" rows="3">${esc(D.comment)}</textarea>${MIC ? '<button type="button" class="step" style="height:auto" data-act="mic" data-f="comment" aria-label="Dictate comment">🎤</button>' : ''}</div></div>
    <div class="grp"><div class="lab">Photos · ${S.photos.length}</div><div class="photos">${S.photos.map(p => `<div class="ph"><img src="${p.url}" alt="Photo. Tap to draw on it" role="button" data-act="markup" data-id="${p.id}"><button type="button" data-act="delPhoto" data-id="${p.id}" aria-label="Remove photo">×</button></div>`).join('')}<label>Camera<input type="file" accept="image/*" capture="environment" data-file="photo" hidden></label><label>Gallery<input type="file" accept="image/*" multiple data-file="photo" hidden></label></div>${S.photos.length ? '<span class="muted" style="font-size:13px">Tap a photo to draw an arrow or circle on it.</span>' : ''}</div>
    ${D.work ? `<div class="workbox"><div class="row"><b class="grow">Work needed</b><button type="button" class="link" data-act="noWork">Remove work</button></div>
      <div class="grp"><div class="lab">Task</div>${seg('work.task', TASKS, 2, 'work', true)}</div>
      <div class="grp"><div class="lab">Priority</div>${seg('work.priority', PRIORITIES, 2, 'work')}</div>
      <div class="grp"><label class="lab" for="f_desc">Description for the contractor</label><div class="row" style="align-items:stretch"><textarea class="box" id="f_desc" data-in="work.desc" rows="3">${esc(D.work.desc)}</textarea>${MIC ? '<button type="button" class="step" style="height:auto" data-act="mic" data-f="work.desc" aria-label="Dictate description">🎤</button>' : ''}</div></div></div>`
      : '<button type="button" class="btn work" data-act="addWork">+ Add work for this ' + (D.kind === 'G' ? 'group' : 'tree') + '</button>'}
  </div>
  <div class="foot"><button class="btn grow" data-act="save">Save</button><button class="btn pri" style="flex:2" data-act="save" data-v="next">Save and add next</button></div>`;
  $('#sheet .body').scrollTop = y;
  saveDraft();
}
async function closeForm(discard) {
  if (discard && S.form === 'record' && S.isNew) for (const p of S.photos) await del('photos', p.id);
  S.photos.forEach(p => URL.revokeObjectURL(p.url));
  S.D = null; S.form = null; S.photos = []; S.dirty = false; S.cancelArm = false; localStorage.removeItem('draft'); $('#sheet').hidden = true; $('#sheet').innerHTML = '';
}
/* ---------- drawing on photos ---------- */
let MK = null;
const MK_COLS = ['#E11D2E', '#FFD400', '#FFFFFF'];
async function loadBmp(blob) {
  try { return await createImageBitmap(blob); } catch (e) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(blob); });
  }
}
function drawMarks(ctx, marks, w, h) {
  const lw = Math.max(w, h) / 130;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const m of marks) for (const pass of [0, 1]) {
    ctx.strokeStyle = pass ? m.c : 'rgba(0,0,0,.6)'; ctx.lineWidth = pass ? lw : lw * 1.9;
    ctx.beginPath();
    if (m.t === 'circle') ctx.ellipse((m.x0 + m.x1) / 2, (m.y0 + m.y1) / 2, Math.abs(m.x1 - m.x0) / 2, Math.abs(m.y1 - m.y0) / 2, 0, 0, Math.PI * 2);
    else if (m.t === 'draw') m.pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    else {
      const a = Math.atan2(m.y1 - m.y0, m.x1 - m.x0), L = lw * 5;
      ctx.moveTo(m.x0, m.y0); ctx.lineTo(m.x1, m.y1);
      ctx.lineTo(m.x1 - L * Math.cos(a - 0.5), m.y1 - L * Math.sin(a - 0.5));
      ctx.moveTo(m.x1, m.y1); ctx.lineTo(m.x1 - L * Math.cos(a + 0.5), m.y1 - L * Math.sin(a + 0.5));
    }
    ctx.stroke();
  }
}
function paintMarkup() {
  const c = $('#mkc'), ctx = c.getContext('2d');
  ctx.drawImage(MK.bmp, 0, 0, c.width, c.height);
  drawMarks(ctx, MK.cur ? [...MK.marks, MK.cur] : MK.marks, c.width, c.height);
}
function markupBar() {
  const tools = [['arrow', 'Arrow'], ['circle', 'Circle'], ['draw', 'Freehand']];
  $('#mkbar').innerHTML = `<div class="row">${tools.map(([k, t]) => `<button type="button" class="btn small grow" data-act="markTool" data-v="${k}" aria-pressed="${MK.tool === k}">${t}</button>`).join('')}</div>
    <div class="row">${MK_COLS.map((c, i) => `<button type="button" class="swatch" data-act="markCol" data-v="${c}" aria-pressed="${MK.col === c}" aria-label="${['Red', 'Yellow', 'White'][i]}" style="background:${c}"></button>`).join('')}<span class="grow"></span><button type="button" class="btn small" data-act="markUndo" ${MK.marks.length ? '' : 'disabled'}>Undo</button><button type="button" class="btn small" data-act="markClear" ${MK.marks.length ? '' : 'disabled'}>Clear all</button></div>`;
}
async function openMarkup(id) {
  const p = await tx('photos', 'readonly', s => s.get(id)); if (!p) return;
  const bmp = await loadBmp(p.orig || p.blob);
  MK = { p, bmp, marks: (p.marks || []).map(m => ({ ...m })), tool: 'arrow', col: MK_COLS[0], cur: null };
  const el = $('#mark');
  el.innerHTML = `<div class="top"><button type="button" class="link" data-act="markCancel">Cancel</button><b class="grow" style="text-align:center">Draw on the photo</b><button type="button" class="btn small pri" data-act="markSave">Done</button></div>
    <div class="mkwrap"><canvas id="mkc" width="${bmp.width}" height="${bmp.height}"></canvas></div><div id="mkbar"></div>`;
  el.hidden = false; markupBar(); paintMarkup();
  const c = $('#mkc'), at = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  c.addEventListener('pointerdown', e => { e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch (x) {} const [x, y] = at(e); MK.cur = MK.tool === 'draw' ? { t: 'draw', c: MK.col, pts: [[x, y]] } : { t: MK.tool, c: MK.col, x0: x, y0: y, x1: x, y1: y }; });
  c.addEventListener('pointermove', e => { if (!MK || !MK.cur) return; const [x, y] = at(e); if (MK.cur.t === 'draw') MK.cur.pts.push([x, y]); else { MK.cur.x1 = x; MK.cur.y1 = y; } paintMarkup(); });
  const end = () => { if (!MK || !MK.cur) return; const m = MK.cur, min = Math.max(c.width, c.height) / 40; MK.cur = null;
    const size = m.t === 'draw' ? m.pts.length * 2 + Math.hypot(m.pts[m.pts.length - 1][0] - m.pts[0][0], m.pts[m.pts.length - 1][1] - m.pts[0][1]) : Math.hypot(m.x1 - m.x0, m.y1 - m.y0);
    if (size >= min) MK.marks.push(m); else toast('Drag across the photo to draw'); paintMarkup(); markupBar(); };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
}
function closeMarkup() { MK = null; $('#mark').hidden = true; $('#mark').innerHTML = ''; }

async function compress(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch (e) {
    bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  }
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.72));
}
function speciesMatches(q) {
  const ws = q.toLowerCase().split(/[\s,]+/).filter(Boolean); if (!ws.length) return [];
  const starts = (name, w) => name.toLowerCase().split(/[\s,]+/).some(p => p.startsWith(w));
  return SPECIES.filter(sp => ws.every(w => starts(sp[0], w) || starts(sp[1], w))).slice(0, 6);
}
// A half-filled record is kept on the phone so it survives the app being closed or the back button.
function saveDraft() { if (S.form === 'record' && S.D) localStorage.setItem('draft', JSON.stringify({ D: S.D, isNew: S.isNew })); }
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const MIC = !!SR;

/* ---------- actions ---------- */
async function loadSurvey(id) {
  S.survey = (await getAll('surveys')).find(s => s.id === id);
  S.records = (await byIndex('records', 'survey', id)).sort((a, b) => (a.kind === b.kind ? a.num - b.num : a.kind < b.kind ? 1 : -1));
}
const ACT = {
  async home() { S.survey = null; S.sel = null; S.place = null; S.surveys = await getAll('surveys'); S.counts = {}; for (const r of await getAll('records')) { const c = S.counts[r.surveyId] || (S.counts[r.surveyId] = { n: 0, w: 0, u: 0 }); c.n++; if (r.work) c.w++; if ((r.updated || r.created) > (+localStorage.getItem('backup:' + r.surveyId) || 0)) c.u++; } await checkStorage(); render(); },
  profile() { S.D = { name: '', quals: '', role: '', company: '', phone: '', email: '', ...DEF_TEXT, ...(S.profile || {}) }; S.form = 'profile'; S.isNew = false; renderForm(); },
  async saveProfile() { S.profile = S.D; localStorage.setItem('profile', JSON.stringify(S.D)); await closeForm(false); toast('Details saved'); if (!S.survey) ACT.home(); },
  newSurvey() { const p = S.profile || {}; S.D = { id: uid(), site: '', address: '', client: '', ref: '', surveyor: [p.name, p.quals].filter(Boolean).join(' '), company: p.company || '', date: today(), reinspect: '12 months', created: Date.now() }; S.form = 'survey'; S.isNew = true; S.addr = null; S.delArm = false; renderForm(); },
  editSurvey() { S.D = { ...S.survey }; S.form = 'survey'; S.isNew = false; S.addr = null; S.delArm = false; S.reArm = false; S.numArm = false; renderForm(); },
  async renumber() {
    if (!S.numArm) { S.numArm = true; return renderForm(); }
    try { for (const k of ['T', 'G']) { let n = 0; for (const r of S.records.filter(x => x.kind === k).sort((a, b) => a.num - b.num)) { n++; if (r.num !== n) { r.num = n; r.updated = Date.now(); await put('records', r); } } } } catch (e) { return saveFailed(e); }
    S.numArm = false; renderForm(); toast('Records renumbered');
  },
  async colour() { const ks = Object.keys(COLOUR_MODES); S.survey.colourBy = ks[(ks.indexOf(S.survey.colourBy || 'work') + 1) % ks.length]; try { await put('surveys', S.survey); } catch (e) { saveFailed(e); } render(); },
  async allPhotos() { S.survey.allPhotos = !S.survey.allPhotos; try { await put('surveys', S.survey); } catch (e) { saveFailed(e); } render(); },
  async undo() {
    const u = S.undo; S.undo = null; $('#toast').hidden = true; if (!u || !S.survey || u.rec.surveyId !== S.survey.id) return;
    try { await put('records', u.rec); for (const p of u.photos) await put('photos', p); } catch (e) { return saveFailed(e); }
    await loadSurvey(S.survey.id); S.sel = u.rec.id; render(); toast(label(u.rec) + ' is back');
  },
  kml() {
    const x = t => esc(t), pts = S.records.filter(r => r.lat != null);
    const body = pts.map(r => `<Placemark><name>${x(label(r))}</name><description>${x([r.species, r.tag && 'tag ' + r.tag, r.stem && r.stem + ' mm', r.height, r.phys && 'physiological ' + r.phys, r.struct && 'structural ' + r.struct, r.work && 'WORK: ' + [r.work.task, r.work.priority].filter(Boolean).join(', '), r.comment].filter(Boolean).join('; '))}</description><Point><coordinates>${r.lng},${r.lat},0</coordinates></Point></Placemark>`).join('');
    const poly = (n, a) => `<Placemark><name>${x(n)}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${[...a, a[0]].map(p => p[1] + ',' + p[0] + ',0').join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
    const areas = (S.survey.boundary ? poly('Survey area', S.survey.boundary) : '') + S.records.filter(r => r.area).map(r => poly(label(r) + ' outline', r.area)).join('');
    download(`${(S.survey.ref || S.survey.site || 'survey').replace(/[^\w-]+/g, '_')}_trees.kml`, new Blob([`<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${x(S.survey.site || 'Tree survey')}</name>${body}${areas}</Document></kml>`], { type: 'application/vnd.google-earth.kml+xml' }));
    toast('Map file saved in Downloads');
  },
  noLogo() { delete S.D.logo; renderForm(); },
  stdText() { Object.assign(S.D, DEF_TEXT); renderForm(); toast('Standard wording put back. Tap Save to keep it.', 3500); },
  delOpt(d) { const c = custom(); c[d.f] = (c[d.f] || []).filter(v => v !== d.v); if (!c[d.f].length) delete c[d.f]; localStorage.setItem('custom', JSON.stringify(c)); renderForm(); },
  more() { S.openMore = !S.openMore; renderForm(); },
  filt(d) { S.filt = d.v === 'all' ? '' : d.v; renderTrees(); },
  // A resurvey is a copy of an earlier survey: same trees and positions, each one flagged to be rechecked.
  async resurvey() {
    if (!S.reArm) { S.reArm = true; return renderForm(); }
    const old = S.survey, id = uid(), now = Date.now();
    try {
      await put('surveys', { ...old, id, date: today(), created: now, ref: '', prev: old.id });
      let i = 0;
      for (const r of S.records) await put('records', { ...JSON.parse(JSON.stringify(r)), id: uid(), surveyId: id, work: null, recheck: true, created: now + (++i), updated: 0,
        last: { date: old.date, phys: r.phys, struct: r.struct, stem: r.stem, work: r.work ? [r.work.task, r.work.priority].filter(Boolean).join(', ') : '' } });
    } catch (e) { return saveFailed(e); }
    await closeForm(false); await ACT.open({ id }); toast('Resurvey started. Open each tree, check it and save.', 5000);
  },
  async findAddr() {
    const q = (S.D.address || S.D.site || '').trim(); if (!q) return toast('Type an address or postcode first');
    toast('Searching…', 0);
    try { S.addr = await (await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=gb&limit=5&q=' + encodeURIComponent(q))).json(); $('#toast').hidden = true; }
    catch (e) { S.addr = null; toast('Could not search. Check your signal, or type the address yourself.', 4000); }
    renderForm();
  },
  pickAddr(d) { const a = S.addr[d.v]; S.D.address = a.display_name.replace(/, United Kingdom$/, ''); S.D.lat = +a.lat; S.D.lng = +a.lon; S.D.moved = true; S.addr = null; renderForm(); },
  async useGps() {
    if (!S.gps) return toast('Still waiting for GPS. Check location is switched on.', 4000);
    S.D.lat = S.gps.lat; S.D.lng = S.gps.lng; S.D.moved = true; S.addr = null; renderForm();
    try { const r = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${S.gps.lat}&lon=${S.gps.lng}`)).json(); if (r.display_name && S.D && S.form === 'survey') { S.D.address = r.display_name.replace(/, United Kingdom$/, ''); renderForm(); } }
    catch (e) { toast('Position set. No signal to look up the address, so type it in.', 4000); }
  },
  async deleteSurvey() {
    if (!S.delArm) { S.delArm = true; return renderForm(); }
    const id = S.D.id; for (const p of await byIndex('photos', 'survey', id)) await del('photos', p.id);
    for (const r of await byIndex('records', 'survey', id)) await del('records', r.id);
    await del('surveys', id); localStorage.removeItem('view:' + id); localStorage.removeItem('backup:' + id); await closeForm(false); toast('Survey deleted'); ACT.home();
  },
  addOpt(d) {
    const o = document.createElement('div'); o.id = 'ask';
    o.innerHTML = '<form class="card"><label class="lab" for="askv">Type your own option. It is remembered for next time.</label><input class="box" id="askv" autocomplete="off"><div class="row"><button type="button" class="btn grow" id="askno">Cancel</button><button class="btn pri grow">Add</button></div></form>';
    document.body.appendChild(o); const inp = o.querySelector('input'); inp.focus();
    const done = ok => {
      const v = inp.value.trim(); o.remove(); if (!ok || !v || !S.D) return;
      const c = custom(); c[d.f] = c[d.f] || []; if (!c[d.f].includes(v)) c[d.f].push(v); localStorage.setItem('custom', JSON.stringify(c));
      if (d.m === 'many') { const a = S.D[d.f] || (S.D[d.f] = []); if (!a.includes(v)) a.push(v); } else setPath(S.D, d.f, v);
      S.dirty = true; renderForm();
    };
    o.querySelector('form').onsubmit = e => { e.preventDefault(); done(true); };
    o.querySelector('#askno').onclick = () => done(false);
  },
  async saveSurvey() {
    const id = S.D.id, isNew = S.isNew, moved = S.D.moved; delete S.D.moved;
    try { await put('surveys', S.D); } catch (e) { return saveFailed(e); }
    if (moved) localStorage.removeItem('view:' + id);
    await closeForm(false);
    if (isNew || (moved && !S.records.length)) return ACT.open({ id });
    await loadSurvey(id); render();
  },
  async open(d) {
    await loadSurvey(d.id); S.tab = 'map'; S.sel = null; S.place = null;
    await render();
    const v = JSON.parse(localStorage.getItem('view:' + d.id) || 'null'), pts = S.records.filter(r => r.lat != null).map(r => [r.lat, r.lng]);
    if (v) map.setView([v[0], v[1]], v[2]);
    else if (pts.length) map.fitBounds(pts, { maxZoom: 19, padding: [40, 40] });
    else if (S.survey.lat != null) map.setView([S.survey.lat, S.survey.lng], 18);
    else if (S.gps) map.setView([S.gps.lat, S.gps.lng], 19);
    else { map.setView([54, -2], 6); toast('Waiting for GPS. You can also pinch and drag to find the site.', 4000); }
    const dr = JSON.parse(localStorage.getItem('draft') || 'null');
    if (dr && dr.D && dr.D.surveyId === d.id) { await openForm(dr.D, dr.isNew); S.dirty = true; toast('Carried on with ' + label(dr.D) + ' where you left off', 4000); }
  },
  tab(d) { S.tab = d.v; S.place = null; render(); },
  locate() { if (S.gps) map.setView([S.gps.lat, S.gps.lng], Math.max(map.getZoom(), 19)); else toast('Still waiting for GPS'); },
  add(d) { S.sel = null; S.place = { mode: 'new', kind: d.v }; if (map.getZoom() < 17) toast('Zoom in closer to place it accurately', 3500); render(); },
  move() { const r = S.records.find(x => x.id === S.sel); if (!r) return; S.place = { mode: 'move', kind: r.kind, id: r.id }; map.setView([r.lat, r.lng], Math.max(map.getZoom(), 19)); render(); },
  boundary(d) { S.sel = null; S.place = { mode: 'boundary', pts: [], rec: d && d.id }; render(); },
  corner() { const c = map.getCenter(); S.place.pts.push([c.lat, c.lng]); render(); },
  undoCorner() { S.place.pts.pop(); render(); },
  async doneBoundary() {
    if (S.place.pts.length < 3) return toast('Add at least 3 corners first');
    const gr = S.place.rec && S.records.find(x => x.id === S.place.rec), pts = S.place.pts; S.place = null;
    try { if (gr) { gr.area = pts; gr.updated = Date.now(); await put('records', gr); toast('Outline of ' + label(gr) + ' saved'); } else { S.survey.boundary = pts; await put('surveys', S.survey); toast('Survey area saved'); } } catch (e) { saveFailed(e); }
    render();
  },
  async clearBoundary() { const gr = S.place.rec && S.records.find(x => x.id === S.place.rec); S.place = null; try { if (gr) { delete gr.area; gr.updated = Date.now(); await put('records', gr); toast('Outline removed'); } else { delete S.survey.boundary; await put('surveys', S.survey); toast('Survey area removed'); } } catch (e) { saveFailed(e); } render(); },
  cancelPlace() { S.place = null; render(); },
  async placeHere() {
    const c = map.getCenter(), p = S.place; S.place = null;
    if (p.mode === 'move') {
      const r = S.records.find(x => x.id === p.id); r.lat = c.lat; r.lng = c.lng; r.updated = Date.now();
      try { await put('records', r); toast(label(r) + ' moved'); } catch (e) { saveFailed(e); }
      return render();
    }
    render(); openForm(newRecord(p.kind, c), true);
  },
  edit(d) { const r = S.records.find(x => x.id === d.id); if (r) openForm(r, false); },
  closeForm() { if (S.dirty && !S.cancelArm) { S.cancelArm = true; return toast('You have changes. Tap Cancel again to throw them away.', 4000); } closeForm(true); },
  set(d) { setPath(S.D, d.f, getPath(S.D, d.f) === d.v ? '' : d.v); renderForm(); },
  tog(d) { const a = S.D[d.f] || (S.D[d.f] = []); const i = a.indexOf(d.v); if (i < 0) a.push(d.v); else a.splice(i, 1); renderForm(); },
  obs(d) { S.openObs = S.openObs === d.f ? null : d.f; renderForm(); },
  species(d) { S.D.species = d.v; S.D.sci = (SPECIES.find(s => s[0] === d.v) || [])[1] || ''; renderForm(); },
  stem(d) { S.D.stem = String(Math.max(0, (parseInt(S.D.stem, 10) || 0) + Number(d.v))); $('#f_stem').value = S.D.stem; },
  copyLast() {
    const last = [...S.records].sort((a, b) => b.created - a.created)[0]; if (!last) return;
    for (const k of ['species', 'sci', 'height', 'stem', 'stage', 'phys', 'struct', 'zone', 'access', 'owner']) S.D[k] = last[k];
    S.D.targets = [...last.targets]; renderForm();
  },
  addWork() { S.D.work = { task: '', priority: 'Within 1–3 months', desc: '' }; renderForm(); setTimeout(() => { const b = $('#sheet .body'); b.scrollTop = b.scrollHeight; }, 0); },
  noWork() { S.D.work = null; renderForm(); },
  mic(d, btn) {
    if (S.rec) { try { S.rec.stop(); } catch (e) {} return; } // tap again to stop
    const rec = new SR(); S.rec = rec; rec.lang = 'en-GB'; rec.interimResults = true; rec.continuous = false;
    let text = '', timer, failed = false;
    const quiet = ms => { clearTimeout(timer); timer = setTimeout(() => { try { rec.stop(); } catch (e) {} }, ms); };
    btn.classList.add('listening');
    rec.onstart = () => { toast('Listening. It stops when you pause.', 0); quiet(5000); };
    rec.onresult = e => { text = [...e.results].map(r => r[0].transcript).join(' '); toast('Listening: ' + text, 0); quiet(1800); };
    rec.onerror = e => { if (e.error !== 'no-speech' && e.error !== 'aborted') { failed = true; toast('Dictation is not available right now. Type it instead.', 4000); } };
    rec.onend = () => {
      clearTimeout(timer); S.rec = null; document.querySelectorAll('.listening').forEach(b => b.classList.remove('listening'));
      text = text.trim();
      if (text && S.D) { const cur = getPath(S.D, d.f) || ''; setPath(S.D, d.f, (cur ? cur.trim() + ' ' : '') + text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.')); S.dirty = true; renderForm(); toast('Added. Dictation has stopped.'); }
      else if (!failed) toast('Dictation has stopped. Nothing was heard.');
    };
    rec.start();
  },
  markup(d) { return openMarkup(d.id); },
  markTool(d) { MK.tool = d.v; markupBar(); },
  markCol(d) { MK.col = d.v; markupBar(); },
  markUndo() { MK.marks.pop(); paintMarkup(); markupBar(); },
  markClear() { MK.marks = []; paintMarkup(); markupBar(); },
  markCancel() { closeMarkup(); },
  async markSave() {
    const { p, marks } = MK, had = (p.marks || []).length;
    if (!marks.length && !had) return closeMarkup();
    // The untouched photo is kept, so the drawing can be changed or removed later.
    const orig = p.orig || p.blob;
    if (marks.length) { paintMarkup(); p.blob = await new Promise(res => $('#mkc').toBlob(res, 'image/jpeg', 0.8)); p.orig = orig; p.marks = marks; }
    else { p.blob = orig; delete p.orig; delete p.marks; }
    try { await put('photos', p); } catch (e) { return saveFailed(e); }
    const sp = S.photos.find(x => x.id === p.id); if (sp) { URL.revokeObjectURL(sp.url); sp.url = URL.createObjectURL(p.blob); }
    closeMarkup(); S.dirty = true; if (S.form === 'record') renderForm(); toast(marks.length ? 'Drawing saved on the photo' : 'Drawing removed');
  },
  async delPhoto(d) { await del('photos', d.id); const i = S.photos.findIndex(p => p.id === d.id); if (i >= 0) { URL.revokeObjectURL(S.photos[i].url); S.photos.splice(i, 1); } renderForm(); },
  async delete() {
    if (!S.delArm) { S.delArm = true; return renderForm(); }
    const id = S.D.id, rec = S.records.find(r => r.id === id), keep = await byIndex('photos', 'record', id);
    for (const p of keep) await del('photos', p.id);
    await del('records', id); await closeForm(false); S.sel = null; await loadSurvey(S.survey.id); render();
    if (rec) { S.undo = { rec, photos: keep }; toast(label(rec) + ' deleted.', 9000, 'undo', 'Undo'); } else toast('Deleted');
  },
  async save(d) {
    const D = S.D; D.updated = Date.now(); delete D.recheck;
    for (const k of ['stem', 'count']) if (D[k]) D[k] = String(D[k]).replace(/[^\d]/g, '');
    try { await put('records', D); } catch (e) { return saveFailed(e); }
    if (D.species) { const rc = JSON.parse(localStorage.getItem('recent') || '[]').filter(s => s !== D.species); rc.unshift(D.species); localStorage.setItem('recent', JSON.stringify(rc.slice(0, 6))); }
    const kind = D.kind, lab = label(D); await closeForm(false); await loadSurvey(S.survey.id);
    S.sel = d.v === 'next' ? null : D.id; S.tab = d.v === 'next' ? 'map' : S.tab;
    if (d.v === 'next') S.place = { mode: 'new', kind };
    toast(lab + ' saved on phone'); render(); checkStorage().then(() => { if (S.store && S.store.low) toast('Phone storage is getting low. Save a backup file from the Report tab.', 6000); });
  },
  report(d) { buildReport(d.v); },
  async backup(d) {
    toast('Building backup…', 0);
    const base = `${(S.survey.ref || S.survey.site || 'survey').replace(/[^\w-]+/g, '_')}_backup_${today()}`;
    const mark = () => { localStorage.setItem('backup:' + S.survey.id, Date.now()); render(); };
    const photos = await byIndex('photos', 'survey', S.survey.id), out = [];
    for (const p of photos) out.push({ id: p.id, recordId: p.recordId, surveyId: p.surveyId, created: p.created, data: await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(p.blob); }) });
    const json = JSON.stringify({ app: 'treesurvey', v: 1, survey: S.survey, records: S.records, photos: out, settings: { profile: S.profile, custom: custom() } });
    // Hand the file to the phone's share sheet so it can go straight to email, Drive or WhatsApp.
    // It is sent as a .txt file because phones refuse to share .json files. Restore accepts either.
    if (d.v !== 'file' && navigator.canShare) {
      const file = new File([json], base + '.txt', { type: 'text/plain' });
      if (navigator.canShare({ files: [file] })) {
        try { $('#toast').hidden = true; await navigator.share({ files: [file], title: 'Tree survey backup' }); mark(); return toast('Backup sent. That copy is now off the phone.', 4000); }
        catch (e) { if (e.name === 'AbortError') return toast('Backup not sent.'); }
      }
    }
    download(base + '.json', new Blob([json], { type: 'application/json' })); mark();
    toast('Backup file saved in Downloads on this phone. Email it or move it to be safe.', 5000);
  },
  csv() {
    const H = ['ID', 'Tag', 'Common name', 'Scientific name', 'Height', 'Stem diameter (mm)', 'Number in group', 'Life stage', 'Physiological condition', 'Structural condition', 'Comments', 'Root/base', 'Trunk', 'Crown', 'Pests and diseases', 'Targets', 'Risk zone', 'Access', 'Ownership', 'Constraints', 'Work task', 'Work priority', 'Work description', 'Latitude', 'Longitude'];
    const rows = S.records.map(r => [label(r), r.tag, r.species, r.sci, r.height, r.stem, r.count, r.stage, r.phys, r.struct, r.comment, obsText(r, 'root'), obsText(r, 'trunk'), obsText(r, 'crown'), obsText(r, 'pests'), r.targets.join(', '), r.zone, r.access, r.owner, (r.constraints || []).join(', '), r.work ? r.work.task : '', r.work ? r.work.priority : '', r.work ? r.work.desc : '', r.lat, r.lng]);
    download(`${(S.survey.ref || S.survey.site || 'survey').replace(/[^\w-]+/g, '_')}_schedule.csv`, new Blob(['\ufeff' + [H, ...rows].map(r => r.map(c => '"' + String(c ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n')], { type: 'text/csv' }));
  },
  async tiles() {
    S.tab = 'map'; await render();
    const b = map.getBounds(), z0 = Math.min(19, Math.max(15, Math.floor(map.getZoom()) - 1)), list = [];
    for (let z = z0; z <= 19; z++) { const [x0, y0] = tileXY(b.getNorth(), b.getWest(), z), [x1, y1] = tileXY(b.getSouth(), b.getEast(), z); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) list.push(tileUrl(z, x, y)); }
    if (list.length > 2500) return toast('That area is too big. Zoom in to the site first, then try again.', 5000);
    const cache = await caches.open('tiles-v1'); let done = 0, failed = 0;
    await Promise.all(Array.from({ length: 6 }, async () => { while (list.length) { const u = list.pop(); try { if (!(await cache.match(u))) { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await cache.put(u, r); else failed++; } } catch (e) { failed++; } done++; if (done % 20 === 0) toast(`Downloading map: ${done} pieces done`, 0); } }));
    toast(failed ? `Map saved, but ${failed} pieces failed. Try again with better signal.` : 'Map for this area is saved on the phone.', 5000);
  }
};
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (!b) return; const fn = ACT[b.dataset.act]; if (S.D && ['set', 'tog', 'species', 'stem', 'copyLast', 'addWork', 'noWork', 'addOpt', 'pickAddr', 'useGps', 'mic', 'delPhoto'].includes(b.dataset.act)) { S.dirty = true; S.cancelArm = false; } if (fn) Promise.resolve(fn(b.dataset, b)).catch(err => { console.error(err); toast('Something went wrong: ' + err.message, 5000); }); });
document.addEventListener('input', e => {
  if (e.target.dataset.q !== undefined) { S.q = e.target.value; const rows = $('#rows'); if (rows) rows.innerHTML = listRows(filtered(), 'Nothing matches.'); return; }
  const f = e.target.dataset.in; if (!f || !S.D) return;
  setPath(S.D, f, e.target.value);
  if (f === 'species') { const m = SPECIES.find(s => s[0].toLowerCase() === e.target.value.trim().toLowerCase()); S.D.sci = m ? m[1] : ''; if (m) S.D.species = m[0]; $('#sci').textContent = S.D.sci; $('#spsug').innerHTML = m ? '' : speciesMatches(e.target.value).map(x => `<button type="button" class="item sug" data-act="species" data-v="${esc(x[0])}"><b>${esc(x[0])}</b><span class="muted" style="font-style:italic">${esc(x[1])}</span></button>`).join(''); }
  S.dirty = true; S.cancelArm = false; saveDraft();
});
document.addEventListener('change', async e => {
  const k = e.target.dataset.file, file = e.target.files && e.target.files[0]; if (!k || !file) return;
  try {
    if (k === 'photo') {
      toast('Adding photo…', 0);
      const rid = S.D.id, sv = S.D.surveyId;
      for (const one of [...e.target.files]) { const blob = await compress(one), p = { id: uid(), recordId: rid, surveyId: sv, blob, created: Date.now() }; await put('photos', p); if (S.D && S.D.id === rid) S.photos.push({ id: p.id, url: URL.createObjectURL(blob) }); }
      $('#toast').hidden = true; if (S.D && S.D.id === rid) { S.dirty = true; renderForm(); }
    } else if (k === 'csv') {
      const n = await importCsv(await file.text());
      localStorage.removeItem('view:' + S.survey.id); await closeForm(false); await ACT.open({ id: S.survey.id });
      toast(n.added + ' record' + (n.added === 1 ? '' : 's') + ' added, flagged to recheck.' + (n.noPos ? ' ' + n.noPos + ' had no position.' : '') + (n.cm ? ' Stem sizes were read as centimetres and converted.' : ''), 7000);
    } else if (k === 'logo') {
      const bmp = await createImageBitmap(file), sc = Math.min(1, 500 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      S.D.logo = c.toDataURL('image/png'); S.dirty = true; renderForm();
    } else if (k === 'restore') {
      let j; try { j = JSON.parse(await file.text()); } catch (x) { j = null; }
      if (!j || j.app !== 'treesurvey' || !j.survey || !Array.isArray(j.records)) throw new Error('that is not a Tree Survey backup file');
      // If this survey is already on the phone, bring the backup in as a separate copy so nothing newer is overwritten.
      const exists = (await getAll('surveys')).some(x => x.id === j.survey.id), ids = {}, nid = old => (exists ? (ids[old] = ids[old] || uid()) : old), sid = nid(j.survey.id);
      toast('Restoring…', 0);
      await put('surveys', { ...j.survey, id: sid, site: (j.survey.site || 'Survey') + (exists ? ' (restored copy)' : ''), created: exists ? Date.now() : j.survey.created });
      for (const r of j.records) await put('records', { ...r, id: nid(r.id), surveyId: sid });
      for (const p of j.photos || []) await put('photos', { id: nid(p.id), recordId: nid(p.recordId), surveyId: sid, created: p.created, blob: await (await fetch(p.data)).blob() });
      if (j.settings) {
        if (!S.profile && j.settings.profile) { S.profile = j.settings.profile; localStorage.setItem('profile', JSON.stringify(S.profile)); }
        const c = custom(); for (const [k, vs] of Object.entries(j.settings.custom || {})) c[k] = [...new Set([...(c[k] || []), ...vs])]; localStorage.setItem('custom', JSON.stringify(c));
      }
      await ACT.home(); toast(exists ? 'That survey is already on this phone, so the backup was added as a separate copy.' : 'Restored ' + (j.survey.site || 'survey'), 6000);
    }
  } catch (err) { saveFailed(err); }
  e.target.value = '';
});

/* ---------- spreadsheet import ---------- */
function parseCsv(t) {
  const rows = []; let row = [], cur = '', q = false;
  t = t.replace(/^\ufeff/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(v => v.trim())) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some(v => v.trim())) rows.push(row);
  return rows;
}
async function importCsv(text) {
  const rows = parseCsv(text); if (rows.length < 2) throw new Error('That file has no rows to add');
  const H = rows[0].map(h => h.trim()), col = (...res) => { for (const re of res) { const i = H.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };
  const c = { lat: col(/^lat/i), lng: col(/^(lon|lng)/i), id: col(/^id$/i), tag: col(/^tag/i, /tree.?(id|no|num)/i), species: col(/common/i, /species/i), sci: col(/scientific|botanical|latin/i), stem: col(/dbh|stem|diam/i), height: col(/height/i), stage: col(/life.?stage/i, /age.?class/i), phys: col(/physiolog/i, /health/i), struct: col(/structur/i), comment: col(/comment/i, /note/i), count: col(/number in group/i) };
  if (c.lat < 0 || c.lng < 0) throw new Error('The file needs latitude and longitude columns');
  const cm = c.stem >= 0 && /cm/i.test(H[c.stem]) && !/mm/i.test(H[c.stem]), get = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
  const pick = (v, list) => list.find(o => o.toLowerCase() === v.toLowerCase()) || '';
  const band = v => { if (pick(v, HEIGHTS)) return pick(v, HEIGHTS); const n = parseFloat(v); return isNaN(n) ? '' : HEIGHTS[Math.min(HEIGHTS.length - 1, Math.floor(n / 5))]; };
  const out = { added: 0, noPos: 0, cm };
  for (const r of rows.slice(1)) {
    const lat = parseFloat(get(r, c.lat)), lng = parseFloat(get(r, c.lng)), ok = isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    if (!ok && !get(r, c.species) && !get(r, c.tag)) continue;
    const rec = newRecord(/^g/i.test(get(r, c.id)) ? 'G' : 'T', ok ? { lat, lng } : { lat: null, lng: null });
    const sp = get(r, c.species), known = SPECIES.find(s => s[0].toLowerCase() === sp.toLowerCase()), stem = parseFloat(get(r, c.stem));
    Object.assign(rec, { species: known ? known[0] : sp, sci: get(r, c.sci) || (known ? known[1] : ''), tag: get(r, c.tag), stem: isNaN(stem) ? '' : String(Math.round(cm ? stem * 10 : stem)), height: band(get(r, c.height)), stage: pick(get(r, c.stage), STAGES), phys: pick(get(r, c.phys), CONDS), struct: pick(get(r, c.struct), CONDS), comment: get(r, c.comment), count: get(r, c.count), targets: [], zone: '', constraints: [], recheck: true, created: Date.now() + out.added });
    await put('records', rec); S.records.push(rec); out.added++; if (!ok) out.noPos++;
  }
  return out;
}

/* ---------- report ---------- */
const tileXY = (lat, lng, z) => { const [x, y] = worldPx(lat, lng, z); return [Math.floor(x / 256), Math.floor(y / 256)]; };
function worldPx(lat, lng, z) { const n = 256 * 2 ** z, r = lat * Math.PI / 180; return [(lng + 180) / 360 * n, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n]; }
// Big sites are split into several plan sheets so the labels stay readable.
function planSheets(recs, max = 45) {
  const pts = recs.filter(r => r.lat != null); if (pts.length <= max) return [pts];
  const xs = pts.map(r => r.lng), ys = pts.map(r => r.lat), w = (Math.max(...xs) - Math.min(...xs)) * Math.cos(ys[0] * Math.PI / 180), h = Math.max(...ys) - Math.min(...ys);
  const k = w >= h ? 'lng' : 'lat', srt = [...pts].sort((a, b) => a[k] - b[k]), m = srt.length >> 1;
  return [...planSheets(srt.slice(0, m), max), ...planSheets(srt.slice(m), max)];
}
function planHTML(recs, W, H, o = {}) {
  const pts = recs.filter(r => r.lat != null), cm = (S.survey && S.survey.colourBy) || 'work'; if (!pts.length) return '<p>No positions recorded.</p>';
  const area = (S.survey && S.survey.boundary) || [], all = [...pts.map(r => [r.lat, r.lng]), ...(o.sheet ? [] : area)];
  const span = z => { const q = all.map(p => worldPx(p[0], p[1], z)), xs = q.map(p => p[0]), ys = q.map(p => p[1]); return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; };
  let z = 19; for (; z > 3; z--) { const [sx, sy] = span(z); if (sx <= W - 140 && sy <= H - 100) break; }
  // Whole zoom steps double the scale, so stretch the tiles to use the space that is left.
  const [sx, sy] = span(z), f = Math.min((W - 140) / (sx || 1), (H - 100) / (sy || 1)); let k = 1;
  if (f > 1.2) { if (z < 19) { z++; k = Math.min(f, 2) / 2; } else k = Math.min(f, 2); }
  const px = (la, ln) => worldPx(la, ln, z).map(v => v * k), P = pts.map(r => px(r.lat, r.lng)), B = area.map(p => px(p[0], p[1])), T = 256 * k;
  const fit = all.map(p => px(p[0], p[1])), xs = fit.map(p => p[0]), ys = fit.map(p => p[1]);
  const left = (Math.min(...xs) + Math.max(...xs)) / 2 - W / 2, top = (Math.min(...ys) + Math.max(...ys)) / 2 - H / 2;
  let h = `<div class="plan" style="width:${W}px;height:${H}px">`;
  for (let tx = Math.floor(left / T); tx * T < left + W; tx++) for (let ty = Math.floor(top / T); ty * T < top + H; ty++)
    h += `<img crossorigin="anonymous" src="${tileUrl(z, tx, ty)}" style="left:${Math.floor(tx * T - left)}px;top:${Math.floor(ty * T - top)}px;width:${Math.ceil(T) + 1}px;height:${Math.ceil(T) + 1}px" alt="">`;
  const areas = recs.filter(r => r.area && r.area.length > 2).map(r => `<polygon points="${r.area.map(p => { const q = px(p[0], p[1]); return Math.round(q[0] - left) + ',' + Math.round(q[1] - top); }).join(' ')}" fill="${pinCol(r, cm)}" fill-opacity="0.3" stroke="#fff" stroke-width="1.5" stroke-dasharray="4 3"/>`).join('');
  if (areas) h += `<svg width="${W}" height="${H}" style="position:absolute;left:0;top:0" aria-hidden="true">${areas}</svg>`;
  if (B.length) h += `<svg width="${W}" height="${H}" style="position:absolute;left:0;top:0" aria-hidden="true"><polygon points="${B.map(p => Math.round(p[0] - left) + ',' + Math.round(p[1] - top)).join(' ')}" fill="none" stroke="#14261C" stroke-width="5"/><polygon points="${B.map(p => Math.round(p[0] - left) + ',' + Math.round(p[1] - top)).join(' ')}" fill="none" stroke="#fff" stroke-width="2.5" stroke-dasharray="8 7"/></svg>`;
  const side = o.rects ? pts.map(() => 'h') : placeLabels(pts.map((r, i) => ({ x: P[i][0] - left, y: P[i][1] - top, text: label(r), pri: r.work ? 1 : 0 })), 7, 6.2, 9, 15, false);
  (o.rects || []).forEach((g, n) => { const q = g.map(r => px(r.lat, r.lng)), x0 = Math.min(...q.map(p => p[0])) - left - 12, y0 = Math.min(...q.map(p => p[1])) - top - 12, x1 = Math.max(...q.map(p => p[0])) - left + 12, y1 = Math.max(...q.map(p => p[1])) - top + 12; h += `<div class="sheetbox" style="left:${Math.round(x0)}px;top:${Math.round(y0)}px;width:${Math.round(x1 - x0)}px;height:${Math.round(y1 - y0)}px"><b>${n + 1}</b></div>`; });
  pts.forEach((r, i) => { h += `<div class="pin ${r.work ? 'work' : ''} ${side[i]}" style="--c:${pinCol(r, cm)};left:${Math.round(P[i][0] - left)}px;top:${Math.round(P[i][1] - top)}px"><i></i><span>${esc(label(r))}</span></div>`; });
  return h + '</div>' + (cm === 'work' ? '' : `<p class="key" style="margin-top:2mm"><b>Colours show ${COLOUR_MODES[cm]}${cm === 'cond' ? ' (the worse of health and structure)' : ''}:</b> ${colourKey(cm, pts)}</p>`) + '<p class="small" style="margin-top:2mm">' + (o.rects ? 'Each numbered box is shown larger on its own plan sheet on the following pages. ' : '') + 'Positions are approximate, placed by the surveyor on the aerial image. Circles are trees and groups with no work; diamonds have work recommended.' + (B.length ? ' The dashed line is the survey area.' : '') + (areas ? ' Shaded shapes are the outlines of groups.' : '') + ' Do not scale. Imagery © Esri, Maxar.</p>';
}
async function buildReport(kind) {
  const sv = S.survey, recs = S.records, works = recs.filter(r => r.work).sort((a, b) => PRIORITIES.indexOf(a.work.priority) - PRIORITIES.indexOf(b.work.priority));
  if (!recs.length) return toast('Nothing to report yet');
  toast('Building report…', 0);
  const photos = await byIndex('photos', 'survey', sv.id), urls = [], byRec = {};
  for (const p of photos) { const u = URL.createObjectURL(p.blob); urls.push(u); (byRec[p.recordId] = byRec[p.recordId] || []).push(u); }
  const count = (arr, f) => { const m = {}; arr.forEach(r => { const k = f(r) || 'Not recorded'; m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const bars = (rows, cols) => { const mx = Math.max(1, ...rows.map(r => r[1])); return rows.map(([k, n], i) => `<div class="pbar"><span>${esc(k)}</span><div><i style="width:${n / mx * 100}%${cols ? ';background:' + cols[i] : ''}"></i></div><span>${n}</span></div>`).join(''); };
  // One bar split by condition, so the mix is clear at a glance.
  const stack = (name, f) => { const seg = [...CONDS.map(c => [c, COND_COL[c], recs.filter(r => r[f] === c).length]), ['Not recorded', GREY, recs.filter(r => !CONDS.includes(r[f])).length]].filter(x => x[2]); return `<div class="pbar"><span>${name}</span><div class="stack">${seg.map(([c, col, n]) => `<i style="flex:${n};background:${col}${c === 'Fair' ? ';color:#000' : ''}">${n}</i>`).join('')}</div><span></span></div>`; };
  const condKey = [...CONDS.map(c => [c, COND_COL[c]]), ['Not recorded', GREY]].filter(([c]) => recs.some(r => (CONDS.includes(r.phys) ? r.phys : 'Not recorded') === c || (CONDS.includes(r.struct) ? r.struct : 'Not recorded') === c)).map(([c, col]) => `<span class="keyi"><i style="background:${col}"></i>${c}</span>`).join('');
  const nPoor = recs.filter(r => ['Poor', 'Dead'].includes(worstCond(r))).length, nSoon = works.filter(r => PRIORITIES.indexOf(r.work.priority) >= 0 && PRIORITIES.indexOf(r.work.priority) < 2).length;
  const nT = recs.filter(r => r.kind === 'T').length, nG = recs.length - nT;
  const kv = `<table class="kv"><tr><td>Site</td><td>${esc(sv.site)}${sv.address ? '<br>' + esc(sv.address) : ''}</td></tr><tr><td>Client</td><td>${esc(sv.client)}</td></tr><tr><td>Reference</td><td>${esc(sv.ref)}</td></tr><tr><td>Surveyor</td><td>${esc(sv.surveyor)}${sv.company ? '<br>' + esc(sv.company) : ''}</td></tr>${S.profile && (S.profile.phone || S.profile.email) ? `<tr><td>Contact</td><td>${esc([S.profile.phone, S.profile.email].filter(Boolean).join(' · '))}</td></tr>` : ''}<tr><td>Survey date</td><td>${fmtDate(sv.date)}</td></tr><tr><td>Issue date</td><td>${fmtDate(today())}</td></tr>${dueDate(sv) ? `<tr><td>Next inspection due</td><td>${dueDate(sv)}</td></tr>` : ''}</table>`;
  const P = S.profile || {}, logo = P.logo ? `<img class="logo" src="${P.logo}" alt="">` : '';
  const paras = k => (P[k] || DEF_TEXT[k]).replace(/\{client\}/g, sv.client || 'The client').replace(/\{site\}/g, sv.site || 'this site').split(/\n\s*\n/).filter(t => t.trim()).map(t => `<p>${esc(t.trim())}</p>`).join('');
  const defects = r => ['root', 'trunk', 'crown', 'pests'].filter(k => (r[k] || []).length).map(k => `<b>${OBS[k].label}:</b> ${esc(r[k].join(', '))}`).join('<br>') || 'None seen';
  const worksTable = `<table class="works"><colgroup><col style="width:7%"><col style="width:7%"><col style="width:17%"><col style="width:19%"><col style="width:16%"><col></colgroup><thead><tr><th>ID</th><th>Tag</th><th>Species</th><th>Work task</th><th>Priority</th><th>Description</th></tr></thead><tbody>${works.map(r => `<tr><td>${esc(label(r))}</td><td>${esc(r.tag)}</td><td>${esc(r.species)}</td><td>${esc(r.work.task)}</td><td>${esc(r.work.priority)}</td><td>${esc(r.work.desc)}</td></tr>`).join('') || '<tr><td colspan="6">No work recommended.</td></tr>'}</tbody></table>`;
  let h;
  if (kind === 'jobs') {
    h = `<section class="pg">${logo}<h1>Tree works job sheet</h1>${kv}<h3>${works.length} work item${works.length === 1 ? '' : 's'}</h3>${worksTable}</section>
      <section class="pg"><h2>Where the trees are</h2>${planHTML(works, 680, 860)}</section>
      <section><h2>Work items</h2>${works.map(r => `<div class="job"><div><h3 style="margin-top:0">${esc(label(r))} · ${esc(r.species)}${r.tag ? ' · tag ' + esc(r.tag) : ''}</h3><p><b>${esc(r.work.task)}</b> · ${esc(r.work.priority)}</p><p>${esc(r.work.desc)}</p>${(r.constraints || []).length ? `<p><b>Check before starting:</b> ${esc(r.constraints.join(', '))}</p>` : ''}<p class="small">${[r.stem && r.stem + ' mm stem', r.height, r.zone && r.zone + ' risk zone', r.access && 'access ' + r.access.toLowerCase()].filter(Boolean).map(esc).join(' · ')}</p>${r.lat != null ? `<p class="small">Find it: <a href="https://www.google.com/maps?q=${r.lat.toFixed(6)},${r.lng.toFixed(6)}">google.com/maps?q=${r.lat.toFixed(6)},${r.lng.toFixed(6)}</a></p>` : ''}<p class="small">Done by: ____________________ Date: __________</p></div>${byRec[r.id] ? `<img src="${byRec[r.id][0]}" alt="">` : '<div></div>'}</div>`).join('')}</section>`;
  } else {
    h = `<section class="pg cover">${logo}<div class="tag">Tree condition survey report</div><h1>${esc(sv.site)}</h1><p>${esc(sv.address)}</p>${kv}<p class="small" style="margin-top:10mm">Signed: ______________________________ &nbsp; ${esc(sv.surveyor)}, ${fmtDate(today())}</p></section>
    <section class="pg"><h2>1 Summary</h2>
      <p>${esc(sv.surveyor || 'The surveyor')} inspected the trees at ${esc(sv.site)} on ${fmtDate(sv.date)}. ${recs.length} record${recs.length === 1 ? ' was' : 's were'} made: ${nT} individual tree${nT === 1 ? '' : 's'} and ${nG} group${nG === 1 ? '' : 's'}. Work is recommended for ${works.length} of them. Details are in section 4.${dueDate(sv) ? ' The trees should be inspected again by ' + dueDate(sv) + ', and sooner after severe weather.' : ''}</p>
      <div class="stats"><div><b>${recs.length}</b>record${recs.length === 1 ? '' : 's'}</div><div><b>${works.length}</b>with work recommended</div><div><b>${nSoon}</b>with work due within 1 month</div><div><b>${nPoor}</b>in poor condition or dead</div></div>
      <h3>Condition</h3>${stack('Health', 'phys')}${stack('Structure', 'struct')}<p class="key">${condKey}</p>
      <h3>Work by priority</h3>${bars(PRIORITIES.map(p => [p, works.filter(r => r.work.priority === p).length]), PRI_COL)}
      <h3>Species</h3>${(() => { const all = count(recs, r => r.species), top = all.slice(0, 8), rest = all.slice(8).reduce((a, x) => a + x[1], 0); return bars(rest ? [...top, ['Other species', rest]] : top); })()}
      <h3>Life stage</h3>${bars(count(recs, r => r.stage))}</section>
    <section class="pg"><h2>2 Introduction</h2>
      ${paras('intro')}
      <h2 style="margin-top:8mm">3 How the survey was done</h2>
      ${paras('method')}
      <h3>Work priorities</h3><table><thead><tr><th>Priority</th><th>Meaning</th></tr></thead><tbody><tr><td>Urgent</td><td>Reported to the client straight away, separately from this report.</td></tr><tr><td>Within 1 to 3 months</td><td>A tree near a heavily used area that could cause injury or serious damage.</td></tr><tr><td>Within 3 to 6 months</td><td>Work that prevents nuisance or minor damage near a heavily used area, or injury or damage in a moderately used area.</td></tr><tr><td>Within 6 to 18 months</td><td>Planned work that keeps trees healthy and safe in the longer term.</td></tr></tbody></table>
      <h3>Risk zones</h3><table><thead><tr><th>Zone</th><th>Meaning</th></tr></thead><tbody><tr><td>High</td><td>Next to buildings, roads, footpaths, car parks, gardens or other places in regular use.</td></tr><tr><td>Medium</td><td>Paths and access roads used now and then, and open grass.</td></tr><tr><td>Low</td><td>Woodland or fenced areas with little access and nothing nearby to hit.</td></tr></tbody></table>
      <div style="margin-top:4mm" class="small">${paras('limits')}</div></section>
    <section class="pg"><h2>4 Recommended work</h2>${worksTable}</section>
    <section class="pg wide"><h2>Appendix A: survey schedule</h2><table class="sched"><colgroup><col style="width:4%"><col style="width:4%"><col style="width:12%"><col style="width:6%"><col style="width:5%"><col style="width:7%"><col style="width:5%"><col style="width:5%"><col style="width:17%"><col><col style="width:9%"><col style="width:5%"><col style="width:5%"><col style="width:5%"></colgroup><thead><tr><th>ID</th><th>Tag</th><th>Species</th><th>Height</th><th>Stem (mm)</th><th>Life stage</th><th>Phys. cond.</th><th>Struct. cond.</th><th>Defects seen</th><th>Comments</th><th>Targets and constraints</th><th>Risk zone</th><th>Access</th><th>Owner</th></tr></thead><tbody>
      ${recs.map(r => `<tr><td class="nw">${esc(label(r))}</td><td>${esc(r.tag)}</td><td>${esc(r.species)}${r.kind === 'G' && r.count ? ' (' + esc(r.count) + ' trees)' : ''}${r.sci ? '<br><i>' + esc(r.sci) + '</i>' : ''}</td><td class="nw">${esc(r.height)}</td><td>${esc(r.stem)}</td><td>${esc(r.stage)}</td><td>${esc(r.phys)}</td><td>${esc(r.struct)}</td><td>${defects(r)}</td><td>${esc(r.comment)}</td><td>${esc((r.targets || []).join(', '))}${(r.constraints || []).length ? '<br><b>Constraints:</b> ' + esc(r.constraints.join(', ')) : ''}</td><td>${esc(r.zone)}</td><td>${esc(r.access)}</td><td>${esc(r.owner)}</td></tr>`).join('')}</tbody></table>
      <p class="small" style="margin-top:2mm">Phys. cond. is physiological condition (health). Struct. cond. is structural condition. Defects seen lists only what was found at the root or base, on the trunk, in the crown, and any pests or diseases.</p></section>
    ${(() => { const sh = planSheets(recs); return sh.length < 2 ? `<section class="pg"><h2>Appendix B: survey plan</h2>${planHTML(recs, 680, 860)}</section>` : `<section class="pg"><h2>Appendix B: survey plan, overview</h2>${planHTML(recs, 680, 860, { rects: sh })}</section>` + sh.map((g, i) => `<section class="pg"><h2>Appendix B: plan sheet ${i + 1} of ${sh.length}</h2><p class="small">${esc(g.map(label).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(', '))}</p>${planHTML(g, 680, 800, { sheet: true })}</section>`).join(''); })()}
    <section><h2>Appendix C: photographs</h2><div class="shots">${(sv.allPhotos ? [...works, ...recs.filter(r => !r.work)] : works).filter(r => byRec[r.id]).map(r => byRec[r.id].slice(0, 2).map(u => `<div class="shot"><h3>${esc(label(r))} · ${esc(r.species)} · ${esc(r.work ? r.work.task : 'no work')}</h3><img src="${u}" alt=""></div>`).join('')).join('') || '<p>No photographs to show.</p>'}</div></section>`;
  }
  const el = $('#print'); el.innerHTML = h;
  if (kind !== 'jobs' && !(window.CSS && CSS.supports && CSS.supports('page', 'wide'))) {
    const sec = el.querySelector('.wide'); sec.classList.remove('wide');
    sec.querySelector('table').outerHTML = `<table class="sched"><colgroup><col style="width:6%"><col style="width:17%"><col style="width:13%"><col style="width:11%"><col style="width:18%"><col><col style="width:15%"></colgroup><thead><tr><th>ID</th><th>Species</th><th>Size and age</th><th>Condition</th><th>Defects seen</th><th>Comments</th><th>Surroundings</th></tr></thead><tbody>${recs.map(r => `<tr><td class="nw">${esc(label(r))}${r.tag ? '<br>tag ' + esc(r.tag) : ''}</td><td>${esc(r.species)}${r.kind === 'G' && r.count ? ' (' + esc(r.count) + ' trees)' : ''}${r.sci ? '<br><i>' + esc(r.sci) + '</i>' : ''}</td><td>${[r.height, r.stem && r.stem + ' mm', r.stage].filter(Boolean).map(esc).join('<br>')}</td><td>${[r.phys && 'Phys. ' + r.phys, r.struct && 'Struct. ' + r.struct].filter(Boolean).map(esc).join('<br>')}</td><td>${defects(r)}</td><td>${esc(r.comment)}</td><td>${[(r.targets || []).join(', '), r.zone && r.zone + ' risk zone', r.access && 'Access ' + r.access.toLowerCase(), r.owner, ...(r.constraints || [])].filter(Boolean).map(esc).join('<br>')}</td></tr>`).join('')}</tbody></table>`;
  }
  await Promise.all([...el.querySelectorAll('img')].map(i => (i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 8000); }))));
  const old = document.title; document.title = `${sv.ref ? sv.ref + ' ' : ''}${sv.site} ${kind === 'jobs' ? 'job sheet' : 'tree condition survey'}`;
  $('#toast').hidden = true;
  const done = () => { document.title = old; el.innerHTML = ''; urls.forEach(u => URL.revokeObjectURL(u)); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}

/* ---------- start ---------- */
(async function start() {
  try {
    db = await openDB();
    $('#splist').innerHTML = SPECIES.map(s => `<option value="${esc(s[0])}">${esc(s[1])}</option>`).join('');
    initMap(); startGps();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !db) openDB().then(d => { db = d; }).catch(console.error); });
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
    await ACT.home();
    const pv = localStorage.getItem('ver');
    if ((pv && +pv !== APP_VERSION) || (!pv && S.surveys.length)) toast('App updated to version ' + APP_VERSION, 5000);
    localStorage.setItem('ver', APP_VERSION);
    window.addEventListener('online', () => { toast('Signal is back'); if (!S.form) render(); });
    window.addEventListener('offline', () => { toast('No signal. Everything still saves on the phone.', 4000); if (!S.form) render(); });
    const dr = JSON.parse(localStorage.getItem('draft') || 'null');
    if (dr && dr.D && S.surveys.some(x => x.id === dr.D.surveyId)) await ACT.open({ id: dr.D.surveyId });
    else if (!S.profile) ACT.profile();
    // The phone's back button should never throw work away or leave the app by accident.
    history.pushState({ app: 1 }, '');
    window.addEventListener('popstate', () => {
      if (MK) { history.pushState({ app: 1 }, ''); closeMarkup(); }
      else if (!$('#sheet').hidden) { history.pushState({ app: 1 }, ''); toast('Use Save or Cancel to leave this screen'); }
      else if (S.place) { history.pushState({ app: 1 }, ''); ACT.cancelPlace(); }
      else if (S.survey) { history.pushState({ app: 1 }, ''); ACT.home(); }
    });
  } catch (e) { document.body.innerHTML = '<p style="padding:20px">This browser cannot store data, so the app cannot run here. Try Chrome, and not a private tab.</p>'; console.error(e); }
})();
