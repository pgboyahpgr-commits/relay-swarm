/**
 * ai.js — bring-your-own-key reasoning for the response agents.
 *
 * Privacy and trust boundaries:
 *  - The key lives in this browser's localStorage and is sent only to Google,
 *    directly from this page. It never reaches Relay's own servers or logs.
 *  - Every call is optional. If there is no key, the call fails, or the model
 *    returns something unusable, the deterministic rule engine answers instead
 *    and the interface says which engine produced the step.
 *  - The model never approves a dispatch. That gate is human by construction.
 */

const STORE = 'relay.ai.v1';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-2.0-flash';

/** Load the stored configuration, always returning a complete object. */
export function aiConfig() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORE) || '{}') || {};
  } catch {
    saved = {};
  }
  return {
    key: typeof saved.key === 'string' ? saved.key : '',
    model: typeof saved.model === 'string' && saved.model ? saved.model : DEFAULT_MODEL,
    enabled: saved.enabled !== false,
  };
}

/** Persist a partial configuration change. Passing an empty key forgets it. */
export function saveAiConfig(patch) {
  const next = { ...aiConfig(), ...patch };
  next.key = String(next.key || '').trim();
  next.enabled = next.key ? next.enabled !== false : false;
  localStorage.setItem(STORE, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent('relay:ai', { detail: aiState() }));
  return next;
}

/** Lightweight status for the shell and pages. */
export function aiState() {
  const c = aiConfig();
  return {
    configured: Boolean(c.key),
    enabled: Boolean(c.key) && c.enabled,
    model: c.model,
    keyHint: c.key ? `${c.key.slice(0, 4)}…${c.key.slice(-4)}` : '',
  };
}

/** True when the assistant should be attempted. */
export const aiReady = () => aiState().enabled;

class AiError extends Error {
  constructor(message, { retryable = false, code = '' } = {}) {
    super(message);
    this.name = 'AiError';
    this.retryable = retryable;
    this.code = code;
  }
}

/** Turn an HTTP failure into a sentence an operator can act on. */
async function describe(res) {
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const err = body?.error || {};
  const reason = err.details?.find((d) => d.reason)?.reason || '';
  const raw = err.message || `HTTP ${res.status}`;

  if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(raw)) {
    return new AiError('That key was rejected by Google. Check it was copied whole.', { code: 'bad-key' });
  }
  if (res.status === 403 && /SERVICE_DISABLED|has not been used|is disabled/i.test(raw)) {
    return new AiError('The Generative Language API is not enabled for that key’s project.', { code: 'disabled' });
  }
  if (res.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    return new AiError('Rate limit or quota reached on that key. Retrying later, or using the rule engine.', { retryable: true, code: 'quota' });
  }
  if (res.status >= 500) {
    return new AiError('Google returned a server error. The rule engine answered instead.', { retryable: true, code: 'upstream' });
  }
  if (reason === 'API_KEY_INVALID') {
    return new AiError('That key was rejected by Google.', { code: 'bad-key' });
  }
  return new AiError(raw.slice(0, 200), { code: 'unknown' });
}

/** List the models this key can actually use, so the picker is never a guess. */
export async function listModels(key = aiConfig().key) {
  if (!key) throw new AiError('No key stored.', { code: 'no-key' });
  const res = await fetch(`${ENDPOINT}/models?pageSize=50`, {
    headers: { 'x-goog-api-key': key },
  });
  if (!res.ok) throw await describe(res);

  const data = await res.json();
  return (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => ({
      id: String(m.name).replace(/^models\//, ''),
      label: m.displayName || String(m.name).replace(/^models\//, ''),
      input: m.inputTokenLimit || 0,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Call Gemini and return parsed JSON that conforms to `schema`.
 *
 * @param {object} req
 * @param {string} req.instruction  what the agent must do
 * @param {object} req.data         the grounded facts to reason over
 * @param {object} req.schema       JSON schema the reply must satisfy
 * @param {number} [req.timeoutMs]
 */
export async function reason({ instruction, data, schema, timeoutMs = 20000 }) {
  const { key, model } = aiConfig();
  if (!key) throw new AiError('No key stored.', { code: 'no-key' });

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  const body = {
    contents: [{
      role: 'user',
      parts: [{ text: `${instruction}\n\nGround every statement in this data. If a field is null or missing, say it is unavailable rather than inventing it.\n\nDATA:\n${JSON.stringify(data)}` }],
    }],
    systemInstruction: {
      parts: [{
        text: 'You are one specialist agent inside an emergency logistics console. '
          + 'Answer with a single JSON object matching the supplied schema and nothing else. '
          + 'Be terse and operational. Never invent numbers, places or feeds that are absent from the data. '
          + 'You may not approve, authorise or dispatch anything: approval belongs to a human commander.',
      }],
    },
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 700,
      responseMimeType: 'application/json',
      responseSchema: schema,
    },
  };

  let res;
  try {
    res = await fetch(`${ENDPOINT}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new AiError('The model did not answer in time. The rule engine answered instead.', { retryable: true, code: 'timeout' });
    }
    throw new AiError('Could not reach Google from this browser. Check the connection.', { retryable: true, code: 'network' });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) throw await describe(res);

  const payload = await res.json();
  const text = (payload.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();

  if (!text) {
    const blocked = payload.promptFeedback?.blockReason;
    throw new AiError(blocked ? `The model declined this request (${blocked}).` : 'The model returned an empty answer.', { code: 'empty' });
  }

  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^```json\s*|```$/g, '').trim());
  } catch {
    throw new AiError('The model returned text that was not valid JSON.', { code: 'bad-json' });
  }

  const check = checkShape(parsed, schema);
  if (!check.ok) throw new AiError(`The model reply was missing ${check.missing}.`, { code: 'bad-shape' });
  return parsed;
}

/** Minimal structural check: required keys present, arrays are arrays. */
export function checkShape(value, schema, path = '') {
  if (!schema || typeof schema !== 'object') return { ok: true };
  const type = String(schema.type || '').toLowerCase();

  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, missing: path || 'the root object' };
    }
    for (const req of schema.required || []) {
      if (!(req in value)) return { ok: false, missing: path ? `${path}.${req}` : req };
    }
    for (const [k, sub] of Object.entries(schema.properties || {})) {
      if (k in value) {
        const r = checkShape(value[k], sub, path ? `${path}.${k}` : k);
        if (!r.ok) return r;
      }
    }
  }
  if (type === 'array' && !Array.isArray(value)) {
    return { ok: false, missing: path || 'an array' };
  }
  if (type === 'string' && typeof value !== 'string') {
    return { ok: false, missing: path || 'a string' };
  }
  if (type === 'number' && typeof value !== 'number') {
    return { ok: false, missing: path || 'a number' };
  }
  return { ok: true };
}

/** One-shot key check used by the setup screen. */
export async function testKey(key) {
  const models = await listModels(key);
  const preferred = models.find((m) => m.id === DEFAULT_MODEL)
    || models.find((m) => /2\.5-flash|2\.0-flash/.test(m.id))
    || models.find((m) => /flash/.test(m.id))
    || models[0];
  if (!preferred) throw new AiError('That key works but exposes no text model.', { code: 'no-model' });
  return { models, model: preferred.id };
}

export { AiError, DEFAULT_MODEL };
