'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const SCHEMA = 'assosar.auto-login/1';

function createCredentialVault({ dataRoot, safeStorage } = {}) {
  if (typeof dataRoot !== 'string' || !dataRoot) throw new TypeError('dataRoot is required');
  if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function' ||
      typeof safeStorage.encryptString !== 'function' || typeof safeStorage.decryptString !== 'function') {
    throw new TypeError('safeStorage is required');
  }
  const secretsRoot = path.join(path.resolve(dataRoot), 'secrets');
  const vaultFile = path.join(secretsRoot, 'auto-login.json');

  function available() {
    try {
      return safeStorage.isEncryptionAvailable() === true;
    } catch {
      return false;
    }
  }

  async function readRecord() {
    try {
      const record = JSON.parse(await fsp.readFile(vaultFile, 'utf8'));
      if (!record || record.schema !== SCHEMA || typeof record.encrypted !== 'string' || !record.encrypted) return null;
      return record;
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      return null;
    }
  }

  async function loadCredentials() {
    if (!available()) return null;
    const record = await readRecord();
    if (!record) return null;
    try {
      const plain = safeStorage.decryptString(Buffer.from(record.encrypted, 'base64'));
      const data = JSON.parse(plain);
      if (data?.schema !== SCHEMA || typeof data.name !== 'string' || !data.name || typeof data.password !== 'string' || !data.password) return null;
      return { name: data.name, password: data.password };
    } catch {
      return null;
    }
  }

  async function getInfo() {
    if (!available()) return { available: false, hasStored: false, accountName: '' };
    const credentials = await loadCredentials();
    return credentials
      ? { available: true, hasStored: true, accountName: credentials.name }
      : { available: true, hasStored: false, accountName: '' };
  }

  async function save({ name, password } = {}) {
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('账号不能为空');
    if (typeof password !== 'string' || !password) throw new TypeError('密码不能为空');
    if (!available()) throw new Error('系统安全存储不可用，无法保存自动登录凭据');
    const encrypted = safeStorage.encryptString(JSON.stringify({
      schema: SCHEMA, name: name.trim(), password, savedAt: new Date().toISOString()
    }));
    await fsp.mkdir(secretsRoot, { recursive: true });
    const temporary = `${vaultFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const record = { schema: SCHEMA, encrypted: encrypted.toString('base64'), updatedAt: new Date().toISOString() };
    await fsp.writeFile(temporary, JSON.stringify(record, null, 2) + '\n', 'utf8');
    try {
      await fsp.rename(temporary, vaultFile);
    } catch (error) {
      await fsp.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function clear() {
    await fsp.rm(vaultFile, { force: true });
  }

  return { available, getInfo, loadCredentials, save, clear, vaultFile };
}

module.exports = { SCHEMA, createCredentialVault };
