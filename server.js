'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { advanceRound, MAX_HONBA } = require('./src/round');
const { HAND_ID_RE, SettlementError, requireOpenHand, prepareWin, prepareDraw } = require('./src/settlement');
const { loadJson, atomicWrite, createWriteQueue } = require('./src/storage');
const { createAccessPolicy } = require('./src/access');
const { createStateFeed } = require('./src/state-feed');
const { newPlayerId, newRecordId, recoverIds, lineupSeatIds, PLAYER_ID_RE, isRecordId } = require('./src/identity');
const TileCount = require('./public/js/tile-count');

const portSetting = process.env.PORT || '7788';
const PORT = Number(portSetting);
if (!/^\d{1,5}$/.test(portSetting) || PORT < 1 || PORT > 65535) throw new Error('PORT 必须为 1–65535 的整数');
/* 默认只监听本机；非回环仅提供只读图文层，除非明确配置远程控制台。 */
const HOST = process.env.HOST === '[::1]' ? '::1' : process.env.HOST || '127.0.0.1';
const accessPolicy = createAccessPolicy({ host: HOST, port: PORT, env: process.env });
/* 和了 / 流局结算后的自动清屏时长（毫秒），0 = 关闭；可在控制台右上角改 */
const AUTO_CLEAR_MS = 5000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, 'data');                    // 运行时数据：对局状态、选手库、上传头像
const UPLOADS = path.join(DATA, 'uploads');
const STATE_FILE = path.join(DATA, 'state.json');
const ROSTER_FILE = path.join(DATA, 'roster.json');
fs.mkdirSync(UPLOADS, { recursive: true });

const MAX_ACTION_BODY = 256 * 1024;
const MAX_PREVIEW_BODY = 16 * 1024;
const MAX_ROSTER_BODY = 2 * 1024 * 1024;
const MAX_UPLOAD_BODY = 8 * 1024 * 1024;
const MAX_TEXT_NAME = 40;
const MAX_TEXT_TEAM = 60;
const MAX_HISTORY_STEPS = 80;
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_ROSTER_PLAYERS = 500;
const MAX_ROSTER_RECORDS = 300;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const isTile = TileCount.isTile;
const WAIT_TILE_RE = /^(?:[mps][1-9]|z[1-7])$/;
const IMAGE_EXT_RE = /^\.(?:png|jpe?g|webp)$/i;

/* 重置后为空白状态：姓名、队伍、头像、队色全部留空 */
const DEFAULT_PLAYERS = [
  { name: '', team: '', color: null, score: 25000, waits: [] },
  { name: '', team: '', color: null, score: 25000, waits: [] },
  { name: '', team: '', color: null, score: 25000, waits: [] },
  { name: '', team: '', color: null, score: 25000, waits: [] },
];

function newHandId() {
  return crypto.randomBytes(24).toString('base64url');
}

function isRecord(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}


function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, max);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function safeScore(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1e9, Math.max(-1e9, Math.trunc(n)));
}

function safeUploadUrl(raw) {
  if (raw == null || raw === '') return null;
  const clean = String(raw).split(/[?#]/, 1)[0];
  const m = /^\/uploads\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})$/.exec(clean);
  if (!m || !IMAGE_EXT_RE.test(path.extname(m[1]))) return null;
  return '/uploads/' + m[1];
}

function normalizePlayer(pl) {
  const src = isRecord(pl) ? pl : {};
  const waits = Array.isArray(src.waits)
    ? [...new Set(src.waits.filter((t) => typeof t === 'string' && WAIT_TILE_RE.test(t)))].slice(0, 34)
    : [];
  return {
    name: cleanText(src.name, MAX_TEXT_NAME),
    team: cleanText(src.team, MAX_TEXT_TEAM),
    color: COLOR_RE.test(String(src.color || '')) ? String(src.color) : null,
    score: safeScore(src.score, 25000),
    waits,
    id: isRecordId(src.id) ? src.id : null,
    riichi: !!src.riichi,
    avatar: safeUploadUrl(src.avatar),
  };
}

function normalizeResult(result) {
  if (!isRecord(result)) return null;
  if (result.type === 'draw') {
    const tenpai = Array.from({ length: 4 }, (_, i) => !!(Array.isArray(result.tenpai) && result.tenpai[i]));
    const deltas = Array.from({ length: 4 }, (_, i) => safeScore(result.deltas && result.deltas[i], 0));
    return {
      type: 'draw',
      tenpai,
      tenpaiCount: tenpai.filter(Boolean).length,
      deltas,
      total: 0,
      han: 0,
      fu: 0,
      yaku: [],
      honba: clampInt(result.honba, 0, MAX_HONBA, 0),
      pot: clampInt(result.pot, 0, 1e9, 0),
      potAwards: Array.from({ length: 4 }, (_, i) => safeScore(result.potAwards?.[i], 0)),
    };
  }
  if (result.type !== 'win') return null;
  const winner = clampInt(result.winner, 0, 3, 0);
  const isTsumo = !!result.isTsumo;
  const from = isTsumo ? null : clampInt(result.from, 0, 3, 0);
  const dealerIndex = clampInt(result.dealerIndex, 0, 3, 0);
  const deltas = Array.from({ length: 4 }, (_, i) => safeScore(result.deltas && result.deltas[i], 0));
  const payments = Array.isArray(result.payments)
    ? result.payments.slice(0, 4).map((x) => ({
        from: clampInt(x && x.from, 0, 3, 0),
        amount: clampInt(x && x.amount, 0, 1e9, 0),
      }))
    : [];
  const yaku = Array.isArray(result.yaku)
    ? result.yaku.slice(0, 34).map((x) => ({
        name: cleanText(x && x.name, 30),
        han: clampInt(x && x.han, 0, 100, 0),
      }))
    : [];
  return {
    type: 'win',
    winner,
    from,
    isTsumo,
    isDealer: winner === dealerIndex,
    han: clampInt(result.han, 0, 195, 0),
    fu: clampInt(result.fu, 20, 200, 30),
    yaku,
    winTile: isTile(result.winTile) ? result.winTile : null,
    yakuman: !!result.yakuman,
    yakumanMultiplier: clampInt(result.yakumanMultiplier, 1, 20, 1),
    base: clampInt(result.base, 0, 1e9, 0),
    limit: result.limit == null ? null : cleanText(result.limit, 20),
    total: clampInt(result.total, 0, 1e9, 0),
    honba: clampInt(result.honba, 0, 10000, 0),
    dealerIndex,
    pot: clampInt(result.pot, 0, 1e9, 0),
    deltas,
    payments,
    seatWind: ['E', 'S', 'W', 'N'].includes(result.seatWind) ? result.seatWind : 'E',
  };
}

const writes = createWriteQueue();
let stateSaveFailed = false;
let shuttingDown = false;

function queueWrite(work) {
  if (shuttingDown) throw new HttpError(503, '服务正在退出，本次操作未执行', 'SHUTTING_DOWN');
  return writes.run(work);
}

function writeJson(file, value, errorCode, message) {
  return atomicWrite(file, JSON.stringify(value, null, 2)).catch((cause) => {
    throw new HttpError(503, message, errorCode, { cause });
  });
}

function freshState(reserved = new Set()) {
  const taken = new Set(reserved);
  const players = DEFAULT_PLAYERS.map((p) => {
    const id = newPlayerId(taken);
    taken.add(id);
    return { ...p, waits: [], id, riichi: false, avatar: null };
  });
  return {
    players,
    dealerIndex: 0,
    roundWind: 'E',
    roundNum: 1,
    honba: 0,
    kyoutaku: 0,
    doras: [],
    doraStamp: 0,
    logo: null,
    handId: newHandId(),
    autoClear: AUTO_CLEAR_MS,
    clearAt: 0,
    result: null,
    resultStamp: 0,
    finished: false,
    seatWinds: ['E', 'S', 'W', 'N'],
  };
}

function normalizeState(src, reserved = new Set()) {
  const players = src.players.map(normalizePlayer);
  const ids = recoverIds(players.map((p) => p.id), isRecordId, newPlayerId, reserved);
  const st = {
    players: players.map((p, i) => ({ ...p, id: ids[i] })),
    dealerIndex: clampInt(src.dealerIndex, 0, 3, 0),
    roundWind: ['E', 'S'].includes(src.roundWind) ? src.roundWind : 'E',
    roundNum: clampInt(src.roundNum, 1, 4, 1),
    honba: clampInt(src.honba, 0, 10000, 0),
    kyoutaku: clampInt(src.kyoutaku, 0, 10000, 0),
    autoClear: clampInt(src.autoClear, 0, 60000, AUTO_CLEAR_MS),
    logo: safeUploadUrl(src.logo),
    handId: typeof src.handId === 'string' && HAND_ID_RE.test(src.handId) ? src.handId : newHandId(),
    clearAt: clampInt(src.clearAt, 0, Number.MAX_SAFE_INTEGER, 0),
    result: normalizeResult(src.result),
    resultStamp: clampInt(src.resultStamp, 0, Number.MAX_SAFE_INTEGER, 0),
    doraStamp: clampInt(src.doraStamp, 0, Number.MAX_SAFE_INTEGER, 0),
    finished: !!src.finished,
  };
  if (!st.result || st.autoClear === 0) st.clearAt = 0;
  else if (!Object.hasOwn(src, 'clearAt')) st.clearAt = st.resultStamp + st.autoClear;
  else st.clearAt = Math.min(st.clearAt, Date.now() + 60000);
  const rawDoras = Array.isArray(src.doras) ? src.doras : (src.dora ? [src.dora] : []);
  st.doras = rawDoras.filter(isTile).slice(0, 5);
  st.seatWinds = seatWindsFor(st.dealerIndex);
  return st;
}

/* ---------- 选手库（本地 roster.json） ---------- */
function normalizeRoster(src) {
  const r = isRecord(src) ? src : {};
  const rawPlayers = (Array.isArray(r.players) ? r.players : []).slice(0, MAX_ROSTER_PLAYERS);
  const playerIds = recoverIds(rawPlayers.map((p) => p && p.id), isRecordId, (taken) => newRecordId('p', taken));
  const players = rawPlayers.map((p, i) => ({
    id: playerIds[i],
    name: cleanText(p && p.name, MAX_TEXT_NAME),
    team: cleanText(p && p.team, MAX_TEXT_TEAM),
    avatar: safeUploadUrl(p && p.avatar),
    color: COLOR_RE.test(String((p && p.color) || '')) ? String(p.color) : null,
  }));
  const knownPlayers = new Set(playerIds);
  const lineupsRaw = (Array.isArray(r.lineups) ? r.lineups : []).slice(0, MAX_ROSTER_RECORDS);
  const lineupIds = recoverIds(lineupsRaw.map((l) => l && l.id), isRecordId, (taken) => newRecordId('l', taken), knownPlayers);
  const lineups = lineupsRaw.map((l, i) => ({
    id: lineupIds[i],
    name: cleanText(l && l.name, MAX_TEXT_TEAM) || '未命名阵容',
    ids: lineupSeatIds(l && l.ids, knownPlayers),
    at: clampInt(l && l.at, 0, Number.MAX_SAFE_INTEGER, 0),
  }));
  const presetsRaw = (Array.isArray(r.presets) ? r.presets : []).slice(0, MAX_ROSTER_RECORDS);
  const presetIds = recoverIds(presetsRaw.map((g) => g && g.id), isRecordId, (taken) => newRecordId('g', taken), [...knownPlayers, ...lineupIds]);
  const presets = presetsRaw.map((g, i) => ({
    id: presetIds[i],
    name: cleanText(g && g.name, MAX_TEXT_TEAM) || '未命名场况',
    roundWind: ['E', 'S'].includes(g && g.roundWind) ? g.roundWind : 'E',
    roundNum: clampInt(g && g.roundNum, 1, 4, 1),
    honba: clampInt(g && g.honba, 0, 10000, 0),
    kyoutaku: clampInt(g && g.kyoutaku, 0, 10000, 0),
    dealerIndex: clampInt(g && g.dealerIndex, 0, 3, 0),
    at: clampInt(g && g.at, 0, Number.MAX_SAFE_INTEGER, 0),
  }));
  return { players, lineups, presets };
}

const ROSTER_COLORS = ['#8CB63C', '#E8558E', '#1BA8A0', '#F0A32A', '#2C7BC0', '#8B5CF6', '#E24B4A', '#E8C15A'];
const startupIdRepairs = [];

function stageIdRepairs(file, raw, normalized, keys) {
  const repaired = {};
  for (const key of keys) {
    if (!Array.isArray(raw[key])) continue;
    for (const [i, { id }] of normalized[key].entries()) {
      const previous = raw[key][i];
      if (previous?.id === id) continue;
      repaired[key] ??= raw[key].slice();
      repaired[key][i] = { ...(isRecord(previous) ? previous : {}), id };
    }
  }
  // 仅修补标识，不把读取时的其他默认值写回旧格式数据。
  if (Object.keys(repaired).length) startupIdRepairs.push([file, { ...raw, ...repaired }]);
}

function loadRoster() {
  const raw = loadJson(ROSTER_FILE, {});
  if (!isRecord(raw)) throw new Error('roster.json 格式无效，原文件未被覆盖。');
  const loaded = normalizeRoster(raw);
  stageIdRepairs(ROSTER_FILE, raw, loaded, ['players', 'lineups', 'presets']);
  loaded.players.forEach((p, i) => {
    if (!p.color) p.color = ROSTER_COLORS[i % ROSTER_COLORS.length];
  });
  return loaded;
}

let roster = loadRoster();
let state = loadState();

async function commitRoster(candidate) {
  await writeJson(ROSTER_FILE, candidate, 'ROSTER_SAVE_FAILED', '选手库写入失败，本次修改未应用');
  roster = candidate;
}

async function rosterAvatar(url) {
  const safe = safeUploadUrl(url);
  if (!safe) return null;
  try {
    const file = path.join(UPLOADS, path.basename(safe));
    if (!(await fs.promises.stat(file)).isFile()) throw new Error('not a file');
    return safe; // 上传版本只读，共用引用；旧格式文件也不再覆盖或删除。
  } catch (cause) {
    throw new HttpError(422, '找不到选手头像原图，本次修改未应用', 'AVATAR_UNAVAILABLE', { cause });
  }
}
/* ---------- 撤销栈 ----------
 * 一个撤销点 = 一次完整操作，而不是一条内部请求。
 *   整体撤销（一次点到位的操作）：发布和了、流局、下一局 / 连庄、清屏、套用场况预设、
 *     重置全场、听牌保存、换人（资料 + 头像）、套用阵容（四家一起）、上传头像与标志。
 *   逐步撤销（每点一下就是一档）：持点增减、立直切换、宝牌指示牌逐张增删、
 *     本场与供托微调、番数修正、单次文字编辑（姓名 / 队伍 / 队色）。
 * 一次操作里前端会连发多条请求，这些请求带同一个 group，服务端只在组内第一条拍照。
 */
const history = [];
let historyBytes = 0;
let lastGroup = null;

function loadState() {
  const raw = loadJson(STATE_FILE, undefined);
  const reserved = new Set(roster.players.map((player) => player.id));
  if (raw === undefined) return freshState(reserved);
  if (!isRecord(raw) || !Array.isArray(raw.players) || raw.players.length !== 4) {
    throw new Error('state.json 格式无效，原文件未被覆盖。');
  }
  const loaded = normalizeState(raw, reserved);
  stageIdRepairs(STATE_FILE, raw, loaded, ['players']);
  return loaded;
}

function stateForClient() {
  return { ...state, persistence: stateSaveFailed ? 'error' : 'ok' };
}

function overlayStateForClient() {
  const { handId, players, persistence, ...display } = stateForClient();
  return { ...display, players: players.map(({ id, ...player }) => player) };
}

function displayedImageUrls() {
  return [state.logo, ...state.players.map((player) => player.avatar)];
}

async function commitState(candidate, historyChange) {
  candidate.seatWinds = seatWindsFor(candidate.dealerIndex);
  try {
    await writeJson(STATE_FILE, candidate, 'STATE_SAVE_FAILED', '对局写入失败，本次操作未应用；请检查存储后重试');
  } catch (err) {
    if (!stateSaveFailed) {
      stateSaveFailed = true;
      feed.broadcast(); // 只发布上次保存的局面和错误状态，而不是候选局面。
    }
    throw err;
  }
  state = candidate;
  stateSaveFailed = false;
  if (historyChange) {
    if (historyChange.undo) popSnapshot();
    if (historyChange.snapshot) pushSnapshot(historyChange.snapshot);
    lastGroup = historyChange.group;
  }
  scheduleAutoClear();
  feed.broadcast();
}

/* ---------- 结算自动清屏 ----------
 * 发布和了 / 流局后按 state.autoClear 计时，到点只把 result 清掉（等同清屏的画面效果），
 * 不写撤销栈：它是收尾动作，不该占掉一步撤销，也不该被撤销回来。
 * 期间若有新的结算、撤销、清屏、下一局等操作，旧计时器立即作废。 */
let autoClearTimer = null;

function cancelAutoClear() {
  clearTimeout(autoClearTimer);
  autoClearTimer = null;
}

function scheduleAutoClear() {
  cancelAutoClear();
  const deadline = state.clearAt;
  const stamp = state.resultStamp;
  if (!state.result || deadline === 0 || shuttingDown) return;
  const clear = async () => {
    autoClearTimer = null;
    try {
      await queueWrite(async () => {
        if (!state.result || state.clearAt !== deadline || state.resultStamp !== stamp) return;
        const candidate = structuredClone(state);
        actions.clearResult(candidate);
        await commitState(candidate);
      });
    } catch (err) {
      if (shuttingDown) return;
      console.error('[state] 自动清屏未保存:', err.cause || err);
      if (state.result && state.clearAt === deadline && state.resultStamp === stamp && !autoClearTimer) {
        autoClearTimer = setTimeout(clear, 5000);
      }
    }
  };
  autoClearTimer = setTimeout(clear, Math.max(0, deadline - Date.now()));
}

function makeSnapshot(label, json) {
  const bytes = Buffer.byteLength(json);
  return bytes <= MAX_HISTORY_BYTES ? { label: cleanText(label, 60), json, bytes } : null;
}

function pushSnapshot(entry) {
  history.push(entry);
  historyBytes += entry.bytes;
  while (history.length > MAX_HISTORY_STEPS || historyBytes > MAX_HISTORY_BYTES) {
    historyBytes -= history.shift().bytes;
  }
}

function popSnapshot() {
  const previous = history.pop();
  historyBytes -= previous.bytes;
}

/* 撤销点在面板上的名字：前端可用 payload.label 覆盖，否则用这张表 */
const ACTION_LABELS = {
  init: '调整局面',
  applyPreset: '套用场况预设',
  score: '增减持点',
  setScore: '修改持点',
  riichi: '立直',
  unriichi: '取消立直',
  doraAdd: '增加宝牌指示牌',
  doraRemove: '移除宝牌指示牌',
  doraClear: '清空宝牌指示牌',
  dora: '设置宝牌指示牌',
  setWaits: '修改听牌',
  setAvatar: '更换头像',
  setLogo: '更换标志',
  honba: '调整本场',
  kyoutaku: '调整供托',
  nextHand: '下一局',
  win: '发布和了',
  draw: '流局',
  clearResult: '清屏',
  reset: '重置全场',
};

function seatWindsFor(dealerIndex) {
  const base = ['E', 'S', 'W', 'N'];
  const out = [];
  for (let i = 0; i < 4; i++) out.push(base[(i - dealerIndex + 4) % 4]);
  return out;
}

function clearHandDoras(state) {
  state.doras = [];
  state.doraStamp = Date.now();
}

// ---------- SSE ----------
const feed = createStateFeed({ getState: (panel) => panel ? stateForClient() : overlayStateForClient() });

// ---------- actions ----------

function rotateDealer(state) {
  const next = advanceRound(state);
  state.roundWind = next.roundWind;
  state.roundNum = next.roundNum;
  state.dealerIndex = next.dealerIndex;
  state.finished = next.finished;
}

// 动作只修改调用方提供的候选对象，不读取或写入全局对局状态。
const actions = {
  init(state, p) {
    if (Array.isArray(p.players)) {
      p.players.slice(0, 4).forEach((pl, i) => {
        if (!isRecord(pl)) return;
        const cur = state.players[i];
        if (pl.name !== undefined) cur.name = cleanText(pl.name, MAX_TEXT_NAME);
        if (pl.team !== undefined) cur.team = cleanText(pl.team, MAX_TEXT_TEAM);
        if (pl.color !== undefined) {
          cur.color = pl.color === null || pl.color === '' ? null : (COLOR_RE.test(String(pl.color)) ? String(pl.color) : cur.color);
        }
        if (pl.id !== undefined) {
          if (!isRecordId(pl.id) || (!PLAYER_ID_RE.test(pl.id) && !roster.players.some((entry) => entry.id === pl.id))) {
            throw new HttpError(422, '选手标识无效', 'INVALID_PLAYER_ID');
          }
          cur.id = pl.id;
        }
        if (pl.score !== undefined) cur.score = safeScore(pl.score, cur.score);
        if (pl.avatar !== undefined) cur.avatar = safeUploadUrl(pl.avatar);
      });
      const occupied = new Map();
      for (const [seat, player] of state.players.entries()) {
        const other = occupied.get(player.id);
        if (other !== undefined) {
          throw new HttpError(422, `同一选手不能同时占用 ${other + 1} 号位和 ${seat + 1} 号位，本次调整未应用`, 'DUPLICATE_PLAYER_ID');
        }
        occupied.set(player.id, seat);
      }
    }
    const roundWind = ['E', 'S'].includes(p.roundWind) ? p.roundWind : state.roundWind;
    const roundNum = Number.isInteger(p.roundNum) ? clampInt(p.roundNum, 1, 4, state.roundNum) : state.roundNum;
    const dealerIndex = Number.isInteger(p.dealerIndex) ? ((p.dealerIndex % 4) + 4) % 4 : state.dealerIndex;
    const changedRound = roundWind !== state.roundWind || roundNum !== state.roundNum || dealerIndex !== state.dealerIndex;
    Object.assign(state, { roundWind, roundNum, dealerIndex });
    if (Number.isInteger(p.honba)) state.honba = clampInt(p.honba, 0, MAX_HONBA, state.honba);
    if (Number.isInteger(p.kyoutaku)) state.kyoutaku = clampInt(p.kyoutaku, 0, 10000, state.kyoutaku);
    if (changedRound) {
      state.finished = false;
      actions.clearResult(state);
      state.handId = newHandId();
    }
  },

  applyPreset(state, p) {
    const pre = (roster.presets || []).find((x) => x.id === p.id);
    if (!pre) return 'no such preset';
    state.roundWind = ['E', 'S'].includes(pre.roundWind) ? pre.roundWind : state.roundWind;
    state.roundNum = clampInt(pre.roundNum, 1, 4, 1);
    state.honba = clampInt(pre.honba, 0, 10000, 0);
    state.kyoutaku = clampInt(pre.kyoutaku, 0, 10000, 0);
    state.dealerIndex = clampInt(pre.dealerIndex, 0, 3, 0);
    state.players.forEach((pl) => {
      pl.riichi = false;
      pl.waits = [];
    });
    state.doras = [];
    state.result = null;
    state.finished = false;
  },

  score(state, p) {
    const i = clampInt(p.index, 0, 3, -1);
    const pl = state.players[i];
    if (!pl) return 'no such seat';
    const delta = clampInt(p.delta, -1e7, 1e7, 0);
    pl.score = safeScore(pl.score + delta, pl.score);
  },

  setScore(state, p) {
    const i = clampInt(p.index, 0, 3, -1);
    if (!state.players[i]) return 'no such seat';
    state.players[i].score = safeScore(p.value, 0);
  },

  riichi(state, p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (!pl) return 'no such seat';
    if (pl.riichi) return;
    pl.riichi = true;
    pl.score = safeScore(pl.score - 1000, pl.score);
    state.kyoutaku = clampInt(state.kyoutaku + 1, 0, 10000, 0);
  },

  unriichi(state, p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (!pl || !pl.riichi) return;
    pl.riichi = false;
    pl.score = safeScore(pl.score + 1000, pl.score);
    state.kyoutaku = Math.max(0, state.kyoutaku - 1);
  },

  doraAdd(state, p) {
    if (!isTile(p.tile)) return 'invalid tile';
    if (!Array.isArray(state.doras)) state.doras = [];
    if (state.doras.length >= 5) return 'dora limit';
    // 每种牌最多 4 张：已发布的和了牌也计入同一套统计，赤 5 计入本位 5
    const win = state.result && state.result.type === 'win' ? state.result.winTile : null;
    const chk = TileCount.canAddDora({ doras: state.doras, win, tile: p.tile });
    if (!chk.ok) return 'tile limit: ' + TileCount.base(p.tile);
    state.doras.push(p.tile);
    state.doraStamp = Date.now();
  },

  doraRemove(state, p) {
    const i = clampInt(p.index, 0, 4, -1);
    if (i >= 0 && state.doras && state.doras[i]) {
      state.doras.splice(i, 1);
      state.doraStamp = Date.now();
    }
  },

  doraClear(state) {
    clearHandDoras(state);
  },

  dora(state, p) {
    state.doras = isTile(p.tile) ? [p.tile] : [];
    state.doraStamp = Date.now();
  },

  // 听牌：只存牌种（不含赤），最多 34 种
  setWaits(state, p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (!pl) return 'no such seat';
    const list = Array.isArray(p.waits) ? p.waits : [];
    pl.waits = [...new Set(list)]
      .filter((t) => typeof t === 'string' && WAIT_TILE_RE.test(t))
      .slice(0, 34);
  },

  setAvatar(state, p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (pl) pl.avatar = safeUploadUrl(p.url);
  },

  setLogo(state, p) {
    state.logo = safeUploadUrl(p.url);
  },

  honba(state, p) {
    state.honba = clampInt(p.value, 0, 10000, state.honba);
  },

  kyoutaku(state, p) {
    state.kyoutaku = clampInt(p.value, 0, 10000, state.kyoutaku);
  },

  nextHand(state, p) {
    if (p.repeat) {
      state.honba = Math.min(MAX_HONBA, state.honba + 1);
    } else {
      state.honba = 0;
      rotateDealer(state);
    }
    state.players.forEach((pl) => {
      pl.riichi = false;
      pl.waits = [];
    });
    state.doras = [];
    state.result = null;
  },

  win(state, { result, deltas }) {
    state.kyoutaku = 0;
    deltas.forEach((d, i) => (state.players[i].score += d));
    state.players.forEach((pl) => {
      pl.riichi = false;
      pl.waits = [];
    });
    state.result = result;
    state.resultStamp = Math.max(Date.now(), state.resultStamp + 1);
    state.clearAt = state.autoClear ? Date.now() + state.autoClear : 0;

    if (result.isDealer) {
      state.honba = Math.min(MAX_HONBA, state.honba + 1);
    } else {
      state.honba = 0;
      rotateDealer(state);
    }
    state.handId = newHandId();
  },

  draw(state, draw) {
    const { tenpai, tenpaiCount, deltas, pot, potAwards } = draw;
    if (pot > 0) state.kyoutaku = 0;
    deltas.forEach((d, i) => (state.players[i].score += d));
    state.players.forEach((pl) => {
      pl.riichi = false;
      pl.waits = [];
    });
    state.result = {
      type: 'draw',
      tenpai,
      tenpaiCount,
      deltas,
      total: 0,
      han: 0,
      fu: 0,
      yaku: [],
      honba: state.honba,
      pot,
      potAwards,
    };
    state.resultStamp = Math.max(Date.now(), state.resultStamp + 1);
    state.clearAt = state.autoClear ? Date.now() + state.autoClear : 0;

    // 任何未结束半庄的流局都累加本场；仅亲家未听时轮庄。
    Object.assign(state, draw.next);
    state.handId = newHandId();
    clearHandDoras(state);
  },

  autoClear(state, p) {
    state.autoClear = clampInt(p.ms, 0, 60000, state.autoClear);
    state.clearAt = state.result && state.autoClear ? Date.now() + state.autoClear : 0;
  },

  clearResult(target) {
    target.result = null;
    target.clearAt = 0;
    // 清屏不改变当前局标识；允许撤销回到当前局的未结算状态。
    target.players.forEach((pl) => (pl.waits = []));
    clearHandDoras(target);
  },

  finish(state) {
    state.finished = true;
  },
};

function restoreSnapshot(entry, before) {
  const candidate = JSON.parse(entry.json);
  // 非换局编辑的撤销不改变局标识；换局撤销生成新标识，拒绝旧发布的重试。
  if (candidate.handId !== before.handId) candidate.handId = newHandId();
  candidate.autoClear = before.autoClear;
  candidate.clearAt = candidate.result && before.autoClear
    ? Math.min(candidate.clearAt || candidate.resultStamp + before.autoClear, Date.now() + 60000)
    : 0;
  return candidate;
}

function actionRejection(note) {
  const text = String(note);
  if (text === 'no such seat') return ['SEAT_NOT_FOUND', '座位不存在', 422];
  if (text === 'no such discarder') return ['DISCARDER_INVALID', '放铳者无效', 422];
  if (text === 'invalid tile') return ['INVALID_TILE', '牌面无效', 422];
  if (text === 'dora limit') return ['DORA_LIMIT', '宝牌指示牌最多 5 张', 422];
  if (text.startsWith('tile limit')) return ['TILE_LIMIT', '牌张数量超过 4 张上限', 422];
  if (text === 'no such preset') return ['PRESET_NOT_FOUND', '场况预设不存在', 404];
  if (text === 'nothing to undo') return ['NOTHING_TO_UNDO', '没有可撤销的操作', 409];
  return ['ACTION_REJECTED', text, 422];
}


// ---------- server ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, message, code = `HTTP_${status}`, options) {
    super(message, options);
    this.status = status;
    this.code = code;
  }
}

function securityHeaders(extra) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...extra,
  };
}

function sendJson(res, status, obj, extra) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, securityHeaders({
    'Content-Type': MIME['.json'],
    'Cache-Control': 'no-store',
    ...(extra || {}),
  }));
  res.end(JSON.stringify(obj));
}

function fail(res, status, message, code = `HTTP_${status}`) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  sendJson(res, status, { ok: false, code, error: message, requestId: res.getHeader('X-Request-Id') });
}

const { loopbackBind: LOOPBACK_BIND, panelOrigin: PANEL_ORIGIN } = accessPolicy;

function servePanelOnly(res, access) {
  if (access.panel) return true;
  const status = access.challenge ? 401 : 403;
  const code = access.challenge ? 'PANEL_AUTH_REQUIRED' : 'PANEL_FORBIDDEN';
  const message = access.challenge ? '需要远程控制台凭据' : '该入口不提供控制台访问';
  const headers = access.challenge ? { 'WWW-Authenticate': 'Basic realm="Zhibo Panel"' } : undefined;
  sendJson(res, status, { ok: false, code, error: message, requestId: res.getHeader('X-Request-Id') }, headers);
  return false;
}

const rateBuckets = new Map();
function withinRateLimit(req) {
  const key = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > 10000) {
    rateBuckets.set(key, { start: now, count: 1 });
    return true;
  }
  bucket.count += 1;
  if (rateBuckets.size > 1000) {
    for (const [k, v] of rateBuckets) if (now - v.start > 10000) rateBuckets.delete(k);
  }
  return bucket.count <= 300;
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(new HttpError(413, 'payload too large'));
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        req.removeAllListeners('data');
        req.resume();
        finish(reject, new HttpError(413, 'payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        if (!isRecord(parsed)) throw new Error('object required');
        finish(resolve, parsed);
      } catch (e) {
        finish(reject, new HttpError(400, 'bad json'));
      }
    });
    req.on('error', () => finish(reject, new HttpError(400, 'request aborted')));
  });
}

function imageMatches(buffer, ext) {
  if (!buffer || !buffer.length) return false;
  if (ext === 'png') {
    return buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (ext === 'jpg') {
    return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (ext === 'webp') {
    return buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  }
  return false;
}

function htmlWithNonce(html, nonce) {
  return html
    .replace(/__CSP_NONCE__/g, nonce)
    .replace(/<script(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`);
}

async function serveHtml(res, filePath) {
  const html = await fs.promises.readFile(filePath, 'utf8');
  const nonce = crypto.randomBytes(16).toString('base64');
  const body = htmlWithNonce(html, nonce);
  res.writeHead(200, securityHeaders({
    'Content-Type': MIME['.html'],
    'Cache-Control': 'no-store',
    'Content-Security-Policy': [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'self'",
    ].join('; '),
  }));
  res.end(body);
}

async function serveStatic(req, res, pathname, access) {
  const isUpload = pathname.startsWith('/uploads/');
  const rel = pathname.slice(isUpload ? '/uploads/'.length : 1);
  const baseDir = isUpload ? UPLOADS : PUBLIC;
  if (isUpload) {
    const asset = safeUploadUrl(pathname);
    if (!asset || asset !== pathname) {
      res.writeHead(404);
      res.end('404');
      return;
    }
    if (!access.panel && !displayedImageUrls().includes(asset)) {
      res.writeHead(404, securityHeaders({ 'Cache-Control': 'no-store' }));
      res.end('404');
      return;
    }
  }
  const filePath = path.resolve(baseDir, rel);
  const relative = path.relative(baseDir, filePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }

  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404);
    res.end('404');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') {
    await serveHtml(res, filePath);
    return;
  }

  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = securityHeaders({
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isUpload ? 'private, no-cache'
      : pathname.startsWith('/assets/') || ext === '.js' || ext === '.css' ? 'no-cache' : 'no-store',
    ETag: etag,
  });
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.destroy();
  });
  stream.pipe(res);
}

async function updateState(payload) {
  const type = payload && payload.type;
  if (type === 'undo') {
    const previous = history.at(-1);
    if (!previous) throw new HttpError(409, '没有可撤销的操作', 'NOTHING_TO_UNDO');
    const candidate = restoreSnapshot(previous, state);
    await commitState(candidate, { undo: true, group: null });
    return { state: candidate, note: 'undone:' + previous.label };
  }
  if (typeof type !== 'string' || (!Object.hasOwn(actions, type) && type !== 'reset')) {
    throw new HttpError(400, '无法识别的操作', 'UNKNOWN_ACTION');
  }
  const input = isRecord(payload.payload) ? payload.payload : payload;
  let prepared = input;
  if (type === 'win') prepared = prepareWin(state, input);
  else if (type === 'draw') prepared = prepareDraw(state, input);
  else if (type === 'nextHand') {
    requireOpenHand(state, input.handId);
    if (typeof input.repeat !== 'boolean') throw new HttpError(422, '无效的连庄选项', 'INVALID_REPEAT');
  }
  const standalone = ['win', 'draw', 'nextHand', 'reset', 'clearResult', 'applyPreset'].includes(type);
  const group = !standalone && typeof payload.group === 'string' ? cleanText(payload.group, 64) || null : null;
  const reserved = type === 'reset' ? new Set([...roster.players, ...state.players].map((p) => p.id)) : null;
  const candidate = type === 'reset' ? freshState(reserved) : structuredClone(state);
  const note = type === 'reset' ? undefined : actions[type](candidate, prepared);
  if (note) {
    const [code, message, status] = actionRejection(note);
    throw new HttpError(status, message, code);
  }
  if (type === 'nextHand' || type === 'applyPreset') {
    candidate.handId = newHandId();
    candidate.clearAt = 0;
  }
  const beforeJson = JSON.stringify(state);
  const changed = beforeJson !== JSON.stringify(candidate);
  if (!changed && !stateSaveFailed) return { state };
  const label = typeof payload.label === 'string' ? payload.label : ACTION_LABELS[type] || '';
  const historyChange = type === 'autoClear' || !changed ? null : {
    group,
    snapshot: group === null || group !== lastGroup ? makeSnapshot(label, beforeJson) : null,
  };
  if (historyChange && !historyChange.snapshot && (group === null || group !== lastGroup)) {
    throw new HttpError(413, '撤销记录过大，本次操作未应用', 'HISTORY_TOO_LARGE');
  }
  await commitState(candidate, historyChange);
  return { state: candidate };
}

async function storeImage(file, buffer) {
  try {
    try {
      const current = await fs.promises.readFile(file);
      if (!current.equals(buffer)) throw new Error('image content does not match version');
      return;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    await atomicWrite(file, buffer);
  } catch (cause) {
    throw new HttpError(503, '图片写入失败，本次操作未应用', 'IMAGE_SAVE_FAILED', { cause });
  }
}

async function updateImage({ kind, index, ext, buffer }) {
  const logo = kind === 'logo';
  const base = logo ? 'logo' : `avatar${index}`;
  const file = `${base}-${crypto.createHash('sha256').update(buffer).digest('hex')}.${ext}`;
  const url = `/uploads/${file}`;
  await storeImage(path.join(UPLOADS, file), buffer);
  const previous = logo ? state.logo : state.players[index].avatar;
  if (url === previous && !stateSaveFailed) return url;
  const candidate = structuredClone(state);
  if (logo) candidate.logo = url;
  else candidate.players[index].avatar = url;
  await commitState(candidate, url === previous ? null : {
    group: null,
    snapshot: makeSnapshot(logo ? '更换标志' : '更换头像', JSON.stringify(state)),
  });
  return url;
}

async function updateRoster(action, p) {
  const candidate = structuredClone(roster);
  const { players, lineups, presets } = candidate;
  const result = { ok: true, roster: candidate };
  switch (action) {
    case 'save-player': {
      const name = cleanText(p.name, MAX_TEXT_NAME).trim();
      if (!name) throw new HttpError(400, '请输入选手姓名', 'NAME_REQUIRED');
      let id = String(p.id || '');
      const i = players.findIndex((x) => x.id === id);
      if (i < 0 && players.length >= MAX_ROSTER_PLAYERS) throw new HttpError(422, '选手库已达人数上限', 'ROSTER_LIMIT');
      const currentIds = state.players.map((player) => player.id);
      if (i < 0 && !PLAYER_ID_RE.test(id) && !currentIds.includes(id)) {
        id = newPlayerId(new Set([...players.map((x) => x.id), ...currentIds]));
      }
      const rec = {
        id, name,
        team: cleanText(p.team, MAX_TEXT_TEAM).trim(),
        avatar: p.avatar === undefined ? (players[i]?.avatar ?? null) : await rosterAvatar(p.avatar),
        color: COLOR_RE.test(String(p.color || '')) ? String(p.color) : players[i]?.color || '#8CB63C',
      };
      if (i >= 0) players[i] = rec;
      else players.push(rec);
      result.player = rec;
      break;
    }
    case 'delete-player': {
      const id = String(p.id || '');
      candidate.players = players.filter((x) => x.id !== id);
      candidate.lineups = lineups.map((l) => ({ ...l, ids: l.ids.map((x) => x === id ? null : x) }));
      break;
    }
    case 'save-lineup': {
      const i = lineups.findIndex((x) => x.id === p.id);
      if (i < 0 && lineups.length >= MAX_ROSTER_RECORDS) throw new HttpError(422, '阵容已达数量上限', 'ROSTER_LIMIT');
      const ids = lineupSeatIds(p.ids, new Set(players.map((x) => x.id)));
      if (!ids.some(Boolean)) throw new HttpError(422, '阵容中没有仍在库中的选手，请刷新选手库后重试', 'LINEUP_EMPTY');
      if (Array.isArray(p.ids) && ids.some((id, k) => id === null && p.ids[k] != null)) {
        throw new HttpError(422, '阵容包含已移除或重复的选手，本次保存未应用', 'LINEUP_INVALID');
      }
      const rec = {
        id: i >= 0 ? lineups[i].id : newRecordId('l', new Set([...players, ...lineups, ...presets].map((x) => x.id))),
        name: cleanText(p.name, MAX_TEXT_TEAM).trim() || '未命名阵容',
        ids,
        at: Date.now(),
      };
      if (i >= 0) lineups[i] = rec;
      else lineups.unshift(rec);
      result.lineup = rec;
      break;
    }
    case 'save-preset': {
      const name = cleanText(p.name, MAX_TEXT_TEAM).trim();
      if (!name) throw new HttpError(400, '请输入预设名称', 'NAME_REQUIRED');
      const i = presets.findIndex((x) => x.id === p.id);
      if (i < 0 && presets.length >= MAX_ROSTER_RECORDS) throw new HttpError(422, '场况预设已达数量上限', 'ROSTER_LIMIT');
      const rec = {
        id: i >= 0 ? presets[i].id : newRecordId('g', new Set([...players.map((x) => x.id), ...lineups.map((x) => x.id), ...presets.map((x) => x.id)])), name,
        roundWind: ['E', 'S'].includes(p.roundWind) ? p.roundWind : 'E',
        roundNum: clampInt(p.roundNum, 1, 4, 1),
        honba: clampInt(p.honba, 0, MAX_HONBA, 0),
        kyoutaku: clampInt(p.kyoutaku, 0, 10000, 0),
        dealerIndex: clampInt(p.dealerIndex, 0, 3, 0),
        at: Date.now(),
      };
      if (i >= 0) presets[i] = rec;
      else presets.unshift(rec);
      result.preset = rec;
      break;
    }
    case 'delete-preset':
      candidate.presets = presets.filter((x) => x.id !== p.id);
      break;
    case 'delete-lineup':
      candidate.lineups = lineups.filter((x) => x.id !== p.id);
      break;
    default:
      throw new HttpError(400, '无法识别的选手库操作', 'UNKNOWN_ROSTER_ACTION');
  }
  await commitRoster(candidate);
  return result;
}

async function handleRequest(req, res) {
  if (shuttingDown) {
    res.setHeader('Connection', 'close');
    throw new HttpError(503, '服务正在退出，本次操作未执行', 'SHUTTING_DOWN');
  }
  const access = accessPolicy.requestAccess(req);
  if (!access) {
    fail(res, 403, '不允许访问该服务地址', 'HOST_NOT_ALLOWED');
    return;
  }

  if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
    throw new HttpError(400, '无效的请求路径', 'INVALID_PATH');
  }
  const url = new URL(req.url, 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, '无效的请求路径', 'INVALID_PATH');
  }
  if (/[\\\u0000-\u001f\u007f]/.test(pathname) || pathname.split('/').some((part) => part === '.' || part === '..')) {
    throw new HttpError(400, '无效的请求路径', 'INVALID_PATH');
  }
  const isRead = req.method === 'GET' || req.method === 'HEAD';
  const panelEvents = pathname === '/events' && url.searchParams.get('view') === 'panel';
  const panelRoute = ['/', '/panel', '/panel.html', '/api/state', '/api/roster'].includes(pathname)
    || pathname.startsWith('/api/roster/') || panelEvents
    || (pathname.startsWith('/api/') && !isRead);
  if ((pathname === '/events' || pathname.startsWith('/api/')) && !access.sameOrigin) {
    fail(res, 403, '跨源请求被拒绝', 'ORIGIN_NOT_ALLOWED');
    return;
  }
  if (panelRoute && !servePanelOnly(res, access)) return;

  // SSE：图文层默认只收显示数据，控制台流另行验证授权。
  if (pathname === '/events' && req.method === 'GET') {
    if (!feed.subscribe(res, panelEvents, securityHeaders({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    }))) {
      fail(res, 503, 'too many event clients');
    }
    return;
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    sendJson(res, 200, stateForClient());
    return;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/')) {
    if (req.headers['x-zhibo-client'] !== 'panel') {
      fail(res, 403, '缺少控制台请求标记', 'PANEL_CLIENT_REQUIRED');
      return;
    }
    if (String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      fail(res, 415, 'application/json required');
      return;
    }
    if (!withinRateLimit(req)) {
      fail(res, 429, 'too many requests');
      return;
    }
  }

  if (pathname === '/api/preview' && req.method === 'POST') {
    const p = await readJsonBody(req, MAX_PREVIEW_BODY);
    sendJson(res, 200, { ok: true, ...prepareWin(state, p) });
    return;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    const p = await readJsonBody(req, MAX_UPLOAD_BODY);
    const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(p.dataUrl || ''));
    if (!m) throw new HttpError(400, '仅支持 PNG、JPEG 或 WebP 图片', 'INVALID_IMAGE');
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const buffer = Buffer.from(m[2], 'base64');
    if (!buffer.length || buffer.length > 6 * 1024 * 1024 || !imageMatches(buffer, ext)) {
      throw new HttpError(400, '图片格式或大小无效', 'INVALID_IMAGE');
    }
    const { kind, index } = p;
    if (kind !== 'logo' && (kind !== 'avatar' || !Number.isInteger(index) || index < 0 || index > 3)) {
      throw new HttpError(400, '头像座位无效', 'INVALID_AVATAR_SEAT');
    }
    const url = await queueWrite(() => updateImage({ kind, index, ext, buffer }));
    sendJson(res, 200, { ok: true, url });
    return;
  }

  if (pathname === '/api/roster' && req.method === 'GET') {
    sendJson(res, 200, roster);
    return;
  }

  if (pathname.startsWith('/api/roster/') && req.method === 'POST') {
    const p = await readJsonBody(req, MAX_ROSTER_BODY);
    const action = pathname.slice('/api/roster/'.length);
    const saved = await queueWrite(() => updateRoster(action, p));
    sendJson(res, 200, saved);
    return;
  }

  if (pathname === '/api/action' && req.method === 'POST') {
    const payload = await readJsonBody(req, MAX_ACTION_BODY);
    const { state: saved, note } = await queueWrite(() => updateState(payload));
    sendJson(res, 200, { ok: true, note, state: saved });
    return;
  }

  if (!isRead) {
    sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '不支持此请求方法', requestId: res.getHeader('X-Request-Id') }, { Allow: 'GET, HEAD' });
    return;
  }
  if (pathname.startsWith('/api/') || pathname === '/events') {
    fail(res, 404, '接口不存在', 'NOT_FOUND');
    return;
  }
  // 静态资源使用明确路由前缀，不从平台文件名推导控制台权限。
  let target = pathname;
  if (pathname === '/' || pathname === '/panel' || pathname === '/panel.html') target = '/panel.html';
  else if (pathname === '/overlay' || pathname === '/overlay.html') target = '/overlay.html';
  else if (pathname === '/favicon.ico') target = '/assets/favicon.svg';
  else if (pathname === '/circle-mask/' || pathname === '/circle-mask/index.html') target = '/circle-mask/index.html';
  else if (!/^\/(?:assets|css|js|uploads)\/[A-Za-z0-9_-][A-Za-z0-9_./-]*\.(?:js|css|png|jpe?g|webp|svg|ico)$/.test(pathname)) {
    fail(res, 404, '资源不存在', 'NOT_FOUND');
    return;
  }
  await serveStatic(req, res, target, access);
}

const server = http.createServer((req, res) => {
  const requestId = crypto.randomUUID();
  res.setHeader('X-Request-Id', requestId);
  handleRequest(req, res).catch((err) => {
    const known = err instanceof HttpError || err instanceof SettlementError;
    const status = known ? err.status : 500;
    if (status >= 500) console.error(`[http] ${requestId}:`, err);
    fail(res, status, known ? err.message : '服务出错，本次操作未确认', known ? err.code : 'INTERNAL_ERROR');
  });
});
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 100;
server.maxConnections = 200;
server.on('clientError', (err, socket) => {
  if (!socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  cancelAutoClear();
  const closed = new Promise((resolve) => server.close(resolve));
  feed.close();
  // 先允许已入队操作完成和回执，再给仍占用连接的客户端留有限时间。
  void writes.idle().then(async () => {
    server.closeIdleConnections?.();
    const timer = setTimeout(() => server.closeAllConnections?.(), 5000);
    try { await closed; } finally { clearTimeout(timer); }
  }).catch((err) => {
    console.error('[server] 正常退出失败:', err);
    process.exitCode = 1;
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

async function start() {
  for (const [file, repaired] of startupIdRepairs) {
    await writeJson(file, repaired, 'ID_REPAIR_FAILED', `无法保存 ${path.basename(file)} 的标识修复，服务未启动`);
  }
  startupIdRepairs.length = 0;
  if (shuttingDown) return;
  server.listen(PORT, HOST, () => {
    console.log(`\n  日麻直播记谱系统已启动`);
    const bind = HOST.includes(':') ? `[${HOST}]` : HOST;
    console.log(`  监听:    ${bind}:${PORT}`);
    if (PANEL_ORIGIN) {
      console.log(`  控制台:  ${PANEL_ORIGIN}/panel（经受信任的 HTTPS 代理）`);
    } else if (LOOPBACK_BIND) {
      console.log(`  控制台:  http://${bind}:${PORT}/panel`);
    } else {
      console.log('  控制台:  未启用（本实例仅提供只读图文层）');
    }
    if (LOOPBACK_BIND) console.log(`  图文层:  http://${bind}:${PORT}/overlay   (OBS 浏览器源)`);
    else console.log('  图文层:  请使用已配置的允许主机访问 /overlay');
    scheduleAutoClear();
  });
}
start().catch((err) => {
  console.error('[server]', err);
  process.exitCode = 1;
});
