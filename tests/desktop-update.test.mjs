import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { GitHubProvider } = require('electron-updater/out/providers/GitHubProvider.js');
const { build } = require('../package.json');

test('installer artifact name is GitHub-safe and matches the expected update asset', () => {
  assert.match(build.artifactName, /^AssosarHybrid-Setup-\$\{version\}\.\$\{ext\}$/);
  assert.doesNotMatch(build.artifactName, /\s/);
});

test('locked GitHub provider resolves a desktop-v stable release and its NSIS asset', async () => {
  const options = build.publish;
  const tag = 'desktop-v0.2.0';
  const release = `/${options.owner}/${options.repo}/releases`;
  const asset = 'AssosarHybrid-Setup-0.2.0.exe';
  const requests = [];
  const executor = { async request({ path, hostname }) {
    assert.equal(hostname, 'github.com');
    requests.push(path);
    if (path === `${release}.atom`) return `<feed><entry><title>Desktop</title><link href="https://github.com${release}/tag/${tag}"/></entry></feed>`;
    if (path === `${release}/latest`) return JSON.stringify({ tag_name: tag });
    if (path === `${release}/download/${tag}/latest.yml`) return JSON.stringify({ version: '0.2.0', files: [{ url: asset, sha512: 'fixture-only' }] });
    assert.fail(`Unexpected update request: ${path}`);
  } };
  const provider = new GitHubProvider(options, { allowPrerelease: false, fullChangelog: false }, { platform: 'win32', executor });
  const info = await provider.getLatestVersion();
  assert.equal(info.version, '0.2.0');
  assert.equal(info.tag, tag);
  assert.equal(provider.resolveFiles(info)[0].url.pathname, `${release}/download/${tag}/${asset}`);
  assert.deepEqual(requests, [`${release}.atom`, `${release}/latest`, `${release}/download/${tag}/latest.yml`]);
});
