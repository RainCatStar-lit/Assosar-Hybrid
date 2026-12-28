'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createGithubClient, safeFileName, safeSegment } = require('./github.cjs');

const SOURCE = { owner: 'RainCatStar-lit', repo: 'Assosar-Sendelta_Extention' };
const release = (assets) => [{
  tag_name: 'v0.9.0-beta.1',
  name: 'Test release',
  draft: false,
  prerelease: true,
  published_at: '2026-12-24T00:00:00Z',
  html_url: 'https://github.com/RainCatStar-lit/Assosar-Sendelta_Extention/releases/tag/v0.9.0-beta.1',
  assets
}];
const asset = (name, size, extra = {}) => ({
  name,
  size,
  content_type: 'application/octet-stream',
  digest: null,
  browser_download_url: `https://github.com/${SOURCE.owner}/${SOURCE.repo}/releases/download/v0.9.0-beta.1/${name}`,
  ...extra
});
const downloadable = (raw) => ({
  name: raw.name,
  size: raw.size,
  digest: raw.digest,
  contentType: raw.content_type,
  url: raw.browser_download_url
});

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'assosar-github-test-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

test('lists files from the newest non-draft GitHub release', async (t) => {
  const root = await tempRoot(t);
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    return new Response(JSON.stringify(release([asset('pack.zip', 123), asset('pack.zip.sha256', 91)])), {
      status: 200, headers: { 'content-type': 'application/json' }
    });
  };
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl });
  const result = await client.listLatestRelease();
  assert.equal(requests.length, 1);
  assert.match(requests[0], new RegExp(`^https://api\\.github\\.com/repos/${SOURCE.owner}/${SOURCE.repo}/releases`));
  assert.equal(result.repo, `${SOURCE.owner}/${SOURCE.repo}`);
  assert.equal(result.release.tag, 'v0.9.0-beta.1');
  assert.equal(result.release.prerelease, true);
  assert.deepEqual(result.files.map(file => file.name), ['pack.zip', 'pack.zip.sha256']);
  assert.equal(result.totalBytes, 214);
  assert.equal(client.directoryFor(result.release.tag), path.join(root, 'github', SOURCE.owner, SOURCE.repo, 'v0.9.0-beta.1'));
});

test('falls back to the cached release list when the GitHub API is rate limited', async (t) => {
  const root = await tempRoot(t);
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return new Response(JSON.stringify(release([asset('pack.zip', 123)])), { status: 200, headers: { etag: 'W/"fixture"' } });
    return new Response('{}', { status: 403 });
  };
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl });
  const first = await client.listLatestRelease();
  assert.equal(first.cached, undefined);
  const second = await client.listLatestRelease();
  assert.equal(second.cached, true);
  assert.equal(second.cacheReason, 'rate_limited');
  assert.equal(second.release.tag, first.release.tag);
  assert.deepEqual(second.files.map(file => file.name), ['pack.zip']);
  assert.equal(calls, 2);
});

test('rejects asset URLs outside the configured GitHub repository', async (t) => {
  const root = await tempRoot(t);
  const evil = asset('pack.zip', 10, { browser_download_url: 'https://github.com/other/repo/releases/download/v1/pack.zip' });
  const fetchImpl = async () => new Response(JSON.stringify(release([evil])), { status: 200 });
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl });
  await assert.rejects(client.listLatestRelease(), (error) => error.code === 'invalid_asset_url');
});

test('downloads a file into the versioned resource directory and verifies its digest', async (t) => {
  const root = await tempRoot(t);
  const content = Buffer.from('assosar-resource-fixture');
  const digest = `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;
  const progress = [];
  const fetchImpl = async () => new Response(content, { status: 200 });
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl });
  const file = downloadable(asset('pack.zip', content.length, { digest }));
  const result = await client.downloadFile({ file, version: 'v0.9.0-beta.1', onProgress: event => progress.push(event) });
  assert.equal(result.name, 'pack.zip');
  assert.equal(result.bytes, content.length);
  assert.equal(result.shaVerified, true);
  assert.deepEqual(await fsp.readFile(result.path), content);
  assert.equal(result.path, path.join(client.directoryFor('v0.9.0-beta.1'), 'pack.zip'));
  assert.ok(progress.length > 0);
  assert.equal(progress.at(-1).received, content.length);
});

test('removes the partial file and reports an integrity failure for tampered content', async (t) => {
  const root = await tempRoot(t);
  const content = Buffer.from('tampered');
  const wrongDigest = `sha256:${'0'.repeat(64)}`;
  const fetchImpl = async () => new Response(content, { status: 200 });
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl });
  await assert.rejects(
    client.downloadFile({ file: downloadable(asset('pack.zip', content.length, { digest: wrongDigest })), version: 'v0.9.0-beta.1' }),
    (error) => error.code === 'integrity_mismatch'
  );
  const files = await fsp.readdir(client.directoryFor('v0.9.0-beta.1')).catch(() => []);
  assert.deepEqual(files, []);
});

test('uses the download transport for asset downloads', async (t) => {
  const root = await tempRoot(t);
  const content = Buffer.from('separate-download-transport');
  let metadataCalls = 0;
  let downloadCalls = 0;
  const fetchImpl = async () => {
    metadataCalls += 1;
    return new Response(JSON.stringify(release([asset('pack.zip', content.length)])), { status: 200 });
  };
  const downloadFetchImpl = async () => {
    downloadCalls += 1;
    return new Response(content, { status: 200 });
  };
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl, downloadFetchImpl });
  const listed = await client.listLatestRelease();
  await client.downloadFile({ file: listed.files[0], version: listed.release.tag });
  assert.equal(metadataCalls, 1);
  assert.equal(downloadCalls, 1);
});

test('retries once after a transient network failure', async (t) => {
  const root = await tempRoot(t);
  const content = Buffer.from('retry-after-network-error');
  const digest = `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('connection reset');
    return new Response(content, { status: 200 });
  };
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl });
  const result = await client.downloadFile({
    file: downloadable(asset('pack.zip', content.length, { digest })),
    version: 'v0.9.0-beta.1'
  });
  assert.equal(calls, 2);
  assert.equal(result.bytes, content.length);
  assert.deepEqual(await fsp.readFile(result.path), content);
});

test('rejects unsafe file names and path segments', () => {
  for (const name of ['../evil', 'a/b', 'a\\b', 'CON', 'name.']) {
    assert.throws(() => safeFileName(name), (error) => error.code === 'invalid_file_name');
  }
  assert.equal(safeSegment('v0.9.0-beta.1'), 'v0.9.0-beta.1');
  assert.equal(safeSegment('../bad/tag'), '_bad_tag');
});

test('reports an error when the repository has no release', async (t) => {
  const root = await tempRoot(t);
  const fetchImpl = async () => new Response('[]', { status: 200 });
  const client = createGithubClient({ source: SOURCE, resourceRoot: root, fetchImpl });
  await assert.rejects(client.listLatestRelease(), (error) => error.code === 'no_release');
});
