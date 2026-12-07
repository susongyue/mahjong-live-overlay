'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const HEADERS = {
  'Content-Type': 'application/json',
  'X-Zhibo-Client': 'panel',
};
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII=';

let child;
let dataDir;
let base;
let output = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function requestWithHost(host) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: Number(new URL(base).port),
      path: '/api/state',
      method: 'GET',
      headers: { Host: host },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

async function post(pathname, body, headers = HEADERS) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  let data;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  return { status: res.status, headers: res.headers, data };
}

function simpleWin(handId) {
  return {
    handId, winner: 0, from: 1, isTsumo: false, han: 1, fu: 30,
    closedHand: true, yakuman: false, yakumanMultiplier: 1, yaku: [{ name: '立直', han: 1 }],
  };
}

test.before(async () => {
  const port = await freePort();
  dataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zhibo-security-'));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  const deadline = Date.now() + 8000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('server exited early:\n' + output);
    try {
      const res = await fetch(base + '/api/state');
      if (res.ok) break;
    } catch (e) {
      /* server not ready yet */
    }
    if (Date.now() > deadline) throw new Error('server did not start:\n' + output);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  }
  if (dataDir) await fs.promises.rm(dataDir, { recursive: true, force: true });
});

test('安全边界与核心接口回归', async (t) => {
  await t.test('HTML 下发 nonce CSP，且所有脚本都有 nonce', async () => {
    const res = await fetch(base + '/panel');
    const html = await res.text();
    const csp = res.headers.get('content-security-policy') || '';
    const nonce = (csp.match(/'nonce-([^']+)'/) || [])[1];
    assert.equal(res.status, 200);
    assert.ok(nonce, 'CSP nonce missing');
    assert.ok(!html.includes('__CSP_NONCE__'));
    const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
    assert.ok(tags.length > 0);
    assert.ok(tags.every((tag) => /\bnonce=/.test(tag)));
  });

  await t.test('写接口拒绝无同源请求头', async () => {
    const res = await post('/api/action', { type: 'init', payload: { roundNum: 2 } }, {
      'Content-Type': 'application/json',
    });
    assert.equal(res.status, 403);
  });

  await t.test('正常写接口与长度约束可用', async () => {
    const name = '<img src=x onerror=alert(1)>' + 'x'.repeat(100);
    const res = await post('/api/action', {
      type: 'init',
      payload: {
        roundNum: 2,
        players: [{ name, team: 'team', color: '#112233', score: 12345, id: 'p234567' }],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.state.roundNum, 2);
    assert.equal(res.data.state.players[0].score, 12345);
    assert.equal(res.data.state.players[0].name.length, 40);
  });

  await t.test('拒绝非白名单 Host', async () => {
    assert.equal(await requestWithHost('evil.example'), 403);
  });

  await t.test('超大 preview 请求体返回 413', async () => {
    const res = await post('/api/preview', 'x'.repeat(20000));
    assert.equal(res.status, 413);
  });

  await t.test('头像目录穿越被清除', async () => {
    const res = await post('/api/roster/save-player', {
      id: 'p234567',
      name: 'test',
      avatar: '/uploads/../../server.js',
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.player.avatar, null);
  });

  await t.test('只有真实图片可上传，重复上传不失败', async () => {
    for (let i = 0; i < 2; i++) {
      const res = await post('/api/upload', { kind: 'avatar', index: 0, dataUrl: PNG_1X1 });
      assert.equal(res.status, 200);
      assert.equal(res.data.ok, true);
      const image = await fetch(base + res.data.url);
      assert.equal(image.status, 200);
      assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    }
    const bad = await post('/api/upload', {
      kind: 'avatar',
      index: 0,
      dataUrl: 'data:image/png;base64,PGh0bWw+',
    });
    assert.equal(bad.status, 400);
  });

  await t.test('SSE 拒绝跨站 Origin', async () => {
    const res = await fetch(base + '/events', { headers: { Origin: 'http://evil.example' } });
    assert.equal(res.status, 403);
    await res.body?.cancel();
  });

  await t.test('静态目录穿越不能读到数据文件', async () => {
    const res = await fetch(base + '/uploads/%2E%2E%2Fstate.json');
    assert.notEqual(res.status, 200);
  });

  await t.test('overlay 正常加载', async () => {
    const res = await fetch(base + '/overlay');
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(html, /日麻直播图文层/);
  });

  await t.test('自动清屏同时清空宝牌指示牌', async () => {
    let res = await post('/api/action', { type: 'doraAdd', payload: { tile: 'm1' } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.state.doras, ['m1']);

    res = await post('/api/action', {
      type: 'win',
      payload: { ...simpleWin(res.data.state.handId) },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.state.result.type, 'win');
    assert.deepEqual(res.data.state.doras, ['m1']);

    res = await post('/api/action', { type: 'autoClear', payload: { ms: 30 } });
    assert.equal(res.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const state = await fetch(base + '/api/state').then((r) => r.json());
    assert.equal(state.result, null);
    assert.deepEqual(state.doras, []);
  });

  await t.test('手动清屏同时清空宝牌指示牌', async () => {
    let res = await post('/api/action', { type: 'doraAdd', payload: { tile: 'p2' } });
    assert.equal(res.status, 200);
    res = await post('/api/action', {
      type: 'win',
      payload: { ...simpleWin(res.data.state.handId) },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.deepEqual(res.data.state.doras, ['p2']);

    res = await post('/api/action', { type: 'clearResult' });
    assert.equal(res.status, 200);
    assert.equal(res.data.state.result, null);
    assert.deepEqual(res.data.state.doras, []);
  });

  await t.test('状态与选手库在确认之前已落盘', async () => {
    const state = JSON.parse(await fs.promises.readFile(path.join(dataDir, 'state.json'), 'utf8'));
    const roster = JSON.parse(await fs.promises.readFile(path.join(dataDir, 'roster.json'), 'utf8'));
    assert.equal(state.players.length, 4);
    assert.equal(state.roundNum, 2);
    assert.ok(Array.isArray(roster.players));
    assert.ok(roster.players.some((player) => player.name === 'test'));
    assert.equal(roster.players.find((player) => player.name === 'test').avatar, null);
  });

  await t.test('写入失败不发布候选状态或消耗撤销，恢复后可继续提交', async () => {
    const fsp = fs.promises;
    const file = path.join(dataDir, 'state.json');
    const savedFile = file + '.saved';
    const get = () => fetch(base + '/api/state').then((r) => r.json());
    const initial = await get();
    const spareRound = initial.roundNum === 3 ? 4 : 3;
    const saved = await post('/api/action', { type: 'init', payload: { roundNum: spareRound }, label: '临时调整' });
    assert.equal(saved.status, 200);
    const committed = await get();
    const raw = await fsp.readFile(file, 'utf8');
    const stream = await fetch(base + '/events?view=panel', { signal: AbortSignal.timeout(5000) });
    const reader = stream.body.getReader();
    let events = '';
    async function nextState() {
      for (;;) {
        const end = events.indexOf('\n\n');
        if (end !== -1) {
          const frame = events.slice(0, end);
          events = events.slice(end + 2);
          if (frame.startsWith('data: ')) return JSON.parse(frame.slice(6));
        } else {
          const { done, value } = await reader.read();
          assert.equal(done, false);
          events += Buffer.from(value).toString();
        }
      }
    }
    try {
      assert.deepEqual(await nextState(), committed);
      await fsp.rename(file, savedFile);
      await fsp.mkdir(file); // 让原子替换必然失败，与管理员权限和平台无关。
      try {
        const failAction = await post('/api/action', { type: 'score', payload: { index: 0, delta: 1000 } });
        assert.equal(failAction.status, 503);
        assert.equal(failAction.data.code, 'STATE_SAVE_FAILED');
        const expected = { ...committed, persistence: 'error' };
        assert.deepEqual(await get(), expected);
        assert.deepEqual(await nextState(), expected);
        const failUndo = await post('/api/action', { type: 'undo' });
        assert.equal(failUndo.data.code, 'STATE_SAVE_FAILED');
        const failUpload = await post('/api/upload', { kind: 'logo', dataUrl: PNG_1X1 });
        assert.equal(failUpload.data.code, 'STATE_SAVE_FAILED');
        assert.deepEqual(await get(), expected);
        assert.equal(await fsp.readFile(savedFile, 'utf8'), raw);
      } finally {
        await fsp.rmdir(file);
        await fsp.rename(savedFile, file);
      }
      const undone = await post('/api/action', { type: 'undo' });
      assert.equal(undone.status, 200);
      assert.equal(undone.data.note, 'undone:临时调整');
      assert.equal(undone.data.state.roundNum, initial.roundNum);
      assert.deepEqual(await nextState(), { ...undone.data.state, persistence: 'ok' });
      assert.deepEqual(JSON.parse(await fsp.readFile(file, 'utf8')), undone.data.state);
    } finally {
      await reader.cancel();
    }
  });

  await t.test('换图保留原文件；选手库删除失败不公开，成功后仍可撤销换图', async () => {
    const fsp = fs.promises;
    const blue = await fsp.readFile(path.join(ROOT, 'public', 'assets', 'tiles', 'm1.png'));
    const old = await post('/api/upload', { kind: 'avatar', index: 1, dataUrl: PNG_1X1 });
    assert.equal(old.status, 200);
    const saved = await post('/api/roster/save-player', { name: '待应用选手', avatar: old.data.url });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.player.avatar, old.data.url);
    const { id } = saved.data.player;
    const lineup = await post('/api/roster/save-lineup', { name: '直播阵容', ids: [id] });
    assert.equal(lineup.status, 200);
    const file = path.join(dataDir, 'roster.json');
    await fsp.rename(file, file + '.saved');
    await fsp.mkdir(file);
    try {
      const failed = await post('/api/roster/delete-player', { id });
      assert.equal(failed.status, 503);
      assert.equal(failed.data.code, 'ROSTER_SAVE_FAILED');
      assert.deepEqual(await fetch(base + '/api/roster').then((r) => r.json()), lineup.data.roster);
    } finally {
      await fsp.rmdir(file);
      await fsp.rename(file + '.saved', file);
    }
    const newer = await post('/api/upload', {
      kind: 'avatar', index: 1, dataUrl: 'data:image/png;base64,' + blue.toString('base64'),
    });
    assert.equal(newer.status, 200);
    assert.notEqual(newer.data.url, old.data.url);
    const apply = await post('/api/action', { type: 'init', payload: {
      players: [null, { name: '待应用选手', avatar: old.data.url }],
    }, label: '更换选手' });
    assert.equal(apply.status, 200);
    const removed = await post('/api/roster/delete-player', { id });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.roster.lineups.find((l) => l.id === lineup.data.lineup.id).ids[0], null);
    const firstUndo = await post('/api/action', { type: 'undo' });
    assert.equal(firstUndo.data.note, 'undone:更换选手');
    assert.equal(firstUndo.data.state.players[1].avatar, newer.data.url);
    const undo = await post('/api/action', { type: 'undo' });
    assert.equal(undo.data.note, 'undone:更换头像');
    assert.equal(undo.data.state.players[1].avatar, old.data.url);
    const png = await fetch(base + old.data.url);
    assert.equal(png.status, 200);
    assert.deepEqual(Buffer.from(await png.arrayBuffer()), Buffer.from(PNG_1X1.split(',')[1], 'base64'));
  });

  await t.test('预览和发布给出同一结算；并发提交只接受一次，清屏与撤销后也拒绝旧局标识', async () => {
    const act = (type, payload) => post('/api/action', { type, payload });
    const get = () => fetch(base + '/api/state').then((r) => r.json());
    await act('reset');
    await act('autoClear', { ms: 0 });
    const initial = (await act('init', { honba: 2, kyoutaku: 1 })).data.state;
    const payload = simpleWin(initial.handId);
    const invalid = { ...payload, from: 0 };
    const a = await post('/api/preview', invalid);
    const b = await act('win', invalid);
    assert.equal(a.status, 422);
    assert.equal(b.status, a.status);
    assert.equal(a.data.code, 'INVALID_DISCARDER');
    assert.equal(b.data.code, a.data.code);
    assert.equal(b.data.requestId, b.headers.get('x-request-id'));
    assert.equal((await get()).handId, initial.handId);

    const preview = await post('/api/preview', payload);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.result.total, 2100);
    assert.equal(preview.data.pot, 1000);
    const duplicate = await Promise.all([act('win', payload), act('win', payload)]);
    assert.deepEqual(duplicate.map((r) => r.status).sort(), [200, 409]);
    const settled = duplicate.find((r) => r.status === 200).data.state;
    assert.deepEqual(settled.result, preview.data.result);
    assert.deepEqual(settled.players.map((p) => p.score), [28100, 22900, 25000, 25000]);
    assert.notEqual(settled.handId, initial.handId);
    assert.equal((await act('nextHand', { handId: settled.handId, repeat: false })).data.code, 'RESULT_VISIBLE');
    assert.equal((await act('win', payload)).data.code, 'STALE_HAND');
    const undone = await act('undo');
    assert.equal(undone.data.note, 'undone:发布和了');
    assert.deepEqual(undone.data.state.players.map((p) => p.score), initial.players.map((p) => p.score));
    assert.notEqual(undone.data.state.handId, initial.handId);
    assert.equal((await act('win', payload)).status, 409);
    const draw = { handId: undone.data.state.handId, tenpai: [false, true, false, false] };
    const draws = await Promise.all([act('draw', draw), act('draw', draw)]);
    assert.deepEqual(draws.map((r) => r.status).sort(), [200, 409]);
    const cleared = await act('clearResult');
    assert.equal(cleared.data.state.result, null);
    assert.equal((await act('draw', draw)).data.code, 'STALE_HAND');
    assert.equal((await get()).honba, 3);
  });

  await t.test('同名选手保留不同 ID，阵容引用和座位冲突不会静默生效', async () => {
    const state = await fetch(base + '/api/state').then((r) => r.json());
    const [first, second] = state.players;
    const players = [first, second];
    for (const { id } of players) {
      const saved = await post('/api/roster/save-player', { id, name: '同名选手', team: '同队' });
      assert.equal(saved.status, 200);
      assert.equal(saved.data.player.id, id);
    }
    const ids = [first.id, second.id, null, null];
    const saved = await post('/api/roster/save-lineup', { name: '同名阵容', ids });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data.lineup.ids, ids);
    const invalid = await post('/api/roster/save-lineup', { ids: [first.id, first.id] });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.data.code, 'LINEUP_INVALID');
    const empty = await post('/api/roster/save-lineup', { ids: [] });
    assert.equal(empty.status, 422);
    assert.equal(empty.data.code, 'LINEUP_EMPTY');
    const conflict = await post('/api/action', { type: 'init', payload: {
      players: [null, { id: first.id, name: '不该生效' }],
    } });
    assert.equal(conflict.status, 422);
    assert.equal(conflict.data.code, 'DUPLICATE_PLAYER_ID');
    assert.match(conflict.data.error, /1 号位和 2 号位/);
    assert.deepEqual(await fetch(base + '/api/state').then((r) => r.json()), state);
    assert.deepEqual(await fetch(base + '/api/roster').then((r) => r.json()), saved.data.roster);
  });

  await t.test('南四流局结清供托；半庄结束后不能再次结算', async () => {
    const act = (type, payload) => post('/api/action', { type, payload });
    await act('reset');
    await act('autoClear', { ms: 0 });
    const initial = (await act('init', { roundWind: 'S', roundNum: 4, dealerIndex: 3, kyoutaku: 1 })).data.state;
    const draw = await act('draw', { handId: initial.handId, tenpai: [true, false, false, false] });
    assert.equal(draw.status, 200);
    const s = draw.data.state;
    assert.deepEqual([s.roundWind, s.roundNum, s.dealerIndex, s.finished, s.kyoutaku], ['S', 4, 3, true, 0]);
    assert.deepEqual(s.result.potAwards, [1000, 0, 0, 0]);
    assert.deepEqual(s.players.map((p) => p.score), [29000, 24000, 24000, 24000]);
    await act('clearResult');
    assert.equal((await act('win', simpleWin(s.handId))).data.code, 'MATCH_FINISHED');
  });
});
