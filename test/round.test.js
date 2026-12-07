'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { advanceRound, computeDraw, MAX_HONBA } = require('../src/round');

const board = ({ scores = [25000, 25000, 25000, 25000], ...round } = {}) => ({
  roundWind: 'E', roundNum: 1, dealerIndex: 0, honba: 2, kyoutaku: 2,
  ...round, players: scores.map((score) => ({ score })),
});

test('东四轮转进入南一，南四结束时保留终局座次', () => {
  assert.deepEqual(advanceRound(board({ roundNum: 4, dealerIndex: 3 })), {
    roundWind: 'S', roundNum: 1, dealerIndex: 0, finished: false,
  });
  assert.deepEqual(advanceRound(board({ roundWind: 'S', roundNum: 4, dealerIndex: 3 })), {
    roundWind: 'S', roundNum: 4, dealerIndex: 3, finished: true,
  });
});

test('流局听牌费零和、供托继续留场，庄家未听也累加本场', () => {
  const s = board();
  const cases = [
    [[false, false, false, false], [0, 0, 0, 0]],
    [[false, true, false, false], [-1000, 3000, -1000, -1000]],
    [[false, true, true, false], [-1500, 1500, 1500, -1500]],
    [[false, true, true, true], [-3000, 1000, 1000, 1000]],
    [[true, true, true, true], [0, 0, 0, 0]],
  ];
  for (const [tenpai, expected] of cases) {
    const draw = computeDraw(s, tenpai);
    assert.deepEqual(draw.deltas, expected);
    assert.equal(draw.next.honba, 3);
    assert.equal(draw.pot, 0);
    assert.equal(draw.next.dealerIndex ?? s.dealerIndex, tenpai[0] ? 0 : 1);
  }
  assert.equal(computeDraw(board({ honba: MAX_HONBA }), cases[0][0]).next.honba, MAX_HONBA);
});

test('南四亲家听牌继续连庄，不提前分配供托', () => {
  const s = board({ roundWind: 'S', roundNum: 4, dealerIndex: 3 });
  const draw = computeDraw(s, [false, false, false, true]);
  assert.deepEqual(draw.next, { finished: false, honba: 3 });
  assert.equal(draw.pot, 0);
});

test('南四终局按听牌费后的排名分配供托（独占、两人、三人、四人）', () => {
  const s = board({ roundWind: 'S', roundNum: 4, dealerIndex: 0 });
  const leader = computeDraw({ ...s, players: board({ scores: [25000, 25000, 24000, 24000] }).players }, [false, true, false, false]);
  assert.deepEqual(leader.potAwards, [0, 2000, 0, 0]);
  assert.deepEqual(leader.deltas, [-1000, 5000, -1000, -1000]);
  for (const [scores, awards] of [
    [[20000, 25000, 25000, 20000], [0, 1000, 1000, 0]],
    [[25000, 25000, 25000, 20000], [600, 800, 600, 0]],
    [[25000, 25000, 25000, 25000], [500, 500, 500, 500]],
  ]) {
    const draw = computeDraw({ ...s, players: scores.map((score) => ({ score })) }, [false, false, false, false]);
    assert.deepEqual(draw.potAwards, awards);
    assert.deepEqual(draw.deltas, awards);
    assert.equal(draw.pot, 2000);
    assert.deepEqual(draw.next, { roundWind: 'S', roundNum: 4, dealerIndex: 0, finished: true, honba: 2 });
  }
});
