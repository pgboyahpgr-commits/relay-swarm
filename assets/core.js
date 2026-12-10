/* core.js — shell, state, formatting, feedback
   Shared by every page. No build step: plain ES modules. */

/* ------------------------------------------------------------- utilities */

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'html') n.innerHTML = v;
    else if (k === 'class') n.className = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
};

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const nf = (n, d = 0) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
export const pad2 = (s) => String(s).padStart(2, '0');
export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

export function timeIST(date = new Date()) {
  return date.toLocaleTimeString('en-IN', { hour12: false, timeZone: 'Asia/Kolkata' });
}
export function stampIST(date = new Date()) {
  return date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' IST';
}
export function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
export function haversine(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

/* -------------------------------------------------------------- storage */

const KEY = 'relay.ops.v3';

const DEFAULT_STOCK = [
  { id: 'water', name: 'Potable water', unit: 'L', qty: 1240, par: 1600, hub: 'Amaravati hub', km: 4.2 },
  { id: 'kits', name: 'Medical kits', unit: 'kits', qty: 386, par: 420, hub: 'Guntur depot', km: 8.6 },
  { id: 'food', name: 'Family food packs', unit: 'packs', qty: 74, par: 600, hub: 'Guntur depot', km: 8.6 },
  { id: 'shelter', name: 'Shelter tarpaulins', unit: 'sheets', qty: 210, par: 500, hub: 'Vijayawada yard', km: 2.1 },
  { id: 'power', name: 'Power banks', unit: 'units', qty: 96, par: 300, hub: 'Amaravati hub', km: 4.2 },
];

const DEFAULT_REQUESTS = [
  { id: 'req-04', site: 'Vijayawada General Hospital', sector: 'Sector 04', people: 640, needs: ['kits', 'water'], priority: 'critical', status: 'open', km: 0, ll: [16.5062, 80.648] },
  { id: 'req-09', site: 'Machilipatnam coast post', sector: 'Sector 09', people: 520, needs: ['water', 'power'], priority: 'high', status: 'open', km: 0, ll: [16.1875, 81.1389] },
  { id: 'req-02', site: 'Penamaluru relief camp', sector: 'Sector 02', people: 320, needs: ['water'], priority: 'high', status: 'open', km: 0, ll: [16.549, 80.694] },
  { id: 'req-06', site: 'Gudivada primary care', sector: 'Sector 06', people: 180, needs: ['kits'], priority: 'high', status: 'staged', km: 0, ll: [16.435, 80.995] },
  { id: 'req-11', site: 'Tenali town shelter', sector: 'Sector 11', people: 410, needs: ['food', 'shelter'], priority: 'medium', status: 'open', km: 0, ll: [16.243, 80.64] },
  { id: 'req-07', site: 'Guntur depot overflow', sector: 'Sector 07', people: 150, needs: ['shelter'], priority: 'low', status: 'open', km: 0, ll: [16.3067, 80.4365] },
];

const fresh = () => ({
  v: 3,
  incident: 'flood',
  stock: structuredClone(DEFAULT_STOCK),
  requests: structuredClone(DEFAULT_REQUESTS),
  activity: [
    { at: new Date(Date.now() - 42e5).toISOString(), who: 'System', what: 'initialised the response workspace', tone: 'ok' },
    { at: new Date(Date.now() - 26e5).toISOString(), who: 'Supply coordinator', what: 'loaded scenario stock levels across 3 hubs', tone: 'info' },
  ],
  approvals: [],
  lastPlan: null,
});

let cache = null;

export function state() {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    cache = parsed && parsed.v === 3 ? parsed : fresh();
  } catch {
    cache = fresh();
  }
  return cache;
}

export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state())); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent('relay:state'));
}

export function resetState() {
  cache = fresh();
  save();
  return cache;
}

export function log(who, what, tone = 'ok') {
  const s = state();
  s.activity.unshift({ at: new Date().toISOString(), who, what, tone });
  s.activity = s.activity.slice(0, 40);
  save();
  renderFeed();
}

/* ---------------------------------------------------------------- shell */

const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
  map: '<path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5 9 4Z"/><path d="M9 4v13M15 6.5v13"/>',
  requests: '<path d="M9 3h6a1 1 0 0 1 1 1v1h1.5A1.5 1.5 0 0 1 19 6.5v13A1.5 1.5 0 0 1 17.5 21h-11A1.5 1.5 0 0 1 5 19.5v-13A1.5 1.5 0 0 1 6.5 5H8V4a1 1 0 0 1 1-1Z"/><path d="M9 11h6M9 15h4"/>',
  fleet: '<path d="M2 7h11v9H2z"/><path d="M13 10h4l3 3v3h-7z"/><circle cx="6" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  supplies: '<path d="M12 3 3 7.2v9.6L12 21l9-4.2V7.2L12 3Z"/><path d="M3 7.2 12 11.4l9-4.2M12 11.4V21"/>',
  agents: '<circle cx="12" cy="5" r="2.4"/><circle cx="5" cy="17" r="2.4"/><circle cx="19" cy="17" r="2.4"/><path d="M10.5 7 6.5 14.8M13.5 7l4 7.8M7.4 17h9.2"/>',
  reports: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 12h6M9 16h4"/>',
  about: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.6v.1"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
};

const NAV = [
  { id: 'overview', href: '/', label: 'Command centre', icon: 'overview' },
  { id: 'map', href: '/map', label: 'Live map', icon: 'map' },
  { id: 'requests', href: '/requests', label: 'Relief requests', icon: 'requests' },
  { id: 'fleet', href: '/fleet', label: 'Fleet', icon: 'fleet' },
  { id: 'supplies', href: '/supplies', label: 'Supplies', icon: 'supplies' },
  { id: 'agents', href: '/agents', label: 'Response agents', icon: 'agents' },
  { id: 'reports', href: '/reports', label: 'Sitreps', icon: 'reports' },
  { id: 'settings', href: '/settings', label: 'Settings', icon: 'settings' },
];

const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

function renderRail() {
  const host = $('[data-rail]');
  if (!host) return;
  const current = document.body.dataset.page || 'overview';
  host.innerHTML = `
    <a class="brand" href="/" aria-label="Relay command centre"><span aria-hidden="true">R<span>↗</span></span></a>
    <nav class="rail-nav" aria-label="Primary">
      ${NAV.map((n) => `<a class="rail-link" href="${n.href}" data-nav="${n.id}"${n.id === current ? ' aria-current="page"' : ''} aria-label="${n.label}">${svg(n.icon)}<span class="tip">${n.label}</span></a>`).join('')}
    </nav>
    <div class="rail-foot">
      <button class="rail-ai" type="button" data-ai-chip aria-label="AI status — open settings">AI</button>
      <a class="rail-link" href="/about" data-nav="about"${current === 'about' ? ' aria-current="page"' : ''} aria-label="Data and limitations">${svg('about')}<span class="tip">Data &amp; limitations</span></a>
      <button class="rail-user" type="button" data-user aria-label="AM — commander profile">AM</button>
    </div>`;
  paintAiChip();
  host.querySelector('[data-ai-chip]')?.addEventListener('click', () => {
    window.location.href = '/settings';
  });

  host.querySelector('[data-user]')?.addEventListener('click', () => {
    openModal({
      kicker: 'SIGNED IN · DEMO SESSION',
      title: 'Anaya Mehta · Commander',
      text: 'This prototype runs as a local demo session. There is no account system, no server-side user record and no saved personal data.',
      summary: `<div class="summary-box">
        <div class="summary-row"><span>Role</span><b>Incident commander (human approval gate)</b></div>
        <div class="summary-row"><span>Workspace</span><b>Krishna basin response</b></div>
        <div class="summary-row"><span>Session data</span><b>Browser local storage only</b></div>
      </div>`,
      confirm: 'Close',
    });
  });
}

function renderClock() {
  const nodes = $$('[data-clock]');
  if (!nodes.length) return;
  const tick = () => nodes.forEach((n) => { n.innerHTML = `<span>${timeIST()}</span><small>IST</small>`; });
  tick();
  setInterval(tick, 1000);
}

function renderFooters() {
  $$('[data-footer]').forEach((f) => {
    f.innerHTML = `
      <span>RELAY <span class="sep">/</span> RESPONSE OPERATIONS</span>
      <span><i class="status-dot"></i> Public feeds <b data-feed-state>on demand</b>
        <span class="sep">·</span> <button class="btn ghost sm" type="button" data-open-permissions>Browser permissions</button>
        <span class="sep">·</span> <button class="btn ghost sm" type="button" data-theme-toggle>Theme</button>
        <span class="sep">·</span> <a href="/settings">Settings</a>
        <span class="sep">·</span> <a href="/about">Data &amp; limitations</a></span>
      <span>DESIGNED FOR HUMAN-LED RESPONSE</span>`;
    f.querySelector('[data-theme-toggle]')?.addEventListener('click', toggleTheme);
  });
  renderThemeButton();
}

/* ---------------------------------------------------------------- theme */

const THEME_KEY = 'relay.theme.v1';

export function currentTheme() {
  const stored = localStorage.getItem(THEME_KEY);
  if (stored === 'dark' || stored === 'light') return stored;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  renderThemeButton();
}

export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
}

function renderThemeButton() {
  const dark = currentTheme() === 'dark';
  $$('[data-theme-toggle]').forEach((b) => {
    b.textContent = dark ? 'Light mode' : 'Dark mode';
    b.setAttribute('aria-label', dark ? 'Appearance: dark — switch to light mode' : 'Appearance: light — switch to dark mode');
  });
}

/* ------------------------------------------------------------- AI status */

/** Paint the rail chip so the assistant state is visible on every page. */
export function paintAiChip() {
  import('./ai.js').then((ai) => {
    const st = ai.aiState();
    $$('[data-ai-chip]').forEach((n) => {
      n.classList.toggle('on', st.enabled);
      n.title = st.enabled ? `AI on · ${st.model} · key ${st.keyHint}` : 'AI off · rules only';
      n.setAttribute('aria-label', st.enabled ? 'AI assistant on. Open settings.' : 'AI assistant off. Open settings.');
    });
    $$('[data-ai-state]').forEach((n) => {
      n.textContent = st.enabled ? `AI · ${st.model}` : 'Rules only';
      n.className = 'ai-badge ' + (st.enabled ? 'on' : 'off');
    });
  });
}

export function setFeedState(online, total) {
  $$('[data-feed-state]').forEach((n) => {
    n.textContent = online ? `${online}/${total} live` : 'offline';
    n.style.color = online ? 'var(--accent)' : 'var(--warn)';
  });
}

/* --------------------------------------------------------------- toast */

let toastTimer;
export function toast(msg, tone = 'ok') {
  let host = $('#toast');
  if (!host) {
    host = el('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(host);
  }
  const mark = { ok: '✓', info: '◉', warn: '!', bad: '×' }[tone] || '✓';
  host.innerHTML = `<i>${mark}</i><span>${esc(msg)}</span>`;
  host.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => host.classList.remove('show'), 3400);
}

/* --------------------------------------------------------------- modal */

let modalEl = null;

function ensureModal() {
  if (modalEl) return modalEl;
  modalEl = el('div', { class: 'modal-wrap', id: 'modal', role: 'presentation' });
  modalEl.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
      <button class="modal-close" type="button" data-close aria-label="Close dialog">×</button>
      <div class="kicker" data-kicker></div>
      <h2 id="modalTitle" data-title></h2>
      <p data-text></p>
      <div data-summary></div>
      <div class="modal-actions">
        <button class="btn" type="button" data-cancel>Cancel</button>
        <button class="btn primary" type="button" data-confirm>Continue</button>
      </div>
    </div>`;
  document.body.append(modalEl);
  modalEl.addEventListener('click', (e) => { if (e.target === modalEl) closeModal(); });
  modalEl.querySelector('[data-close]').onclick = closeModal;
  modalEl.querySelector('[data-cancel]').onclick = closeModal;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalEl.classList.contains('open')) closeModal();
    if (e.key !== 'Tab' || !modalEl.classList.contains('open')) return;
    const f = [...modalEl.querySelectorAll('button:not([disabled]),[href],select,input')];
    if (!f.length) return;
    const first = f[0], last = f.at(-1);
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  return modalEl;
}

export function closeModal() {
  if (!modalEl) return;
  modalEl.classList.remove('open');
  document.body.style.overflow = '';
}

export function openModal({ kicker = 'REVIEW', title, text = '', summary = '', confirm = 'Continue', cancel = 'Cancel', danger = false, onConfirm, onMount }) {
  const m = ensureModal();
  m.querySelector('[data-kicker]').textContent = kicker;
  m.querySelector('[data-title]').textContent = title;
  m.querySelector('[data-text]').innerHTML = text;
  m.querySelector('[data-summary]').innerHTML = summary;
  const c = m.querySelector('[data-confirm]');
  c.textContent = confirm;
  c.className = 'btn ' + (danger ? 'danger' : 'primary');
  const x = m.querySelector('[data-cancel]');
  x.style.display = onConfirm ? '' : 'none';
  x.textContent = cancel;
  c.onclick = () => { const r = onConfirm?.(); if (r !== false) closeModal(); };
  if (!onConfirm) { c.onclick = closeModal; c.textContent = confirm || 'Close'; }
  m.classList.add('open');
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => c.focus());
  onMount?.(m);
  return m;
}

/* -------------------------------------------------------------- activity */

export function renderFeed(host = $('[data-feed]'), limit = 6) {
  if (!host) return;
  const items = state().activity.slice(0, limit);
  const toneClass = { ok: '', info: 'blue', warn: 'amber', bad: 'red' };
  const icon = { ok: '✓', info: '⌁', warn: '!', bad: '×' };
  host.innerHTML = items.length
    ? items.map((a) => `<div class="feed-item">
        <i class="feed-dot ${toneClass[a.tone] || ''}">${icon[a.tone] || '✓'}</i>
        <div><p><b>${esc(a.who)}</b> ${esc(a.what)}</p><small>${stampIST(new Date(a.at))}</small></div>
      </div>`).join('')
    : '<div class="empty"><b>No activity yet</b>Run a scenario to populate the audit trail.</div>';
}

/* --------------------------------------------------------------- boot */

export function boot() {
  applyTheme(currentTheme());
  renderRail();
  renderClock();
  renderFooters();
  renderFeed();
  $$('[data-open-permissions]').forEach((b) => b.addEventListener('click', () => import('./permissions.js').then((m) => m.openPermissionCenter())));
  window.addEventListener('relay:ai', () => {
    paintAiChip();
    renderThemeButton();
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
