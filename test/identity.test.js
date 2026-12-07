'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { allocateId, recoverIds, newPlayerId, newRecordId, lineupSeatIds, PLAYER_ID_RE, RECORD_ID_RE } = require('../src/identity');

test('identity allocators avoid current and reserved IDs', () => {
  const taken = new Set(['p234567', 'lold', 'gold']);
  const player = newPlayerId(taken);
  const lineup = newRecordId('l', new Set([...taken, player]));
  assert.match(player, PLAYER_ID_RE);
  assert.match(lineup, RECORD_ID_RE);
  assert.equal(taken.has(player), false);
  assert.notEqual(lineup, 'lold');
});

test('duplicate and malformed IDs are repaired without taking later valid IDs', () => {
  const candidates = ['p234567', 'pabcdef', 'p345678', 'p456789', 'p56789a', 'p6789ab'];
  const generate = (taken) => allocateId(taken, () => candidates.shift());
  const inputs = ['p234567', 'p234567', null, 'p345678', '../bad'];
  const valid = (id) => typeof id === 'string' && PLAYER_ID_RE.test(id);
  assert.deepEqual(recoverIds(inputs, valid, generate, ['pabcdef']), ['p234567', 'p456789', 'p56789a', 'p345678', 'p6789ab']);
});

test('lineup seat IDs discard unknown and duplicate player references', () => {
  const known = new Set(['p1', 'p2']);
  assert.deepEqual(lineupSeatIds(['p1', 'p1', 'missing', 'p2'], known), ['p1', null, null, 'p2']);
});
