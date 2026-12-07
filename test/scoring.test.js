'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computeWin, basePoints, limitName } = require('../src/scoring');

const manganHands = [[4, 30], [3, 60]];
const winCases = [
  { name: '亲家荣和', winner: 1, from: 3, total: 12000, payments: [[3, 12000]], deltas: [0, 12000, 0, -12000] },
  { name: '子家荣和', winner: 2, from: 3, total: 8000, payments: [[3, 8000]], deltas: [0, 0, 8000, -8000] },
  { name: '亲家自摸', winner: 1, isTsumo: true, total: 12000, payments: [[0, 4000], [2, 4000], [3, 4000]], deltas: [-4000, 12000, -4000, -4000] },
  { name: '子家自摸', winner: 2, isTsumo: true, total: 8000, payments: [[0, 2000], [1, 4000], [3, 2000]], deltas: [-2000, -4000, 8000, -2000] },
];

for (const [han, fu] of manganHands) {
  const hand = `${han}番${fu}符`;
  test(`${hand}切上满贯`, () => {
    assert.equal(basePoints(han, fu), 2000);
    assert.equal(limitName(han, fu), '满贯');
  });

  for (const { name, winner, from, isTsumo = false, total, payments, deltas } of winCases) {
    for (const honba of [0, 2]) {
      test(`${hand} ${name}（${honba}本场）`, () => {
        const dealerIndex = 1;
        const result = computeWin({ han, fu, winner, dealerIndex, from, isTsumo, honba });
        const extraPerPayer = honba * (isTsumo ? 100 : 300);
        const extraTotal = honba * 300;
        assert.equal(result.base, 2000);
        assert.equal(result.limit, '满贯');
        assert.equal(result.isDealer, winner === dealerIndex);
        assert.equal(result.total, total + extraTotal);
        assert.deepEqual(result.payments, payments.map(([seat, amount]) => ({ from: seat, amount: amount + extraPerPayer })));
        assert.deepEqual(result.deltas, deltas.map((delta, seat) => seat === winner ? delta + extraTotal : delta < 0 ? delta - extraPerPayer : delta));
        assert.equal(result.deltas.reduce((sum, delta) => sum + delta, 0), 0);
      });
    }
  }
}

const boundaryCases = [
  { name: '4番25符仍未满贯', han: 4, fu: 25, base: 1600, limit: null },
  { name: '3番50符仍未满贯', han: 3, fu: 50, base: 1600, limit: null },
  { name: '4番40符仍是满贯', han: 4, fu: 40, base: 2000, limit: '满贯' },
  { name: '3番70符仍是满贯', han: 3, fu: 70, base: 2000, limit: '满贯' },
  { name: '11番达到三倍满', han: 11, fu: 30, base: 6000, limit: '三倍满' },
  { name: '13番不累计役满', han: 13, fu: 30, base: 6000, limit: '三倍满' },
  { name: '实际役满优先于切上满贯', han: 4, fu: 30, opts: { yakuman: true }, base: 8000, limit: '役满' },
];

for (const { name, han, fu, opts = {}, base, limit } of boundaryCases) {
  test(name, () => {
    assert.equal(basePoints(han, fu, opts), base);
    assert.equal(limitName(han, fu, opts), limit);
    const result = computeWin({ han, fu, winner: 2, dealerIndex: 1, from: 3, ...opts });
    assert.equal(result.base, base);
    assert.equal(result.limit, limit);
  });
}
