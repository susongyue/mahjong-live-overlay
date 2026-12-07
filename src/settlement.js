'use strict';

const { computeWin } = require('./scoring');
const { computeDraw } = require('./round');
const TileCount = require('../public/js/tile-count');
const YakuShape = require('../public/js/yaku-shape');
const { YAKU, FU_LIST, OPEN_HAN, MENZEN_ONLY, TSUMO_ONLY, RON_ONLY, YAKUMAN, YAKUMAN_MENZEN, yakumanPair, fixedFu } = require('../public/js/yaku-rules');

const HAND_ID_RE = /^[A-Za-z0-9_-]{32}$/;
const NORMAL_HAN = Object.fromEntries(YAKU);
const BONUS = { '宝牌': 100, '里宝牌': 100, '赤宝牌': 3, '其他': 100 };
const CLOSED_YAKUMAN = new Set(YAKUMAN_MENZEN);

class SettlementError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function requireOpenHand(state, handId) {
  if (typeof handId !== 'string' || !HAND_ID_RE.test(handId)) {
    throw new SettlementError('HAND_REQUIRED', '缺少当前局标识，请刷新控制台', 409);
  }
  if (handId !== state.handId) throw new SettlementError('STALE_HAND', '局面已变化，请核对当前局后再提交', 409);
  if (state.finished) throw new SettlementError('MATCH_FINISHED', '半庄已结束', 409);
  if (state.result) throw new SettlementError('RESULT_VISIBLE', '请先清屏或等待自动清屏', 409);
}

const isSeat = (seat) => Number.isInteger(seat) && seat >= 0 && seat < 4;

function validateScores(state, deltas) {
  if (state.players.some((player, i) => Math.abs(player.score + deltas[i]) > 1e9)) {
    throw new SettlementError('SCORE_LIMIT', '结算后持点将超出可记录范围，请先核对当前持点');
  }
}

function prepareWin(state, p) {
  requireOpenHand(state, p.handId);
  const { winner, isTsumo, yakuman, closedHand, han, fu, yakumanMultiplier } = p;
  if (!isSeat(winner)) throw new SettlementError('INVALID_WINNER', '和了者座位无效');
  if (typeof isTsumo !== 'boolean' || typeof yakuman !== 'boolean' || typeof closedHand !== 'boolean') {
    throw new SettlementError('INVALID_WIN_MODE', '和了方式、门清或役满状态无效');
  }
  const from = isTsumo ? null : p.from;
  if (!isTsumo && (!isSeat(from) || from === winner)) throw new SettlementError('INVALID_DISCARDER', '放铳者必须是另一名选手');
  const winTile = p.winTile == null ? null : p.winTile;
  if (winTile !== null && !TileCount.isTile(winTile)) {
    throw new SettlementError('INVALID_TILE', '和了牌无效');
  }
  if (winTile && !TileCount.canSetWin({ doras: state.doras, tile: winTile }).ok) {
    throw new SettlementError('TILE_LIMIT', '和了牌与指示牌合计超过每种牌 4 张上限');
  }
  if (!Array.isArray(p.yaku) || p.yaku.length === 0 || p.yaku.length > 34) {
    throw new SettlementError('YAKU_REQUIRED', '请至少选择一项有效役种');
  }
  const names = new Set();
  let ordinary = 0;
  let expectedHan = 0;
  const yaku = p.yaku.map((entry) => {
    const { name, han: value } = entry || {};
    if (typeof name !== 'string' || names.has(name) || !Number.isInteger(value)) {
      throw new SettlementError('INVALID_YAKU', '役种数据无效或重复');
    }
    names.add(name);
    if (yakuman) {
      if (!YAKUMAN.includes(name) || value !== 0) throw new SettlementError('INVALID_YAKUMAN', '役满选项或番数无效');
      if ((!closedHand && CLOSED_YAKUMAN.has(name)) || (name === '四暗刻' && !isTsumo)) {
        throw new SettlementError('INVALID_YAKU_MODE', `「${name}」不符合当前和了方式或门清条件`);
      }
    } else if (Object.hasOwn(BONUS, name)) {
      if (value < 1 || value > BONUS[name]) throw new SettlementError('INVALID_BONUS', `「${name}」番数超出范围`);
    } else {
      if (!Object.hasOwn(NORMAL_HAN, name)) throw new SettlementError('INVALID_YAKU', '存在未识别的役种');
      const expected = closedHand ? NORMAL_HAN[name] : (OPEN_HAN[name] ?? NORMAL_HAN[name]);
      if (value !== expected) throw new SettlementError('INVALID_YAKU_HAN', `「${name}」番数不正确`);
      if ((!closedHand && MENZEN_ONLY.includes(name)) || (isTsumo ? RON_ONLY.includes(name) : TSUMO_ONLY.includes(name))) {
        throw new SettlementError('INVALID_YAKU_MODE', `「${name}」不符合当前和了方式或门清条件`);
      }
      ordinary++;
    }
    expectedHan += value;
    return { name, han: value };
  });
  if (yakumanPair([...names])) throw new SettlementError('YAKU_CONFLICT', '选中了不能同时计分的役种');
  if (!yakuman) {
    const selected = [...names].filter((name) => Object.hasOwn(NORMAL_HAN, name));
    const context = { closedHand, isTsumo };
    const why = YakuShape.timingConflict(selected) || YakuShape.comboConflict(selected, context);
    if (why || !YakuShape.feasible(selected, context)) {
      throw new SettlementError('YAKU_CONFLICT', why || '选中的役种不能同时计分');
    }
  }
  if (yakuman) {
    if (yakumanMultiplier !== yaku.length || han !== 13 * yaku.length) throw new SettlementError('INVALID_MULTIPLIER', '役满倍数与所选役种不一致');
    if ((!isTsumo || winner !== state.dealerIndex) && names.has('天和')) throw new SettlementError('INVALID_YAKU_MODE', '天和须由亲家自摸');
    if ((!isTsumo || winner === state.dealerIndex) && names.has('地和')) throw new SettlementError('INVALID_YAKU_MODE', '地和须由子家自摸');
  } else {
    const hasRiichi = names.has('立直') || names.has('两立直');
    if (!ordinary) throw new SettlementError('YAKU_REQUIRED', '宝牌或附加番数不能单独和了');
    if ((names.has('一发') || names.has('里宝牌')) && !hasRiichi) throw new SettlementError('RIICHI_REQUIRED', '一发或里宝牌需要同时选择立直');
    if (han !== expectedHan || han > 100 || yakumanMultiplier !== 1) throw new SettlementError('INVALID_HAN', '总番数或役满倍数与所选役种不一致');
    const fixed = fixedFu([...names], isTsumo);
    if (!FU_LIST.includes(fu) || (fixed !== null ? fu !== fixed : fu <= 25)) throw new SettlementError('INVALID_FU', '符数不符合所选役种');
  }
  const effectiveFu = yakuman ? 30 : fu;
  const dealerIndex = state.dealerIndex;
  const honba = state.honba;
  const scoring = computeWin({ han, fu: effectiveFu, winner, from, isTsumo, dealerIndex, honba, yakuman, yakumanMultiplier });
  const pot = state.kyoutaku * 1000;
  const deltas = scoring.deltas.map((value, i) => value + (i === winner ? pot : 0));
  validateScores(state, deltas);
  const result = {
    ...scoring, type: 'win', winner, from, isTsumo, han, fu: effectiveFu, yaku, winTile, yakuman, yakumanMultiplier,
    honba, dealerIndex, pot, deltas, seatWind: state.seatWinds[winner],
  };
  return { result, baseDeltas: scoring.deltas, pot, deltas };
}

function prepareDraw(state, p) {
  requireOpenHand(state, p.handId);
  const tenpai = p.tenpai;
  if (!Array.isArray(tenpai) || tenpai.length !== 4 || !tenpai.every((v) => typeof v === 'boolean')) {
    throw new SettlementError('INVALID_TENPAI', '请提供四个座位的听牌状态');
  }
  const draw = computeDraw(state, tenpai);
  validateScores(state, draw.deltas);
  return { tenpai, ...draw };
}

module.exports = { HAND_ID_RE, SettlementError, requireOpenHand, prepareWin, prepareDraw };
