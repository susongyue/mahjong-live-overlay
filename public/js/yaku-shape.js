/*!
 * 役种牌型模型 —— 用「4 组面子 + 1 个雀头」的槽位结构判断役种能否共存。
 *
 * 为什么不用「互斥对」硬编码：
 *   老做法靠一张两两互斥表，漏一条就会同时点亮两个本该互斥的役种（如一杯口 + 二杯口），
 *   而每补一条都要重新推一遍，必然继续漏。这里把每个役种还原成它对手牌结构的真实要求，
 *   让「能不能共存」由结构本身算出来。
 *
 * 模型：
 *   手牌 = 4 个面子槽 + 1 个雀头。
 *   面子 = 顺子 {k:'s', s:花色, r:起始牌} / 刻子 {k:'t', s:花色, r:牌点}
 *   花色 0=万 1=筒 2=索 3=字；顺子 r∈1..7，刻子 r∈1..9（字牌 1..7）。
 *   字段 null 表示「任意」，字符串 "$x" 表示变量（取值由 domains 决定）。
 *
 * 判定：
 *   1) 形态：七对子与任何「需要面子」的役种互斥；
 *   2) 槽位：把各役种要求的面子放进 4 个槽。同一役种的多条要求必须占不同槽
 *      （否则「对对和」用一个刻子就能满足）；不同役种的要求若能统一（同花色同点数）
 *      可共用一个槽 —— 这正是「一杯口 + 三色同顺」成立、而「二杯口 + 三色同顺」不成立的原因；
 *   3) 牌面：断幺 / 幺九 / 一色 / 字牌等约束求交集，逐槽与雀头校验；
 *   4) 雀头与特殊约束（小三元三张役牌互不相同等）。
 *
 * 说明：按面子级建模，不校验「同种牌最多 4 张」的物理上限；
 *       极少数靠张数上限才不成立的组合（如清一色 + 混老头）在 HARD_EXCL 里单独标注。
 */
(function (global) {
  'use strict';

  const seq = (s, r) => ({ k: 's', s: s, r: r });
  const trip = (s, r) => ({ k: 't', s: s, r: r });
  const anySeq = () => seq(null, null);
  const anyTrip = () => trip(null, null);
  const rep = (n, f) => Array.from({ length: n }, f);

  /* ---------- 各役种的结构画像 ---------- */
  const PROFILES = {
    // 情况役：不限牌型
    '立直': {},
    '两立直': {},
    '一发': {},
    '门前清自摸': {},
    /* 岭上开花必须有一组杠子；杠子占一个面子槽，因此与「四组顺子」「七对子」互斥 */
    '岭上开花': { roles: [trip(null, null)], note: '一组杠子' },
    '抢杠': {},
    '海底摸月': {},
    '河底捞鱼': {},

    // 四组顺子 + 非役牌雀头
    '平和': { roles: rep(4, anySeq), needsSets: true, pairRule: 'notValue' }, note: '四组顺子',

    // 全带幺九：每个面子都要含幺九；混全另需字牌，纯全禁字牌；两者都要求至少一组顺子
    '混全带幺九': { setRule: 'termOrHonor', needHonor: true, minSeq: 1, pairRule: 'termOrHonor', needsSets: true }, note: '每组面子都含幺九或字牌',
    '纯全带幺九': { setRule: 'term', noHonor: true, minSeq: 1, pairRule: 'term', needsSets: true }, note: '每组面子都含幺九且无字牌',

    // 纯牌面约束（七对子形态同样适用）
    '断幺九': { tiles: 'simples' }, note: '全部为 2~8 数牌',
    '混老头': { tiles: 'termOrHonor' }, note: '全部为幺九与字牌',

    // 一杯口：同花色同一顺子两组；二杯口：两组「同种顺子对」，共 4 组
    '一杯口': { roles: [seq('$x', '$a'), seq('$x', '$a')], needsSets: true }, note: '两组同种顺子',
    '二杯口': {
      note: '四组顺子（两组同种顺子对）',
      roles: [seq('$x', '$a'), seq('$x', '$a'), seq('$y', '$b'), seq('$y', '$b')],
      needsSets: true
    },

    // 三色同顺：三种花色、同一起始牌，三组顺子
    '三色同顺': { roles: [seq(0, '$r'), seq(1, '$r'), seq(2, '$r')], needsSets: true }, note: '三色各一组同点顺子',
    // 一气通贯：同一花色 123 / 456 / 789
    '一气通贯': { roles: [seq('$x', 1), seq('$x', 4), seq('$x', 7)], needsSets: true }, note: '同色 123 / 456 / 789',

    // 刻子系
    '对对和': { roles: rep(4, anyTrip), needsSets: true }, note: '四组刻子',
    '三暗刻': { roles: rep(3, anyTrip), needsSets: true }, note: '三组刻子',
    '三杠子': { roles: rep(3, anyTrip), needsSets: true }, note: '三组杠子',
    '三色同刻': { roles: [trip(0, '$r'), trip(1, '$r'), trip(2, '$r')], needsSets: true }, note: '三色各一组同点刻子',
    '小三元': {
      note: '两组三元牌刻子',
      roles: [trip(3, '$d1'), trip(3, '$d2')],
      pair: { s: 3, r: '$d3' },
      domains: { '$d1': [5, 6, 7], '$d2': [5, 6, 7], '$d3': [5, 6, 7] },
      distinct: [['$d1', '$d2', '$d3']],
      needsSets: true
    },
    '役牌·白': { roles: [trip(3, 5)] },
    '役牌·发': { roles: [trip(3, 6)] },
    '役牌·中': { roles: [trip(3, 7)] },
    '役牌·场风': { roles: [trip(3, '$w')], domains: { '$w': [1, 2, 3, 4] } },
    '役牌·自风': { roles: [trip(3, '$w')], domains: { '$w': [1, 2, 3, 4] } },

    // 一色系
    '混一色': { suitsOne: true, needHonor: true }, note: '一门数牌加字牌',
    '清一色': { suitsOne: true, noHonor: true }, note: '只用一门数牌',

    // 特殊形态
    '七对子': { form: 'pairs' }, note: '七组对子、没有面子'
  };

  /* 结构算不出来的个例：规则取代关系 / 物理张数上限 */
  const HARD_EXCL = [
    ['抢杠', '岭上开花', '抢杠与岭上开花不会发生在同一张牌上'],
    ['岭上开花', '海底摸月', '岭上摸的是王牌补充牌，海底摸的是牌山最后一张，二者不是同一张牌'],
    ['清一色', '混老头', '全是幺九且同色即清老头（役满），不再按普通役计'],
    ['混老头', '混全带幺九', '混老头没有顺子，混全带幺九要求至少一组顺子']
  ];

  /* 时点约束：牌型结构相同，但发生的巡目互斥（结构求解看不到「第几巡」） */
  const TIMING = [
    {
      all: ['两立直', '一发'],
      any: ['海底摸月', '河底捞鱼'],
      why: '双立直在第一巡立直、一发要求在立直后一圈内和牌，不可能拖到牌山摸完'
    },
    {
      all: ['一发', '岭上开花'],
      why: '开杠会打断一巡，一发与岭上开花不能复合（抢杠除外，因为加杠未成立）'
    },
    {
      all: ['一发', '河底捞鱼'],
      why: '立直要求牌山至少剩 4 张（自己还有一次自摸），一发等不到最后一张舍牌'
    },
    {
      all: ['抢杠', '河底捞鱼'],
      why: '抢杠抢的是加杠的那张牌，不是最后一张舍牌'
    }
  ];

  /* 组合级规则：单个役种的画像表达不了，要整组看。
     普通役凑齐某一组时牌型已升格为役满，不能继续按普通役计分。 */
  const COMBO = [
    {
      all: ['役牌·白', '役牌·发', '役牌·中'],
      why: '三组三元牌刻子即大三元（役满），请切到「役满」页签选择大三元'
    },
    {
      all: ['三暗刻', '对对和'],
      onlyClosedTsumo: true,
      why: '门清自摸的对对和有四组暗刻，请按四暗刻（役满）计分'
    }
  ];

  function comboConflict(names, context = {}) {
    for (const r of COMBO) {
      if (!r.all.every((n) => names.includes(n))) continue;
      if (r.onlyClosedTsumo && !(context.closedHand && context.isTsumo)) continue;
      return r.why;
    }
    return '';
  }

  function timingConflict(names) {
    for (const r of TIMING) {
      if (!r.all.every((n) => names.includes(n))) continue;
      if (r.any && !r.any.some((n) => names.includes(n))) continue;
      return r.why;
    }
    return '';
  }

  /* 包含关系：高位役种成立时，低位役种不再单独计分 */
  const CONTAINS = {
    '二杯口': ['一杯口'],
    '两立直': ['立直']
  };
  const CONTAINED_BY = {};
  Object.keys(CONTAINS).forEach((hi) => {
    CONTAINS[hi].forEach((lo) => { CONTAINED_BY[lo] = hi; });
  });

  /* ---------- 基础工具 ---------- */
  const isVar = (v) => typeof v === 'string' && v.charAt(0) === '$';
  const profileOf = (name) => PROFILES[name] || null;
  const needsSets = (p) => !!(p.needsSets || (p.roles && p.roles.length));

  function hardExclReason(a, b) {
    for (const [x, y, why] of HARD_EXCL) {
      if ((x === a && y === b) || (x === b && y === a)) return why;
    }
    return '';
  }

  /* ---------- 槽位打包 ---------- */
  const fieldOk = (a, b) => a === null || b === null || a === b;
  const slotFits = (slot, role) => slot.k === role.k && fieldOk(slot.s, role.s) && fieldOk(slot.r, role.r);

  function mergeInto(slot, role) {
    if (slot.s === null && role.s !== null) slot.s = role.s;
    if (slot.r === null && role.r !== null) slot.r = role.r;
  }

  function concreteness(role) {
    let n = 0;
    if (role.s !== null) n += 2;
    if (role.r !== null) n += isVar(role.r) ? 1 : 2;
    return n;
  }

  // 同一役种的面子必须各占一槽；跨役种可共用同一槽
  function pack(roles) {
    const slots = [];
    const order = roles.slice().sort((a, b) => concreteness(b) - concreteness(a));

    function dfs(i) {
      if (i === order.length) return true;
      const role = order[i];
      for (const slot of slots) {
        if (slot.owners.has(role.vid)) continue;
        if (!slotFits(slot, role)) continue;
        const snap = { s: slot.s, r: slot.r };
        mergeInto(slot, role);
        slot.owners.add(role.vid);
        if (dfs(i + 1)) return true;
        slot.s = snap.s; slot.r = snap.r;
        slot.owners.delete(role.vid);
      }
      if (slots.length < 4) {
        slots.push({ k: role.k, s: role.s, r: role.r, owners: new Set([role.vid]) });
        if (dfs(i + 1)) return true;
        slots.pop();
      }
      return false;
    }
    return dfs(0) ? slots : null;
  }

  /* ---------- 牌面类别 ---------- */
  function tileOk(suit, rank, cls) {
    if (cls === 'simples') return suit < 3 && rank >= 2 && rank <= 8;
    if (cls === 'terminal') return suit < 3 && (rank === 1 || rank === 9);
    if (cls === 'termOrHonor') return suit === 3 || rank === 1 || rank === 9;
    return true;
  }
  const tilesOk = (classes, suit, rank) => classes.every((c) => tileOk(suit, rank, c));

  const slotTiles = (slot) => slot.k === 's'
    ? [[slot.s, slot.r], [slot.s, slot.r + 1], [slot.s, slot.r + 2]]
    : [[slot.s, slot.r]];

  const slotTilesOk = (slot, classes) => slotTiles(slot).every(([s, r]) => tilesOk(classes, s, r));
  const slotHasTerminal = (slot) => slot.k === 's'
    ? (slot.r === 1 || slot.r === 7)
    : (slot.s < 3 && (slot.r === 1 || slot.r === 9));
  const slotHasTerminalOrHonor = (slot) => slot.k === 's'
    ? (slot.r === 1 || slot.r === 7)
    : (slot.s === 3 || slot.r === 1 || slot.r === 9);

  /* ---------- 合并牌面约束 ---------- */
  function collectRules(list, pair) {
    const r = {
      suitsOne: false, noHonor: false, needHonor: false,
      classes: [], setRule: null, minSeq: 0, pairRule: null,
      pair: pair || null
    };
    for (const p of list) {
      if (p.suitsOne) r.suitsOne = true;
      if (p.noHonor) r.noHonor = true;
      if (p.needHonor) r.needHonor = true;
      if (p.tiles) r.classes.push(p.tiles);
      if (p.setRule) r.setRule = strongerRule(r.setRule, p.setRule);
      if (p.minSeq) r.minSeq = Math.max(r.minSeq, p.minSeq);
      if (p.pairRule) r.pairRule = strongerRule(r.pairRule, p.pairRule);
    }
    return r;
  }

  function strongerRule(a, b) {
    const w = { term: 2, termOrHonor: 1, notValue: 1, notDragon: 1 };
    if (!a) return b;
    if (!b) return a;
    return (w[b] || 0) > (w[a] || 0) ? b : a;
  }

  function pairOk(pair, rules, fixedSuit) {
    if (!pair || pair.s === null || pair.r === null) return true;
    const { s, r } = pair;
    if (!tilesOk(rules.classes, s, r)) return false;
    if (rules.noHonor && s === 3) return false;
    if (rules.suitsOne && s !== 3 && fixedSuit !== null && s !== fixedSuit) return false;
    if (rules.pairRule === 'term' && !(s < 3 && (r === 1 || r === 9))) return false;
    if (rules.pairRule === 'termOrHonor' && !(s === 3 || r === 1 || r === 9)) return false;
    if ((rules.pairRule === 'notValue' || rules.pairRule === 'notDragon') && s === 3 && r >= 5) return false;
    return true;
  }

  function fillOk(slot, rules) {
    if (slot.s === null || slot.r === null) return false;
    if (!slotTilesOk(slot, rules.classes)) return false;
    if (rules.noHonor && slot.s === 3) return false;
    if (rules.setRule === 'term' && !slotHasTerminal(slot)) return false;
    if (rules.setRule === 'termOrHonor' && !slotHasTerminalOrHonor(slot)) return false;
    return true;
  }

  // 空槽能否补出符合约束的面子；kind 指定顺子还是刻子
  function canFillSlot(rules, fixedSuit, kind) {
    let any = false, hasSeq = false;
    for (let s = 0; s < 4; s++) {
      if (kind === 's' && s === 3) continue;            // 字牌不能组顺子
      if (fixedSuit !== null && s !== 3 && s !== fixedSuit) continue;
      if (rules.noHonor && s === 3) continue;
      const max = s === 3 ? 7 : (kind === 's' ? 7 : 9);
      const lo = 1;
      for (let r = lo; r <= max; r++) {
        const slot = { k: kind, s, r };
        if (!fillOk(slot, rules)) continue;
        any = true;
        if (kind === 's') hasSeq = true;
      }
    }
    return { any, hasSeq };
  }

  /* ---------- 七对子形态 ---------- */
  function pairsFormOk(list) {
    const rules = collectRules(list, null);
    if (rules.setRule || rules.minSeq) return false;   // 全带幺九必须四面子
    if (rules.noHonor && rules.needHonor) return false;
    let tiles = 0, honors = 0;
    for (let s = 0; s < 4; s++) {
      const max = s === 3 ? 7 : 9;
      for (let r = 1; r <= max; r++) {
        if (!tilesOk(rules.classes, s, r)) continue;
        if (rules.noHonor && s === 3) continue;
        tiles++;
        if (s === 3) honors++;
      }
    }
    if (tiles < 7) return false;
    if (rules.needHonor && !honors) return false;
    return true;
  }

  /* ---------- 变量枚举 ---------- */
  function collectVars(list) {
    const domains = {};
    let distinct = [];
    const bump = (v, vals) => {
      domains[v] = domains[v] ? domains[v].filter((x) => vals.includes(x)) : vals.slice();
    };
    for (const p of list) {
      (p.roles || []).forEach((role) => {
        if (isVar(role.s)) bump(role.s, [0, 1, 2]);
        if (isVar(role.r)) bump(role.r, role.k === 's' ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        if (role.s === 3 && isVar(role.r)) bump(role.r, [1, 2, 3, 4, 5, 6, 7]);
      });
      if (p.pair) {
        if (isVar(p.pair.s)) bump(p.pair.s, [0, 1, 2]);
        if (isVar(p.pair.r)) bump(p.pair.r, p.pair.s === 3 ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      }
      if (p.domains) Object.keys(p.domains).forEach((k) => { domains[k] = p.domains[k].slice(); });
      if (p.distinct) distinct = distinct.concat(p.distinct);
    }
    return { domains, distinct };
  }

  function eachAssignment(info, cb, cap, state) {
    const keys = Object.keys(info.domains);
    const cur = {};
    let count = 0;
    function dfs(i) {
      if (count > cap) { state.capped = true; return false; }
      if (i === keys.length) {
        count++;
        for (const group of info.distinct) {
          const vals = group.map((k) => cur[k]);
          if (new Set(vals).size !== vals.length) return false;
        }
        return cb(cur) === true;
      }
      for (const v of info.domains[keys[i]]) {
        cur[keys[i]] = v;
        if (dfs(i + 1)) return true;
      }
      return false;
    }
    return dfs(0);
  }

  const subst = (v, env) => (isVar(v) ? env[v] : v);

  /* ---------- 主判定 ---------- */
  const FEAS_CACHE = new Map();
  const FEAS_CACHE_LIMIT = 512;
  function feasible(names, opts = {}) {
    if (opts.cap) return feasibleInner(names, opts);
    const ck = JSON.stringify([names.slice().sort(), Boolean(opts.closedHand && opts.isTsumo)]);
    if (FEAS_CACHE.has(ck)) return FEAS_CACHE.get(ck);
    const value = feasibleInner(names, opts);
    if (FEAS_CACHE.size >= FEAS_CACHE_LIMIT) FEAS_CACHE.delete(FEAS_CACHE.keys().next().value);
    FEAS_CACHE.set(ck, value);
    return value;
  }

  function feasibleInner(names, opts) {
    const list = names.map(profileOf).filter(Boolean);
    if (list.length < 2) return true;
    if (timingConflict(names) || comboConflict(names, opts)) return false;

    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        if (hardExclReason(names[i], names[j])) return false;
      }
    }
    for (const lo of Object.keys(CONTAINED_BY)) {
      if (names.includes(lo) && names.includes(CONTAINED_BY[lo])) return false;
    }

    const hasPairs = list.some((p) => p.form === 'pairs');
    if (hasPairs) {
      if (list.some(needsSets)) return false;
      return pairsFormOk(list);
    }

    const roles = [];
    list.forEach((p, i) => {
      (p.roles || []).forEach((r) => roles.push({ k: r.k, s: r.s, r: r.r, vid: i }));
    });

    const varInfo = collectVars(list);
    const CAP = opts.cap || 80000;

    const state = { capped: false };
    const ok = eachAssignment(varInfo, (env) => {
      const concrete = roles.map((r) => ({ k: r.k, s: subst(r.s, env), r: subst(r.r, env), vid: r.vid }));
      const slots = pack(concrete);
      if (!slots) return false;

      let pair = null;
      for (const p of list) {
        if (!p.pair) continue;
        const cand = { s: subst(p.pair.s, env), r: subst(p.pair.r, env) };
        if (!pair) pair = cand;
        else if (!fieldOk(pair.s, cand.s) || !fieldOk(pair.r, cand.r)) return false;
        else mergeInto(pair, cand);
      }

      const rules = collectRules(list, pair);
      const freeCount = 4 - slots.length;
      if (rules.needHonor && rules.noHonor) return false;

      let fixedSuit = null;
      if (rules.suitsOne) {
        for (const slot of slots) {
          if (slot.s === 3 || slot.s === null) continue;
          if (fixedSuit === null) fixedSuit = slot.s;
          else if (fixedSuit !== slot.s) return false;
        }
        if (pair && pair.s !== null && pair.s !== 3) {
          if (fixedSuit === null) fixedSuit = pair.s;
          else if (fixedSuit !== pair.s) return false;
        }
      }

      let seqs = 0;
      for (const slot of slots) {
        if (slot.s === null || slot.r === null) {
          if (!canFillSlot(rules, fixedSuit, slot.k).any) return false;
          if (slot.k === 's') seqs++;
          continue;
        }
        if (!slotTilesOk(slot, rules.classes)) return false;
        if (rules.noHonor && slot.s === 3) return false;
        if (rules.setRule === 'term' && !slotHasTerminal(slot)) return false;
        if (rules.setRule === 'termOrHonor' && !slotHasTerminalOrHonor(slot)) return false;
        if (slot.k === 's') seqs++;
      }

      if (!pairOk(pair, rules, fixedSuit)) return false;

      if (freeCount > 0 && !canFillSlot(rules, fixedSuit, 's').any && !canFillSlot(rules, fixedSuit, 't').any) {
        return false;
      }
      if (rules.minSeq > seqs) {
        if (freeCount <= 0) return false;
        if (!canFillSlot(rules, fixedSuit, 's').any) return false;
      }
      if (rules.needHonor) {
        // 字牌是否被牌面约束整体排除（例：断幺九 + 混一色）
        const honorAllowed = !rules.noHonor && tilesOk(rules.classes, 3, 1);
        if (!honorAllowed) return false;
        const hasHonor = slots.some((s) => s.s === 3 || s.s === null)
          || (pair && pair.s === 3)
          || (pair === null);
        if (!hasHonor) return false;
      }
      return true;
    }, CAP, state);
    return ok === true ? true : (state.capped ? true : false);
  }

  /* ---------- 对外接口 ---------- */
  function conflictWith(name, picked) {
    for (const p of picked) {
      if (p === name) continue;
      if (CONTAINED_BY[name] === p) return { with: p, reason: '已被「' + p + '」包含，按高点法只计上位役' };
      if (CONTAINED_BY[p] === name) continue;      // 上位役覆盖下位役，由点击时自动移除
      const hard = hardExclReason(name, p);
      if (hard) return { with: p, reason: hard };
      if (!feasible([name, p])) {
        const note = (PROFILES[p] || {}).note;
        return { with: p, reason: '与「' + p + '」牌型冲突' + (note ? '：它需要' + note : '') };
      }
    }
    return null;
  }

  const api = {
    feasible: feasible,
    conflictWith: conflictWith,
    timingConflict: timingConflict,
    comboConflict: comboConflict,
    contains: CONTAINS,
    containedBy: CONTAINED_BY,
    profiles: PROFILES,
    hardExclusions: HARD_EXCL
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.YakuShape = api;
})(typeof window !== 'undefined' ? window : globalThis);
