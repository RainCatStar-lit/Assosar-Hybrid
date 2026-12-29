'use strict';

/**
 * Assosar desktop plugin manager + marketplace source layer.
 *
 * Plugins are UI-only: this module NEVER requires/executes plugin code. It only
 * validates manifests, installs package content into the per-user plugin root,
 * and tracks the enabled state of external plugins.
 *
 * Public factory: createPluginManager({ appDir, dataRoot, fetchImpl, runCommand, now, sourcesFile })
 */

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const zlib = require('node:zlib');
const { THEME_FILENAME, parseThemeDocument } = require('./theme-contract.cjs');

const PLUGIN_SCHEMA = 'assosar.plugin/1';
const PLUGIN_SOURCES_SCHEMA = 'assosar.plugin-sources/1';
const PLUGIN_STATE_SCHEMA = 'assosar.plugins-state/1';

const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const WIDGET_TYPE_PATTERN = /^[a-z][a-z0-9-]{0,29}$/;
const SOURCE_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;
const NPM_SELECTOR_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const GIT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const WINDOWS_RESERVED_PATTERN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const UNSAFE_PATH_CHAR_PATTERN = /[<>:"|?*\u0000-\u001f]/;

/** Builtin plugin ids. Installs may never use these; uninstall/setEnabled reject them. */
const BUILTIN_PLUGIN_IDS = Object.freeze([
  'home', 'assignments', 'schedule', 'grades', 'market', 'settings', 'clock'
]);
const RESERVED_PLUGIN_IDS = new Set(BUILTIN_PLUGIN_IDS);

const DEFAULT_ORDER = 100;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
const MAX_EXTRACT_BYTES = 128 * 1024 * 1024;
const MAX_EXTRACT_FILES = 5000;
const FETCH_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 120_000;
const STALE_TEMP_MS = 24 * 60 * 60 * 1000;

const DEFAULT_SOURCES = Object.freeze([
  { id: 'git', kind: 'git', label: 'Git 仓库', enabled: true, hint: '输入包含 plugin.json 的 Git 仓库地址' },
  {
    id: 'npm', kind: 'npm-registry', label: 'npm', enabled: true,
    registry: 'https://registry.npmjs.org', keyword: 'assosar-plugin'
  },
  {
    id: 'mirror', kind: 'npm-registry', label: '镜像源', enabled: true,
    registry: 'https://registry.npmmirror.com', keyword: 'assosar-plugin'
  }
]);

// ---------------------------------------------------------------------------
// Small generic helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPluginId(id) {
  return typeof id === 'string' && id === id.trim() && PLUGIN_ID_PATTERN.test(id);
}

function summarizeText(value, limit = 300) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…`;
}

function describeError(error) {
  if (error instanceof Error) return summarizeText(error.message || error.name);
  return summarizeText(error) || '未知错误';
}

/** True when `child` is `parent` itself or lies below it (lexical check). */
function isInsideOrEqual(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** True when `child` lies strictly below `parent` (lexical check). */
function isStrictlyInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function compareDescriptors(a, b) {
  const orderA = Number.isFinite(a.order) ? a.order : DEFAULT_ORDER;
  const orderB = Number.isFinite(b.order) ? b.order : DEFAULT_ORDER;
  if (orderA !== orderB) return orderA - orderB;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

async function writeJsonAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fsp.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    await fsp.rename(temporary, file);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function listSubdirectories(root, { requireId = false } = {}) {
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return [];
    throw error;
  }
  const names = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    if (requireId && !PLUGIN_ID_PATTERN.test(entry.name)) continue;
    names.push(entry.name);
  }
  return names.sort();
}

// ---------------------------------------------------------------------------
// Plugin manifest validation and descriptors
// ---------------------------------------------------------------------------

/**
 * Validate a plugin manifest (plugin.json content) and return a normalized copy.
 * Throws an Error with a user-facing (Chinese) message when invalid.
 *
 * @param {unknown} raw parsed plugin.json
 * @param {{ builtin?: boolean }} [options] builtin manifests may use reserved ids
 */
function parsePluginManifest(raw, options = {}) {
  const builtin = options?.builtin === true;
  if (!isPlainObject(raw)) throw new Error('plugin.json 必须是 JSON 对象');
  if (raw.schema !== PLUGIN_SCHEMA) throw new Error(`plugin.json 的 schema 必须是 ${PLUGIN_SCHEMA}`);
  if (!isPluginId(raw.id)) {
    throw new Error('插件 id 无效（需匹配 /^[a-z][a-z0-9-]{0,39}$/）');
  }
  if (!builtin && RESERVED_PLUGIN_IDS.has(raw.id)) {
    throw new Error(`插件 id "${raw.id}" 为内置插件保留，不能安装或使用`);
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error('插件 name 不能为空');
  const name = raw.name.trim();
  if (name.length > 100) throw new Error('插件 name 过长');

  if (typeof raw.version !== 'string' || !VERSION_PATTERN.test(raw.version.trim())) {
    throw new Error('插件 version 无效');
  }
  const version = raw.version.trim();

  if (raw.kind !== 'page' && raw.kind !== 'widget' && raw.kind !== 'theme') {
    throw new Error('插件 kind 必须是 page、widget 或 theme');
  }
  const kind = raw.kind;

  let title = '';
  if (raw.title !== undefined && raw.title !== null) {
    if (typeof raw.title !== 'string') throw new Error('插件 title 必须是字符串');
    title = raw.title.trim();
  }
  if (kind === 'page' && !title) throw new Error('page 插件必须提供非空 title');
  if (title.length > 200) throw new Error('插件 title 过长');

  let subtitle = '';
  if (raw.subtitle !== undefined && raw.subtitle !== null) {
    if (typeof raw.subtitle !== 'string') throw new Error('插件 subtitle 必须是字符串');
    subtitle = raw.subtitle.trim();
  }
  if (subtitle.length > 300) throw new Error('插件 subtitle 过长');

  let icon = '';
  if (raw.icon !== undefined && raw.icon !== null) {
    if (typeof raw.icon !== 'string') throw new Error('插件 icon 必须是字符串');
    icon = raw.icon.trim();
  }
  if (icon.length > 100) throw new Error('插件 icon 过长');

  let order = DEFAULT_ORDER;
  if (raw.order !== undefined && raw.order !== null) {
    if (typeof raw.order !== 'number' || !Number.isFinite(raw.order)) throw new Error('插件 order 必须是数字');
    order = raw.order;
  }

  let sync = false;
  if (raw.sync !== undefined && raw.sync !== null) {
    if (typeof raw.sync !== 'boolean') throw new Error('插件 sync 必须是布尔值');
    sync = raw.sync;
  }

  let bare = false;
  if (raw.bare !== undefined && raw.bare !== null) {
    if (typeof raw.bare !== 'boolean') throw new Error('插件 bare 必须是布尔值');
    bare = raw.bare;
  }

  let description = '';
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== 'string') throw new Error('插件 description 必须是字符串');
    description = raw.description.trim();
  }
  if (description.length > 4000) throw new Error('插件 description 过长');

  let entry;
  if (kind === 'theme') {
    if (Object.hasOwn(raw, 'entry')) throw new Error('theme 插件不能提供 entry');
  } else {
    entry = validateEntryRelative(raw.entry);
  }

  let widgetType;
  if (kind === 'widget') {
    if (typeof raw.widgetType !== 'string' || !WIDGET_TYPE_PATTERN.test(raw.widgetType)) {
      throw new Error('widget 插件必须提供有效的 widgetType');
    }
    widgetType = raw.widgetType;
  }

  const manifest = {
    schema: PLUGIN_SCHEMA,
    id: raw.id,
    name,
    version,
    kind,
    title,
    subtitle,
    icon,
    order,
    sync,
    bare,
    description
  };
  if (entry !== undefined) manifest.entry = entry;
  if (widgetType !== undefined) manifest.widgetType = widgetType;
  return manifest;
}

/**
 * Validate a manifest `entry` (relative `.js` path inside the plugin directory).
 * Returns a normalized posix-style relative path; throws when unsafe/invalid.
 */
function validateEntryRelative(entry) {
  if (typeof entry !== 'string' || !entry) throw new Error('插件 entry 不能为空');
  if (entry !== entry.trim()) throw new Error('插件 entry 不能包含首尾空白');
  if (entry.length > 240) throw new Error('插件 entry 过长');
  if (entry.includes('\0')) throw new Error('插件 entry 包含空字符');
  const normalized = entry.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error('插件 entry 必须是插件目录内的相对路径');
  }
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error('插件 entry 不能包含路径穿越（..）或空路径段');
    }
    if (UNSAFE_PATH_CHAR_PATTERN.test(segment) || /[. ]$/.test(segment)) {
      throw new Error('插件 entry 包含不安全的字符');
    }
    if (WINDOWS_RESERVED_PATTERN.test(segment)) throw new Error('插件 entry 包含系统保留名称');
  }
  const last = segments[segments.length - 1];
  if (!last.toLowerCase().endsWith('.js')) throw new Error('插件 entry 必须是 .js 文件');
  return segments.join('/');
}

/**
 * Resolve and verify the entry file referenced by a manifest.
 * Returns the absolute lexical path; throws when the entry does not exist, is
 * not a regular file, or escapes the plugin directory (including via symlink).
 */
async function resolveEntryPath(dir, entry) {
  const dirResolved = path.resolve(dir);
  const entryPath = path.resolve(dirResolved, ...entry.split('/'));
  if (!isStrictlyInside(dirResolved, entryPath)) throw new Error('插件 entry 路径超出插件目录');
  let realDir;
  try {
    realDir = await fsp.realpath(dirResolved);
  } catch {
    throw new Error('插件目录不存在');
  }
  let stat;
  try {
    stat = await fsp.stat(entryPath);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`入口文件不存在：${entry}`);
    throw new Error(`无法读取入口文件：${entry}`);
  }
  if (!stat.isFile()) throw new Error(`入口路径不是文件：${entry}`);
  let realEntry;
  try {
    realEntry = await fsp.realpath(entryPath);
  } catch {
    throw new Error(`无法解析入口文件：${entry}`);
  }
  if (!isStrictlyInside(realDir, realEntry)) throw new Error('插件 entry 通过符号链接超出插件目录');
  return entryPath;
}

async function readThemeFile(dir) {
  const file = path.join(dir, THEME_FILENAME);
  try {
    const stat = await fsp.lstat(file);
    if (!stat.isFile()) throw new Error(`${THEME_FILENAME} 不是普通文件`);
    if (stat.size > MAX_MANIFEST_BYTES) throw new Error(`${THEME_FILENAME} 过大`);
    return parseThemeDocument(JSON.parse(await fsp.readFile(file, 'utf8')));
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`缺少根目录 ${THEME_FILENAME}`);
    if (error instanceof SyntaxError) throw new Error(`${THEME_FILENAME} 不是有效的 JSON`);
    throw error;
  }
}

function makeDescriptor(manifest, { entryPath, builtin, enabled, activeThemeId, valid, error }) {
  const descriptor = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    kind: manifest.kind,
    title: manifest.title || (manifest.kind === 'widget' ? manifest.name : ''),
    subtitle: manifest.subtitle,
    icon: manifest.icon,
    order: manifest.order,
    sync: manifest.sync,
    bare: manifest.bare,
    entryPath,
    builtin: Boolean(builtin),
    enabled: manifest.kind === 'theme' ? Boolean(valid && activeThemeId === manifest.id && enabled) : builtin || Boolean(enabled),
    description: manifest.description
  };
  if (manifest.kind === 'widget') descriptor.widgetType = manifest.widgetType;
  descriptor.valid = Boolean(valid);
  if (!valid && error) descriptor.error = error;
  return descriptor;
}

function makeFallbackDescriptor(raw, { dirName, builtin, enabled, error }) {
  const source = isPlainObject(raw) ? raw : {};
  const id = typeof source.id === 'string' && PLUGIN_ID_PATTERN.test(source.id)
    ? source.id
    : (PLUGIN_ID_PATTERN.test(String(dirName || '')) ? String(dirName) : 'invalid-plugin');
  const kind = source.kind === 'theme' || source.kind === 'widget' ? source.kind : 'page';
  const name = typeof source.name === 'string' && source.name.trim() ? source.name.trim() : id;
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  const descriptor = {
    id,
    name,
    version: typeof source.version === 'string' ? source.version.trim() : '',
    kind,
    title: kind === 'widget' ? (title || name) : title,
    subtitle: typeof source.subtitle === 'string' ? source.subtitle.trim() : '',
    icon: typeof source.icon === 'string' ? source.icon.trim() : '',
    order: typeof source.order === 'number' && Number.isFinite(source.order) ? source.order : DEFAULT_ORDER,
    sync: source.sync === true,
    bare: source.bare === true,
    entryPath: '',
    builtin: Boolean(builtin),
    enabled: kind !== 'theme' && (builtin || Boolean(enabled)),
    description: typeof source.description === 'string' ? source.description.trim() : ''
  };
  if (kind === 'widget' && typeof source.widgetType === 'string' && WIDGET_TYPE_PATTERN.test(source.widgetType)) {
    descriptor.widgetType = source.widgetType;
  }
  descriptor.valid = false;
  descriptor.error = error || '插件清单无效';
  return descriptor;
}

/**
 * Read a plugin directory and retain normalized manifest/theme data privately.
 * Invalid manifests, entries, or themes produce a descriptor with diagnostics.
 */
async function inspectPluginDir(dir, options = {}) {
  const builtin = options.builtin === true;
  const enabled = options.enabled !== false;
  const { activeThemeId } = options;
  const dirResolved = path.resolve(dir);
  const dirName = options.dirName || path.basename(dirResolved);

  let raw = null;
  let error = null;
  try {
    const manifestPath = path.join(dirResolved, 'plugin.json');
    const stat = await fsp.lstat(manifestPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('plugin.json 不是普通文件');
    if (stat.size > MAX_MANIFEST_BYTES) throw new Error('plugin.json 过大');
    raw = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  } catch (readError) {
    if (readError?.code === 'ENOENT') error = '缺少 plugin.json';
    else if (readError instanceof SyntaxError) error = 'plugin.json 不是有效的 JSON';
    else error = `无法读取 plugin.json：${describeError(readError)}`;
  }

  let manifest = null;
  if (!error) {
    try {
      manifest = parsePluginManifest(raw, { builtin });
    } catch (parseError) {
      error = describeError(parseError);
    }
  }
  if (!manifest) {
    return { descriptor: makeFallbackDescriptor(raw, { dirName, builtin, enabled, error: error || '插件清单无效' }) };
  }

  let entryPath = '';
  let theme;
  try {
    if (manifest.kind === 'theme') {
      theme = await readThemeFile(dirResolved);
    } else {
      entryPath = await resolveEntryPath(dirResolved, manifest.entry);
    }
  } catch (resolveError) {
    error = describeError(resolveError);
    if (manifest.entry) entryPath = path.resolve(dirResolved, ...manifest.entry.split('/'));
  }
  if ((options.checkDirName || (options.checkThemeDirName && manifest.kind === 'theme')) && dirName !== manifest.id) {
    error = `目录名 "${dirName}" 与插件 ID "${manifest.id}" 不一致`;
  }
  const descriptor = makeDescriptor(manifest, { entryPath, builtin, enabled, activeThemeId, valid: !error, error });
  return { descriptor, manifest, theme: error ? undefined : theme };
}

async function describePluginDir(dir, options) {
  return (await inspectPluginDir(dir, options)).descriptor;
}

// ---------------------------------------------------------------------------
// Tarball (.tgz) extraction: pure JS tar reader, no shell-outs
// ---------------------------------------------------------------------------

/**
 * Validate a tar entry path and return a normalized relative posix path.
 * Returns null for entries that normalize to the archive root ("." / "./").
 */
function sanitizeArchivePath(raw) {
  if (typeof raw !== 'string' || !raw) throw new Error('插件包包含空的条目路径');
  if (raw.includes('\0')) throw new Error('插件包包含不安全的路径');
  let text = raw.replace(/\\/g, '/');
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text)) throw new Error('插件包包含绝对路径条目，已拒绝安装');
  const segments = [];
  for (const part of text.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw new Error('插件包包含路径穿越条目（..），已拒绝安装');
    if (UNSAFE_PATH_CHAR_PATTERN.test(part) || /[. ]$/.test(part)) throw new Error('插件包包含不安全的条目名称');
    if (WINDOWS_RESERVED_PATTERN.test(part)) throw new Error('插件包包含系统保留名称');
    segments.push(part);
  }
  if (segments.length === 0) return null;
  return segments.join('/');
}

function isZeroBlock(block) {
  for (let index = 0; index < block.length; index += 1) {
    if (block[index] !== 0) return false;
  }
  return true;
}

function readTarString(header, start, length) {
  const bytes = header.subarray(start, start + length);
  const zero = bytes.indexOf(0);
  const slice = zero === -1 ? bytes : bytes.subarray(0, zero);
  return slice.toString('utf8');
}

function readCStringBuffer(data) {
  const zero = data.indexOf(0);
  return (zero === -1 ? data : data.subarray(0, zero)).toString('utf8');
}

/** Read an octal or GNU base-256 numeric field. Returns null when malformed. */
function readTarNumber(header, start, length) {
  const field = header.subarray(start, start + length);
  if (field.length === 0) return null;
  if ((field[0] & 0x80) !== 0) {
    if ((field[0] & 0x40) !== 0) return null; // negative base-256 values are not valid here
    let value = BigInt(field[0] & 0x7f);
    for (let index = 1; index < field.length; index += 1) {
      value = (value << 8n) | BigInt(field[index]);
    }
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(value);
  }
  const text = field.toString('latin1').replace(/\0.*$/, '').trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  const value = Number.parseInt(text, 8);
  return Number.isSafeInteger(value) ? value : null;
}

function verifyTarChecksum(header) {
  const stored = readTarNumber(header, 148, 8);
  if (stored === null) throw new Error('插件包 tar 头校验失败');
  let unsigned = 0;
  let signed = 0;
  for (let index = 0; index < 512; index += 1) {
    const byte = (index >= 148 && index < 156) ? 0x20 : header[index];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  if (stored !== unsigned && stored !== signed) throw new Error('插件包 tar 头校验失败');
}

function parsePaxRecords(data) {
  const records = {};
  let offset = 0;
  while (offset < data.length) {
    let space = offset;
    while (space < data.length && data[space] !== 0x20) space += 1;
    if (space >= data.length) throw new Error('插件包 PAX 头损坏');
    const lengthText = data.subarray(offset, space).toString('latin1');
    if (!/^[0-9]+$/.test(lengthText)) throw new Error('插件包 PAX 头损坏');
    const length = Number.parseInt(lengthText, 10);
    if (!Number.isSafeInteger(length) || length <= 0 || offset + length > data.length) {
      throw new Error('插件包 PAX 头损坏');
    }
    const record = data.subarray(space + 1, offset + length).toString('utf8');
    const equals = record.indexOf('=');
    if (equals > 0) {
      const key = record.slice(0, equals);
      const value = record.slice(equals + 1).replace(/\n$/, '');
      records[key] = value;
    }
    offset += length;
  }
  return records;
}

/**
 * Parse a tar buffer into entries. Supports ustar prefixes, GNU long names
 * ('L'/'K') and PAX extended headers ('x'). Links and special entries are
 * returned with a type of 'link' / 'special' and rejected by the extractor.
 */
function parseTar(buffer) {
  const entries = [];
  let offset = 0;
  let pax = null;
  let gnuLongName = null;
  let gnuLongLink = null;
  let totalData = 0;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (isZeroBlock(header)) break;
    verifyTarChecksum(header);

    const rawName = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const size = readTarNumber(header, 124, 12);
    if (size === null) throw new Error('插件包 tar 条目大小无效');
    const typeByte = header[156];
    const typeflag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    const linkname = readTarString(header, 157, 100);

    offset += 512;
    if (size > MAX_EXTRACT_BYTES - totalData) throw new Error('插件包内容过大');
    if (offset + size > buffer.length) throw new Error('插件包数据不完整');
    const data = buffer.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    totalData += size;

    if (typeflag === 'x' || typeflag === 'X') {
      pax = { ...(pax || {}), ...parsePaxRecords(data) };
      continue;
    }
    if (typeflag === 'g') continue; // global PAX headers are not applied
    if (typeflag === 'L') {
      gnuLongName = readCStringBuffer(data);
      continue;
    }
    if (typeflag === 'K') {
      gnuLongLink = readCStringBuffer(data);
      continue;
    }

    const usingPax = pax;
    pax = null;
    let name = (prefix && rawName && !rawName.startsWith('/')) ? `${prefix}/${rawName}` : rawName;
    if (usingPax && typeof usingPax.path === 'string') name = usingPax.path;
    else if (gnuLongName !== null) name = gnuLongName;
    let link = linkname;
    if (usingPax && typeof usingPax.linkpath === 'string') link = usingPax.linkpath;
    else if (gnuLongLink !== null) link = gnuLongLink;
    gnuLongName = null;
    gnuLongLink = null;
    if (!name) throw new Error('插件包包含空的条目路径');

    let type;
    if (typeflag === '0' || typeflag === '7') type = name.endsWith('/') ? 'dir' : 'file';
    else if (typeflag === '5') type = 'dir';
    else if (typeflag === '1' || typeflag === '2') type = 'link';
    else type = 'special';
    entries.push({ name, type, data, linkName: link });
  }
  return entries;
}

/**
 * Safely extract a gzipped (or plain) tar buffer into `targetDir`.
 * Rejects absolute paths, `..` entries, links and special files.
 */
async function extractTarball(tarball, targetDir) {
  if (!Buffer.isBuffer(tarball) || tarball.length === 0) throw new Error('插件包为空');
  let tarBuffer;
  if (tarball.length >= 2 && tarball[0] === 0x1f && tarball[1] === 0x8b) {
    try {
      tarBuffer = zlib.gunzipSync(tarball, { maxOutputLength: MAX_EXTRACT_BYTES });
    } catch {
      throw new Error('插件包解压失败');
    }
  } else {
    tarBuffer = tarball;
  }
  if (tarBuffer.length > MAX_EXTRACT_BYTES) throw new Error('插件包解压后内容过大');
  const entries = parseTar(tarBuffer);
  const root = path.resolve(targetDir);
  await fsp.mkdir(root, { recursive: true });

  let files = 0;
  let total = 0;
  for (const entry of entries) {
    if (entry.type === 'link') throw new Error('插件包包含链接条目，已拒绝安装');
    if (entry.type !== 'file' && entry.type !== 'dir') throw new Error('插件包包含不支持的条目类型，已拒绝安装');
    const rel = sanitizeArchivePath(entry.name);
    if (rel === null) continue;
    const destination = path.join(root, ...rel.split('/'));
    if (!isStrictlyInside(root, destination)) throw new Error('插件包包含不安全的路径');
    if (entry.type === 'dir') {
      await fsp.mkdir(destination, { recursive: true });
      continue;
    }
    files += 1;
    if (files > MAX_EXTRACT_FILES) throw new Error('插件包文件数量过多');
    total += entry.data.length;
    if (total > MAX_EXTRACT_BYTES) throw new Error('插件包解压后内容过大');
    await fsp.mkdir(path.dirname(destination), { recursive: true });
    await fsp.writeFile(destination, entry.data, { mode: 0o644 });
  }
}

async function hasRegularManifest(dir) {
  try {
    const stat = await fsp.lstat(path.join(dir, 'plugin.json'));
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Locate the plugin root inside extracted package content. */
async function locatePackageRoot(extractDir) {
  if (await hasRegularManifest(extractDir)) return extractDir;
  const packageDir = path.join(extractDir, 'package');
  if (await hasRegularManifest(packageDir)) return packageDir;
  let top;
  try {
    top = await fsp.readdir(extractDir, { withFileTypes: true });
  } catch {
    top = [];
  }
  const directories = top.filter(entry => entry.isDirectory());
  if (directories.length === 1) {
    const candidate = path.join(extractDir, directories[0].name);
    if (await hasRegularManifest(candidate)) return candidate;
  }
  throw new Error('插件包中没有找到 plugin.json');
}

// ---------------------------------------------------------------------------
// Network helpers
// ---------------------------------------------------------------------------

async function runFetch(fetchImpl, url, read, { headers = {}, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持网络请求');
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { 'user-agent': 'Assosar-Desktop-PluginManager', ...headers },
        signal: controller ? controller.signal : undefined,
        redirect: 'follow'
      });
    } catch (error) {
      if (controller?.signal.aborted) throw new Error('网络请求超时');
      throw new Error(`网络请求失败：${describeError(error)}`);
    }
    if (!response || response.ok !== true) {
      const status = response && typeof response.status === 'number' ? response.status : '未知';
      throw new Error(`服务返回 HTTP ${status}`);
    }
    try {
      const result = await read(response);
      if (controller?.signal.aborted) throw new Error('网络请求超时');
      return result;
    } catch (error) {
      if (controller?.signal.aborted) throw new Error('网络请求超时');
      throw error instanceof Error ? error : new Error('响应读取失败');
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchJson(fetchImpl, url, label) {
  try {
    return await runFetch(fetchImpl, url, async response => {
      let text;
      try {
        text = await response.text();
      } catch {
        throw new Error('读取响应失败');
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('返回的不是有效的 JSON');
      }
    }, { headers: { accept: 'application/json' } });
  } catch (error) {
    throw new Error(`${label}：${describeError(error)}`);
  }
}

async function fetchPluginBuffer(fetchImpl, url, label) {
  try {
    return await runFetch(fetchImpl, url, async response => {
      const declared = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > MAX_TARBALL_BYTES) throw new Error('插件包过大');
      let buffer;
      if (typeof response.arrayBuffer === 'function') {
        buffer = Buffer.from(await response.arrayBuffer());
      } else if (typeof response.buffer === 'function') {
        buffer = Buffer.from(await response.buffer());
      } else {
        throw new Error('无法读取下载内容');
      }
      if (buffer.length === 0) throw new Error('插件包为空');
      if (buffer.length > MAX_TARBALL_BYTES) throw new Error('插件包过大');
      return buffer;
    }, { headers: { accept: 'application/octet-stream' } });
  } catch (error) {
    throw new Error(`${label}：${describeError(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Marketplace sources
// ---------------------------------------------------------------------------

function normalizeRegistryUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  url.hash = '';
  url.search = '';
  return url.href.replace(/\/+$/, '');
}

function normalizePublicHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return url.href;
}

/**
 * Whitelist/normalize source definitions. Unknown fields (tokens, extra
 * options) are dropped so getSources() can never leak them to the renderer.
 */
function normalizeSources(list) {
  const sources = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!isPlainObject(raw)) continue;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!SOURCE_ID_PATTERN.test(id) || seen.has(id)) continue;
    const kind = raw.kind;
    if (kind !== 'git' && kind !== 'npm-registry') continue;
    const source = {
      id,
      kind,
      label: typeof raw.label === 'string' && raw.label.trim()
        ? raw.label.trim()
        : (kind === 'git' ? 'Git 仓库' : 'npm'),
      enabled: raw.enabled !== false
    };
    if (typeof raw.hint === 'string' && raw.hint.trim()) source.hint = raw.hint.trim();
    if (kind === 'npm-registry') {
      const registry = normalizeRegistryUrl(raw.registry);
      if (!registry) continue;
      source.registry = registry;
      source.keyword = typeof raw.keyword === 'string' ? raw.keyword.trim() : '';
    } else {
      const catalogUrl = normalizePublicHttpUrl(raw.catalogUrl);
      if (catalogUrl) source.catalogUrl = catalogUrl;
    }
    seen.add(id);
    sources.push(source);
  }
  return sources;
}

function buildNpmSearchUrl(source, query) {
  const term = query || source.keyword || '';
  return `${source.registry}/-/v1/search?text=${encodeURIComponent(term)}&size=20`;
}

async function searchNpmRegistry(source, query, fetchImpl) {
  const url = buildNpmSearchUrl(source, query);
  const document = await fetchJson(fetchImpl, url, 'npm 搜索');
  const objects = Array.isArray(document?.objects) ? document.objects : [];
  const items = [];
  for (const object of objects) {
    const pkg = object?.package;
    if (!isPlainObject(pkg) || typeof pkg.name !== 'string' || !pkg.name.trim()) continue;
    const links = isPlainObject(pkg.links) ? pkg.links : {};
    const urlValue = typeof links.npm === 'string' && links.npm
      ? links.npm
      : (typeof links.homepage === 'string' && links.homepage ? links.homepage : source.registry);
    items.push({
      sourceId: source.id,
      sourceKind: source.kind,
      name: pkg.name,
      version: typeof pkg.version === 'string' ? pkg.version : '',
      description: typeof pkg.description === 'string' ? pkg.description : '',
      url: urlValue,
      spec: pkg.name,
      keywords: Array.isArray(pkg.keywords)
        ? pkg.keywords.filter(keyword => typeof keyword === 'string').slice(0, 20)
        : []
    });
  }
  return { items };
}

async function searchGitCatalog(source, query, fetchImpl) {
  if (!source.catalogUrl) {
    return {
      items: [],
      message: '该 Git 源未配置 catalogUrl，请直接填写包含 plugin.json 的 Git 仓库地址安装'
    };
  }
  const document = await fetchJson(fetchImpl, source.catalogUrl, 'Git 插件目录请求');
  let entries;
  if (Array.isArray(document)) entries = document;
  else if (Array.isArray(document?.plugins)) entries = document.plugins;
  else if (Array.isArray(document?.items)) entries = document.items;
  else throw new Error('插件目录格式无效');

  const needle = String(query || '').toLowerCase();
  const items = [];
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    const repository = typeof entry.git === 'string' && entry.git.trim()
      ? entry.git.trim()
      : (typeof entry.url === 'string' && entry.url.trim() ? entry.url.trim() : '');
    if (!repository) continue;
    const name = typeof entry.name === 'string' && entry.name.trim()
      ? entry.name.trim()
      : (typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : repository);
    const description = typeof entry.description === 'string' ? entry.description : '';
    const keywords = Array.isArray(entry.keywords)
      ? entry.keywords.filter(keyword => typeof keyword === 'string').slice(0, 20)
      : [];
    if (needle) {
      const haystack = [name, typeof entry.id === 'string' ? entry.id : '', description, repository, ...keywords]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    let spec = repository;
    const ref = typeof entry.ref === 'string' ? entry.ref.trim() : '';
    if (ref && !repository.includes('#')) spec = `${repository}#${ref}`;
    items.push({
      sourceId: source.id,
      sourceKind: source.kind,
      name,
      version: entry.version === undefined || entry.version === null ? '' : String(entry.version),
      description,
      url: typeof entry.url === 'string' && entry.url ? entry.url : repository,
      spec,
      keywords
    });
  }
  return { items };
}

// ---------------------------------------------------------------------------
// npm registry install
// ---------------------------------------------------------------------------

/** Parse "name", "@scope/name", "name@version" or "@scope/name@version". */
function parseNpmSpec(spec) {
  const text = String(spec || '').trim();
  if (!text) throw new Error('缺少 npm 包名');
  if (text.length > 300) throw new Error('npm 包名过长');
  let name;
  let selector = '';
  if (text.startsWith('@')) {
    const match = /^(@[^/\s@]+\/[^/\s@]+)(?:@([^\s]+))?$/.exec(text);
    if (!match) throw new Error('npm 包名无效');
    name = match[1];
    selector = match[2] || '';
  } else {
    const match = /^([^/\s@][^/\s@]*)(?:@([^\s]+))?$/.exec(text);
    if (!match) throw new Error('npm 包名无效');
    name = match[1];
    selector = match[2] || '';
  }
  if (!NPM_PACKAGE_NAME_PATTERN.test(name)) throw new Error('npm 包名无效');
  if (selector && !NPM_SELECTOR_PATTERN.test(selector)) throw new Error('npm 包版本无效（仅支持精确版本或标签）');
  return { name, selector };
}

function verifyTarballIntegrity(buffer, { integrity, shasum } = {}) {
  if (typeof integrity === 'string' && integrity.trim()) {
    let checked = false;
    let matched = false;
    for (const entry of integrity.trim().split(/\s+/)) {
      const match = /^(sha1|sha256|sha384|sha512)-([A-Za-z0-9+/=]+)$/.exec(entry);
      if (!match) continue;
      checked = true;
      const actual = crypto.createHash(match[1]).update(buffer).digest('base64');
      if (actual === match[2]) {
        matched = true;
        break;
      }
    }
    if (checked) {
      if (!matched) throw new Error('插件包完整性校验失败');
      return;
    }
  }
  if (typeof shasum === 'string' && /^[0-9a-f]{40}$/i.test(shasum.trim())) {
    const actual = crypto.createHash('sha1').update(buffer).digest('hex');
    if (actual !== shasum.trim().toLowerCase()) throw new Error('插件包完整性校验失败');
  }
}

function resolveNpmVersion(document, name, selector) {
  if (!isPlainObject(document)) throw new Error('npm 元数据格式无效');
  const distTags = isPlainObject(document['dist-tags']) ? document['dist-tags'] : {};
  const versions = isPlainObject(document.versions) ? document.versions : {};
  let versionKey = '';
  if (selector) {
    const tagged = typeof distTags[selector] === 'string' ? distTags[selector] : '';
    if (tagged && isPlainObject(versions[tagged])) versionKey = tagged;
    else if (Object.prototype.hasOwnProperty.call(versions, selector) && isPlainObject(versions[selector])) versionKey = selector;
    else throw new Error(`未找到 npm 包版本或标签：${name}@${selector}`);
  } else {
    const latest = typeof distTags.latest === 'string' ? distTags.latest : '';
    if (latest && isPlainObject(versions[latest])) versionKey = latest;
    else {
      const keys = Object.keys(versions).filter(key => isPlainObject(versions[key]));
      versionKey = keys.length ? keys[keys.length - 1] : '';
    }
    if (!versionKey) throw new Error(`npm 包 ${name} 没有可用版本`);
  }
  return { versionKey, versionMeta: versions[versionKey] };
}

async function stageNpmPlugin(source, spec, stagingDir, fetchImpl) {
  const { name, selector } = parseNpmSpec(spec);
  const registry = source.registry;
  const metadataUrl = `${registry}/${encodeURIComponent(name)}`;
  const document = await fetchJson(fetchImpl, metadataUrl, `npm 元数据请求（${name}）`);
  const { versionKey, versionMeta } = resolveNpmVersion(document, name, selector);
  const dist = isPlainObject(versionMeta.dist) ? versionMeta.dist : {};
  if (typeof dist.tarball !== 'string' || !dist.tarball.trim()) {
    throw new Error(`npm 包 ${name}@${versionKey} 缺少 dist.tarball`);
  }
  let tarballUrl;
  try {
    tarballUrl = new URL(dist.tarball.trim(), `${registry}/`);
  } catch {
    throw new Error(`npm 包 ${name}@${versionKey} 的 dist.tarball 无效`);
  }
  if (tarballUrl.protocol !== 'http:' && tarballUrl.protocol !== 'https:') {
    throw new Error(`npm 包 ${name}@${versionKey} 的 dist.tarball 协议不受支持`);
  }
  const tarball = await fetchPluginBuffer(fetchImpl, tarballUrl.href, `npm 插件包下载（${name}@${versionKey}）`);
  verifyTarballIntegrity(tarball, {
    integrity: typeof dist.integrity === 'string' ? dist.integrity : '',
    shasum: typeof dist.shasum === 'string' ? dist.shasum : ''
  });
  const extractDir = path.join(stagingDir, 'extract');
  await extractTarball(tarball, extractDir);
  return locatePackageRoot(extractDir);
}

// ---------------------------------------------------------------------------
// Git install
// ---------------------------------------------------------------------------

const SCP_LIKE_GIT_PATTERN = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/;

/** Split "url#ref" and validate the target. Returns { url, ref, local }. */
function parseGitSpec(spec) {
  const original = String(spec || '').trim();
  if (!original) throw new Error('缺少 Git 仓库地址');
  let raw = original;
  let ref = '';
  const hash = raw.indexOf('#');
  if (hash !== -1) {
    ref = raw.slice(hash + 1).trim();
    raw = raw.slice(0, hash).trim();
  }
  if (!raw) throw new Error('缺少 Git 仓库地址');
  if (raw.length > 2000) throw new Error('Git 仓库地址过长');
  if (raw.startsWith('-')) throw new Error('Git 仓库地址无效');
  if (ref) {
    if (!GIT_REF_PATTERN.test(ref) || ref.includes('..')) throw new Error('Git 引用 ref 无效');
  }

  const looksLikeWindowsPath = /^[A-Za-z]:[\\/]/.test(raw);
  const looksLikeLocalPath = looksLikeWindowsPath || raw.startsWith('\\\\') ||
    raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../') ||
    raw.startsWith('.\\') || raw.startsWith('..\\');
  if (looksLikeLocalPath) {
    const resolved = path.resolve(raw);
    if (resolved.startsWith('-')) throw new Error('Git 仓库地址无效');
    return { url: resolved, ref, local: true };
  }
  if (SCP_LIKE_GIT_PATTERN.test(raw)) return { url: raw, ref, local: false };

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Git 仓库地址无效（支持 https://、file:// 或本地路径）');
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (parsed.username || parsed.password) throw new Error('Git 仓库地址不能包含用户名或密码');
    return { url: parsed.href, ref, local: false };
  }
  if (parsed.protocol === 'ssh:') {
    if (parsed.password) throw new Error('Git 仓库地址不能包含密码');
    return { url: parsed.href, ref, local: false };
  }
  if (parsed.protocol === 'file:') {
    if (parsed.password) throw new Error('Git 仓库地址无效');
    return { url: parsed.href, ref, local: false };
  }
  throw new Error('不支持的 Git 地址协议（支持 https://、http://、ssh://、file:// 或本地路径）');
}

async function assertGitTarget({ url, local }) {
  if (local) {
    let stat;
    try {
      stat = await fsp.stat(url);
    } catch {
      throw new Error('本地 Git 仓库不存在');
    }
    if (!stat.isDirectory()) throw new Error('本地 Git 仓库路径不是目录');
    return;
  }
  if (/^file:/i.test(url)) {
    let directory;
    try {
      directory = fileURLToPath(url);
    } catch {
      throw new Error('file:// 地址无效');
    }
    let stat;
    try {
      stat = await fsp.stat(directory);
    } catch {
      throw new Error('本地 Git 仓库不存在');
    }
    if (!stat.isDirectory()) throw new Error('本地 Git 仓库路径不是目录');
  }
}

function commandFailureText(error) {
  if (!error) return '未知错误';
  const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : String(error.stderr || '');
  const stdout = Buffer.isBuffer(error.stdout) ? error.stdout.toString('utf8') : String(error.stdout || '');
  const message = error instanceof Error ? error.message : String(error);
  return summarizeText(stderr || stdout || message, 400) || '未知错误';
}

async function stageGitPlugin(source, spec, stagingDir, runCommand) {
  const target = parseGitSpec(spec);
  await assertGitTarget(target);
  const cloneDir = path.join(stagingDir, 'repo');
  const gitOptions = {
    cwd: stagingDir,
    timeout: GIT_TIMEOUT_MS,
    env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  };
  const clone = async ref => {
    const args = ['clone', '--depth', '1', '--quiet'];
    if (ref) args.push('--branch', ref);
    args.push('--', target.url, cloneDir);
    await runCommand('git', args, gitOptions);
  };
  try {
    await clone(target.ref);
  } catch (primaryError) {
    if (!target.ref) throw new Error(`Git 仓库克隆失败：${commandFailureText(primaryError)}`);
    // `--branch` only resolves branches/tags; retry with a plain clone and an
    // explicit fetch so commit SHAs also work.
    await fsp.rm(cloneDir, { recursive: true, force: true }).catch(() => {});
    try {
      await clone('');
      await runCommand('git', ['-C', cloneDir, 'fetch', '--depth', '1', '--quiet', 'origin', target.ref], gitOptions);
      await runCommand('git', ['-C', cloneDir, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], gitOptions);
    } catch (fallbackError) {
      throw new Error(`Git 仓库克隆失败（ref: ${target.ref}）：${commandFailureText(fallbackError)}`);
    }
  }
  let cloneStat;
  try {
    cloneStat = await fsp.stat(cloneDir);
  } catch {
    throw new Error('Git 仓库克隆失败：未产生仓库目录');
  }
  if (!cloneStat.isDirectory()) throw new Error('Git 仓库克隆失败：未产生仓库目录');

  const sourceDescriptor = await describePluginDir(cloneDir, { builtin: false, enabled: true });
  if (!sourceDescriptor.valid) throw new Error(`Git 仓库中的插件无效：${sourceDescriptor.error}`);
  if (sourceDescriptor.kind === 'theme') return cloneDir;

  const destination = path.join(stagingDir, 'plugin');
  let symlinkFound = false;
  await fsp.cp(cloneDir, destination, {
    recursive: true,
    force: true,
    filter: source => {
      if (path.basename(source) === '.git') return false;
      let stat;
      try {
        stat = fs.lstatSync(source);
      } catch {
        return true;
      }
      if (stat.isSymbolicLink()) {
        symlinkFound = true;
        return false;
      }
      return true;
    }
  });
  if (symlinkFound) throw new Error('插件仓库包含符号链接，已拒绝安装');
  return destination;
}

// ---------------------------------------------------------------------------
// Default child_process runner
// ---------------------------------------------------------------------------

function defaultRunCommand(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const argv = Array.isArray(args) ? args : [];
    execFile(
      command,
      argv,
      {
        cwd: options.cwd,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'never',
          ...(isPlainObject(options.env) ? options.env : {})
        },
        timeout: Number.isFinite(options.timeout) ? options.timeout : GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8'
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = summarizeText(stderr) || summarizeText(stdout) || summarizeText(error.message) || '未知错误';
          const failure = new Error(`${command} 执行失败：${detail}`);
          failure.code = error.code;
          failure.stdout = String(stdout ?? '');
          failure.stderr = String(stderr ?? '');
          reject(failure);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Plugin manager factory
// ---------------------------------------------------------------------------

function createPluginManager({
  appDir,
  dataRoot,
  fetchImpl = globalThis.fetch,
  runCommand = defaultRunCommand,
  now = () => new Date(),
  sourcesFile
} = {}) {
  if (typeof dataRoot !== 'string' || !dataRoot) throw new TypeError('dataRoot is required');
  if (typeof runCommand !== 'function') throw new TypeError('runCommand must be a function');
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  const appRoot = typeof appDir === 'string' && appDir ? path.resolve(appDir) : path.resolve(__dirname, '..');
  const dataRootResolved = path.resolve(dataRoot);
  const builtinRoot = path.join(appRoot, 'desktop', 'plugins');
  const pluginsRoot = path.join(dataRootResolved, 'plugins');
  const stateFile = path.join(dataRootResolved, 'plugins-state.json');
  const sourcesPath = typeof sourcesFile === 'string' && sourcesFile
    ? path.resolve(sourcesFile)
    : path.join(appRoot, 'desktop', 'plugin-sources.json');
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : null;

  // Serialize mutations so state writes and directory replacements never interleave.
  let mutationQueue = Promise.resolve();
  function enqueue(task) {
    const result = mutationQueue.then(task, task);
    mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  function nowMs() {
    try {
      const value = now();
      const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
      return Number.isFinite(ms) ? ms : Date.now();
    } catch {
      return Date.now();
    }
  }

  // ---- per-user plugin and theme state --------------------------------------

  async function readState() {
    let raw;
    try {
      raw = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
    } catch {
      return { schema: PLUGIN_STATE_SCHEMA, enabled: {}, activeThemeId: null };
    }
    const enabled = {};
    if (isPlainObject(raw) && isPlainObject(raw.enabled)) {
      for (const [id, value] of Object.entries(raw.enabled)) {
        if (PLUGIN_ID_PATTERN.test(id) && !RESERVED_PLUGIN_IDS.has(id) && typeof value === 'boolean') {
          enabled[id] = value;
        }
      }
    }
    const activeThemeId = raw?.schema === PLUGIN_STATE_SCHEMA && isPluginId(raw.activeThemeId)
      ? raw.activeThemeId : null;
    return { schema: PLUGIN_STATE_SCHEMA, enabled, activeThemeId };
  }

  async function writeState({ enabled, activeThemeId }) {
    const clean = {};
    for (const id of Object.keys(enabled).sort()) {
      const value = enabled[id];
      if (PLUGIN_ID_PATTERN.test(id) && !RESERVED_PLUGIN_IDS.has(id) && typeof value === 'boolean') {
        clean[id] = value;
      }
    }
    const document = { schema: PLUGIN_STATE_SCHEMA, enabled: clean };
    if (activeThemeId !== null) document.activeThemeId = activeThemeId;
    await writeJsonAtomic(stateFile, document);
    return document;
  }

  function pluginDirFor(id) {
    if (!isPluginId(id)) throw new Error('插件 ID 无效');
    const resolved = path.resolve(pluginsRoot, id);
    if (!isStrictlyInside(pluginsRoot, resolved)) throw new Error('插件路径无效');
    return resolved;
  }

  async function isRegularDirectory(directory) {
    try {
      return (await fsp.lstat(directory)).isDirectory();
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
      throw error;
    }
  }

  async function locatePlugin(id, state) {
    const bundled = path.join(builtinRoot, id);
    const builtin = await isRegularDirectory(bundled);
    if (!builtin && RESERVED_PLUGIN_IDS.has(id)) return null;
    const directory = builtin ? bundled : pluginDirFor(id);
    if (!builtin && !await isRegularDirectory(directory)) return null;
    return inspectPluginDir(directory, {
      builtin,
      enabled: state.enabled[id] !== false,
      activeThemeId: state.activeThemeId,
      dirName: id,
      checkDirName: true
    });
  }

  function defaultTheme() {
    return { id: null, tokens: {}, layout: {} };
  }

  function activeThemeFrom(id, theme) {
    return { id, tokens: theme.tokens, layout: theme.layout };
  }

  async function getActiveTheme() {
    const state = await readState();
    const id = state.activeThemeId;
    if (id === null || state.enabled[id] === false) return defaultTheme();
    try {
      const plugin = await locatePlugin(id, state);
      if (plugin?.theme) return activeThemeFrom(id, plugin.theme);
    } catch {
      // Missing/unreadable or invalid theme files never prevent startup.
    }
    return defaultTheme();
  }

  async function activateTheme(id, state, plugin) {
    if (id !== null && !plugin?.theme) {
      return { ok: false, message: plugin?.descriptor.error || `主题未安装或无效：${id}` };
    }
    const wasDisabled = id !== null && state.enabled[id] === false;
    if (state.activeThemeId !== id || wasDisabled) {
      state.activeThemeId = id;
      // Theme activation is the only source of truth. Remove any stale disabled flag.
      if (wasDisabled) delete state.enabled[id];
      await writeState(state);
    }
    return { ok: true, theme: id === null ? defaultTheme() : activeThemeFrom(id, plugin.theme) };
  }

  function setActiveTheme(id) {
    return enqueue(async () => {
      if (id !== null && !isPluginId(id)) return { ok: false, message: '主题 ID 无效' };
      try {
        const state = await readState();
        const plugin = id !== null ? await locatePlugin(id, state) : null;
        return await activateTheme(id, state, plugin);
      } catch (error) {
        return { ok: false, message: describeError(error) };
      }
    });
  }

  // ---- sources -------------------------------------------------------------

  async function getSources() {
    let document = null;
    try {
      document = JSON.parse(await fsp.readFile(sourcesPath, 'utf8'));
    } catch {
      document = null;
    }
    const list = isPlainObject(document) && document.schema === PLUGIN_SOURCES_SCHEMA && Array.isArray(document.sources)
      ? document.sources
      : DEFAULT_SOURCES;
    return normalizeSources(list);
  }

  // ---- listing -------------------------------------------------------------

  async function listPlugins() {
    const state = await readState();
    const descriptors = [];
    const builtinIds = new Set();

    for (const name of await listSubdirectories(builtinRoot)) {
      const descriptor = await describePluginDir(path.join(builtinRoot, name), {
        builtin: true,
        enabled: state.enabled[name] !== false,
        activeThemeId: state.activeThemeId,
        dirName: name,
        checkThemeDirName: true
      });
      builtinIds.add(name);
      builtinIds.add(descriptor.id);
      descriptors.push(descriptor);
    }

    for (const name of await listSubdirectories(pluginsRoot, { requireId: true })) {
      const descriptor = await describePluginDir(path.join(pluginsRoot, name), {
        builtin: false,
        enabled: state.enabled[name] !== false,
        activeThemeId: state.activeThemeId,
        dirName: name,
        checkDirName: true
      });
      if (descriptor.valid && (RESERVED_PLUGIN_IDS.has(descriptor.id) || builtinIds.has(descriptor.id))) {
        descriptor.valid = false;
        if (descriptor.kind === 'theme') descriptor.enabled = false;
        descriptor.error = '插件 ID 与内置插件冲突';
      }
      descriptors.push(descriptor);
    }

    descriptors.sort(compareDescriptors);
    return descriptors;
  }

  // ---- search --------------------------------------------------------------

  async function search(options = {}) {
    const { sourceId, query } = isPlainObject(options) ? options : {};
    const sources = await getSources();
    const errors = [];
    const messages = [];
    const selected = [];

    if (sourceId !== undefined && sourceId !== null && sourceId !== '') {
      const source = sources.find(candidate => candidate.id === sourceId);
      if (!source) {
        const missing = `未找到插件源：${String(sourceId)}`;
        return { ok: false, items: [], errors: [missing], message: missing };
      }
      if (!source.enabled) {
        const disabled = `插件源已禁用：${source.label || source.id}`;
        return { ok: false, items: [], errors: [disabled], message: disabled };
      }
      selected.push(source);
    } else {
      for (const source of sources) {
        if (source.enabled) selected.push(source);
      }
    }

    const text = typeof query === 'string' ? query.trim() : '';
    const items = [];
    for (const source of selected) {
      try {
        if (source.kind === 'npm-registry') {
          const result = await searchNpmRegistry(source, text, doFetch);
          items.push(...result.items);
        } else if (source.kind === 'git') {
          const result = await searchGitCatalog(source, text, doFetch);
          items.push(...result.items);
          if (result.message) messages.push(result.message);
        }
      } catch (error) {
        errors.push(`${source.id}: ${describeError(error)}`);
      }
    }

    const response = { ok: errors.length === 0, items, errors };
    // `message` is a UI-friendly summary (errors first, then notes such as
    // "git source has no catalogUrl"). `errors` stays the structured list.
    const summary = [...errors, ...new Set(messages)];
    if (summary.length) response.message = summary.join('；');
    return response;
  }

  // ---- install -------------------------------------------------------------

  async function sweepStaleTemps() {
    let entries;
    try {
      entries = await fsp.readdir(pluginsRoot, { withFileTypes: true });
    } catch {
      return;
    }
    const cutoff = nowMs() - STALE_TEMP_MS;
    for (const entry of entries) {
      if (!entry.name.startsWith('.tmp-') && !entry.name.startsWith('.old-')) continue;
      const target = path.join(pluginsRoot, entry.name);
      try {
        const stat = await fsp.lstat(target);
        if (stat.mtimeMs < cutoff) {
          await fsp.rm(target, { recursive: true, force: true, maxRetries: 2 });
        }
      } catch {
        // Best-effort cleanup only; a leftover temp directory is hidden from listings.
      }
    }
  }

  async function createStagingDir() {
    await fsp.mkdir(pluginsRoot, { recursive: true });
    const directory = path.join(
      pluginsRoot,
      `.tmp-${process.pid}-${nowMs().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
    );
    if (!isStrictlyInside(pluginsRoot, directory)) throw new Error('插件暂存目录无效');
    await fsp.mkdir(directory);
    return directory;
  }

  async function commitInstall(pluginRoot, stagingRoot) {
    if (!isStrictlyInside(stagingRoot, pluginRoot)) throw new Error('插件暂存目录无效');
    const { descriptor: candidate, manifest, theme } = await inspectPluginDir(pluginRoot);
    if (!candidate.valid) throw new Error(candidate.error || '插件清单无效');
    const id = candidate.id;
    if (RESERVED_PLUGIN_IDS.has(id) || await isRegularDirectory(path.join(builtinRoot, id))) {
      throw new Error(`插件 id "${id}" 为内置插件保留，不能安装`);
    }

    const finalDir = pluginDirFor(id);
    const state = await readState();
    const enabled = state.enabled[id] !== false;

    let installedStat;
    try {
      installedStat = await fsp.lstat(finalDir);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error(`无法检查已安装插件：${describeError(error)}`);
    }
    const prior = installedStat?.isDirectory()
      ? await inspectPluginDir(finalDir, { dirName: id, checkDirName: true }) : null;
    const priorTheme = prior?.descriptor.kind === 'theme';
    if ((priorTheme && !theme) || (prior?.manifest && !priorTheme && theme)) {
      throw new Error('不能在主题插件与可执行插件之间切换类型，请先卸载旧插件');
    }

    if (theme) {
      // Only the two validated data documents are installed. Neither Git nor
      // npm packages may supply executable, CSS, or other runtime resources for themes.
      pluginRoot = await fsp.mkdtemp(path.join(stagingRoot, 'theme-'));
      await writeJsonAtomic(path.join(pluginRoot, 'plugin.json'), manifest);
      await writeJsonAtomic(path.join(pluginRoot, THEME_FILENAME), theme);
    }
    if (state.activeThemeId === id && (!theme || !prior?.theme || !enabled)) {
      // A fresh install (including recovery of a missing/invalid theme) is inactive.
      state.activeThemeId = null;
      await writeState(state);
    }

    let backup = null;
    if (installedStat) {
      backup = path.join(pluginsRoot, `.old-${id}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
      try {
        await fsp.rename(finalDir, backup);
      } catch (error) {
        throw new Error(`无法替换已安装插件（可能正在使用中）：${describeError(error)}`);
      }
    }

    try {
      await fsp.rename(pluginRoot, finalDir);
    } catch (error) {
      if (backup) await fsp.rename(backup, finalDir).catch(() => {});
      throw new Error(`无法写入插件目录：${describeError(error)}`);
    }
    if (backup) await fsp.rm(backup, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});

    return describePluginDir(finalDir, { enabled, activeThemeId: state.activeThemeId, dirName: id, checkDirName: true });
  }

  async function installInternal(input) {
    const { sourceId, spec } = isPlainObject(input) ? input : {};
    if (typeof sourceId !== 'string' || !sourceId.trim()) return { ok: false, message: '缺少插件源 sourceId' };
    if (typeof spec !== 'string' || !spec.trim()) return { ok: false, message: '缺少插件标识 spec' };
    const sources = await getSources();
    const source = sources.find(candidate => candidate.id === sourceId.trim());
    if (!source) return { ok: false, message: `未找到插件源：${sourceId}` };
    if (!source.enabled) return { ok: false, message: `插件源已禁用：${source.label || source.id}` };

    await sweepStaleTemps();
    let staging = null;
    try {
      staging = await createStagingDir();
      let pluginRoot;
      if (source.kind === 'npm-registry') {
        pluginRoot = await stageNpmPlugin(source, spec.trim(), staging, doFetch);
      } else if (source.kind === 'git') {
        pluginRoot = await stageGitPlugin(source, spec.trim(), staging, runCommand);
      } else {
        throw new Error(`不支持的插件源类型：${source.kind}`);
      }
      const plugin = await commitInstall(pluginRoot, staging);
      return { ok: true, plugin };
    } catch (error) {
      return { ok: false, message: describeError(error) };
    } finally {
      if (staging) await fsp.rm(staging, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
  }

  function install(input) {
    return enqueue(() => installInternal(input));
  }

  // ---- uninstall -----------------------------------------------------------

  async function uninstallInternal(id) {
    if (!isPluginId(id)) return { ok: false, message: '插件 ID 无效' };
    if (RESERVED_PLUGIN_IDS.has(id) || await isRegularDirectory(path.join(builtinRoot, id))) {
      return { ok: false, message: '内置插件不能卸载' };
    }
    const target = pluginDirFor(id);
    let exists = false;
    try {
      const stat = await fsp.lstat(target);
      exists = true;
      if (!stat.isDirectory() && !stat.isSymbolicLink()) {
        return { ok: false, message: `插件未安装：${id}` };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') return { ok: false, message: `无法读取插件目录：${describeError(error)}` };
    }

    const state = await readState();
    let stateChanged = false;
    if (exists) {
      try {
        await fsp.rm(target, { recursive: true, force: true, maxRetries: 3 });
      } catch (error) {
        return { ok: false, message: `卸载插件失败：${describeError(error)}` };
      }
    }
    if (Object.hasOwn(state.enabled, id)) {
      delete state.enabled[id];
      stateChanged = true;
    }
    if (state.activeThemeId === id) {
      state.activeThemeId = null;
      stateChanged = true;
    }
    if (stateChanged) {
      try {
        await writeState(state);
      } catch (error) {
        return { ok: false, message: `插件已删除，但保存启用状态失败：${describeError(error)}` };
      }
    }
    if (!exists) return { ok: false, message: `插件未安装：${id}` };
    return { ok: true };
  }

  function uninstall(id) {
    return enqueue(async () => {
      try {
        await sweepStaleTemps();
        return await uninstallInternal(id);
      } catch (error) {
        return { ok: false, message: describeError(error) };
      }
    });
  }

  // ---- setEnabled ----------------------------------------------------------

  async function setEnabledInternal(id, enabled) {
    if (!isPluginId(id)) return { ok: false, message: '插件 ID 无效' };
    if (typeof enabled !== 'boolean') return { ok: false, message: 'enabled 必须是布尔值' };
    const state = await readState();
    const installed = await locatePlugin(id, state);
    const plugin = installed?.descriptor;
    if (plugin?.kind === 'theme') {
      if (enabled || state.activeThemeId === id) {
        const result = await activateTheme(enabled ? id : null, state, installed);
        if (!result.ok) return result;
      }
      return { ok: true, plugin: { ...plugin, enabled } };
    }
    if (plugin?.builtin || RESERVED_PLUGIN_IDS.has(id)) {
      return { ok: false, message: '内置插件不能修改启用状态' };
    }
    if (!plugin) return { ok: false, message: `插件未安装：${id}` };

    state.enabled[id] = enabled;
    try {
      await writeState(state);
    } catch (error) {
      return { ok: false, message: `保存启用状态失败：${describeError(error)}` };
    }
    return { ok: true, plugin: { ...plugin, enabled } };
  }

  function setEnabled(id, enabled) {
    return enqueue(async () => {
      try {
        return await setEnabledInternal(id, enabled);
      } catch (error) {
        return { ok: false, message: describeError(error) };
      }
    });
  }

  return {
    builtinRoot,
    pluginsRoot,
    stateFile,
    sourcesFile: sourcesPath,
    listPlugins,
    getSources,
    search,
    install,
    uninstall,
    setEnabled,
    getActiveTheme,
    setActiveTheme
  };
}

module.exports = {
  PLUGIN_SCHEMA,
  PLUGIN_SOURCES_SCHEMA,
  PLUGIN_STATE_SCHEMA,
  BUILTIN_PLUGIN_IDS,
  DEFAULT_SOURCES,
  defaultRunCommand,
  parsePluginManifest,
  validateEntryRelative,
  createPluginManager
};
