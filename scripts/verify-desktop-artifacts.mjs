// Verifies that the generated updater metadata points at the real, intact installer
// and matches the version declared in package.json. Run after desktop:pack.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
const root = resolve(import.meta.dirname, '..');
const outputDir = resolve(root, process.argv[2] || 'build/desktop');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const metadataPath = join(outputDir, 'latest.yml');
if (!existsSync(metadataPath)) throw new Error(`Missing updater metadata: ${metadataPath}`);
const metadata = yaml.load(readFileSync(metadataPath, 'utf8'));
if (metadata.version !== pkg.version) {
  throw new Error(`latest.yml version ${metadata.version} does not match package.json version ${pkg.version}`);
}
const file = metadata.files?.[0];
if (!file?.url) throw new Error('latest.yml has no files[0].url');
if (file.url !== metadata.path || basename(file.url) !== file.url) {
  throw new Error(`latest.yml URL is not a flat asset name: ${file.url}`);
}
const installerPath = join(outputDir, file.url);
if (!existsSync(installerPath)) {
  throw new Error(`latest.yml points to a missing installer: ${file.url}`);
}
const installer = readFileSync(installerPath);
if (installer.length !== file.size) {
  throw new Error(`Installer size mismatch: metadata=${file.size} actual=${installer.length}`);
}
const digest = createHash('sha512').update(installer).digest('base64');
if (digest !== file.sha512 || digest !== metadata.sha512) {
  throw new Error('Installer sha512 does not match latest.yml');
}
if (!existsSync(`${installerPath}.blockmap`)) {
  throw new Error(`Missing blockmap: ${file.url}.blockmap`);
}
const unexpected = existsSync(outputDir)
  ? (await import('node:fs')).readdirSync(outputDir).filter(name => /\.exe$/i.test(name) && name !== file.url)
  : [];
if (unexpected.length) {
  throw new Error(`Unexpected extra installer(s) in output directory: ${unexpected.join(', ')}`);
}
console.log(`Updater metadata OK: ${file.url} (${installer.length} bytes, sha512 verified, blockmap present)`);
