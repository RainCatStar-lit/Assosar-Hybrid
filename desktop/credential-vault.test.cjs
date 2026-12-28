'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCredentialVault } = require('./credential-vault.cjs');

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`enc:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: buffer => Buffer.from(buffer.toString('utf8').slice(4), 'base64').toString('utf8')
  };
}

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'assosar-vault-test-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

test('vault stores no plaintext credentials and can decrypt them for the host', async (t) => {
  const root = await tempRoot(t);
  const vault = createCredentialVault({ dataRoot: root, safeStorage: fakeSafeStorage() });
  await vault.save({ name: 'student-fixture', password: 'CorrectHorse1!' });
  assert.deepEqual(await vault.loadCredentials(), { name: 'student-fixture', password: 'CorrectHorse1!' });
  assert.deepEqual(await vault.getInfo(), { available: true, hasStored: true, accountName: 'student-fixture' });
  const raw = await fsp.readFile(vault.vaultFile, 'utf8');
  assert.equal(raw.includes('student-fixture'), false);
  assert.equal(raw.includes('CorrectHorse1!'), false);
  assert.ok(JSON.parse(raw).encrypted.length > 10);
});

test('vault clear and unavailable storage behave safely', async (t) => {
  const root = await tempRoot(t);
  const vault = createCredentialVault({ dataRoot: root, safeStorage: fakeSafeStorage() });
  await vault.save({ name: 'student-fixture', password: 'CorrectHorse1!' });
  await vault.clear();
  assert.equal(await vault.loadCredentials(), null);
  assert.equal((await vault.getInfo()).hasStored, false);

  const unavailable = createCredentialVault({
    dataRoot: root,
    safeStorage: { isEncryptionAvailable: () => false, encryptString: () => { throw new Error('no'); }, decryptString: () => { throw new Error('no'); } }
  });
  assert.deepEqual(await unavailable.getInfo(), { available: false, hasStored: false, accountName: '' });
  await assert.rejects(() => unavailable.save({ name: 'a', password: 'b' }), /系统安全存储不可用/);
});

test('vault does not expose credentials when the encrypted file is tampered', async (t) => {
  const root = await tempRoot(t);
  const vault = createCredentialVault({ dataRoot: root, safeStorage: fakeSafeStorage() });
  await vault.save({ name: 'student-fixture', password: 'CorrectHorse1!' });
  await fsp.writeFile(vault.vaultFile, JSON.stringify({ schema: 'assosar.auto-login/1', encrypted: 'bad-data' }));
  assert.equal(await vault.loadCredentials(), null);
  assert.equal((await vault.getInfo()).hasStored, false);
});
