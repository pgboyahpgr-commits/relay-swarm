/* ui.js — tiny HTML fragments used across pages. */

import { esc, nf } from './core.js';

export const pill = (text, tone = 'mute', dot = false) =>
  `<span class="pill ${tone}">${dot ? '<i></i>' : ''}${esc(text)}</span>`;

export const chip = (text, kind = 'live') => `<span class="chip ${kind}">${esc(text)}</span>`;

export const meter = (pct, tone = '') => {
  const p = Math.max(0, Math.min(100, pct));
  const cls = p < 20 ? 'bad' : p < 45 ? 'warn' : '';
  return `<div class="meter ${cls || tone}" role="img" aria-label="${Math.round(p)} percent"><i style="width:${p}%"></i></div>`;
};

export const stat = ({ label, value, unit = '', foot, provenance, chipKind = 'sim' }) => `
  <article class="stat">
    <div class="stat-head">${esc(label)}${provenance ? chip(provenance, chipKind) : ''}</div>
    <div class="stat-val">${value}${unit ? `<small>${esc(unit)}</small>` : ''}</div>
    ${foot ? `<div class="stat-foot">${foot}</div>` : ''}
  </article>`;

export const feedItem = (a, toneMap = {}) => a || '';

export const num = (n, d = 0) => nf(n, d);

export function sparkline(values, { w = 220, h = 46, colour = '#2c7a58', fill = true } = {}) {
  const vals = values.filter((v) => Number.isFinite(v));
  if (vals.length < 2) return '';
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const pts = vals.map((v, i) => {
    const x = (i / (vals.length - 1)) * w;
    const y = h - ((v - min) / span) * (h - 6) - 3;
    return [x, y];
  });
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const area = `${d} L${w} ${h} L0 ${h} Z`;
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true">
    ${fill ? `<path d="${area}" fill="${colour}" opacity=".12"/>` : ''}
    <path d="${d}" fill="none" stroke="${colour}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

export function emptyState(title, body) {
  return `<div class="empty"><b>${esc(title)}</b>${esc(body)}</div>`;
}
