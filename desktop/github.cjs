'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_SOURCE = Object.freeze({ owner: 'RainCatStar-lit', repo: 'Assosar-Sendelta_Extention' });
const USER_AGENT = 'Assosar-Desktop-Prototype';
const API_BASE = 'https://api.github.com';
const MAX_FILES = 100;
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const READ_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 20_000;
const IDLE_TIMEOUT_MS = 30_000;
const DOWNLOAD_ATTEMPTS = 2;

class GithubResourceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GithubResourceError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new GithubResourceError(code, message);
}

function safeFileName(name) {
  if (typeof name !== 'string' || !name || name.length > 200) {
    fail('invalid_file_name', 'GitHub 返回了无效的文件名。');
  }
  if (name !== name.trim() || name === '.' || name === '..' || name.endsWith('.') || name.endsWith(' ')) {
    fail('invalid_file_name', `GitHub 返回了不安全的文件名：${name}`);
  }
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
    fail('invalid_file_name', `GitHub 返回了不安全的文件名：${name}`);
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) {
    fail('invalid_file_name', `GitHub 返回了 Windows 保留文件名：${name}`);
  }
  return name;
}

function safeSegment(value) {
  const text = String(value ?? '').trim();
  if (!text) fail('invalid_version', '缺少资源版本或仓库名称。');
  const cleaned = text.replace(/[^0-9A-Za-z._-]+/g, '_').replace(/^\.+/, '').slice(0, 120);
  if (!cleaned) fail('invalid_version', '资源版本或仓库名称无法用于目录名。');
  return cleaned;
}

function parseSha256(digest) {
  if (digest == null || digest === '') return null;
  const match = /^sha256:([0-9a-f]{64})$/i.exec(String(digest));
  if (!match) fail('unsupported_digest', 'GitHub 返回了无法校验的文件摘要。');
  return match[1].toLowerCase();
}

function parseHttpsUrl(value, message) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('not https');
    return url;
  } catch {
    fail('invalid_asset_url', message || 'GitHub 返回了不安全的资源地址。');
  }
}

function isReleaseDownloadUrl(url, source) {
  return url.hostname === 'github.com' &&
    url.pathname.startsWith(`/${source.owner}/${source.repo}/releases/download/`);
}

function isAllowedDownloadHost(url) {
  return url.protocol === 'https:' &&
    (url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com'));
}

function validateSource(source) {
  if (!source || typeof source.owner !== 'string' || typeof source.repo !== 'string' ||
      !/^[A-Za-z0-9_.-]+$/.test(source.owner) || !/^[A-Za-z0-9_.-]+$/.test(source.repo)) {
    throw new TypeError('Invalid GitHub source configuration');
  }
  return { owner: source.owner, repo: source.repo };
}

function normalizeAsset(raw, source) {
  const name = safeFileName(raw?.name);
  const url = parseHttpsUrl(raw?.browser_download_url, `文件 ${name} 的下载地址不受信任。`);
  if (!isReleaseDownloadUrl(url, source)) {
    fail('invalid_asset_url', `文件 ${name} 不在预期的 GitHub Release 中。`);
  }
  const size = Number(raw?.size);
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) {
    fail('invalid_asset_size', `文件 ${name} 的大小超出允许范围。`);
  }
  return {
    name,
    size,
    contentType: typeof raw?.content_type === 'string' ? raw.content_type : '',
    digest: raw?.digest ?? null,
    url: url.href
  };
}

function toPublicError(error) {
  if (error instanceof GithubResourceError) return { code: error.code, message: error.message };
  return { code: 'internal', message: '操作失败，请稍后重试。' };
}

function createGithubClient({ source = DEFAULT_SOURCE, resourceRoot, fetchImpl = globalThis.fetch, downloadFetchImpl = fetchImpl } = {}) {
  const fixedSource = validateSource(source);
  if (typeof resourceRoot !== 'string' || !resourceRoot) throw new TypeError('resourceRoot is required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (typeof downloadFetchImpl !== 'function') throw new TypeError('downloadFetchImpl must be a function');

  const baseDir = path.join(resourceRoot, 'github', safeSegment(fixedSource.owner), safeSegment(fixedSource.repo));

  function directoryFor(version) {
    return path.join(baseDir, safeSegment(version));
  }

  const releaseCacheFile = path.join(baseDir, 'cache', 'release.json');

  async function readReleaseCache() {
    try {
      const cached = JSON.parse(await fsp.readFile(releaseCacheFile, 'utf8'));
      if (!cached || typeof cached !== 'object' || !cached.result || !Array.isArray(cached.result.files)) return null;
      return cached;
    } catch {
      return null;
    }
  }

  async function writeReleaseCache(etag, result) {
    try {
      await fsp.mkdir(path.dirname(releaseCacheFile), { recursive: true });
      await fsp.writeFile(releaseCacheFile, JSON.stringify({
        savedAt: new Date().toISOString(), etag: etag || null, result
      }, null, 2), 'utf8');
    } catch {
      // The cache is an optional resilience layer; listing still works without it.
    }
  }

  function normalizeRelease(release) {
    if (!release || typeof release !== 'object') fail('format', 'GitHub 返回的文件列表格式无法识别。');
    const assets = Array.isArray(release.assets) ? release.assets : [];
    if (assets.length > MAX_FILES) fail('too_many_files', 'GitHub Release 中的文件数量过多。');
    const files = assets.map(asset => normalizeAsset(asset, fixedSource));
    if (new Set(files.map(file => file.name)).size !== files.length) {
      fail('duplicate_file', 'GitHub Release 中存在重名文件。');
    }
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > MAX_TOTAL_BYTES) fail('too_large', 'GitHub Release 中的文件总大小超出允许范围。');
    return {
      repo: `${fixedSource.owner}/${fixedSource.repo}`,
      release: {
        tag: String(release.tag_name || ''),
        name: String(release.name || release.tag_name || ''),
        prerelease: release.prerelease === true,
        publishedAt: release.published_at || null,
        htmlUrl: typeof release.html_url === 'string' ? release.html_url : null
      },
      files,
      totalBytes
    };
  }

  function withCache(result, cacheReason) {
    return { ...result, cached: true, cacheReason };
  }

  async function listLatestRelease() {
    const url = `${API_BASE}/repos/${encodeURIComponent(fixedSource.owner)}/${encodeURIComponent(fixedSource.repo)}/releases?per_page=5`;
    const cache = await readReleaseCache();
    const headers = {
      'User-Agent': USER_AGENT,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (cache?.etag) headers['If-None-Match'] = cache.etag;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(READ_TIMEOUT_MS)
      });
    } catch (error) {
      if (cache) return withCache(cache.result, 'network');
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        fail('timeout', '连接 GitHub 超时，请检查网络或代理后重试。');
      }
      fail('network', '无法连接 GitHub，请检查网络或代理后重试。');
    }
    if (response.status === 304 && cache) return withCache(cache.result, 'not_modified');
    if (!response.ok) {
      if ((response.status === 403 || response.status === 429) && cache) return withCache(cache.result, 'rate_limited');
      if (response.status === 404) fail('not_found', '找不到 GitHub 仓库或发布信息。');
      if (response.status === 403 || response.status === 429) {
        fail('rate_limited', 'GitHub 限制了本次请求，请稍后再试。');
      }
      fail('github_http', `GitHub 请求失败（HTTP ${response.status}）。`);
    }
    let releases;
    try {
      releases = await response.json();
    } catch {
      fail('format', 'GitHub 返回的文件列表格式无法识别。');
    }
    if (!Array.isArray(releases)) fail('format', 'GitHub 返回的文件列表格式无法识别。');
    const release = releases.find(item => item && item.draft !== true);
    if (!release) fail('no_release', '这个 GitHub 仓库还没有可读取的 Release。');
    const result = normalizeRelease(release);
    await writeReleaseCache(response.headers?.get?.('etag'), result);
    return result;
  }

  async function downloadOnce({ name, url, expected, expectedSize, finalPath, onProgress, attempt }) {
    const tempPath = `${finalPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.${attempt}.part`;
    const controller = new AbortController();
    let timer = null;
    const arm = ms => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), ms);
    };

    let response;
    try {
      arm(CONNECT_TIMEOUT_MS);
      response = await downloadFetchImpl(url.href, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream' },
        signal: controller.signal
      });
    } catch {
      if (timer) clearTimeout(timer);
      if (controller.signal.aborted) fail('timeout', `连接 GitHub 下载源超时，请检查网络后重试。`);
      fail('network', `无法下载 ${name}，请检查网络或代理后重试。`);
    }
    if (!response.ok) {
      if (timer) clearTimeout(timer);
      if (response.status === 404) fail('asset_not_found', `GitHub 上找不到文件 ${name}。`);
      fail('github_http', `下载 ${name} 失败（HTTP ${response.status}）。`);
    }
    if (response.url) {
      const finalUrl = parseHttpsUrl(response.url, `文件 ${name} 的下载地址被重定向到了不受信任的位置。`);
      if (!isAllowedDownloadHost(finalUrl)) {
        if (timer) clearTimeout(timer);
        fail('invalid_redirect', `文件 ${name} 的下载地址被重定向到了不受信任的位置。`);
      }
    }
    if (!response.body) {
      if (timer) clearTimeout(timer);
      fail('download_failed', `GitHub 没有返回 ${name} 的内容。`);
    }

    const body = typeof response.body[Symbol.asyncIterator] === 'function'
      ? response.body
      : require('node:stream').Readable.fromWeb(response.body);
    const hash = crypto.createHash('sha256');
    let received = 0;
    let handle;
    try {
      handle = await fsp.open(tempPath, 'w');
      arm(IDLE_TIMEOUT_MS);
      for await (const chunk of body) {
        arm(IDLE_TIMEOUT_MS);
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        received += bytes.length;
        if (received > expectedSize) {
          fail('size_mismatch', `${name} 的实际大小与 GitHub 提供的信息不一致。`);
        }
        hash.update(bytes);
        await handle.write(bytes);
        if (typeof onProgress === 'function') onProgress({ received, total: expectedSize });
      }
      await handle.close();
      handle = null;
      if (timer) clearTimeout(timer);
    } catch (error) {
      if (timer) clearTimeout(timer);
      if (handle) await handle.close().catch(() => {});
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      if (error instanceof GithubResourceError) throw error;
      if (controller.signal.aborted) fail('timeout', `下载 ${name} 超时，请检查网络后重试。`);
      fail('network', `下载 ${name} 时网络中断，请检查网络后重试。`);
    }

    try {
      if (received !== expectedSize) {
        fail('size_mismatch', `${name} 的实际大小与 GitHub 提供的信息不一致。`);
      }
      const sha256 = hash.digest('hex');
      if (expected && expected !== sha256) {
        fail('integrity_mismatch', `${name} 的 SHA-256 校验失败，文件没有保存。`);
      }
      await fsp.rename(tempPath, finalPath);
      return { name, path: finalPath, bytes: received, sha256, shaVerified: Boolean(expected) };
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function downloadFile({ file, version, onProgress } = {}) {
    if (!file || typeof file !== 'object') fail('invalid_file', '缺少要下载的文件。');
    const name = safeFileName(file.name);
    const expected = parseSha256(file.digest);
    const expectedSize = Number(file.size);
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > MAX_FILE_BYTES) {
      fail('invalid_asset_size', `文件 ${name} 的大小超出允许范围。`);
    }
    const url = parseHttpsUrl(file.url, `文件 ${name} 的下载地址不受信任。`);
    if (!isReleaseDownloadUrl(url, fixedSource)) {
      fail('invalid_asset_url', `文件 ${name} 不在预期的 GitHub Release 中。`);
    }

    const directory = directoryFor(version);
    const finalPath = path.resolve(directory, name);
    if (path.dirname(finalPath) !== path.resolve(directory)) {
      fail('invalid_file_name', `文件 ${name} 的目标路径不安全。`);
    }
    await fsp.mkdir(directory, { recursive: true });

    let lastError;
    for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
      try {
        return await downloadOnce({ name, url, expected, expectedSize, finalPath, onProgress, attempt });
      } catch (error) {
        lastError = error;
        const retryable = error instanceof GithubResourceError && (error.code === 'network' || error.code === 'timeout');
        if (!retryable || attempt >= DOWNLOAD_ATTEMPTS) break;
        if (typeof onProgress === 'function') onProgress({ received: 0, total: expectedSize, retrying: true });
        await new Promise(resolve => setTimeout(resolve, 600));
      }
    }
    throw lastError;
  }

  return { source: fixedSource, baseDir, directoryFor, listLatestRelease, downloadFile };
}

module.exports = {
  DEFAULT_SOURCE,
  USER_AGENT,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  GithubResourceError,
  safeFileName,
  safeSegment,
  parseSha256,
  toPublicError,
  createGithubClient
};
