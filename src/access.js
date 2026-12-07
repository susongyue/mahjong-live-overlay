'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { isIP } = require('node:net');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const LOOPBACK_IPS = ['127.0.0.1', '::1'];

function authority(value) {
  if (typeof value !== 'string') return null;
  const m = /^(?:\[([a-f0-9:.]+)\]|([a-z0-9.-]+))(?::([0-9]{1,5}))?$/i.exec(value);
  if (!m) return null;
  let name;
  if (m[1]) {
    if (isIP(m[1]) !== 6) return null;
    name = new URL(`http://[${m[1]}]`).hostname;
  } else {
    name = m[2].toLowerCase();
    if (name.length > 253 || !name.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  }
  const port = m[3] === undefined ? null : Number(m[3]);
  return port === null || (port > 0 && port <= 65535) ? { name, port } : null;
}

function remoteIp(value) {
  const family = isIP(value || '');
  if (family === 4) return value;
  if (family !== 6 || value.includes('%')) return null;
  const ip = new URL(`http://[${value}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(ip);
  if (!mapped) return ip;
  return mapped.slice(1).flatMap((part) => {
    const n = Number.parseInt(part, 16);
    return [n >>> 8, n & 255];
  }).join('.');
}

function endpointOrigin(scheme, host) {
  const defaultPort = scheme === 'https' ? 443 : 80;
  return `${scheme}://${host.name}${host.port && host.port !== defaultPort ? ':' + host.port : ''}`;
}

function parseOrigin(value) {
  if (typeof value !== 'string') return null;
  const m = /^(https?):\/\/([^/]+)$/.exec(value);
  const host = m && authority(m[2]);
  return host ? endpointOrigin(m[1], host) : null;
}

function list(value) {
  return (value || '').split(',').map((part) => part.trim()).filter(Boolean);
}

function hash(value) {
  return createHash('sha256').update(value).digest();
}

function createAccessPolicy({ host, port, env }) {
  const bindName = host === '::1' ? '[::1]' : host.toLowerCase();
  const loopbackBind = LOOPBACK_HOSTS.has(bindName);
  const allow = list(env.ALLOWED_HOSTS).map((part) => {
    const entry = authority(part);
    if (!entry) throw new Error('ALLOWED_HOSTS 需填写逗号分隔的主机或主机:端口');
    return entry;
  });
  const originSetting = (env.PANEL_ORIGIN || '').trim().replace(/\/$/, '');
  const panelOrigin = parseOrigin(originSetting);
  const password = env.PANEL_PASSWORD || '';
  if ((originSetting || password) && (!panelOrigin?.startsWith('https://') || !/^[A-Za-z0-9_-]{32,128}$/.test(password))) {
    throw new Error('远程控制台需要同时设置 HTTPS 的 PANEL_ORIGIN 和 32–128 位 URL 安全的 PANEL_PASSWORD');
  }
  if (!loopbackBind && !allow.length && !panelOrigin) {
    throw new Error('非本机监听必须设置 ALLOWED_HOSTS 或 PANEL_ORIGIN');
  }
  const panelEndpoint = panelOrigin && authority(panelOrigin.slice('https://'.length));
  const configuredProxies = list(env.TRUSTED_PROXY_IPS);
  const proxies = new Set((configuredProxies.length ? configuredProxies : LOOPBACK_IPS).map((part) => {
    const ip = remoteIp(part);
    if (!ip) throw new Error('TRUSTED_PROXY_IPS 仅支持逗号分隔的精确 IPv4/IPv6 地址');
    return ip;
  }));
  const credentials = panelOrigin && hash(`panel:${password}`);

  function verifyAuth(value) {
    const m = typeof value === 'string' && /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(value);
    return Boolean(m && timingSafeEqual(credentials, hash(Buffer.from(m[1], 'base64'))));
  }

  function requestAccess(req) {
    const h = authority(req.headers.host);
    if (!h) return null;
    const localHost = loopbackBind && LOOPBACK_HOSTS.has(h.name) && (h.port === null || h.port === port);
    const configuredHost = allow.some((entry) => entry.name === h.name && (entry.port === null || entry.port === h.port));
    const panelHost = panelEndpoint && h.name === panelEndpoint.name && (h.port ?? 443) === (panelEndpoint.port ?? 443);
    if (!localHost && !configuredHost && !panelHost) return null;

    const ip = remoteIp(req.socket.remoteAddress);
    // 只使用实际 TCP 对端的身份；外部 Host 与协议均不取自任意转发头。
    const proxyHttps = proxies.has(ip) && req.headers['x-forwarded-proto'] === 'https';
    const scheme = proxyHttps ? 'https' : 'http';
    const origin = endpointOrigin(scheme, h);
    const suppliedOrigin = req.headers.origin;
    const sameOrigin = suppliedOrigin === undefined || parseOrigin(suppliedOrigin) === origin;
    const forwarded = Object.keys(req.headers).some((key) => key === 'forwarded' || key.startsWith('x-forwarded-'));
    const localPanel = !panelOrigin && localHost && LOOPBACK_IPS.includes(ip) && !forwarded;
    const remotePanel = Boolean(panelOrigin && proxyHttps && origin === panelOrigin);
    const authorized = localPanel || (remotePanel && verifyAuth(req.headers.authorization));
    return { sameOrigin, panel: authorized, challenge: remotePanel };
  }

  return { requestAccess, panelOrigin, loopbackBind };
}

module.exports = { createAccessPolicy };
