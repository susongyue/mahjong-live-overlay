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
      payload: { winner: 0, from: 1, isTsumo: false, han: 1, fu: 30 },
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
      payload: { winner: 0, from: 1, isTsumo: false, han: 1, fu: 30 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.deepEqual(res.data.state.doras, ['p2']);

    res = await post('/api/action', { type: 'clearResult' });
    assert.equal(res.status, 200);
    assert.equal(res.data.state.result, null);
    assert.deepEqual(res.data.state.doras, []);
  });

  await t.test('状态与选手库可原子落盘', async () => {
    await new Promise((resolve) => setTimeout(resolve, 450));
    const state = JSON.parse(await fs.promises.readFile(path.join(dataDir, 'state.json'), 'utf8'));
    const roster = JSON.parse(await fs.promises.readFile(path.join(dataDir, 'roster.json'), 'utf8'));
    assert.equal(state.players.length, 4);
    assert.equal(state.roundNum, 2);
    assert.ok(Array.isArray(roster.players));
    assert.ok(roster.players.some((player) => player.name === 'test'));
    assert.equal(roster.players.find((player) => player.name === 'test').avatar, null);
  });
});
