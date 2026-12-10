/* settings.js — bring-your-own-key setup, theme, sources, ledger */

import { $, $$, state, toast, openModal, resetState, currentTheme, applyTheme } from '../core.js';
import { aiConfig, saveAiConfig, aiState, testKey, listModels, AiError, DEFAULT_MODEL } from '../ai.js';
import { health } from '../data.js';
import { pill } from '../ui.js';

/* ------------------------------------------------------------------- AI */

const keyInput = $('#aiKey');
const modelSel = $('#aiModel');
const hint = $('#aiHint');

function paintAi() {
  const st = aiState();
  $('#aiPill').textContent = st.enabled ? `On · ${st.model}` : 'No key stored';
  $('#aiPill').className = 'pill ' + (st.enabled ? 'ok' : 'mute');
  hint.textContent = st.configured ? `stored ${st.keyHint}` : 'no key stored';
  $('#aiForget').hidden = !st.configured;
  if (st.configured) modelSel.value = st.model;
  $$('[data-ai-state]').forEach((n) => {
    n.textContent = st.enabled ? `AI · ${st.model}` : 'Rules only';
    n.className = 'ai-badge ' + (st.enabled ? 'on' : 'off');
  });
}

function say(message, tone = 'mute') {
  const box = $('#aiResult');
  box.innerHTML = message ? `<span class="pill ${tone}">${message}</span>` : '';
}

function fillModels(models, selected) {
  modelSel.innerHTML = models
    .map((m) => `<option value="${m.id}"${m.id === selected ? ' selected' : ''}>${m.label} — ${m.id}</option>`)
    .join('');
}

async function testAndSave({ persist }) {
  const key = keyInput.value.trim() || aiConfig().key;
  if (!key) {
    say('Paste a key first.', 'warn');
    keyInput.focus();
    return;
  }

  $('#aiSave').disabled = $('#aiTest').disabled = true;
  say('Contacting Google…', 'info');

  try {
    const { models, model } = await testKey(key);
    fillModels(models, persist ? modelSel.value || model : model);
    const chosen = modelSel.value || model;

    if (persist) {
      saveAiConfig({ key, model: chosen, enabled: true });
      keyInput.value = '';
      say(`Key accepted · ${models.length} models available · saved`, 'ok');
      toast('AI assistant enabled');
    } else {
      say(`Key accepted · ${models.length} models available`, 'ok');
    }
    paintAi();
  } catch (err) {
    const msg = err instanceof AiError ? err.message : 'Could not validate that key.';
    say(msg, 'bad');
    if (persist) saveAiConfig({ enabled: false });
    paintAi();
  } finally {
    $('#aiSave').disabled = $('#aiTest').disabled = false;
  }
}

$('#aiSave').addEventListener('click', () => testAndSave({ persist: true }));
$('#aiTest').addEventListener('click', () => testAndSave({ persist: false }));

$('#aiForget').addEventListener('click', () => {
  openModal({
    kicker: 'FORGET KEY',
    title: 'Remove the stored key from this browser?',
    text: 'The key is deleted from local storage. Agents fall back to the deterministic rule engine immediately.',
    confirm: 'Forget key',
    danger: true,
    onConfirm: () => {
      saveAiConfig({ key: '', enabled: false });
      keyInput.value = '';
      say('Key removed', 'mute');
      paintAi();
      toast('Key removed from this browser');
    },
  });
});

modelSel.addEventListener('change', () => {
  const st = aiConfig();
  if (st.key) saveAiConfig({ model: modelSel.value, enabled: true });
  paintAi();
});

/* ---------------------------------------------------------------- theme */

function paintTheme() {
  const stored = localStorage.getItem('relay.theme.v1') || 'system';
  $$('[data-theme]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.theme === stored));
  });
}

$$('[data-theme]').forEach((b) => {
  b.addEventListener('click', () => {
    const choice = b.dataset.theme;
    if (choice === 'system') {
      localStorage.removeItem('relay.theme.v1');
      applyTheme(window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    } else {
      localStorage.setItem('relay.theme.v1', choice);
      applyTheme(choice);
    }
    paintTheme();
  });
});

/* --------------------------------------------------------------- ledger */

function paintLedger() {
  const s = state();
  const people = s.requests.filter((r) => r.status !== 'approved').reduce((a, r) => a + r.people, 0);
  const approved = s.requests.filter((r) => r.status === 'approved').length;
  const units = s.stock.reduce((a, x) => a + x.qty, 0);
  $('#ledger').innerHTML = [
    ['Open request sites', `${s.requests.filter((r) => r.status !== 'approved').length} of ${s.requests.length}`],
    ['People awaiting aid', people.toLocaleString('en-IN')],
    ['Authorised dispatches', String(approved)],
    ['Stock units on hand', units.toLocaleString('en-IN')],
    ['Audit entries', String(s.activity.length)],
  ].map(([k, v]) => `<div class="summary-row"><span>${k}</span><b>${v}</b></div>`).join('');
}

/* -------------------------------------------------------------- sources */

const SOURCES = [
  ['OpenStreetMap', 'Base map tiles', 'tiles'],
  ['OSRM', 'Road geometry and travel time', 'route'],
  ['Open-Meteo forecast', 'Temperature, wind, rain', 'weather'],
  ['Open-Meteo Flood', 'Modelled river discharge', 'flood'],
  ['Open-Meteo Air Quality', 'PM2.5 / EAQI', 'air'],
  ['USGS', 'Past 24 h earthquakes', 'quakes'],
  ['Disaster alerts', 'GDACS, fallback NASA EONET', 'alerts'],
  ['Google Gemini', 'Optional, your key, called from this browser', 'gemini'],
];

function paintSources() {
  const h = health();
  const ai = aiState();
  $('#sourceList').innerHTML = SOURCES.map(([name, note, key]) => {
    const e = key === 'gemini' ? { ok: ai.enabled, source: ai.enabled ? ai.model : 'not configured' } : h.detail[key];
    const ok = e ? e.ok : null;
    const state_ = ok === false ? 'down' : ok === true ? 'live' : e ? 'checking' : 'idle';
    return `<div class="feed-item">
      <i class="feed-dot ${ok === false ? 'red' : ok ? '' : 'blue'}">${ok === false ? '×' : ok ? '✓' : '·'}</i>
      <div><p><b>${name}</b></p><small>${note}${e && e.source && e.source !== 'requesting' ? ` · ${e.source}` : ''}</small></div>
      <span style="margin-left:auto">${pill(state_, ok === false ? 'bad' : ok ? 'ok' : e ? 'info' : 'mute')}</span>
    </div>`;
  }).join('');
}

/* ---------------------------------------------------------------- reset */

$('#resetAll').addEventListener('click', () => {
  openModal({
    kicker: 'RESET EXERCISE DATA',
    title: 'Reset the ledger to the opening baseline?',
    text: 'Stock, request statuses, fleet assignments and the audit trail are restored. Your AI key and theme are kept.',
    confirm: 'Reset exercise',
    danger: true,
    onConfirm: () => {
      resetState();
      paintLedger();
      toast('Exercise baseline restored');
    },
  });
});

/* ----------------------------------------------------------------- boot */

paintAi();
paintTheme();
paintLedger();
paintSources();
window.addEventListener('relay:feeds', paintSources);
window.addEventListener('relay:ai', () => { paintAi(); paintSources(); });
window.addEventListener('relay:state', () => { paintLedger(); });
