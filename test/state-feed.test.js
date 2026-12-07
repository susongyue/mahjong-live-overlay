'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { createStateFeed } = require('../src/state-feed');

class Client extends EventEmitter {
  frames = [];
  writableLength = 0;
  destroyed = false;
  destroyCalls = 0;

  writeHead(status, headers) { this.response = { status, headers }; }
  write(frame) {
    this.frames.push(frame);
    this.emit('frame', frame);
    return this.writableLength === 0;
  }
  destroy() {
    this.destroyCalls++;
    this.destroyed = true;
    this.emit('close');
  }
}

const headers = { 'Content-Type': 'text/event-stream' };

test('SSE reserves panel capacity and releases slots on disconnect', (t) => {
  const feed = createStateFeed({ getState: () => ({}), maxClients: 3, reservedPanel: 1 });
  t.after(() => feed.close());
  const first = new Client();
  const second = new Client();
  const blocked = new Client();
  assert.equal(feed.subscribe(first, false, headers), true);
  assert.equal(feed.subscribe(second, false, headers), true);
  assert.equal(feed.subscribe(first, false, headers), false, 'the same response cannot take two slots');
  assert.equal(feed.subscribe(blocked, false, headers), false);
  assert.equal(blocked.response, undefined, 'caller can still send an HTTP error');
  assert.equal(feed.subscribe(new Client(), true, headers), true);
  assert.equal(feed.subscribe(new Client(), true, headers), false);

  first.destroy();
  assert.equal(feed.subscribe(blocked, false, headers), true);
  assert.deepEqual(blocked.response, { status: 200, headers });
  assert.deepEqual(blocked.frames, ['retry: 1500\n\ndata: {}\n\n']);
});

test('SSE serializes each subscribed view once per broadcast', (t) => {
  const calls = [];
  let points = 25000;
  const feed = createStateFeed({ getState(panel) {
    calls.push(panel);
    return panel ? { points, handId: 'test-hand' } : { points };
  } });
  t.after(() => feed.close());
  const views = [false, false, true, true];
  const clients = views.map((panel) => {
    const client = new Client();
    assert.equal(feed.subscribe(client, panel, headers), true);
    return client;
  });
  assert.deepEqual(calls, views);
  calls.length = 0;
  points = 27100;
  feed.broadcast();
  assert.deepEqual(calls, [false, true]);
  for (const [i, client] of clients.entries()) {
    const data = views[i] ? { points, handId: 'test-hand' } : { points };
    assert.equal(client.frames.at(-1), `data: ${JSON.stringify(data)}\n\n`);
  }
});

test('SSE disconnects over-budget clients by byte size and gives reconnects fresh state', (t) => {
  let state = { name: '测试', points: 25000 };
  const frame = () => `data: ${JSON.stringify(state)}\n\n`;
  const maxBuffer = 128;
  const feed = createStateFeed({ getState: () => state, maxBuffer, maxClients: 2, reservedPanel: 0 });
  t.after(() => feed.close());
  const slow = new Client();
  const healthy = new Client();
  assert.equal(feed.subscribe(slow, false, headers), true);
  assert.equal(feed.subscribe(healthy, false, headers), true);

  state = { ...state, points: 27100 };
  slow.writableLength = maxBuffer - Buffer.byteLength(frame());
  feed.broadcast();
  assert.equal(slow.destroyed, false, 'exactly at the byte limit is permitted');
  assert.equal(slow.frames.at(-1), frame());
  slow.writableLength++;
  state = { ...state, points: 26000 };
  feed.broadcast();
  assert.equal(slow.destroyCalls, 1);
  assert.equal(slow.frames.length, 2, 'overflow frame was not queued');
  assert.equal(healthy.frames.at(-1), frame());

  const reconnect = new Client();
  assert.equal(feed.subscribe(reconnect, false, headers), true);
  assert.deepEqual(reconnect.frames, ['retry: 1500\n\n' + frame()]);
});

test('SSE heartbeats carry no state and close ends clients and admissions', { timeout: 2000 }, async (t) => {
  let stateReads = 0;
  const feed = createStateFeed({ getState: () => { stateReads++; return {}; }, heartbeatMs: 10 });
  t.after(() => feed.close());
  const overlay = new Client();
  const panel = new Client();
  assert.equal(feed.subscribe(overlay, false, headers), true);
  assert.equal(feed.subscribe(panel, true, headers), true);
  const pings = await Promise.all([once(overlay, 'frame'), once(panel, 'frame')]);
  assert.deepEqual(pings, [[': ping\n\n'], [': ping\n\n']]);
  assert.equal(stateReads, 2);
  feed.close();
  feed.close();
  feed.broadcast();
  assert.equal(overlay.destroyCalls, 1);
  assert.equal(panel.destroyCalls, 1);
  assert.equal(feed.subscribe(new Client(), true, headers), false);
  assert.equal(stateReads, 2);
});
