'use strict';
const APP_VERSION = 8; // keep in step with VERSION in sw.js
/* Tree Survey: first test version. Everything is stored on the phone (IndexedDB). No server. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = d => (d ? d.split('-').reverse().join('/') : '');
const label = r => r.kind + r.num;
const TILE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const tileUrl = (z, x, y) => TILE.replace('{z}', z).replace('{x}', x).replace('{y}', y);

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
function toast(msg, ms = 2500) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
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

/* ---------- map ---------- */
let map, pins, bnd, gpsDot, gpsRing;
function initMap() {
  map = L.map('map', { zoomControl: false, maxZoom: 22 }).setView([54, -2], 6);
  L.tileLayer(TILE, { maxNativeZoom: 19, maxZoom: 22, crossOrigin: true, attribution: 'Imagery &copy; Esri, Maxar' }).addTo(map);
  bnd = L.layerGroup().addTo(map);
  pins = L.layerGroup().addTo(map);
  map.on('click', () => { if (!S.place && S.sel) { S.sel = null; render(); } });
  map.on('moveend', () => { if (S.survey) localStorage.setItem('view:' + S.survey.id, JSON.stringify([map.getCenter().lat, map.getCenter().lng, map.getZoom()])); });
}
function drawPins() {
  pins.clearLayers(); bnd.clearLayers();
  const drawing = S.place && S.place.mode === 'boundary', bp = drawing ? S.place.pts : (S.survey.boundary || []);
  if (bp.length) {
    const mk = st => (drawing ? L.polyline(bp, st) : L.polygon(bp, st)).addTo(bnd);
    mk({ color: '#14261C', weight: 6, fill: false, interactive: false }); mk({ color: '#fff', weight: 3, dashArray: '8 7', fill: false, interactive: false });
    if (drawing) bp.forEach(p => L.circleMarker(p, { radius: 5, color: '#14261C', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(bnd));
  }
  for (const r of S.records) {
    if (r.lat == null) continue;
    const html = `<div class="pin ${r.work ? 'work' : ''} ${S.sel === r.id ? 'sel' : ''}"><i></i><span>${esc(label(r))}</span></div>`;
    L.marker([r.lat, r.lng], { icon: L.divIcon({ className: '', html, iconSize: [0, 0] }), zIndexOffset: S.sel === r.id ? 1000 : 0 })
      .on('click', e => { L.DomEvent.stopPropagation(e); if (S.place) return; S.sel = r.id; render(); }).addTo(pins);
  }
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
    <h1 data-act="editSurvey" role="button" title="Edit survey details">${esc(S.survey.site || 'Untitled site')} ✎<small>${t} tree${t === 1 ? '' : 's'} · ${g} group${g === 1 ? '' : 's'} · ${works} with work</small></h1>
    ${pillHTML()}`;
  $('#nav').innerHTML = [['map', 'Map'], ['trees', 'Trees'], ['works', 'Works' + (works ? ' · ' + works : '')], ['report', 'Report']]
    .map(([k, n]) => `<button data-act="tab" data-v="${k}" ${S.tab === k ? 'aria-current="page"' : ''}>${n}</button>`).join('');
  if (onMap) { renderMapOverlay(); drawPins(); setTimeout(() => map.invalidateSize(), 0); }
  else if (S.tab === 'trees') renderList(S.records, 'No trees yet. Go to the map and tap Add tree.');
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
      <span class="muted">${fmtDate(s.date)} · ${c.n} record${c.n === 1 ? '' : 's'}${c.w ? ' · ' + c.w + ' with work' : ''}</span></span><span class="chev">›</span></button>`; };
  $('#page').innerHTML = `
    ${p ? '' : '<button class="warnbox" style="text-align:left" data-act="profile"><b style="color:#8F3608">Add your details first</b><span>Your name and company go on every report. Enter them once and they are remembered.</span></button>'}
    <div class="sect"><h2>Surveys on this phone</h2><span class="muted">${list.length || ''}</span></div>
    <button class="btn pri" data-act="newSurvey">+ Start a new survey</button>
    <div class="list">${list.map(card).join('') || '<p class="muted" style="margin:0">None yet. Start a new survey above.</p>'}</div>
    <div class="sect" style="margin-top:10px"><h2>This phone</h2></div>
    <div class="card">
      ${S.store ? `<span>Using ${mb(S.store.used)} of about ${mb(S.store.quota)} of space.</span>` : ''}
      ${S.store && !S.store.persisted ? '<span class="muted" style="font-size:14px">Tip: add this app to your home screen so the phone keeps its data.</span>' : ''}
      <label class="btn small" style="align-self:flex-start">Bring back a survey from a backup file<input type="file" accept=".json,application/json" data-file="restore" hidden></label>
      <span class="muted" style="font-size:13px">App version ${APP_VERSION}${navigator.onLine ? '' : ' · no signal'}</span>
    </div>`;
}
function renderMapOverlay() {
  const r = S.records.find(x => x.id === S.sel);
  let h = '';
  if (S.place && S.place.mode === 'boundary') {
    const n = S.place.pts.length;
    h = `<div class="hint">Move the map so the ring is on a corner of the survey area, then tap Add corner. Go round the edge in order. ${n} corner${n === 1 ? '' : 's'} so far.</div>
      <div class="row"><button class="btn pri" style="flex:2" data-act="corner">+ Add corner</button><button class="btn grow" data-act="undoCorner">Undo</button></div>
      <div class="row"><button class="btn grow" data-act="cancelPlace">Cancel</button>${S.survey.boundary ? '<button class="btn grow danger" data-act="clearBoundary">Remove</button>' : ''}<button class="btn grow" data-act="doneBoundary">Finish</button></div>`;
  } else if (S.place) {
    h = `<div class="hint">Move the map until the ring sits on the ${S.place.kind === 'G' ? 'group' : 'tree'}</div>
      <div class="row"><button class="btn grow" data-act="cancelPlace">Cancel</button><button class="btn pri" style="flex:2" data-act="placeHere">${S.place.mode === 'move' ? 'Move here' : 'Place here'}</button></div>`;
  } else {
    h = `<div class="row" style="justify-content:space-between;align-items:flex-end;pointer-events:none"><span class="hint" id="gpsacc" style="pointer-events:auto">${S.gps ? 'GPS ±' + Math.round(S.gps.acc) + ' m' : 'Waiting for GPS'}</span><span class="grow"></span><button class="hint" data-act="boundary" style="pointer-events:auto;border:0;min-height:44px;align-self:flex-end">${S.survey.boundary ? 'Edit survey area' : 'Draw survey area'}</button><button class="fab" data-act="locate" aria-label="Go to my position" style="pointer-events:auto">◎</button></div>`;
    if (r) h += `<div class="card">
        <div class="row"><span class="id" style="font-size:20px">${esc(label(r))}</span><b class="grow">${esc(r.species || 'No species yet')}</b><button class="link" data-act="move">Move pin</button></div>
        <div class="chips">${[r.stem && r.stem + ' mm', r.height, r.phys && r.phys + ' / ' + (r.struct || '?'), r.zone && r.zone + ' risk zone'].filter(Boolean).map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>
        ${r.work ? `<div class="workline">${esc(r.work.task || 'Work')}${r.work.desc ? ': ' + esc(r.work.desc) : ''} · ${esc(r.work.priority)}</div>` : ''}
        <button class="btn small" data-act="edit" data-id="${r.id}">Open record</button></div>`;
    h += `<div class="row"><button class="btn pri" style="flex:2" data-act="add" data-v="T">+ Add tree</button><button class="btn grow" data-act="add" data-v="G">Add group</button></div>`;
  }
  $('#overlay').innerHTML = h;
}
function renderList(recs, empty) {
  $('#page').innerHTML = `<div class="list">${recs.map(r => `<button class="item" data-act="edit" data-id="${r.id}">
      <span><span class="id">${esc(label(r))}</span> · <b>${esc(r.species || 'No species yet')}</b> ${r.tag ? '<span class="muted">· tag ' + esc(r.tag) + '</span>' : ''}</span>
      <span class="muted">${[r.stem && r.stem + ' mm', r.height, r.stage, r.phys].filter(Boolean).map(esc).join(' · ')}</span>
      ${r.work ? `<span class="workline">${esc(r.work.task)} · ${esc(r.work.priority)}</span>` : ''}</button>`).join('') || `<p class="muted">${empty}</p>`}</div>`;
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
    <p class="muted" style="margin:0;font-size:14px">Both open the print screen. Choose "Save as PDF" as the printer.</p>
    <div class="card"><div class="lab">Where things stand</div>
      ${line(true, `${S.records.length} record${S.records.length === 1 ? '' : 's'} and ${photos.length} photo${photos.length === 1 ? '' : 's'} are saved on this phone.`)}
      ${line(lastB && !nb, lastB ? `Last backup file made ${fmtWhen(lastB)}.${nb ? ` ${nb} record${nb === 1 ? ' has' : 's have'} changed since.` : ' Nothing has changed since.'}` : 'No backup file made yet. The phone holds the only copy.')}
      ${line(ms.site, ms.site ? 'The map for this site is saved for use without signal.' : 'The map for this site is not fully saved. Go to the map, zoom to the site, then tap the download button below.')}
      ${line(offlineReady, offlineReady ? 'The app itself opens without signal.' : 'The app is not saved for offline yet. Open it once more while you have signal.')}
      ${line(navigator.onLine, navigator.onLine ? 'Signal: connected.' : 'No signal. Everything still saves on the phone.')}
      <span class="muted" style="font-size:14px">Nothing is uploaded anywhere in this test version. A backup file is the only copy off the phone.</span></div>
    <div class="card"><div class="lab">Keep it safe</div>
      <button class="btn small" data-act="backup">Save a backup file (records and photos)</button>
      <button class="btn small" data-act="csv">Download the schedule as a spreadsheet</button>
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
    if (r.tag && recs.some(o => o !== r && o.tag === r.tag)) add('shares tag ' + r.tag + ' with another tree');
  }
  return out;
}

/* ---------- forms ---------- */
function newRecord(kind, c) {
  const last = [...S.records].sort((a, b) => b.created - a.created)[0];
  const num = Math.max(0, ...S.records.filter(r => r.kind === kind).map(r => r.num)) + 1;
  return { id: uid(), surveyId: S.survey.id, kind, num, tag: '', species: '', sci: '', height: '', stem: '', stage: '', phys: '', struct: '', count: '',
    root: [], trunk: [], crown: [], pests: [], targets: last ? [...last.targets] : [], zone: last ? last.zone : '', access: last ? last.access : 'Good', owner: last ? last.owner : 'Client',
    comment: '', lat: c.lat, lng: c.lng, work: null, created: Date.now() };
}
async function openForm(rec, isNew) {
  S.D = JSON.parse(JSON.stringify(rec)); S.form = 'record'; S.isNew = isNew; S.openObs = null; S.delArm = false;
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
      <div class="body"><p class="muted" style="margin:0">These are remembered on this phone and filled in on every new survey and report.</p>${f('name', 'Your name')}${f('quals', 'Qualifications', 'for example TechArborA')}${f('role', 'Job title')}${f('company', 'Company name')}${f('phone', 'Phone', '', 'tel')}${f('email', 'Email', '', 'email')}</div>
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
    <div class="grp"><div class="lab">Targets</div>${multi('targets', TARGETS, 3)}</div>
    <div class="grp"><div class="lab">Risk zone</div>${seg('zone', ZONES, 3)}</div>
    <div class="grp"><label class="lab" for="f_comment">Comment</label><div class="row" style="align-items:stretch"><textarea class="box" id="f_comment" data-in="comment" rows="3">${esc(D.comment)}</textarea>${MIC ? '<button type="button" class="step" style="height:auto" data-act="mic" data-f="comment" aria-label="Dictate comment">🎤</button>' : ''}</div></div>
    <div class="grp"><div class="lab">Photos · ${S.photos.length}</div><div class="photos">${S.photos.map(p => `<div class="ph"><img src="${p.url}" alt=""><button type="button" data-act="delPhoto" data-id="${p.id}" aria-label="Remove photo">×</button></div>`).join('')}<label>Camera<input type="file" accept="image/*" capture="environment" data-file="photo" hidden></label><label>Gallery<input type="file" accept="image/*" multiple data-file="photo" hidden></label></div></div>
    <div class="grp"><div class="lab">Access</div>${seg('access', ACCESS, 2, '', true)}</div>
    <div class="grp"><div class="lab">Ownership</div>${seg('owner', OWNERS, 2, '', true)}</div>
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
  async home() { S.survey = null; S.sel = null; S.place = null; S.surveys = await getAll('surveys'); S.counts = {}; for (const r of await getAll('records')) { const c = S.counts[r.surveyId] || (S.counts[r.surveyId] = { n: 0, w: 0 }); c.n++; if (r.work) c.w++; } await checkStorage(); render(); },
  profile() { S.D = { name: '', quals: '', role: '', company: '', phone: '', email: '', ...(S.profile || {}) }; S.form = 'profile'; S.isNew = false; renderForm(); },
  async saveProfile() { S.profile = S.D; localStorage.setItem('profile', JSON.stringify(S.D)); await closeForm(false); toast('Details saved'); if (!S.survey) ACT.home(); },
  newSurvey() { const p = S.profile || {}; S.D = { id: uid(), site: '', address: '', client: '', ref: '', surveyor: [p.name, p.quals].filter(Boolean).join(' '), company: p.company || '', date: today(), created: Date.now() }; S.form = 'survey'; S.isNew = true; S.addr = null; S.delArm = false; renderForm(); },
  editSurvey() { S.D = { ...S.survey }; S.form = 'survey'; S.isNew = false; S.addr = null; S.delArm = false; renderForm(); },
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
    await del('surveys', id); localStorage.removeItem('view:' + id); await closeForm(false); toast('Survey deleted'); ACT.home();
  },
  addOpt(d) {
    const v = (window.prompt('Type your own option. It will be remembered for next time.') || '').trim(); if (!v) return;
    const c = custom(); c[d.f] = c[d.f] || []; if (!c[d.f].includes(v)) c[d.f].push(v); localStorage.setItem('custom', JSON.stringify(c));
    if (d.m === 'many') { const a = S.D[d.f] || (S.D[d.f] = []); if (!a.includes(v)) a.push(v); } else setPath(S.D, d.f, v);
    renderForm();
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
  boundary() { S.sel = null; S.place = { mode: 'boundary', pts: [] }; render(); },
  corner() { const c = map.getCenter(); S.place.pts.push([c.lat, c.lng]); render(); },
  undoCorner() { S.place.pts.pop(); render(); },
  async doneBoundary() {
    if (S.place.pts.length < 3) return toast('Add at least 3 corners first');
    S.survey.boundary = S.place.pts; S.place = null;
    try { await put('surveys', S.survey); toast('Survey area saved'); } catch (e) { saveFailed(e); }
    render();
  },
  async clearBoundary() { delete S.survey.boundary; S.place = null; try { await put('surveys', S.survey); toast('Survey area removed'); } catch (e) { saveFailed(e); } render(); },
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
  async delPhoto(d) { await del('photos', d.id); const i = S.photos.findIndex(p => p.id === d.id); if (i >= 0) { URL.revokeObjectURL(S.photos[i].url); S.photos.splice(i, 1); } renderForm(); },
  async delete() {
    if (!S.delArm) { S.delArm = true; return renderForm(); }
    const id = S.D.id; for (const p of S.photos) await del('photos', p.id);
    await del('records', id); await closeForm(false); S.sel = null; await loadSurvey(S.survey.id); render(); toast('Deleted');
  },
  async save(d) {
    const D = S.D; D.updated = Date.now();
    for (const k of ['stem', 'count']) if (D[k]) D[k] = String(D[k]).replace(/[^\d]/g, '');
    try { await put('records', D); } catch (e) { return saveFailed(e); }
    if (D.species) { const rc = JSON.parse(localStorage.getItem('recent') || '[]').filter(s => s !== D.species); rc.unshift(D.species); localStorage.setItem('recent', JSON.stringify(rc.slice(0, 6))); }
    const kind = D.kind, lab = label(D); await closeForm(false); await loadSurvey(S.survey.id);
    S.sel = d.v === 'next' ? null : D.id; S.tab = d.v === 'next' ? 'map' : S.tab;
    if (d.v === 'next') S.place = { mode: 'new', kind };
    toast(lab + ' saved on phone'); render(); checkStorage().then(() => { if (S.store && S.store.low) toast('Phone storage is getting low. Save a backup file from the Report tab.', 6000); });
  },
  report(d) { buildReport(d.v); },
  async backup() {
    toast('Building backup…', 0);
    const photos = await byIndex('photos', 'survey', S.survey.id), out = [];
    for (const p of photos) out.push({ id: p.id, recordId: p.recordId, surveyId: p.surveyId, created: p.created, data: await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(p.blob); }) });
    download(`${(S.survey.ref || S.survey.site || 'survey').replace(/[^\w-]+/g, '_')}_backup_${today()}.json`, new Blob([JSON.stringify({ app: 'treesurvey', v: 1, survey: S.survey, records: S.records, photos: out })], { type: 'application/json' }));
    localStorage.setItem('backup:' + S.survey.id, Date.now()); render();
    toast('Backup file saved to Downloads. Email it to yourself to be safe.', 5000);
  },
  csv() {
    const H = ['ID', 'Tag', 'Common name', 'Scientific name', 'Height', 'Stem diameter (mm)', 'Number in group', 'Life stage', 'Physiological condition', 'Structural condition', 'Comments', 'Root/base', 'Trunk', 'Crown', 'Pests and diseases', 'Targets', 'Risk zone', 'Access', 'Ownership', 'Work task', 'Work priority', 'Work description', 'Latitude', 'Longitude'];
    const rows = S.records.map(r => [label(r), r.tag, r.species, r.sci, r.height, r.stem, r.count, r.stage, r.phys, r.struct, r.comment, obsText(r, 'root'), obsText(r, 'trunk'), obsText(r, 'crown'), obsText(r, 'pests'), r.targets.join(', '), r.zone, r.access, r.owner, r.work ? r.work.task : '', r.work ? r.work.priority : '', r.work ? r.work.desc : '', r.lat, r.lng]);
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
  const f = e.target.dataset.in; if (!f || !S.D) return;
  setPath(S.D, f, e.target.value);
  if (f === 'species') { const m = SPECIES.find(s => s[0].toLowerCase() === e.target.value.trim().toLowerCase()); S.D.sci = m ? m[1] : ''; if (m) S.D.species = m[0]; $('#sci').textContent = S.D.sci; $('#spsug').innerHTML = m ? '' : speciesMatches(e.target.value).map(x => `<button type="button" class="item sug" data-act="species" data-v="${esc(x[0])}"><b>${esc(x[0])}</b><span class="muted" style="font-style:italic">${esc(x[1])}</span></button>`).join(''); }
  S.dirty = true; S.cancelArm = false; saveDraft();
});
document.addEventListener('change', async e => {
  const k = e.target.dataset.file, file = e.target.files && e.target.files[0]; if (!k || !file) return;
  try {
    if (k === 'photo') {
      for (const one of e.target.files) { const blob = await compress(one), p = { id: uid(), recordId: S.D.id, surveyId: S.D.surveyId, blob, created: Date.now() }; await put('photos', p); S.photos.push({ id: p.id, url: URL.createObjectURL(blob) }); }
      S.dirty = true; renderForm();
    } else if (k === 'restore') {
      const j = JSON.parse(await file.text()); if (j.app !== 'treesurvey') throw new Error('That is not a Tree Survey backup file');
      await put('surveys', j.survey); for (const r of j.records) await put('records', r);
      for (const p of j.photos) await put('photos', { id: p.id, recordId: p.recordId, surveyId: p.surveyId, created: p.created, blob: await (await fetch(p.data)).blob() });
      toast('Restored ' + (j.survey.site || 'survey')); ACT.home();
    }
  } catch (err) { saveFailed(err); }
  e.target.value = '';
});

/* ---------- report ---------- */
const tileXY = (lat, lng, z) => { const [x, y] = worldPx(lat, lng, z); return [Math.floor(x / 256), Math.floor(y / 256)]; };
function worldPx(lat, lng, z) { const n = 256 * 2 ** z, r = lat * Math.PI / 180; return [(lng + 180) / 360 * n, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n]; }
function planHTML(recs, W, H) {
  const pts = recs.filter(r => r.lat != null); if (!pts.length) return '<p>No positions recorded.</p>';
  const area = (S.survey && S.survey.boundary) || [], all = [...pts.map(r => [r.lat, r.lng]), ...area];
  const span = z => { const q = all.map(p => worldPx(p[0], p[1], z)), xs = q.map(p => p[0]), ys = q.map(p => p[1]); return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; };
  let z = 19; for (; z > 3; z--) { const [sx, sy] = span(z); if (sx <= W - 140 && sy <= H - 100) break; }
  // Whole zoom steps double the scale, so stretch the tiles to use the space that is left.
  const [sx, sy] = span(z), f = Math.min((W - 140) / (sx || 1), (H - 100) / (sy || 1)); let k = 1;
  if (f > 1.2) { if (z < 19) { z++; k = Math.min(f, 2) / 2; } else k = Math.min(f, 2); }
  const px = (la, ln) => worldPx(la, ln, z).map(v => v * k), P = pts.map(r => px(r.lat, r.lng)), B = area.map(p => px(p[0], p[1])), T = 256 * k;
  const xs = [...P, ...B].map(p => p[0]), ys = [...P, ...B].map(p => p[1]);
  const left = (Math.min(...xs) + Math.max(...xs)) / 2 - W / 2, top = (Math.min(...ys) + Math.max(...ys)) / 2 - H / 2;
  let h = `<div class="plan" style="width:${W}px;height:${H}px">`;
  for (let tx = Math.floor(left / T); tx * T < left + W; tx++) for (let ty = Math.floor(top / T); ty * T < top + H; ty++)
    h += `<img crossorigin="anonymous" src="${tileUrl(z, tx, ty)}" style="left:${Math.floor(tx * T - left)}px;top:${Math.floor(ty * T - top)}px;width:${Math.ceil(T) + 1}px;height:${Math.ceil(T) + 1}px" alt="">`;
  if (B.length) h += `<svg width="${W}" height="${H}" style="position:absolute;left:0;top:0" aria-hidden="true"><polygon points="${B.map(p => Math.round(p[0] - left) + ',' + Math.round(p[1] - top)).join(' ')}" fill="none" stroke="#14261C" stroke-width="5"/><polygon points="${B.map(p => Math.round(p[0] - left) + ',' + Math.round(p[1] - top)).join(' ')}" fill="none" stroke="#fff" stroke-width="2.5" stroke-dasharray="8 7"/></svg>`;
  pts.forEach((r, i) => { h += `<div class="pin ${r.work ? 'work' : ''}" style="left:${Math.round(P[i][0] - left)}px;top:${Math.round(P[i][1] - top)}px"><i></i><span>${esc(label(r))}</span></div>`; });
  return h + '</div><p class="small" style="margin-top:2mm">Positions are approximate, placed by the surveyor on the aerial image. Circles are trees and groups with no work; diamonds have work recommended.' + (B.length ? ' The dashed line is the survey area.' : '') + ' Do not scale. Imagery © Esri, Maxar.</p>';
}
async function buildReport(kind) {
  const sv = S.survey, recs = S.records, works = recs.filter(r => r.work).sort((a, b) => PRIORITIES.indexOf(a.work.priority) - PRIORITIES.indexOf(b.work.priority));
  if (!recs.length) return toast('Nothing to report yet');
  toast('Building report…', 0);
  const photos = await byIndex('photos', 'survey', sv.id), urls = [], byRec = {};
  for (const p of photos) { const u = URL.createObjectURL(p.blob); urls.push(u); (byRec[p.recordId] = byRec[p.recordId] || []).push(u); }
  const count = (arr, f) => { const m = {}; arr.forEach(r => { const k = f(r) || 'Not recorded'; m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const bars = rows => { const mx = Math.max(1, ...rows.map(r => r[1])); return rows.map(([k, n]) => `<div class="pbar"><span>${esc(k)}</span><div><i style="width:${n / mx * 100}%"></i></div><span>${n}</span></div>`).join(''); };
  const nT = recs.filter(r => r.kind === 'T').length, nG = recs.length - nT;
  const kv = `<table class="kv"><tr><td>Site</td><td>${esc(sv.site)}${sv.address ? '<br>' + esc(sv.address) : ''}</td></tr><tr><td>Client</td><td>${esc(sv.client)}</td></tr><tr><td>Reference</td><td>${esc(sv.ref)}</td></tr><tr><td>Surveyor</td><td>${esc(sv.surveyor)}${sv.company ? '<br>' + esc(sv.company) : ''}</td></tr>${S.profile && (S.profile.phone || S.profile.email) ? `<tr><td>Contact</td><td>${esc([S.profile.phone, S.profile.email].filter(Boolean).join(' · '))}</td></tr>` : ''}<tr><td>Survey date</td><td>${fmtDate(sv.date)}</td></tr><tr><td>Issue date</td><td>${fmtDate(today())}</td></tr></table>`;
  const worksTable = `<table><thead><tr><th>ID</th><th>Tag</th><th>Species</th><th>Work task</th><th>Priority</th><th>Description</th></tr></thead><tbody>${works.map(r => `<tr><td>${esc(label(r))}</td><td>${esc(r.tag)}</td><td>${esc(r.species)}</td><td>${esc(r.work.task)}</td><td>${esc(r.work.priority)}</td><td>${esc(r.work.desc)}</td></tr>`).join('') || '<tr><td colspan="6">No work recommended.</td></tr>'}</tbody></table>`;
  let h;
  if (kind === 'jobs') {
    h = `<section class="pg"><h1>Tree works job sheet</h1>${kv}<h3>${works.length} work item${works.length === 1 ? '' : 's'}</h3>${worksTable}</section>
      <section class="pg"><h2>Where the trees are</h2>${planHTML(works, 680, 860)}</section>
      <section><h2>Work items</h2>${works.map(r => `<div class="job"><div><h3 style="margin-top:0">${esc(label(r))} · ${esc(r.species)}${r.tag ? ' · tag ' + esc(r.tag) : ''}</h3><p><b>${esc(r.work.task)}</b> · ${esc(r.work.priority)}</p><p>${esc(r.work.desc)}</p><p class="small">${[r.stem && r.stem + ' mm stem', r.height, r.zone && r.zone + ' risk zone', r.access && 'access ' + r.access.toLowerCase()].filter(Boolean).map(esc).join(' · ')}</p><p class="small">Find it: <a href="https://www.google.com/maps?q=${r.lat.toFixed(6)},${r.lng.toFixed(6)}">google.com/maps?q=${r.lat.toFixed(6)},${r.lng.toFixed(6)}</a></p><p class="small">Done by: ____________________ Date: __________</p></div>${byRec[r.id] ? `<img src="${byRec[r.id][0]}" alt="">` : '<div></div>'}</div>`).join('')}</section>`;
  } else {
    h = `<section class="pg cover"><div class="tag">Tree condition survey report</div><h1>${esc(sv.site)}</h1><p>${esc(sv.address)}</p>${kv}</section>
    <section class="pg"><h2>1 Summary</h2>
      <p>${esc(sv.surveyor || 'The surveyor')} inspected the trees at ${esc(sv.site)} on ${fmtDate(sv.date)}. ${recs.length} record${recs.length === 1 ? ' was' : 's were'} made: ${nT} individual tree${nT === 1 ? '' : 's'} and ${nG} group${nG === 1 ? '' : 's'}. Work is recommended for ${works.length} of them. Details are in section 4.</p>
      <h3>Work by priority</h3>${bars(PRIORITIES.map(p => [p, works.filter(r => r.work.priority === p).length]))}
      <h3>Species</h3>${bars(count(recs, r => r.species).slice(0, 12))}
      <h3>Life stage</h3>${bars(count(recs, r => r.stage))}</section>
    <section class="pg"><h2>2 Introduction</h2>
      <p>${esc(sv.client || 'The client')} asked for a condition survey of the trees at this site. The aim is to record the condition of each tree or group, and to recommend work where a tree could harm people or damage property.</p>
      <p>People who own or manage land have a duty to take reasonable care that their trees do not put others at risk. Regular inspection, and acting on what is found, is how that duty is normally met.</p>
      <h2 style="margin-top:8mm">3 How the survey was done</h2>
      <p>Each tree was inspected from the ground by eye. No climbing, digging or internal testing was done. Where a tree could not be seen properly, for example because of ivy or fencing, this is noted in the schedule.</p>
      <p>For each record the surveyor noted species, height band, stem diameter, life stage, physiological and structural condition, and any defects at the base, on the trunk and in the crown. Groups are recorded as one entry with an approximate number of trees.</p>
      <h3>Work priorities</h3><table><thead><tr><th>Priority</th><th>Meaning</th></tr></thead><tbody><tr><td>Urgent</td><td>Reported to the client straight away, separately from this report.</td></tr><tr><td>Within 1 to 3 months</td><td>A tree near a heavily used area that could cause injury or serious damage.</td></tr><tr><td>Within 3 to 6 months</td><td>Work that prevents nuisance or minor damage near a heavily used area, or injury or damage in a moderately used area.</td></tr><tr><td>Within 6 to 18 months</td><td>Planned work that keeps trees healthy and safe in the longer term.</td></tr></tbody></table>
      <h3>Risk zones</h3><table><thead><tr><th>Zone</th><th>Meaning</th></tr></thead><tbody><tr><td>High</td><td>Next to buildings, roads, footpaths, car parks, gardens or other places in regular use.</td></tr><tr><td>Medium</td><td>Paths and access roads used now and then, and open grass.</td></tr><tr><td>Low</td><td>Woodland or fenced areas with little access and nothing nearby to hit.</td></tr></tbody></table>
      <p style="margin-top:4mm" class="small">This report records what could be seen on the day. Trees change, so the findings should be treated as valid for no more than 12 months, and trees should be checked again after severe weather. The client should check that the survey area and risk zones match their own understanding of the site.</p></section>
    <section class="pg"><h2>4 Recommended work</h2>${worksTable}</section>
    <section class="pg wide"><h2>Appendix A: survey schedule</h2><table class="sched"><thead><tr><th>ID</th><th>Tag</th><th>Common name</th><th>Scientific name</th><th>Height</th><th>Stem (mm)</th><th>Life stage</th><th>Phys.</th><th>Struct.</th><th>Comments</th><th>Root / base</th><th>Trunk</th><th>Crown</th><th>Pests and diseases</th><th>Targets</th><th>Risk zone</th><th>Access</th><th>Owner</th></tr></thead><tbody>
      ${recs.map(r => `<tr><td>${esc(label(r))}</td><td>${esc(r.tag)}</td><td>${esc(r.species)}${r.kind === 'G' && r.count ? ' (' + esc(r.count) + ')' : ''}</td><td><i>${esc(r.sci)}</i></td><td>${esc(r.height)}</td><td>${esc(r.stem)}</td><td>${esc(r.stage)}</td><td>${esc(r.phys)}</td><td>${esc(r.struct)}</td><td>${esc(r.comment)}</td><td>${esc(obsText(r, 'root'))}</td><td>${esc(obsText(r, 'trunk'))}</td><td>${esc(obsText(r, 'crown'))}</td><td>${esc(obsText(r, 'pests'))}</td><td>${esc(r.targets.join(', '))}</td><td>${esc(r.zone)}</td><td>${esc(r.access)}</td><td>${esc(r.owner)}</td></tr>`).join('')}</tbody></table></section>
    <section class="pg"><h2>Appendix B: survey plan</h2>${planHTML(recs, 680, 860)}</section>
    <section><h2>Appendix C: photographs</h2><div class="shots">${works.filter(r => byRec[r.id]).map(r => byRec[r.id].slice(0, 2).map(u => `<div class="shot"><h3>${esc(label(r))} · ${esc(r.species)} · ${esc(r.work.task)}</h3><img src="${u}" alt=""></div>`).join('')).join('') || '<p>No photographs were taken of trees with work.</p>'}</div></section>`;
  }
  const el = $('#print'); el.innerHTML = h;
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
      if (!$('#sheet').hidden) { history.pushState({ app: 1 }, ''); toast('Use Save or Cancel to leave this screen'); }
      else if (S.place) { history.pushState({ app: 1 }, ''); ACT.cancelPlace(); }
      else if (S.survey) { history.pushState({ app: 1 }, ''); ACT.home(); }
    });
  } catch (e) { document.body.innerHTML = '<p style="padding:20px">This browser cannot store data, so the app cannot run here. Try Chrome, and not a private tab.</p>'; console.error(e); }
})();
