'use strict';

// 净番数不含场上固定 2 番；通常役封顶三倍满，基本点 1920 切上满贯。
const ceil100 = (n) => Math.ceil(n / 100) * 100;

function pointsTier(han, fu, opts) {
  if (opts.yakuman) {
    const mult = opts.yakumanMultiplier || 1;
    return { base: 8000 * mult, limit: mult > 1 ? `役满 ×${mult}` : '役满' };
  }
  if (han >= 11) return { base: 6000, limit: '三倍满' };
  if (han >= 8) return { base: 4000, limit: '倍满' };
  if (han >= 6) return { base: 3000, limit: '跳满' };
  const raw = fu * 2 ** (2 + han);
  if (han >= 5 || raw >= 1920) return { base: 2000, limit: '满贯' };
  return { base: raw, limit: null };
}

function basePoints(han, fu, opts = {}) {
  return pointsTier(han, fu, opts).base;
}

function limitName(han, fu, opts = {}) {
  return pointsTier(han, fu, opts).limit;
}

/**
 * @param {object} p
 * @param {number} p.han 番数
 * @param {number} p.fu 符数
 * @param {number} p.winner 和了者座位号 0-3
 * @param {number} p.dealerIndex 亲家座位号 0-3
 * @param {number} p.from 放铳者座位号（自摸时忽略）
 * @param {boolean} p.isTsumo 是否自摸
 * @param {number} p.honba 本场数
 * @param {boolean} p.yakuman 是否役满
 * @param {number} p.yakumanMultiplier 役满倍数
 * @returns {{base:number,total:number,deltas:number[],payments:{from:number,amount:number}[],limit:string|null}}
 */
function computeWin(p) {
  const { han = 0, fu = 30, winner = 0, dealerIndex = 0, from = 0, isTsumo = false, honba = 0 } = p;
  const isDealer = winner === dealerIndex;
  const { base, limit } = pointsTier(han, fu, p);
  const deltas = [0, 0, 0, 0];
  const payments = [];

  if (isTsumo) {
    // 自摸：每家支付，亲家 2 倍；本场每家和 +100
    for (let i = 0; i < 4; i++) {
      if (i === winner) continue;
      // 亲家自摸时每家都付 2 倍；子家自摸时只有亲家付 2 倍
      const mult = (isDealer || i === dealerIndex) ? 2 : 1;
      const amt = ceil100(base * mult) + honba * 100;
      payments.push({ from: i, amount: amt });
      deltas[i] -= amt;
      deltas[winner] += amt;
    }
  } else {
    const amt = ceil100(base * (isDealer ? 6 : 4)) + honba * 300;
    payments.push({ from, amount: amt });
    deltas[from] -= amt;
    deltas[winner] += amt;
  }

  const total = payments.reduce((s, x) => s + x.amount, 0);
  return { base, total, deltas, payments, limit, isDealer };
}

module.exports = { computeWin, basePoints, limitName, ceil100 };
