'use strict';

const MAX_HONBA = 10000;

function advanceRound({ roundWind, roundNum, dealerIndex }) {
  if (roundNum === 4 && roundWind === 'S') {
    return { roundWind, roundNum, dealerIndex, finished: true };
  }
  return {
    roundWind: roundNum === 4 ? 'S' : roundWind,
    roundNum: roundNum === 4 ? 1 : roundNum + 1,
    dealerIndex: (dealerIndex + 1) % 4,
    finished: false,
  };
}

function computeDraw(state, tenpai) {
  const tenpaiCount = tenpai.filter(Boolean).length;
  const deltas = tenpai.map((ready) => {
    if (tenpaiCount === 0 || tenpaiCount === 4) return 0;
    return ready ? 3000 / tenpaiCount : -3000 / (4 - tenpaiCount);
  });
  const repeat = tenpai[state.dealerIndex];
  const next = repeat ? { finished: false } : advanceRound(state);
  next.honba = next.finished ? state.honba : Math.min(MAX_HONBA, state.honba + 1);
  const pot = next.finished ? state.kyoutaku * 1000 : 0;
  const potAwards = [0, 0, 0, 0];
  if (pot > 0) {
    const scores = state.players.map((player, i) => player.score + deltas[i]);
    const high = Math.max(...scores);
    // 南四局所用的起家座次从当前亲家倒推；三家同点按每棒 400/300/300 分配。
    const first = (state.dealerIndex - (state.roundNum - 1) + 4) % 4;
    const leaders = Array.from({ length: 4 }, (_, i) => (first + i) % 4).filter((i) => scores[i] === high);
    leaders.forEach((seat, i) => {
      potAwards[seat] = leaders.length === 3
        ? (i === 0 ? 400 : 300) * state.kyoutaku
        : pot / leaders.length;
      deltas[seat] += potAwards[seat];
    });
  }
  return { tenpaiCount, deltas, pot, potAwards, next };
}

module.exports = { advanceRound, computeDraw, MAX_HONBA };
