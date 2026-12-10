/**
 * alloc.test.mjs — run with: node --test assets/
 *
 * These tests pin the local mirror to the documented rules so the console's
 * fallback cannot drift from the Go engine in api/dispatch.go.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CEILING, PER_PERSON, RESERVE, PROTECTION_ORDER,
  allocate, ceilingFor, inProtectionOrder, needQty, planForRequest, usableStock,
} from './alloc.js';

test('per-person rates produce whole units, never zero', () => {
  assert.equal(needQty(640, 'water'), 1280);
  assert.equal(needQty(640, 'kits'), 26);
  assert.equal(needQty(1, 'water'), 2);
  assert.equal(needQty(0, 'water'), 1, 'a site always needs at least one unit');
});

test('unknown commodities fall back to a small per-person rate', () => {
  assert.equal(needQty(100, 'blankets'), 5);
});

test('reserve floor is held and never exceeds stock', () => {
  assert.equal(usableStock(1000, 1000), 850);
  assert.equal(usableStock(200, 600), 110);
  assert.equal(usableStock(10, 1000), 0, 'a line below its reserve yields nothing');
  assert.equal(usableStock(-5, 10), 0);
  assert.equal(usableStock(Number.NaN, 10), 0);
});

test('priority ceilings match the documented table', () => {
  assert.deepEqual(CEILING, { critical: 1, high: 0.9, medium: 0.7, low: 0.5 });
  assert.equal(ceilingFor('critical'), 1);
  assert.equal(ceilingFor('nonsense'), 0.7, 'unknown priority falls back to medium');
});

test('needs are ordered by protection priority', () => {
  assert.deepEqual(
    inProtectionOrder(['power', 'water', 'kits', 'food']),
    ['kits', 'water', 'food', 'power'],
  );
  assert.deepEqual(PROTECTION_ORDER, ['kits', 'water', 'food', 'shelter', 'power']);
});

test('a critical request is met in full when stock allows', () => {
  const plan = allocate({
    priority: 'critical',
    needs: [{ item: 'kits', requested: 26 }],
    stockOf: () => ({ qty: 386, par: 420 }),
  });
  assert.equal(plan.allocation.length, 1);
  assert.equal(plan.allocation[0].allocated, 26);
  assert.equal(plan.allocation[0].capped, false);
  assert.deepEqual(plan.risks, []);
});

test('a shortfall is capped, reported, and explained', () => {
  const plan = allocate({
    priority: 'critical',
    needs: [
      { item: 'water', requested: 1280 },
      { item: 'kits', requested: 26 },
    ],
    stockOf: (id) => ({ water: { qty: 1240, par: 1600 }, kits: { qty: 386, par: 420 } })[id],
  });

  // kits outranks water regardless of input order.
  assert.deepEqual(plan.allocation.map((a) => a.item), ['kits', 'water']);

  const water = plan.allocation.find((a) => a.item === 'water');
  assert.equal(water.allocated, 1000, '1240 - 15% of 1600 = 1000 usable');
  assert.equal(water.capped, true);
  assert.equal(plan.risks.length, 1);
  assert.match(plan.risks[0], /Shortfall on water/);
});

test('the ceiling limits allocation below available stock', () => {
  const plan = allocate({
    priority: 'low',
    needs: [{ item: 'kits', requested: 100 }],
    stockOf: () => ({ qty: 1000, par: 100 }),
  });
  assert.equal(plan.allocation[0].allocated, 50, '50% of 100');
  assert.equal(plan.allocation[0].capped, true);
});

test('a missing stock line allocates nothing rather than assuming', () => {
  const plan = allocate({
    priority: 'critical',
    needs: [{ item: 'helicopter', requested: 2 }],
    stockOf: () => undefined,
  });
  assert.equal(plan.allocation[0].allocated, 0);
  assert.equal(plan.allocation[0].capped, true);
  assert.match(plan.risks[0], /No stock record/);
});

test('the decision log records every rule it applied', () => {
  const plan = allocate({
    priority: 'high',
    needs: [{ item: 'food', requested: 100 }],
    stockOf: () => ({ qty: 500, par: 500 }),
    fmt: (n) => String(n),
  });
  assert.ok(plan.decision_log.some((l) => /90% allocation ceiling/.test(l)));
  assert.ok(plan.decision_log.some((l) => /protection order/.test(l)));
  assert.ok(plan.decision_log.some((l) => /15% reserve/.test(l)));
  assert.ok(plan.decision_log.some((l) => /food: asked 100/.test(l)));
});

test('planForRequest derives needs from headcount', () => {
  const plan = planForRequest({
    priority: 'critical',
    people: 640,
    needs: ['kits', 'water'],
    stockOf: () => ({ qty: 5000, par: 1000 }),
  });
  const byItem = Object.fromEntries(plan.allocation.map((a) => [a.item, a.requested]));
  assert.equal(byItem.kits, 26);
  assert.equal(byItem.water, 1280);
  assert.equal(byItem[Object.keys(byItem)[0]], 26, 'kits comes first');
});

test('allocation never exceeds what was requested', () => {
  const plan = planForRequest({
    priority: 'critical',
    people: 10,
    needs: ['water', 'food', 'shelter', 'power', 'kits'],
    stockOf: () => ({ qty: 999999, par: 0 }),
  });
  for (const line of plan.allocation) {
    assert.ok(line.allocated <= line.requested, `${line.item} over-allocated`);
    assert.ok(line.allocated >= 0);
  }
});
