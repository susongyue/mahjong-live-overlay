'use strict';

function createStateFeed({ getState, maxClients = 32, reservedPanel = 2, maxBuffer = 1024 * 1024, heartbeatMs = 15000 }) {
  const clients = new Map();
  let heartbeat;
  let viewers = 0;
  let closed = false;

  function remove(client) {
    if (!clients.has(client)) return;
    if (!clients.get(client)) viewers--;
    clients.delete(client);
    if (clients.size === 0) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
  }

  function write(client, chunk, bytes) {
    if (client.destroyed || client.writableEnded) { remove(client); return; }
    // 写入缓冲区设上限；断开的客户端重连时会收到完整的最新快照。
    if (client.writableLength + bytes <= maxBuffer) {
      try { client.write(chunk); return; } catch { /* 连接已不可用 */ }
    }
    remove(client);
    client.destroy();
  }

  function snapshot(panel) {
    return `data: ${JSON.stringify(getState(panel))}\n\n`;
  }

  function ping() {
    const frame = ': ping\n\n';
    for (const client of clients.keys()) write(client, frame, Buffer.byteLength(frame));
  }

  return {
    subscribe(client, panel, headers) {
      if (closed || clients.has(client) || clients.size >= maxClients || (!panel && viewers >= maxClients - reservedPanel)) return false;
      client.writeHead(200, headers);
      client.once('close', () => remove(client));
      clients.set(client, panel);
      if (!panel) viewers++;
      if (!heartbeat) heartbeat = setInterval(ping, heartbeatMs);
      const frame = 'retry: 1500\n\n' + snapshot(panel);
      write(client, frame, Buffer.byteLength(frame));
      return true;
    },
    broadcast() {
      const frames = new Map();
      for (const [client, panel] of clients) {
        if (!frames.has(panel)) {
          const frame = snapshot(panel);
          frames.set(panel, { frame, bytes: Buffer.byteLength(frame) });
        }
        const { frame, bytes } = frames.get(panel);
        write(client, frame, bytes);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      heartbeat = undefined;
      for (const client of clients.keys()) {
        remove(client);
        client.destroy();
      }
    },
  };
}

module.exports = { createStateFeed };
