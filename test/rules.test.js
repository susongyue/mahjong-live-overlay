'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const TileCount = require('../public/js/tile-count');
const Yaku = require('../public/js/yaku-shape');
const { prepareDraw, prepareWin } = require('../src/settlement');

const handId = 'a'.repeat(32);
const state = (overrides = {}) => ({
  roundWind: 'E', roundNum: 1, dealerIndex: 0, honba: 0, kyoutaku: 0,
  handId, result: null, finished: false, doras: [], seatWinds: ['E', 'S', 'W', 'N'],
  players: Array.from({ length: 4 }, () => ({ score: 25000 })), ...overrides,
});

function win(yaku, overrides = {}) {
  return { handId, yaku, han: yaku.reduce((sum, y) => sum + y.han, 0), fu: 30,
    winner: 0, from: 1, isTsumo: false, closedHand: true, yakuman: false,
    yakumanMultiplier: 1, ...overrides };
}

const yaku = (name, han = 1) => ({ name, han });
const riichi = [yaku('立直')];

test('指示牌和了牌共享四张上限，赤五计入本位五', () => {
  const doras = ['m5', 'm5r', 'm5'];
  assert.equal(TileCount.base('m5r'), 'm5');
  assert.equal(TileCount.used({ doras, win: 'm5' }).m5, 4);
  assert.equal(TileCount.canSetWin({ doras, tile: 'm5' }).ok, true);
  assert.equal(TileCount.canAddDora({ doras, win: 'm5r', tile: 'm5' }).ok, false);
  assert.equal(TileCount.canSetWin({ doras: [...doras, 'm5'], tile: 'm5r' }).ok, false);
  assert.deepEqual(TileCount.overLimit({ doras: [...doras, 'm5'], win: 'm5r' }), [{ tile: 'm5', count: 5 }]);
  assert.throws(() => prepareWin(state({ doras: [...doras, 'm5'] }), win(riichi, { winTile: 'm5r' })), { code: 'TILE_LIMIT' });
  assert.throws(() => prepareWin(state(), win(riichi, { winTile: 'z1r' })), { code: 'INVALID_TILE' });
});

test('牌型、包含、时点与升格组合有可验证边界', () => {
  assert.equal(Yaku.feasible(['一杯口', '三色同顺']), true);
  assert.equal(Yaku.feasible(['二杯口', '三色同顺']), false);
  assert.equal(Yaku.feasible(['七对子', '断幺九']), true);
  assert.equal(Yaku.feasible(['七对子', '平和']), false);
  assert.deepEqual(Yaku.contains['二杯口'], ['一杯口']);
  assert.equal(Yaku.conflictWith('一杯口', ['二杯口']).with, '二杯口');
  assert.match(Yaku.timingConflict(['一发', '岭上开花']), /一发/);
  assert.match(Yaku.comboConflict(['役牌·白', '役牌·发', '役牌·中']), /大三元/);
});

test('结算拒绝无役、食下错误、固定符错误与同时选择上下位役', () => {
  for (const [p, code] of [
    [win([yaku('宝牌')]), 'YAKU_REQUIRED'],
    [win(riichi, { closedHand: false }), 'INVALID_YAKU_MODE'],
    [win([yaku('清一色', 6)], { closedHand: false }), 'INVALID_YAKU_HAN'],
    [win([yaku('七对子', 2)]), 'INVALID_FU'],
    [win([yaku('立直'), yaku('两立直', 2)]), 'YAKU_CONFLICT'],
    [win([yaku('平和'), yaku('七对子', 2)], { fu: 25 }), 'YAKU_CONFLICT'],
  ]) assert.throws(() => prepareWin(state(), p), { code });
  assert.equal(prepareWin(state(), win([yaku('清一色', 5)], { closedHand: false })).result.han, 5);
  assert.equal(prepareWin(state(), win([yaku('七对子', 2)], { fu: 25 })).result.fu, 25);
});

test('结算状态机区分缺少局标识、旧局、结算期间、终局与非法听牌', () => {
  for (const [s, p, code] of [
    [state(), {}, 'HAND_REQUIRED'],
    [state(), { handId: 'b'.repeat(32) }, 'STALE_HAND'],
    [state({ result: { type: 'draw' } }), { handId }, 'RESULT_VISIBLE'],
    [state({ finished: true }), { handId }, 'MATCH_FINISHED'],
    [state(), { handId, tenpai: [true, false, false, 0] }, 'INVALID_TENPAI'],
  ]) assert.throws(() => prepareDraw(s, p), { code });
  const draw = prepareDraw(state(), { handId, tenpai: [false, true, false, false] });
  assert.deepEqual(draw.deltas, [-1000, 3000, -1000, -1000]);
  assert.deepEqual(draw.next, { roundWind: 'E', roundNum: 2, dealerIndex: 1, honba: 1, finished: false });
});
