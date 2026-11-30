'use strict';

// 立直麻将点数计算（M联盟规则：累计役满不采用，通常役上限三倍满）
const ceil100 = (n) => Math.ceil(n / 100) * 100;

function basePoints(han, fu, opts = {}) {
  if (opts.yakuman) return 8000 * (opts.yakumanMultiplier || 1);
  if (han >= 11) return 6000;            // 三倍满
  if (han >= 8) return 4000;             // 倍满
  if (han >= 6) return 3000;             // 跳满
  if (han >= 5) return 2000;             // 满贯
  return Math.min(fu * Math.pow(2, 2 + han), 2000); // 4番40符以上切满贯
}

function limitName(han, fu, opts = {}) {
  if (opts.yakuman) return opts.yakumanMultiplier > 1 ? `役满 ×${opts.yakumanMultiplier}` : '役满';
  if (han >= 11) return '三倍满';
  if (han >= 8) return '倍满';
  if (han >= 6) return '跳满';
  if (han >= 5) return '满贯';
  if (han >= 3 && fu * Math.pow(2, 2 + han) > 2000) return '满贯';
  return null;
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
  const base = basePoints(han, fu, p);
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
  return { base, total, deltas, payments, limit: limitName(han, fu, p), isDealer };
}

module.exports = { computeWin, basePoints, limitName, ceil100 };
