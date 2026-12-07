/* 前后端共用的役种目录、番数与役满组合约束。 */
(function (root) {
  'use strict';

  const YAKU = [
    ['立直',1], ['一发',1], ['门前清自摸',1], ['平和',1], ['断幺九',1], ['一杯口',1],
    ['役牌·白',1], ['役牌·发',1], ['役牌·中',1], ['役牌·场风',1], ['役牌·自风',1],
    ['岭上开花',1], ['抢杠',1], ['海底摸月',1], ['河底捞鱼',1],
    ['两立直',2], ['三色同顺',2], ['一气通贯',2], ['混全带幺九',2], ['七对子',2],
    ['对对和',2], ['三暗刻',2], ['三色同刻',2], ['小三元',2], ['混老头',2], ['三杠子',2],
    ['混一色',3], ['纯全带幺九',3], ['二杯口',3], ['清一色',6],
  ];
  const FU_LIST = [20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 110];
  const OPEN_HAN = { '三色同顺':1, '一气通贯':1, '混全带幺九':1, '纯全带幺九':2, '混一色':2, '清一色':5 };
  const MENZEN_ONLY = ['立直', '两立直', '一发', '门前清自摸', '平和', '一杯口', '二杯口', '七对子'];
  const TSUMO_ONLY = ['门前清自摸', '海底摸月', '岭上开花'];
  const RON_ONLY = ['抢杠', '河底捞鱼'];
  const YAKUMAN = [
    '国士无双', '国士无双十三面', '四暗刻', '四暗刻单骑', '大三元', '小四喜', '大四喜', '字一色',
    '绿一色', '清老头', '九莲宝灯', '纯正九莲宝灯', '四杠子', '天和', '地和',
  ];
  const YAKUMAN_MENZEN = ['国士无双', '国士无双十三面', '四暗刻', '四暗刻单骑', '九莲宝灯', '纯正九莲宝灯', '天和', '地和'];
  const YAKUMAN_EXCL = [
    ['国士无双','国士无双十三面'], ['四暗刻','四暗刻单骑'], ['九莲宝灯','纯正九莲宝灯'],
    ['小四喜','大四喜'], ['天和','地和'], ['字一色','绿一色'], ['字一色','清老头'],
    ['字一色','九莲宝灯'], ['字一色','纯正九莲宝灯'], ['绿一色','清老头'],
    ['绿一色','九莲宝灯'], ['绿一色','纯正九莲宝灯'], ['绿一色','大三元'], ['绿一色','小四喜'], ['绿一色','大四喜'],
    ['清老头','九莲宝灯'], ['清老头','纯正九莲宝灯'], ['清老头','大三元'], ['清老头','小四喜'], ['清老头','大四喜'],
    ['九莲宝灯','大三元'], ['九莲宝灯','小四喜'], ['九莲宝灯','大四喜'], ['九莲宝灯','四杠子'],
    ['纯正九莲宝灯','大三元'], ['纯正九莲宝灯','小四喜'], ['纯正九莲宝灯','大四喜'], ['纯正九莲宝灯','四杠子'],
    ['大三元','小四喜'], ['大三元','大四喜'],
  ];
  const kokushi = ['国士无双', '国士无双十三面'];
  for (const a of kokushi) {
    for (const b of YAKUMAN) {
      if (!kokushi.includes(b) && b !== '天和' && b !== '地和') YAKUMAN_EXCL.push([a, b]);
    }
  }

  function yakumanPair(names) {
    return YAKUMAN_EXCL.find(([a, b]) => names.includes(a) && names.includes(b)) || null;
  }

  function fixedFu(names, isTsumo) {
    if (names.includes('七对子')) return 25;
    if (names.includes('平和')) return isTsumo ? 20 : 30;
    return null;
  }

  const api = { YAKU, FU_LIST, OPEN_HAN, MENZEN_ONLY, TSUMO_ONLY, RON_ONLY, YAKUMAN, YAKUMAN_MENZEN, yakumanPair, fixedFu };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YakuRules = api;
})(typeof window !== 'undefined' ? window : globalThis);
