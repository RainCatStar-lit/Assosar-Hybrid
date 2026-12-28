'use strict';

function createUserStateService({ store, schoolSync } = {}) {
  if (!store || typeof store.listUsers !== 'function' || typeof store.readIndex !== 'function' || typeof store.dataRoot !== 'string') {
    throw new TypeError('user state store is required');
  }
  if (!schoolSync || typeof schoolSync.sync !== 'function') throw new TypeError('schoolSync is required');

  async function sync(options = {}) {
    return schoolSync.sync(options);
  }

  async function summary() {
    const users = await store.listUsers();
    const entries = [];
    for (const userKey of users) {
      let index = null;
      try {
        index = await store.readIndex(userKey);
      } catch {
        index = null;
      }
      entries.push({ userKey, index });
    }
    entries.sort((left, right) => String(right.index?.updatedAt || '').localeCompare(String(left.index?.updatedAt || '')));
    const lines = [`用户状态目录：${store.dataRoot}`, `用户数：${entries.length}`];
    if (entries.length === 0) {
      lines.push('（还没有用户状态；登录后运行 state sync）');
    }
    for (const { userKey, index } of entries.slice(0, 20)) {
      if (!index) {
        lines.push(`  - ${userKey}：state.json 缺失或不可读`);
        continue;
      }
      const modules = Object.entries(index.modules || {})
        .map(([name, meta]) => `${name}${meta?.status ? ':' + meta.status : ''}${meta?.count !== undefined ? '(' + meta.count + ')' : ''}`)
        .join(', ');
      lines.push(`  - ${userKey}：${index.activeSemester?.name || '无当前学期'}；更新 ${index.updatedAt || '未知'}；模块 ${modules || '无'}`);
      if (index.lastSync) lines.push(`    上次同步：${index.lastSync.ok ? '完成' : '部分完成'}（${index.lastSync.finishedAt || '未知时间'}）`);
    }
    if (entries.length > 20) lines.push(`  … 其余 ${entries.length - 20} 个用户`);
    return { ok: true, lines };
  }

  return { dataRoot: store.dataRoot, sync, summary };
}

module.exports = { createUserStateService };
