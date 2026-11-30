'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { computeWin } = require('./src/scoring');
const TileCount = require('./public/js/tile-count');

const PORT = Math.max(1, Math.min(65535, Number(process.env.PORT) || 7788));
/* 默认只监听本机。确需局域网访问时显式设置 HOST，并自行承担访问控制责任。 */
const HOST = process.env.HOST || '127.0.0.1';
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
const MAX_SSE_CLIENTS = 32;
const MAX_SSE_BUFFER = 1024 * 1024;
const PLAYER_ID_RE = /^p[23456789abcdefghjkmnpqrstuvwxyz]{6}$/;
const ROSTER_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TILE_RE = /^(?:[mps][1-9]r?|z[1-7])$/;
const WAIT_TILE_RE = /^(?:[mps][1-9]|z[1-7])$/;
const IMAGE_EXT_RE = /^\.(?:png|jpe?g|webp)$/i;

/* 重置后为空白状态：姓名、队伍、头像、队色全部留空 */
const DEFAULT_PLAYERS = [
  { name: '', team: '', color: null, score: 25000, waits: [] },
  { name: '', team: '', color: null, score: 25000, waits: [] },
  { name: '', team: '', color: null, score: 25000, waits: [] },
  { name: '', team: '', color: null, score: 25000, waits: [] },
];

/* 选手唯一 ID：p + 6 位，剔除 0/1/i/l/o 等易混字符，便于肉眼辨识 */
const ID_CHARS = '23456789abcdefghjkmnpqrstuvwxyz';
function newPlayerId() {
  let out = 'p';
  for (let k = 0; k < 6; k++) out += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  return out;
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

function isTile(value) {
  if (typeof value !== 'string' || !TILE_RE.test(value)) return false;
  return !value.endsWith('r') || value[1] === '5';
}

function safeUploadUrl(raw) {
  if (raw == null || raw === '') return null;
  const clean = String(raw).split(/[?#]/, 1)[0];
  const m = /^\/uploads\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})$/.exec(clean);
  if (!m || !IMAGE_EXT_RE.test(path.extname(m[1]))) return null;
  return '/uploads/' + m[1];
}

function normalizePlayer(pl, index) {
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
    id: PLAYER_ID_RE.test(String(src.id || '')) ? String(src.id) : newPlayerId(),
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
      honba: clampInt(result.honba, 0, 10000, 0),
    };
  }
  if (result.type !== 'win') return null;
  const winner = clampInt(result.winner, 0, 3, 0);
  const from = clampInt(result.from, 0, 3, 0);
  const deltas = Array.from({ length: 4 }, (_, i) => safeScore(result.deltas && result.deltas[i], 0));
  const payments = Array.isArray(result.payments)
    ? result.payments.slice(0, 4).map((x) => ({
        from: clampInt(x && x.from, 0, 3, 0),
        amount: clampInt(x && x.amount, 0, 1e9, 0),
      }))
    : [];
  const yaku = Array.isArray(result.yaku)
    ? result.yaku.slice(0, 30).map((x) => ({
        name: cleanText(x && x.name, 30),
        han: clampInt(x && x.han, 0, 100, 0),
      }))
    : [];
  return {
    type: 'win',
    winner,
    from,
    isTsumo: !!result.isTsumo,
    han: clampInt(result.han, 0, 100, 0),
    fu: clampInt(result.fu, 20, 200, 30),
    yaku,
    winTile: isTile(result.winTile) ? result.winTile : null,
    yakuman: !!result.yakuman,
    yakumanMultiplier: clampInt(result.yakumanMultiplier, 1, 20, 1),
    base: clampInt(result.base, 0, 1e9, 0),
    limit: result.limit == null ? null : cleanText(result.limit, 20),
    total: clampInt(result.total, 0, 1e9, 0),
    honba: clampInt(result.honba, 0, 10000, 0),
    dealerIndex: clampInt(result.dealerIndex, 0, 3, 0),
    pot: clampInt(result.pot, 0, 1e9, 0),
    deltas,
    payments,
    seatWind: ['E', 'S', 'W', 'N'].includes(result.seatWind) ? result.seatWind : 'E',
  };
}

async function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.promises.writeFile(tmp, data, { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } catch (err) {
    fs.promises.unlink(tmp).catch(() => {});
    throw err;
  }
}

function freshState() {
  return {
    players: DEFAULT_PLAYERS.map((p) => ({ ...p, id: newPlayerId(), riichi: false, avatar: null })),
    dealerIndex: 0,
    roundWind: 'E',
    roundNum: 1,
    honba: 0,
    kyoutaku: 0,
    doras: [],
    doraStamp: 0,
    logo: null,
    autoClear: AUTO_CLEAR_MS,
    result: null,
    resultStamp: 0,
    finished: false,
    seatWinds: ['E', 'S', 'W', 'N'],
  };
}

function normalizeState(src, fallback) {
  if (!isRecord(src)) return fallback || freshState();
  const base = freshState();
  const playersOk = Array.isArray(src.players) && src.players.length === 4;
  if (!playersOk) return fallback || freshState();
  const st = {
    ...base,
    players: src.players.map((p, i) => normalizePlayer(p, i)),
    dealerIndex: clampInt(src.dealerIndex, 0, 3, 0),
    roundWind: ['E', 'S'].includes(src.roundWind) ? src.roundWind : 'E',
    roundNum: clampInt(src.roundNum, 1, 4, 1),
    honba: clampInt(src.honba, 0, 10000, 0),
    kyoutaku: clampInt(src.kyoutaku, 0, 10000, 0),
    autoClear: clampInt(src.autoClear, 0, 60000, AUTO_CLEAR_MS),
    logo: safeUploadUrl(src.logo),
    result: normalizeResult(src.result),
    resultStamp: clampInt(src.resultStamp, 0, Number.MAX_SAFE_INTEGER, 0),
    doraStamp: clampInt(src.doraStamp, 0, Number.MAX_SAFE_INTEGER, 0),
    finished: !!src.finished,
  };
  const rawDoras = Array.isArray(src.doras) ? src.doras : (src.dora ? [src.dora] : []);
  st.doras = rawDoras.filter(isTile).slice(0, 5);
  st.seatWinds = seatWindsFor(st.dealerIndex);
  return st;
}

let state = loadState();

/* ---------- 选手库（本地 roster.json） ---------- */
function normalizeRoster(src) {
  const r = isRecord(src) ? src : {};
  const safeId = (id, prefix) => (/^[A-Za-z0-9_-]{1,40}$/.test(String(id || ''))
    ? String(id)
    : prefix + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'));
  const players = (Array.isArray(r.players) ? r.players : []).slice(0, 500).map((p) => ({
    id: safeId(p && p.id, 'p'),
    name: cleanText(p && p.name, MAX_TEXT_NAME),
    team: cleanText(p && p.team, MAX_TEXT_TEAM),
    avatar: safeUploadUrl(p && p.avatar),
    color: COLOR_RE.test(String((p && p.color) || '')) ? String(p.color) : null,
  }));
  const playerIds = new Set(players.map((p) => p.id));
  const lineups = (Array.isArray(r.lineups) ? r.lineups : []).slice(0, 300).map((l) => ({
    id: safeId(l && l.id, 'l'),
    name: cleanText(l && l.name, MAX_TEXT_TEAM) || '未命名阵容',
    ids: Array.from({ length: 4 }, (_, i) => {
      const id = Array.isArray(l && l.ids) ? l.ids[i] : null;
      return playerIds.has(id) ? id : null;
    }),
    at: clampInt(l && l.at, 0, Number.MAX_SAFE_INTEGER, 0),
  }));
  const presets = (Array.isArray(r.presets) ? r.presets : []).slice(0, 300).map((g) => ({
    id: safeId(g && g.id, 'g'),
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

function loadRoster() {
  try {
    return normalizeRoster(JSON.parse(fs.readFileSync(ROSTER_FILE, 'utf8')));
  } catch (e) {
    return { players: [], lineups: [], presets: [] };
  }
}
let roster = loadRoster();

/* 旧记录没有 color 字段时按顺序回填，保证调出来的选手带颜色 */
const ROSTER_COLORS = ['#8CB63C', '#E8558E', '#1BA8A0', '#F0A32A', '#2C7BC0', '#8B5CF6', '#E24B4A', '#E8C15A'];
let rosterWrite = Promise.resolve();

(function migrateRosterColors() {
  let touched = false;
  roster.players.forEach((p, i) => {
    if (!p.color) {
      p.color = ROSTER_COLORS[i % ROSTER_COLORS.length];
      touched = true;
    }
  });
  if (touched) saveRoster().catch((e) => console.error('[roster] save failed:', e.message));
})();

function saveRoster() {
  const json = JSON.stringify(roster, null, 2);
  rosterWrite = rosterWrite
    .catch(() => {})
    .then(() => atomicWrite(ROSTER_FILE, json))
    .catch((e) => console.error('[roster] save failed:', e.message));
  return rosterWrite;
}

async function rosterAvatar(url, id) {
  const safe = safeUploadUrl(url);
  if (!safe || !ROSTER_ID_RE.test(String(id))) return null;
  const name = path.basename(safe);
  if (name.startsWith('roster-')) return safe;
  const ext = path.extname(name).toLowerCase();
  if (!IMAGE_EXT_RE.test(ext)) return null;
  const src = path.join(UPLOADS, name);
  if (path.dirname(src) !== UPLOADS) return null;
  try {
    await fs.promises.access(src, fs.constants.R_OK);
    const dstName = `roster-${id}${ext}`;
    await fs.promises.copyFile(src, path.join(UPLOADS, dstName));
    return '/uploads/' + dstName;
  } catch (e) {
    return null;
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
let saveTimer = null;
let stateWrite = Promise.resolve();

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    return normalizeState(JSON.parse(raw), freshState());
  } catch (e) {
    return freshState();
  }
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const json = JSON.stringify(state, null, 2);
    stateWrite = stateWrite
      .catch(() => {})
      .then(() => atomicWrite(STATE_FILE, json))
      .catch((err) => console.error('[state] save failed:', err.message));
  }, 250);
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
  const ms = Number(state.autoClear) || 0;
  if (!state.result || ms <= 0) return;
  const stamp = state.resultStamp;
  autoClearTimer = setTimeout(() => {
    autoClearTimer = null;
    // 计时期间画面已被换掉（新结算 / 清屏 / 撤销）就不要再动
    if (!state.result || state.resultStamp !== stamp) return;
    state.result = null;
    // 本手收尾：与手动清屏一致清掉宝牌
    clearHandDoras();
    refresh();
  }, ms);
}

function trimHistory() {
  while (history.length > MAX_HISTORY_STEPS || historyBytes > MAX_HISTORY_BYTES) {
    const old = history.shift();
    if (!old) break;
    historyBytes -= Buffer.byteLength(old.json);
  }
}

function snapshot(label) {
  const json = JSON.stringify(state);
  const bytes = Buffer.byteLength(json);
  if (bytes > MAX_HISTORY_BYTES) return false;
  history.push({ label: cleanText(label, 60), json });
  historyBytes += bytes;
  trimHistory();
  return true;
}

function discardSnapshot(took) {
  if (!took) return;
  const last = history.pop();
  if (last) historyBytes = Math.max(0, historyBytes - Buffer.byteLength(last.json));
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

function refresh() {
  state.seatWinds = seatWindsFor(state.dealerIndex);
  persist();
  broadcast();
}

function clearHandDoras() {
  state.doras = [];
  state.doraStamp = Date.now();
}

// ---------- SSE ----------
const clients = new Set();

function broadcast() {
  const payload = `data: ${JSON.stringify(state)}\n\n`;
  const bytes = Buffer.byteLength(payload);
  for (const res of clients) {
    if (res.destroyed || res.writableEnded) {
      clients.delete(res);
      continue;
    }
    /* 慢客户端不允许无限堆积内存：超过 1 MB 未发送就断开，页面会自动重连。 */
    if (res.writableLength + bytes > MAX_SSE_BUFFER) {
      clients.delete(res);
      res.destroy();
      continue;
    }
    try {
      res.write(payload);
    } catch (e) {
      clients.delete(res);
      res.destroy();
    }
  }
}

// ---------- actions ----------
const RED = '#E24B4A';

function rotateDealer() {
  state.dealerIndex = (state.dealerIndex + 1) % 4;
  state.roundNum += 1;
  if (state.roundNum > 4) {
    state.roundNum = 1;
    if (state.roundWind === 'E') state.roundWind = 'S';
    else state.finished = true;
  }
}

const actions = {
  init(p) {
    if (Array.isArray(p.players)) {
      p.players.slice(0, 4).forEach((pl, i) => {
        if (!isRecord(pl)) return;
        const cur = state.players[i];
        if (pl.name !== undefined) cur.name = cleanText(pl.name, MAX_TEXT_NAME);
        if (pl.team !== undefined) cur.team = cleanText(pl.team, MAX_TEXT_TEAM);
        if (pl.color !== undefined) {
          cur.color = pl.color === null || pl.color === '' ? null : (COLOR_RE.test(String(pl.color)) ? String(pl.color) : cur.color);
        }
        if (PLAYER_ID_RE.test(String(pl.id || ''))) cur.id = String(pl.id);
        if (pl.score !== undefined) cur.score = safeScore(pl.score, cur.score);
      });
    }
    if (['E', 'S'].includes(p.roundWind)) state.roundWind = p.roundWind;
    if (Number.isInteger(p.roundNum)) state.roundNum = clampInt(p.roundNum, 1, 4, state.roundNum);
    if (Number.isInteger(p.dealerIndex)) state.dealerIndex = ((p.dealerIndex % 4) + 4) % 4;
    if (Number.isInteger(p.honba)) state.honba = clampInt(p.honba, 0, 10000, state.honba);
    if (Number.isInteger(p.kyoutaku)) state.kyoutaku = clampInt(p.kyoutaku, 0, 10000, state.kyoutaku);
    state.finished = false;
    state.result = null;
  },

  applyPreset(p) {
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

  score(p) {
    const i = clampInt(p.index, 0, 3, -1);
    const pl = state.players[i];
    if (!pl) return 'no such seat';
    const delta = clampInt(p.delta, -1e7, 1e7, 0);
    pl.score = safeScore(pl.score + delta, pl.score);
  },

  setScore(p) {
    const i = clampInt(p.index, 0, 3, -1);
    if (!state.players[i]) return 'no such seat';
    state.players[i].score = safeScore(p.value, 0);
  },

  riichi(p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (!pl) return 'no such seat';
    if (pl.riichi) return;
    pl.riichi = true;
    pl.score = safeScore(pl.score - 1000, pl.score);
    state.kyoutaku = clampInt(state.kyoutaku + 1, 0, 10000, 0);
  },

  unriichi(p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (!pl || !pl.riichi) return;
    pl.riichi = false;
    pl.score = safeScore(pl.score + 1000, pl.score);
    state.kyoutaku = Math.max(0, state.kyoutaku - 1);
  },

  doraAdd(p) {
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

  doraRemove(p) {
    const i = clampInt(p.index, 0, 4, -1);
    if (i >= 0 && state.doras && state.doras[i]) {
      state.doras.splice(i, 1);
      state.doraStamp = Date.now();
    }
  },

  doraClear() {
    state.doras = [];
    state.doraStamp = Date.now();
  },

  dora(p) {
    state.doras = isTile(p.tile) ? [p.tile] : [];
    state.doraStamp = Date.now();
  },

  // 听牌：只存牌种（不含赤），最多 34 种
  setWaits(p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (!pl) return 'no such seat';
    const list = Array.isArray(p.waits) ? p.waits : [];
    pl.waits = [...new Set(list)]
      .filter((t) => typeof t === 'string' && WAIT_TILE_RE.test(t))
      .slice(0, 34);
  },

  setAvatar(p) {
    const pl = state.players[clampInt(p.index, 0, 3, -1)];
    if (pl) pl.avatar = safeUploadUrl(p.url);
  },

  setLogo(p) {
    state.logo = safeUploadUrl(p.url);
  },

  honba(p) {
    state.honba = clampInt(p.value, 0, 10000, state.honba);
  },

  kyoutaku(p) {
    state.kyoutaku = clampInt(p.value, 0, 10000, state.kyoutaku);
  },

  nextHand(p) {
    if (p.repeat) {
      state.honba += 1;
    } else {
      state.honba = 0;
      rotateDealer();
    }
    state.players.forEach((pl) => {
      pl.riichi = false;
      pl.waits = [];
    });
    state.doras = [];
    state.result = null;
  },

  win(p) {
    const winner = clampInt(p.winner, 0, 3, -1);
    const from = clampInt(p.from, 0, 3, -1);
    const isTsumo = !!p.isTsumo;
    if (!state.players[winner]) return 'no such seat';
    if (!isTsumo && (!state.players[from] || from === winner)) return 'no such discarder';
    const han = clampInt(p.han, 0, 100, 0);
    const fu = clampInt(p.fu, 20, 200, 30);
    const yakumanMultiplier = clampInt(p.yakumanMultiplier, 1, 20, 1);
    const winTile = isTile(p.winTile) ? p.winTile : null;
    if (winTile) {
      // 指示牌已占满 4 张时，和了牌不能再是同一牌种（赤 5 与普通 5 同计）
      const chk = TileCount.canSetWin({ doras: state.doras, tile: winTile });
      if (!chk.ok) return 'tile limit: ' + TileCount.base(winTile);
    }
    const r = computeWin({
      han,
      fu,
      winner,
      dealerIndex: state.dealerIndex,
      from,
      isTsumo,
      honba: state.honba,
      yakuman: !!p.yakuman,
      yakumanMultiplier,
    });

    const deltas = r.deltas.slice();
    // 供托立直棒归和了者
    const pot = state.kyoutaku * 1000;
    if (pot > 0) {
      deltas[winner] += pot;
      state.kyoutaku = 0;
    }
    deltas.forEach((d, i) => (state.players[i].score = safeScore(state.players[i].score + d, state.players[i].score)));
    // 和了即本手结束：立直与听牌一并清除
    state.players.forEach((pl) => {
      pl.riichi = false;
      pl.waits = [];
    });

    const honbaAtWin = state.honba;
    const dealerWon = winner === state.dealerIndex;
    const yaku = Array.isArray(p.yaku)
      ? p.yaku.slice(0, 30).map((x) => ({
          name: cleanText(x && x.name, 30),
          han: clampInt(x && x.han, 0, 100, 0),
        }))
      : [];

    state.result = {
      type: 'win',
      winner,
      from,
      isTsumo,
      han,
      fu,
      yaku,
      winTile,
      yakuman: !!p.yakuman,
      yakumanMultiplier,
      base: r.base,
      limit: r.limit,
      total: r.total,
      honba: honbaAtWin,
      dealerIndex: state.dealerIndex,
      pot,
      deltas,
      payments: r.payments,
      seatWind: state.seatWinds[winner],
    };
    state.resultStamp = Date.now();

    // 亲家和了则连庄（本场+1），子家和了则亲家轮转、本场清零
    if (dealerWon) {
      state.honba = clampInt(honbaAtWin + 1, 0, 10000, 0);
    } else {
      state.honba = 0;
      rotateDealer();
    }
  },

  draw(p) {
    const tenpai = Array.from({ length: 4 }, (_, i) => !!(Array.isArray(p.tenpai) && p.tenpai[i]));
    const tenpaiCount = tenpai.filter(Boolean).length;
    const notenCount = 4 - tenpaiCount;
    const deltas = [0, 0, 0, 0];
    if (tenpaiCount > 0 && notenCount > 0) {
      const perNoten = Math.floor(3000 / notenCount / 100) * 100;
      const perTenpai = Math.floor(3000 / tenpaiCount / 100) * 100;
      for (let i = 0; i < 4; i++) {
        if (tenpai[i]) deltas[i] += perTenpai;
        else deltas[i] -= perNoten;
      }
    }
    deltas.forEach((d, i) => (state.players[i].score = safeScore(state.players[i].score + d, state.players[i].score)));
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
    };
    state.resultStamp = Date.now();

    // 亲家听牌则连庄（本场+1），否则亲家轮转、本场清零
    const dealerTenpai = tenpai[state.dealerIndex];
    if (dealerTenpai) {
      state.honba = clampInt(state.honba + 1, 0, 10000, 0);
    } else {
      state.honba = 0;
      rotateDealer();
    }
    state.doras = [];
  },

  autoClear(p) {
    state.autoClear = clampInt(p.ms, 0, 60000, state.autoClear);
  },

  clearResult() {
    state.result = null;
    // 清屏视为本手收尾：听牌与宝牌都归下一手重新录入
    state.players.forEach((pl) => (pl.waits = []));
    clearHandDoras();
  },

  finish() {
    state.finished = true;
  },

  undo() {
    const prev = history.pop();
    if (!prev) return 'nothing to undo';
    historyBytes = Math.max(0, historyBytes - Buffer.byteLength(prev.json));
    state = normalizeState(JSON.parse(prev.json), freshState());
    lastGroup = null;
    broadcast();
    persist();
    return 'undone:' + prev.label;
  },

  reset() {
    state = freshState();
  },
};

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
  constructor(status, message) {
    super(message);
    this.status = status;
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

function fail(res, status, message) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  sendJson(res, status, { ok: false, error: message });
}

const LOOPBACK_BIND = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(HOST).toLowerCase());
const EXTRA_ALLOWED_HOSTS = String(process.env.ALLOWED_HOSTS || '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

function hostAllowed(hostHeader) {
  const host = String(hostHeader || '').toLowerCase();
  if (!host) return false;
  if (EXTRA_ALLOWED_HOSTS.length) {
    const bare = host.replace(/:\d+$/, '');
    if (EXTRA_ALLOWED_HOSTS.includes(host) || EXTRA_ALLOWED_HOSTS.includes(bare)) return true;
  }
  if (LOOPBACK_BIND) {
    return ['localhost', '127.0.0.1', '[::1]'].some((name) =>
      host === name || host === `${name}:${PORT}`);
  }
  /* 非回环绑定属于显式暴露，允许通过本机 IP / 域名访问；需自行加防火墙或反向代理鉴权。 */
  return true;
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && u.host.toLowerCase() === String(req.headers.host || '').toLowerCase();
  } catch (e) {
    return false;
  }
}

function trustedWrite(req) {
  return req.headers['x-zhibo-client'] === 'panel' && originAllowed(req);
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

async function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (e) {
    res.writeHead(400);
    res.end('bad path');
    return;
  }
  if (decoded.includes('\0')) {
    res.writeHead(400);
    res.end('bad path');
    return;
  }

  const isUpload = decoded === '/uploads' || decoded.startsWith('/uploads/');
  const baseDir = isUpload ? UPLOADS : PUBLIC;
  let rel = isUpload ? decoded.slice('/uploads'.length).replace(/^\/+/, '') : decoded.replace(/^\/+/, '');
  if (isUpload && (rel.includes('/') || rel.includes('\\') || !IMAGE_EXT_RE.test(path.extname(rel)))) {
    res.writeHead(404);
    res.end('404');
    return;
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
    'Cache-Control': isUpload || pathname.startsWith('/assets/') || ext === '.js' || ext === '.css'
      ? 'no-cache'
      : 'no-store',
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

async function handleRequest(req, res) {
  if (!hostAllowed(req.headers.host)) {
    fail(res, 403, 'host not allowed');
    return;
  }

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (e) {
    fail(res, 400, 'bad url');
    return;
  }
  const pathname = url.pathname;

  // SSE：仅允许同源页面订阅，限制连接数并隔离慢客户端。
  if (pathname === '/events') {
    if (!originAllowed(req)) {
      fail(res, 403, 'origin not allowed');
      return;
    }
    if (clients.size >= MAX_SSE_CLIENTS) {
      fail(res, 503, 'too many event clients');
      return;
    }
    res.writeHead(200, securityHeaders({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    }));
    res.write('retry: 1500\n\n');
    res.write(`data: ${JSON.stringify(state)}\n\n`);
    clients.add(res);
    const ping = setInterval(() => {
      if (res.destroyed || res.writableEnded) {
        clearInterval(ping);
        clients.delete(res);
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch (e) {
        clearInterval(ping);
        clients.delete(res);
        res.destroy();
      }
    }, 15000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    sendJson(res, 200, state);
    return;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/')) {
    if (!trustedWrite(req)) {
      fail(res, 403, 'cross-origin request rejected');
      return;
    }
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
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
    const winner = clampInt(p.winner, 0, 3, 0);
    const from = clampInt(p.from, 0, 3, winner === 0 ? 1 : 0);
    const r = computeWin({
      han: clampInt(p.han, 0, 100, 0),
      fu: clampInt(p.fu, 20, 200, 30),
      winner,
      dealerIndex: state.dealerIndex,
      from,
      isTsumo: !!p.isTsumo,
      honba: state.honba,
      yakuman: !!p.yakuman,
      yakumanMultiplier: clampInt(p.yakumanMultiplier, 1, 20, 1),
    });
    const pot = state.kyoutaku * 1000;
    const deltas = r.deltas.slice();
    if (pot) deltas[winner] += pot;
    sendJson(res, 200, { ok: true, result: r, deltas, pot });
    return;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    const p = await readJsonBody(req, MAX_UPLOAD_BODY);
    const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(p.dataUrl || ''));
    if (!m) {
      fail(res, 400, 'unsupported image');
      return;
    }
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const buffer = Buffer.from(m[2], 'base64');
    if (!buffer.length || buffer.length > 6 * 1024 * 1024 || !imageMatches(buffer, ext)) {
      fail(res, 400, 'invalid image data');
      return;
    }
    let base;
    if (p.kind === 'logo') {
      base = 'logo';
    } else {
      const index = clampInt(p.index, 0, 3, -1);
      if (index < 0) {
        fail(res, 400, 'invalid avatar seat');
        return;
      }
      base = `avatar${index}`;
    }
    const dir = UPLOADS;
    await fs.promises.mkdir(dir, { recursive: true });
    const entries = await fs.promises.readdir(dir);
    await Promise.all(entries
      .filter((f) => f.startsWith(base + '.'))
      .map((f) => fs.promises.unlink(path.join(dir, f)).catch(() => {})));
    const file = `${base}.${ext}`;
    await atomicWrite(path.join(dir, file), buffer);
    const url = `/uploads/${file}?v=${Date.now()}`;
    // 上传同样是一个撤销点：撤销后回到上传前的头像 / 标志
    snapshot(p.kind === 'logo' ? '更换标志' : '更换头像');
    lastGroup = null;
    if (p.kind === 'logo') state.logo = url;
    else state.players[clampInt(p.index, 0, 3, 0)].avatar = url;
    refresh();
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

    if (action === 'save-player') {
      const name = cleanText(p.name, MAX_TEXT_NAME).trim();
      if (!name) {
        fail(res, 400, 'name required');
        return;
      }
      let id = String(p.id || '');
      const prev = roster.players.find((x) => x.id === id);
      if (!prev && !PLAYER_ID_RE.test(id)) id = newPlayerId();
      if (roster.players.some((x) => x.id === id && x !== prev)) id = newPlayerId();
      const color = COLOR_RE.test(String(p.color || ''))
        ? String(p.color)
        : (prev && prev.color) || '#8CB63C';
      const avatar = await rosterAvatar(p.avatar, id);
      const rec = {
        id,
        name,
        team: cleanText(p.team, MAX_TEXT_TEAM).trim(),
        avatar,
        color,
      };
      const i = roster.players.findIndex((x) => x.id === id);
      if (i >= 0) roster.players[i] = rec;
      else roster.players.push(rec);
      await saveRoster();
      sendJson(res, 200, { ok: true, player: rec, roster });
      return;
    }

    if (action === 'delete-player') {
      const victimId = String(p.id || '');
      const victim = roster.players.find((x) => x.id === victimId);
      if (victim) {
        const safe = safeUploadUrl(victim.avatar);
        const name = safe ? path.basename(safe) : '';
        if (name.startsWith('roster-')) {
          await fs.promises.unlink(path.join(UPLOADS, name)).catch(() => {});
        }
      }
      roster.players = roster.players.filter((x) => x.id !== victimId);
      roster.lineups = roster.lineups.map((l) => ({
        ...l,
        ids: (l.ids || []).map((x) => (x === victimId ? null : x)),
      }));
      await saveRoster();
      sendJson(res, 200, { ok: true, roster });
      return;
    }

    if (action === 'save-lineup') {
      const name = cleanText(p.name, MAX_TEXT_TEAM).trim() || '未命名阵容';
      const ids = Array.isArray(p.ids)
        ? p.ids.slice(0, 4).map((id) => (roster.players.some((x) => x.id === id) ? id : null))
        : [];
      while (ids.length < 4) ids.push(null);
      let id = String(p.id || '');
      if (!roster.lineups.some((x) => x.id === id)) id = 'l' + Date.now().toString(36);
      const rec = { id, name, ids, at: Date.now() };
      const i = roster.lineups.findIndex((x) => x.id === rec.id);
      if (i >= 0) roster.lineups[i] = rec;
      else roster.lineups.unshift(rec);
      await saveRoster();
      sendJson(res, 200, { ok: true, lineup: rec, roster });
      return;
    }

    if (action === 'save-preset') {
      const name = cleanText(p.name, MAX_TEXT_TEAM).trim();
      if (!name) {
        fail(res, 400, 'name required');
        return;
      }
      let id = String(p.id || '');
      if (!roster.presets.some((x) => x.id === id)) id = 'g' + Date.now().toString(36);
      const rec = {
        id,
        name,
        roundWind: ['E', 'S'].includes(p.roundWind) ? p.roundWind : 'E',
        roundNum: clampInt(p.roundNum, 1, 4, 1),
        honba: clampInt(p.honba, 0, 10000, 0),
        kyoutaku: clampInt(p.kyoutaku, 0, 10000, 0),
        dealerIndex: clampInt(p.dealerIndex, 0, 3, 0),
        at: Date.now(),
      };
      const i = roster.presets.findIndex((x) => x.id === rec.id);
      if (i >= 0) roster.presets[i] = rec;
      else roster.presets.unshift(rec);
      await saveRoster();
      sendJson(res, 200, { ok: true, preset: rec, roster });
      return;
    }

    if (action === 'delete-preset') {
      roster.presets = roster.presets.filter((x) => x.id !== p.id);
      await saveRoster();
      sendJson(res, 200, { ok: true, roster });
      return;
    }

    if (action === 'delete-lineup') {
      roster.lineups = roster.lineups.filter((x) => x.id !== p.id);
      await saveRoster();
      sendJson(res, 200, { ok: true, roster });
      return;
    }

    fail(res, 400, 'unknown action');
    return;
  }

  if (pathname === '/api/action' && req.method === 'POST') {
    const payload = await readJsonBody(req, MAX_ACTION_BODY);
    if (typeof payload.type !== 'string' || !Object.hasOwn(actions, payload.type)) {
      fail(res, 400, 'unknown action');
      return;
    }
    const type = payload.type;
    const fn = actions[type];
    /* 同一次操作里的多条请求共用一个 group：只在组内第一条请求前拍照。
       撤销本身不产生撤销点，并且会把分组状态清掉，避免下一条请求漏拍。 */
    const group = typeof payload.group === 'string' && payload.group ? cleanText(payload.group, 64) : null;
    /* 撤销与偏好设置不产生撤销点 */
    const skipHistory = type === 'undo' || type === 'autoClear';
    let took = false;
    /* 无 group 的动作各自成点；同一 group 只有第一条成点 */
    if (!skipHistory && (group === null || group !== lastGroup)) {
      took = snapshot(payload.label || ACTION_LABELS[type] || '');
    }
    lastGroup = type === 'undo' ? null : group;
    let note;
    try {
      note = fn(isRecord(payload.payload) ? payload.payload : payload);
    } catch (e) {
      discardSnapshot(took);
      lastGroup = null;
      console.error('[action] failed:', e);
      fail(res, 500, 'action failed');
      return;
    }
    // 被规则拒绝的动作（返回原因字符串）不产生撤销点
    if (took && typeof note === 'string' && note) {
      discardSnapshot(true);
      lastGroup = null;
    }
    refresh();
    /* 新的结算重新计时；其余会换画面的操作把计时器作废 */
    if (type === 'win' || type === 'draw') scheduleAutoClear();
    else if (type === 'autoClear') scheduleAutoClear();
    else if (['undo', 'clearResult', 'nextHand', 'reset', 'applyPreset'].includes(type)) cancelAutoClear();
    sendJson(res, 200, { ok: true, note, state });
    return;
  }

  // static
  if (pathname === '/favicon.ico') {
    await serveStatic(req, res, '/assets/favicon.svg');
    return;
  }
  let target = pathname;
  if (pathname === '/' || pathname === '/panel') target = '/panel.html';
  else if (pathname === '/overlay') target = '/overlay.html';
  await serveStatic(req, res, target);
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error('[http] request failed:', err);
    fail(res, status, status >= 500 ? 'internal error' : err.message);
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

server.listen(PORT, HOST, () => {
  console.log(`\n  日麻直播记谱系统已启动`);
  console.log(`  监听:    ${HOST}:${PORT}`);
  console.log(`  控制台:  http://localhost:${PORT}/panel`);
  console.log(`  图文层:  http://localhost:${PORT}/overlay   (OBS 浏览器源)`);
  console.log(`  预览模式: http://localhost:${PORT}/overlay?demo=1\n`);
  if (!LOOPBACK_BIND) {
    console.warn('  [安全提示] 当前监听非回环地址，任何能访问该端口的人都可以修改对局数据。');
    console.warn('  请仅在可信局域网使用，并在防火墙/反向代理层增加认证。\n');
  }
});
