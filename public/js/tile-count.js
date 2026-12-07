/*!
 * 麻将牌张数约束 —— 每种牌最多 4 张。
 *
 * 统计范围（同一个人手里的「已占用」）：
 *   1) 宝牌指示牌 state.doras（0~5 张，每张计 1）；
 *   2) 和了牌 winTile（0~1 张）。
 *   两者共用一套计数，因此「指示牌已有 4 张 5万」时，和了牌不能再是 5万。
 *
 * 赤宝牌：m5r / p5r / s5r 视为 m5 / p5 / s5 的第 5 张，与普通 5 合并计数；
 *         即 4 张普通 5 + 1 张赤 5 会被判为 5 张，超限。
 *
 * 注意：本模型只管「被点选的牌」（指示牌 + 和了牌），不还原手里其余 13 张，
 *       因此它是一道前置防线，不是完整的理牌校验。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TileCount = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const LIMIT = 4;

  /* 赤 5 → 本位 5 */
  const RED = { m5r: 'm5', p5r: 'p5', s5r: 's5' };

  const TILE_RE = /^(?:[mps](?:[1-9]|5r)|z[1-7])$/;
  const isTile = (id) => typeof id === 'string' && TILE_RE.test(id);
  function base(id) {
    return isTile(id) ? (RED[id] || id) : null;
  }

  function tally(ids) {
    const map = Object.create(null);
    (Array.isArray(ids) ? ids : []).forEach((id) => {
      const b = base(id);
      if (b) map[b] = (map[b] || 0) + 1;
    });
    return map;
  }

  /* 指示牌 + 和了牌 的合并计数：{ 'm5': 3, ... } */
  function used(opts) {
    const o = opts || {};
    const map = tally(o.doras);
    const w = base(o.win);
    if (w) map[w] = (map[w] || 0) + 1;
    return map;
  }

  function detail(opts) {
    const o = opts || {};
    const tile = base(o.tile);
    const doras = tally(o.doras);
    const doraCount = tile ? (doras[tile] || 0) : 0;
    const winCount = (tile && base(o.win) === tile) ? 1 : 0;
    return {
      tile,
      doraCount,
      winCount,
      count: doraCount + winCount,
      left: LIMIT - doraCount - winCount
    };
  }

  /* 能否再加一张指示牌：合并计数 < 4 */
  function canAddDora(opts) {
    const d = detail(opts);
    const ok = !!d.tile && d.count < LIMIT;
    return Object.assign({ ok }, d, ok ? {} : { reason: '已达 4 张上限' });
  }

  /* 能否把某张牌设为和了牌：指示牌占用 < 4（和了牌自身替换不计增） */
  function canSetWin(opts) {
    const o = opts || {};
    const d = detail({ doras: o.doras, tile: o.tile, win: null });
    const ok = !!d.tile && d.doraCount < LIMIT;
    return Object.assign({ ok }, d, ok ? {} : { reason: '指示牌已占满 4 张' });
  }

  /* 事后体检：返回超出 4 张的牌（用于载入历史数据时的兜底） */
  function overLimit(opts) {
    const map = used(opts);
    return Object.keys(map)
      .filter((k) => map[k] > LIMIT)
      .map((k) => ({ tile: k, count: map[k] }));
  }

  return {
    LIMIT,
    RED,
    isTile,
    base,
    tally,
    used,
    detail,
    canAddDora,
    canSetWin,
    overLimit
  };
});
