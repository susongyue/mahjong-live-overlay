'use strict';

const { randomInt, randomBytes } = require('node:crypto');
const ID_CHARS = '23456789abcdefghjkmnpqrstuvwxyz';
const PLAYER_ID_RE = /^p[23456789abcdefghjkmnpqrstuvwxyz]{6}$/;
const RECORD_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function isRecordId(id) {
  return typeof id === 'string' && RECORD_ID_RE.test(id);
}

function allocateId(taken, generate) {
  for (let tries = 0; tries < 64; tries++) {
    const id = generate();
    if (!taken.has(id)) return id;
  }
  throw new Error('无法为记录分配唯一标识');
}

function newPlayerId(taken) {
  return allocateId(taken, () => 'p' + Array.from({ length: 6 }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join(''));
}

function newRecordId(prefix, taken) {
  return allocateId(taken, () => prefix + randomBytes(12).toString('base64url'));
}

function recoverIds(ids, isValid, generate, excluded = []) {
  const reserved = new Set([...ids.filter(isValid), ...excluded]);
  const used = new Set();
  return ids.map((original) => {
    const id = isValid(original) && !used.has(original) ? original : generate(reserved);
    used.add(id);
    reserved.add(id);
    return id;
  });
}

// 旧阵容可能含重复选手或已失效的引用；同一 ID 只保留第一个位置。
function lineupSeatIds(ids, knownPlayers) {
  const used = new Set();
  return Array.from({ length: 4 }, (_, i) => {
    const id = Array.isArray(ids) ? ids[i] : null;
    if (!knownPlayers.has(id) || used.has(id)) return null;
    used.add(id);
    return id;
  });
}

module.exports = { PLAYER_ID_RE, RECORD_ID_RE, isRecordId, allocateId, newPlayerId, newRecordId, recoverIds, lineupSeatIds };
