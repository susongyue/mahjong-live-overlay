'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function loadJson(file, empty) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return empty;
    throw new Error(`无法读取 ${path.basename(file)}。原文件未被覆盖；请检查格式或恢复备份。`, { cause: err });
  }
}

async function atomicWrite(file, data) {
  const temp = `${file}.tmp-${randomUUID()}`;
  let handle;
  let created = false;
  try {
    handle = await fs.promises.open(temp, 'wx', 0o600);
    created = true;
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(temp, file);
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    if (created) await fs.promises.unlink(temp).catch(() => {});
    throw err;
  }
}

function createWriteQueue() {
  let tail = Promise.resolve();
  return {
    run(write) {
      const pending = tail.then(write);
      // 失败由提交方处理；下一次写入不继承上一次的失败。
      tail = pending.then(() => {}, () => {});
      return pending;
    },
    idle: () => tail,
  };
}

module.exports = { loadJson, atomicWrite, createWriteQueue };
