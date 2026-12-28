'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const INDEX_SCHEMA = 'assosar.user-state/1';
const MODULE_SCHEMA = 'assosar.user-state.module/1';
const API_STATE_SCHEMA = 'assosar.user-state.api-state/1';
const USER_KEY_PATTERN = /^u-[0-9a-f]{16,64}$/;
const MODULE_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

function resolveUserKey(account) {
  if (!account || typeof account !== 'object') throw new TypeError('account is required');
  const slots = ['schoolId', 'orgId', 'studentInfoId', 'orgUserId'].map(key => {
    const value = account[key];
    return value === undefined || value === null ? '' : String(value);
  });
  let basis;
  if (slots.some(Boolean)) basis = slots.join('|');
  else if (typeof account.loginName === 'string' && account.loginName.trim()) basis = `login:${account.loginName.trim()}`;
  else throw new Error('无法从账号数据确定稳定用户标识');
  const digest = crypto.createHash('sha256').update(`assosar-user-state:${basis}`, 'utf8').digest('hex').slice(0, 24);
  return `u-${digest}`;
}

function createUserStateStore({ dataRoot } = {}) {
  if (typeof dataRoot !== 'string' || !dataRoot) throw new TypeError('dataRoot is required');
  const root = path.resolve(dataRoot);
  const usersRoot = path.join(root, 'users');

  function checkUserKey(userKey) {
    if (typeof userKey !== 'string' || !USER_KEY_PATTERN.test(userKey)) throw new Error('用户状态键无效');
    return userKey;
  }

  function checkModuleName(moduleName) {
    if (typeof moduleName !== 'string' || !MODULE_NAME_PATTERN.test(moduleName)) throw new Error('用户状态模块名无效');
    return moduleName;
  }

  function userDirectory(userKey) {
    return path.join(usersRoot, checkUserKey(userKey));
  }

  function modulePath(userKey, moduleName) {
    return path.join(userDirectory(userKey), `${checkModuleName(moduleName)}.json`);
  }

  function indexFile(userKey) {
    return path.join(userDirectory(userKey), 'state.json');
  }

  async function readJson(file) {
    try {
      return JSON.parse(await fsp.readFile(file, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function writeJsonAtomic(file, value) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fsp.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8');
    try {
      await fsp.rename(temporary, file);
    } catch (error) {
      await fsp.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function readIndex(userKey) {
    return readJson(indexFile(checkUserKey(userKey)));
  }

  async function writeIndex(userKey, index) {
    const checked = checkUserKey(userKey);
    if (!index || typeof index !== 'object' || Array.isArray(index)) throw new TypeError('用户状态索引必须是对象');
    const { schema: _schema, userKey: _userKey, ...rest } = index;
    const document = { schema: INDEX_SCHEMA, userKey: checked, ...rest };
    await writeJsonAtomic(indexFile(checked), document);
    return document;
  }

  async function readModule(userKey, moduleName) {
    return readJson(modulePath(userKey, moduleName));
  }

  async function writeModule(userKey, moduleName, moduleDocument) {
    const checked = checkUserKey(userKey);
    const name = checkModuleName(moduleName);
    if (!moduleDocument || typeof moduleDocument !== 'object' || Array.isArray(moduleDocument)) {
      throw new TypeError('用户状态模块必须是对象');
    }
    const { schema: _schema, module: _module, ...rest } = moduleDocument;
    const document = { schema: MODULE_SCHEMA, module: name, ...rest };
    await writeJsonAtomic(modulePath(checked, name), document);
    return document;
  }

  async function readApiState(userKey) {
    return readJson(path.join(userDirectory(checkUserKey(userKey)), 'api-state.json'));
  }

  async function writeApiState(userKey, operations, meta = {}) {
    const checked = checkUserKey(userKey);
    const document = {
      schema: API_STATE_SCHEMA,
      updatedAt: meta.updatedAt || new Date().toISOString(),
      operations: operations && typeof operations === 'object' ? operations : {}
    };
    await writeJsonAtomic(path.join(userDirectory(checked), 'api-state.json'), document);
    return document;
  }

  async function listUsers() {
    try {
      const entries = await fsp.readdir(usersRoot, { withFileTypes: true });
      return entries
        .filter(entry => entry.isDirectory() && USER_KEY_PATTERN.test(entry.name))
        .map(entry => entry.name)
        .sort();
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  return {
    dataRoot: root,
    usersRoot,
    resolveUserKey,
    userDirectory,
    modulePath,
    readIndex,
    writeIndex,
    readModule,
    writeModule,
    readApiState,
    writeApiState,
    listUsers
  };
}

module.exports = {
  INDEX_SCHEMA,
  MODULE_SCHEMA,
  API_STATE_SCHEMA,
  resolveUserKey,
  createUserStateStore
};
