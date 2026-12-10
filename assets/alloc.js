/**
 * alloc.js — the need model and the local allocation mirror, in one place.
 *
 * The Go engine (api/dispatch.go) is the authority. This module mirrors its
 * arithmetic exactly so the console can show the same numbers when the API is
 * unreachable, and so the dispatch queue and the agent runner agree.
 * Every function here is pure: no DOM, no network, so it can be unit tested.
 */

/** Units consumed per person, per commodity. */
export const PER_PERSON = { water: 2, kits: 0.04, food: 0.5, shelter: 0.12, power: 0.02 };

/** Share of a stock line's par level that is never allocated. */
export const RESERVE = 0.15;

/** Share of a request a priority level may draw. */
export const CEILING = { critical: 1, high: 0.9, medium: 0.7, low: 0.5 };

/** Life-sustaining lines are considered before comfort lines. */
export const PROTECTION_ORDER = ['kits', 'water', 'food', 'shelter', 'power'];

/** Default per-person rate for an unknown commodity. */
const FALLBACK_RATE = 0.05;

/** Units a site of `people` needs of `item`, rounded up, never zero. */
export function needQty(people, item) {
  const rate = PER_PERSON[item] ?? FALLBACK_RATE;
  return Math.max(1, Math.ceil(people * rate));
}

/** Stock that may actually be drawn: on hand minus the reserve floor. */
export function usableStock(qty, par) {
  const usable = qty - par * RESERVE;
  if (!Number.isFinite(usable) || usable < 0) return 0;
  return Math.min(usable, qty);
}

/** Priority ceiling for a label, falling back to medium as the Go engine does. */
export function ceilingFor(priority) {
  return CEILING[priority] ?? CEILING.medium;
}

/** Sort commodity ids into protection order. */
export function inProtectionOrder(items) {
  const rank = (id) => {
    const i = PROTECTION_ORDER.indexOf(id);
    return i === -1 ? PROTECTION_ORDER.length : i;
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

/**
 * Allocate a list of needs against stock.
 *
 * @param {object} input
 * @param {string} input.priority  critical | high | medium | low
 * @param {{item: string, requested: number}[]} input.needs
 * @param {(id: string) => {qty: number, par: number}|undefined} input.stockOf
 * @param {(id: string) => {name?: string, unit?: string}} [input.meta]
 * @param {(n: number) => string} [input.fmt] number formatter for log lines
 */
export function allocate({ priority, needs, stockOf, meta = () => ({}), fmt = String }) {
  const cap = ceilingFor(priority);
  const allocation = [];
  const risks = [];
  const decision_log = [
    `Priority "${priority}" applies a ${Math.round(cap * 100)}% allocation ceiling before stock is considered.`,
    `Needs are evaluated in protection order: ${PROTECTION_ORDER.join(' → ')}.`,
    `A ${Math.round(RESERVE * 100)}% reserve of each line's par level is held back and is never allocated.`,
  ];

  const ordered = inProtectionOrder(needs.map((n) => n.item)).map(
    (id) => needs.find((n) => n.item === id),
  );

  for (const need of ordered) {
    const id = need.item;
    const requested = need.requested;
    const stock = stockOf(id);

    if (!stock) {
      allocation.push({ item: id, requested, allocated: 0, capped: true });
      risks.push(`No stock record for ${meta(id).name || id}; nothing allocated.`);
      continue;
    }

    const usable = usableStock(stock.qty, stock.par);
    const target = Math.floor(requested * cap);
    const allocated = Math.max(0, Math.min(target, Math.floor(usable)));

    allocation.push({ item: id, requested, allocated, capped: allocated < requested });
    decision_log.push(
      `${meta(id).name || id}: asked ${fmt(requested)}, usable ${fmt(Math.floor(usable))}, allocated ${fmt(allocated)}` +
        `${allocated < target ? ' (stock-limited)' : ''}.`,
    );
    if (allocated < requested) {
      risks.push(`Shortfall on ${meta(id).name || id}: ${fmt(requested - allocated)} ${meta(id).unit || ''} unmet.`.trim());
    }
  }

  return {
    engine: 'local',
    allocation,
    decision_log,
    risks,
    notice: 'Deterministic allocation; validate field conditions and approve with a human commander.',
  };
}

/**
 * Convenience wrapper for a request site: derive requested quantities from the
 * per-person model, then allocate against stock.
 */
export function planForRequest({ priority, people, needs, stockOf, meta, fmt = String }) {
  return allocate({
    priority,
    needs: needs.map((item) => ({ item, requested: needQty(people, item) })),
    stockOf,
    meta,
    fmt,
  });
}
