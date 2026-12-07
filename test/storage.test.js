'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');

const { loadJson, atomicWrite, createWriteQueue } = require('../src/storage');

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'zhibo-storage-test-'));
}

async function withTempDir(fn) {
  const dir = await tempDir();
  try {
    return await fn(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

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

function waitForMessage(child, value) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
    }
    function onMessage(message) {
      if (message !== value) return;
      cleanup();
      resolve();
    }
    function onExit(code, signal) {
      cleanup();
      reject(new Error(`server exited before ${value}: ${code ?? signal}`));
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`server did not send ${value}`));
    }, 5000);
    child.on('message', onMessage);
    child.once('exit', onExit);
  });
}

test('loadJson returns fallback for a missing file', async () => {
  await withTempDir(async (dir) => {
    const fallback = { empty: true };
    assert.strictEqual(loadJson(path.join(dir, 'missing.json'), fallback), fallback);
  });
});

test('loadJson parses valid JSON and rejects malformed JSON', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'data.json');
    await fsp.writeFile(file, '{"answer":42}', 'utf8');
    assert.deepEqual(loadJson(file), { answer: 42 });
    await fsp.writeFile(file, '{broken', 'utf8');
    assert.throws(() => loadJson(file), /无法读取 data\.json/);
  });
});

test('atomicWrite writes in the target directory and leaves no temporary file', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'data.json');
    await atomicWrite(file, '{"version":1}');
    assert.equal(await fsp.readFile(file, 'utf8'), '{"version":1}');
    const names = await fsp.readdir(dir);
    assert.deepEqual(names, ['data.json']);
  });
});

test('atomicWrite failure preserves the previous file content', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'data.json');
    await fsp.writeFile(file, 'old content', 'utf8');
    await assert.rejects(() => atomicWrite(file, { invalid: true }), TypeError);
    assert.equal(await fsp.readFile(file, 'utf8'), 'old content');
    const names = await fsp.readdir(dir);
    assert.deepEqual(names, ['data.json']);
  });
});

test('write queue idle waits for all queued writes', async () => {
  const queue = createWriteQueue();
  const events = [];
  queue.run(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
    events.push('first');
  });
  queue.run(async () => {
    events.push('second');
  });
  await queue.idle();
  assert.deepEqual(events, ['first', 'second']);
});

test('a failed queued write does not block subsequent writes', async () => {
  const queue = createWriteQueue();
  const events = [];
  await assert.rejects(queue.run(async () => {
    events.push('failed');
    throw new Error('expected failure');
  }), /expected failure/);
  await queue.run(async () => {
    events.push('after');
  });
  await queue.idle();
  assert.deepEqual(events, ['failed', 'after']);
});

test('server shutdown drains an in-flight write and the queued next write', { timeout: 12000 }, async () => {
  await withTempDir(async (dir) => {
    const root = path.resolve(__dirname, '..');
    const port = await freePort();
    // 固定进入第一个文件提交的时机，第二次写入入队后，走实际的退出处理函数。
    const source = `
      const fs = require('node:fs');
      const path = require('node:path');
      const storage = require('./src/storage');
      const atomicWrite = storage.atomicWrite;
      const createWriteQueue = storage.createWriteQueue;
      let release;
      let blocked = false;
      let count = 0;
      storage.atomicWrite = async (file, data) => {
        if (path.basename(file) === 'state.json' && !blocked) {
          blocked = true;
          await new Promise((resolve) => { release = resolve; process.send('blocked'); });
        }
        return atomicWrite(file, data);
      };
      storage.createWriteQueue = () => {
        const queue = createWriteQueue();
        return { ...queue, run(work) {
          const pending = queue.run(work);
          if (++count === 2) process.send('queued');
          return pending;
        } };
      };
      const listen = require('node:http').Server.prototype.listen;
      require('node:http').Server.prototype.listen = function (...args) {
        this.once('listening', () => process.send('ready'));
        this.once('close', () => process.disconnect());
        return listen.apply(this, args);
      };
      require('./server');
      process.on('message', (message) => {
        if (message !== 'shutdown') return;
        process.emit('SIGTERM');
        release();
      });
    `;
    const child = spawn(process.execPath, ['-e', source], {
      cwd: root,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      windowsHide: true,
    });
    const exited = once(child, 'exit');
    const base = `http://127.0.0.1:${port}`;
    const post = (roundNum) => fetch(base + '/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zhibo-Client': 'panel', Connection: 'close' },
      body: JSON.stringify({ type: 'init', payload: { roundNum } }),
      signal: AbortSignal.timeout(8000),
    }).then(async (res) => ({ status: res.status, data: await res.json() }));
    try {
      await waitForMessage(child, 'ready');
      const blocked = waitForMessage(child, 'blocked');
      const first = post(2);
      first.catch(() => {});
      await blocked;
      const during = await fetch(base + '/api/state', { headers: { Connection: 'close' } }).then((r) => r.json());
      assert.equal(during.roundNum, 1, 'pending state is not published');
      await assert.rejects(fsp.access(path.join(dir, 'state.json')), { code: 'ENOENT' });
      const queued = waitForMessage(child, 'queued');
      const second = post(3);
      second.catch(() => {});
      await queued;
      child.send('shutdown');
      const results = await Promise.all([first, second]);
      assert.deepEqual(results.map((r) => r.status), [200, 200]);
      assert.deepEqual(results.map((r) => r.data.state.roundNum), [2, 3]);
      assert.deepEqual(await exited, [0, null]);
      const saved = loadJson(path.join(dir, 'state.json'));
      assert.equal(saved.roundNum, 3);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
    }
  });
});

test('repaired seat, roster, lineup and preset IDs survive a restart before any operator write', { timeout: 12000 }, async () => {
  await withTempDir(async (dir) => {
    const stateFile = path.join(dir, 'state.json');
    const rosterFile = path.join(dir, 'roster.json');
    const oldState = {
      customState: 'keep',
      players: [{ id: 'p234567' }, { id: 'p234567' }, { id: '../bad', legacySeat: true }, { id: 'p345678' }],
    };
    const oldRoster = {
      customRoster: 'keep',
      players: [{ id: 'p234567', name: '同名' }, { id: 'p234567', name: '同名' }, { id: null, name: '旧选手' }],
      lineups: [{ id: 'old-lineup', ids: ['p234567', 'p234567', 'missing'] }, { id: 'old-lineup' }],
      presets: [{ id: 'bad id' }],
    };
    await fsp.writeFile(stateFile, JSON.stringify(oldState));
    await fsp.writeFile(rosterFile, JSON.stringify(oldRoster));

    async function readInstance() {
      const port = await freePort();
      const source = `
        const listen = require('node:http').Server.prototype.listen;
        require('node:http').Server.prototype.listen = function (...args) {
          this.once('listening', () => process.send('ready'));
          return listen.apply(this, args);
        };
        require('./server');
      `;
      const child = spawn(process.execPath, ['-e', source], {
        cwd: path.resolve(__dirname, '..'), windowsHide: true,
        env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir,
          ALLOWED_HOSTS: '', PANEL_ORIGIN: '', PANEL_PASSWORD: '', TRUSTED_PROXY_IPS: '' },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      const exited = once(child, 'exit');
      try {
        await waitForMessage(child, 'ready');
        const [state, roster] = await Promise.all(['/api/state', '/api/roster'].map(async (route) => {
          const response = await fetch(`http://127.0.0.1:${port}` + route, { signal: AbortSignal.timeout(4000) });
          assert.equal(response.status, 200);
          return response.json();
        }));
        return { seatIds: state.players.map((p) => p.id), roster };
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exited;
      }
    }

    const first = await readInstance();
    assert.equal(first.seatIds[0], 'p234567');
    assert.equal(first.seatIds[3], 'p345678');
    assert.equal(new Set(first.seatIds).size, 4);
    assert.equal(new Set(first.roster.players.map((p) => p.id)).size, 3);
    assert.notEqual(first.roster.lineups[0].id, first.roster.lineups[1].id);
    assert.deepEqual(first.roster.lineups[0].ids, ['p234567', null, null, null]);
    const savedState = loadJson(stateFile);
    const savedRoster = loadJson(rosterFile);
    assert.equal(savedState.customState, 'keep');
    assert.equal(savedState.players[2].legacySeat, true);
    assert.equal(savedRoster.customRoster, 'keep');
    assert.deepEqual(savedState.players.map((p) => p.id), first.seatIds);
    assert.equal(savedRoster.presets[0].id, first.roster.presets[0].id);
    assert.deepEqual(await readInstance(), first);
  });
});
