'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createAccessPolicy } = require('../src/access');

const PASSWORD = randomBytes(32).toString('base64url');
const AUTH = 'Basic ' + Buffer.from(`panel:${PASSWORD}`).toString('base64');
const PANEL_HOST = 'panel.example.test:8443';
const PANEL_ORIGIN = `https://${PANEL_HOST}`;
const WRITE_HEADERS = { 'Content-Type': 'application/json', 'X-Zhibo-Client': 'panel' };

function freePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const port = listener.address().port;
      listener.close(() => resolve(port));
    });
  });
}

async function withServer(settings, work) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'zhibo-access-test-'));
  const port = await freePort();
  // 测试只连接本地实例；环境不继承调用方的部署凭据或代理配置。
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, HOST: '127.0.0.1',
      ALLOWED_HOSTS: '', PANEL_ORIGIN: '', PANEL_PASSWORD: '', TRUSTED_PROXY_IPS: '', ...settings },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const exited = once(child, 'exit');
  let output = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start:\n' + output)), 5000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('日麻直播记谱系统已启动')) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('server exited:\n' + output)); });
  });
  async function request(path, { headers, body, event = false } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET',
        headers: { Connection: 'close', ...headers } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (data) => {
          text += data;
          const match = event && /(?:^|\n)data: ([^\n]+)\n\n/.exec(text);
          if (match) {
            resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(match[1]) });
            res.destroy();
          }
        });
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.setTimeout(4000, () => req.destroy(new Error('request timed out')));
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  }
  try {
    await ready;
    await work(request, dataDir);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

function proxyRequest(extraHeaders = {}, remoteAddress = '127.0.0.1') {
  return { socket: { remoteAddress }, headers: {
    host: PANEL_HOST, origin: PANEL_ORIGIN, 'x-forwarded-proto': 'https', authorization: AUTH, ...extraHeaders,
  } };
}

function mode(origin, extra = {}) {
  return { host: '127.0.0.1', port: 7788, env: { PANEL_ORIGIN: origin, PANEL_PASSWORD: PASSWORD, ...extra } };
}

test('配置缺失或无效时拒绝启用远程控制台；非回环需要主机白名单', () => {
  assert.throws(() => createAccessPolicy(mode('http://' + PANEL_HOST)), /HTTPS/);
  assert.throws(() => createAccessPolicy(mode(PANEL_ORIGIN, { PANEL_PASSWORD: 'short' })), /PANEL_PASSWORD/);
  assert.throws(() => createAccessPolicy(mode(PANEL_ORIGIN, { TRUSTED_PROXY_IPS: '*' })), /TRUSTED_PROXY_IPS/);
  assert.throws(() => createAccessPolicy({ host: '0.0.0.0', port: 7788, env: {} }), /ALLOWED_HOSTS/);
});

test('HTTPS 代理、源和授权协议以已配置的实际对端为准', () => {
  const policy = createAccessPolicy(mode(PANEL_ORIGIN));
  assert.deepEqual(policy.requestAccess(proxyRequest()), { sameOrigin: true, panel: true, challenge: true });
  assert.equal(policy.requestAccess(proxyRequest({}, '::ffff:127.0.0.1')).panel, true);
  assert.equal(policy.requestAccess(proxyRequest({}, '192.0.2.7')).panel, false);
  assert.equal(policy.requestAccess(proxyRequest({ 'x-forwarded-proto': 'https, http' })).panel, false);
  assert.equal(policy.requestAccess(proxyRequest({ host: 'other.example.test', 'x-forwarded-host': PANEL_HOST })), null);
  assert.equal(policy.requestAccess(proxyRequest({ origin: 'http://' + PANEL_HOST })).sameOrigin, false);
  assert.equal(policy.requestAccess(proxyRequest({ origin: PANEL_ORIGIN + '/not-an-origin' })).sameOrigin, false);
  const v6 = createAccessPolicy({ host: '::1', port: 7788, env: {} });
  assert.equal(v6.requestAccess({ socket: { remoteAddress: '::1' }, headers: { host: '[::1]:7788' } }).panel, true);
});

test('非回环实例默认只提供已允许主机的图文层和显示数据', async () => {
  await withServer({ HOST: '0.0.0.0', ALLOWED_HOSTS: 'screen.example.test' }, async (request) => {
    const headers = { Host: 'screen.example.test' };
    assert.equal((await request('/overlay', { headers })).status, 200);
    assert.equal((await request('/overlay', { headers: { Host: 'unknown.example.test' } })).status, 403);
    const feed = await request('/events', { headers, event: true });
    assert.equal(feed.status, 200);
    assert.equal(feed.data.players.length, 4);
    assert.equal(Object.hasOwn(feed.data, 'handId'), false);
    assert.equal(Object.hasOwn(feed.data.players[0], 'id'), false);
    for (const route of ['/panel', '/panel.html', '/api/state', '/api/roster', '/events?view=panel']) {
      assert.equal((await request(route, { headers })).status, 403, route);
    }
    const action = await request('/api/action', { headers: { ...headers, ...WRITE_HEADERS }, body: { type: 'reset' } });
    assert.equal(action.status, 403);
  });
});

test('远程控制台仅在 HTTPS 代理上接受正确凭据；公开图文层仍为只读', async () => {
  await withServer({ PANEL_ORIGIN, PANEL_PASSWORD: PASSWORD, ALLOWED_HOSTS: 'screen.example.test' }, async (request) => {
    const office = { Host: PANEL_HOST, 'X-Forwarded-Proto': 'https' };
    const admin = { ...office, Authorization: AUTH };
    const anon = await request('/panel', { headers: office });
    assert.equal(anon.status, 401);
    assert.match(anon.headers['www-authenticate'], /^Basic /);
    for (const route of ['/panel.html', '/api/state', '/api/roster', '/events?view=panel']) {
      assert.equal((await request(route, { headers: office })).status, 401, route);
    }
    assert.equal((await request('/panel', { headers: { ...office, Authorization: 'Basic Zm9vOmJhcg==' } })).status, 401);
    assert.equal((await request('/panel', { headers: { Host: PANEL_HOST, Authorization: AUTH } })).status, 403);
    assert.equal((await request('/panel')).status, 403, 'local bypass disabled in proxy mode');
    assert.equal((await request('/panel', { headers: admin })).status, 200);
    const writable = { ...admin, ...WRITE_HEADERS, Origin: PANEL_ORIGIN };
    const body = { type: 'init', payload: { roundNum: 3 } };
    const denied = await request('/api/action', { headers: { ...office, ...WRITE_HEADERS, Origin: PANEL_ORIGIN }, body });
    assert.equal(denied.status, 401);
    assert.equal((await request('/api/action', { headers: { ...writable, Origin: 'https://screen.example.test' }, body })).status, 403);
    assert.equal((await request('/api/action', { headers: writable, body })).status, 200);
    const feed = await request('/events?view=panel', { headers: admin, event: true });
    assert.match(feed.data.handId, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(feed.data.roundNum, 3);
    const readOnly = { Host: 'screen.example.test', 'X-Forwarded-Proto': 'https' };
    assert.equal((await request('/overlay', { headers: readOnly })).status, 200);
    assert.equal((await request('/events', { headers: readOnly, event: true })).data.roundNum, 3);
    assert.equal((await request('/api/action', { headers: { ...writable, ...readOnly, Origin: 'https://screen.example.test' }, body })).status, 403);
  });
});
