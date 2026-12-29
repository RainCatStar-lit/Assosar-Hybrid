'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

const {
  createPluginManager,
  parsePluginManifest,
  validateEntryRelative,
  PLUGIN_SCHEMA,
  PLUGIN_SOURCES_SCHEMA,
  PLUGIN_STATE_SCHEMA,
  BUILTIN_PLUGIN_IDS
} = require('./plugin-manager.cjs');
const { THEME_SCHEMA } = require('./theme-contract.cjs');

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

async function makeEnvironment(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'assosar-plugin-manager-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}));
  const appDir = path.join(root, 'app');
  const dataRoot = path.join(root, 'data');
  await fsp.mkdir(appDir, { recursive: true });
  await fsp.mkdir(dataRoot, { recursive: true });
  return { root, appDir, dataRoot };
}

const unexpectedFetch = async url => {
  throw new Error(`unexpected network request: ${url}`);
};

function createManager(env, options = {}) {
  return createPluginManager({
    appDir: env.appDir,
    dataRoot: env.dataRoot,
    fetchImpl: unexpectedFetch,
    ...options
  });
}

function manifest(overrides = {}) {
  return {
    schema: 'assosar.plugin/1',
    id: 'demo-plugin',
    name: '演示插件',
    version: '1.0.0',
    kind: 'page',
    title: '演示页面',
    subtitle: '副标题',
    icon: 'store',
    order: 50,
    sync: false,
    bare: false,
    entry: 'renderer.js',
    description: '演示插件描述',
    ...overrides
  };
}

function themeManifest(id, overrides = {}) {
  return { schema: PLUGIN_SCHEMA, id, kind: 'theme', name: id, version: '1.0.0', ...overrides };
}

function themeJson(fields = {}) {
  return JSON.stringify({ schema: THEME_SCHEMA, ...fields });
}

async function writeFiles(dir, files) {
  for (const [relative, content] of Object.entries(files || {})) {
    const file = path.join(dir, ...relative.split('/'));
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, content, 'utf8');
  }
}

async function writePluginDir(dir, pluginManifest, files = { 'renderer.js': 'export default 1;\n' }) {
  await fsp.mkdir(dir, { recursive: true });
  if (pluginManifest !== undefined) {
    const content = typeof pluginManifest === 'string'
      ? pluginManifest
      : JSON.stringify(pluginManifest, null, 2);
    await fsp.writeFile(path.join(dir, 'plugin.json'), content, 'utf8');
  }
  await writeFiles(dir, files);
  return dir;
}

async function writeBuiltin(env, pluginManifest, files) {
  return writePluginDir(path.join(env.appDir, 'desktop', 'plugins', pluginManifest.id), pluginManifest, files);
}

async function writeSourcesFile(file, sources, schema = PLUGIN_SOURCES_SCHEMA) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify({ schema, sources }, null, 2), 'utf8');
  return file;
}

async function readStateFile(env) {
  return JSON.parse(await fsp.readFile(path.join(env.dataRoot, 'plugins-state.json'), 'utf8'));
}

async function readTextNormalized(file) {
  return (await fsp.readFile(file, 'utf8')).replace(/\r\n/g, '\n');
}

async function readDirectoryIfExists(dir) {
  try {
    return await fsp.readdir(dir);
  } catch {
    return [];
  }
}

function responseJson(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function responseBinary(buffer, status = 200) {
  return new Response(buffer, {
    status,
    headers: { 'content-type': 'application/gzip' }
  });
}

// ---- minimal tar writer used only by tests ---------------------------------

function writeTarField(buffer, text, offset, length) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > length) throw new Error(`tar field too long: ${text}`);
  bytes.copy(buffer, offset);
}

function writeTarOctal(buffer, value, offset, length) {
  buffer.write(`${value.toString(8).padStart(length - 1, '0')}\0`, offset, length, 'latin1');
}

function tarHeader({ name, size = 0, typeflag = '0', linkname = '', mode = 0o644 }) {
  const header = Buffer.alloc(512, 0);
  writeTarField(header, name, 0, 100);
  writeTarOctal(header, mode, 100, 8);
  writeTarOctal(header, 0, 108, 8);
  writeTarOctal(header, 0, 116, 8);
  writeTarOctal(header, size, 124, 12);
  writeTarOctal(header, 0, 136, 12);
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, 'latin1');
  writeTarField(header, linkname, 157, 100);
  header.write('ustar', 257, 5, 'latin1');
  header.write('00', 263, 2, 'latin1');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
  return header;
}

function buildTar(entries) {
  const chunks = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.content ?? '', 'utf8');
    const typeflag = entry.type === 'dir' ? '5' : (entry.type === 'symlink' ? '2' : '0');
    chunks.push(tarHeader({
      name: entry.name,
      size: data.length,
      typeflag,
      linkname: entry.linkname || ''
    }));
    if (data.length) chunks.push(data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function npmTarball(files) {
  return zlib.gzipSync(buildTar(Object.entries(files).map(([name, content]) => ({
    name: `package/${name}`,
    content
  }))));
}

// ---- git fixture helpers ---------------------------------------------------

let gitAvailable;
function gitExists() {
  if (gitAvailable === undefined) {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
      gitAvailable = true;
    } catch {
      gitAvailable = false;
    }
  }
  return gitAvailable;
}

function runGit(cwd, args) {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  });
}

async function initGitRepo(dir, pluginManifest, files) {
  await fsp.mkdir(dir, { recursive: true });
  runGit(dir, ['init', '-q']);
  runGit(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  runGit(dir, ['config', 'user.email', 'plugin-test@example.test']);
  runGit(dir, ['config', 'user.name', 'Plugin Test']);
  await writePluginDir(dir, pluginManifest, files);
  runGit(dir, ['add', '-A']);
  runGit(dir, ['commit', '-q', '-m', 'initial']);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('lists no plugins when builtin and installed roots are missing and exposes default sources', async t => {
  const env = await makeEnvironment(t);
  const manager = createManager(env);
  assert.deepEqual(await manager.listPlugins(), []);

  const sources = await manager.getSources();
  assert.deepEqual(sources.map(source => source.id), ['git', 'npm', 'mirror']);
  assert.equal(sources[0].kind, 'git');
  assert.equal(sources[0].label, 'Git 仓库');
  assert.equal(sources[0].enabled, true);
  assert.equal(sources[0].hint, '输入包含 plugin.json 的 Git 仓库地址');
  assert.equal(sources[1].kind, 'npm-registry');
  assert.equal(sources[1].registry, 'https://registry.npmjs.org');
  assert.equal(sources[1].keyword, 'assosar-plugin');
  assert.equal(sources[2].registry, 'https://registry.npmmirror.com');
  assert.equal(sources.every(source => source.enabled === true), true);

  // Listing must not create the state file.
  await assert.rejects(fsp.access(path.join(env.dataRoot, 'plugins-state.json')));
});

test('lists builtin plugins sorted by order then id and ignores external enabled state', async t => {
  const env = await makeEnvironment(t);
  await writeBuiltin(env, manifest({ id: 'home', name: '首页', title: '首页', order: 10 }));
  await writeBuiltin(env, manifest({ id: 'grades', name: '成绩', title: '成绩', order: 10 }));
  await writeBuiltin(env, manifest({
    id: 'clock', name: '时钟', kind: 'widget', widgetType: 'clock', title: undefined, order: 5
  }));
  // Builtin ids must always report enabled:true even if a state file says otherwise.
  await fsp.writeFile(path.join(env.dataRoot, 'plugins-state.json'), JSON.stringify({
    schema: PLUGIN_STATE_SCHEMA,
    enabled: { home: false, grades: false, clock: false }
  }));

  const manager = createManager(env);
  const plugins = await manager.listPlugins();
  assert.deepEqual(plugins.map(plugin => plugin.id), ['clock', 'grades', 'home']);
  assert.equal(plugins.every(plugin => plugin.builtin === true), true);
  assert.equal(plugins.every(plugin => plugin.enabled === true), true);
  assert.equal(plugins.every(plugin => plugin.valid === true), true);
  assert.equal(plugins.every(plugin => plugin.error === undefined), true);

  const clock = plugins[0];
  assert.equal(clock.kind, 'widget');
  assert.equal(clock.widgetType, 'clock');
  assert.equal(clock.title, '时钟'); // widget without title falls back to name
  assert.equal(clock.order, 5);
  assert.equal(path.isAbsolute(clock.entryPath), true);
  assert.equal(clock.entryPath, path.join(env.appDir, 'desktop', 'plugins', 'clock', 'renderer.js'));
  await fsp.access(clock.entryPath);
  assert.equal(clock.entryPath, path.resolve(clock.entryPath));

  const home = plugins[2];
  assert.equal(home.kind, 'page');
  assert.equal(home.title, '首页');
  assert.equal(home.subtitle, '副标题');
  assert.equal(home.icon, 'store');
  assert.equal(home.sync, false);
  assert.equal(home.bare, false);
  assert.equal(home.description, '演示插件描述');
  assert.equal('widgetType' in home, false);
});

test('validates plugin manifest fields and entry paths strictly', () => {
  const normalized = parsePluginManifest(manifest());
  assert.equal(normalized.schema, PLUGIN_SCHEMA);
  assert.equal(normalized.id, 'demo-plugin');
  assert.equal(normalized.entry, 'renderer.js');

  // Optional fields fall back to safe defaults.
  const minimal = parsePluginManifest({
    schema: 'assosar.plugin/1',
    id: 'minimal',
    name: '最小插件',
    version: '0.1.0',
    kind: 'widget',
    widgetType: 'clock',
    entry: 'src/main.js'
  });
  assert.equal(minimal.subtitle, '');
  assert.equal(minimal.icon, '');
  assert.equal(minimal.order, 100);
  assert.equal(minimal.sync, false);
  assert.equal(minimal.bare, false);
  assert.equal(minimal.description, '');
  assert.equal(minimal.title, '');
  assert.equal(minimal.entry, 'src/main.js');
  assert.equal(minimal.widgetType, 'clock');

  const widget = parsePluginManifest(manifest({
    id: 'widget-x', kind: 'widget', widgetType: 'my-widget', title: undefined
  }));
  assert.equal(widget.kind, 'widget');
  assert.equal(widget.widgetType, 'my-widget');

  // Backslashes in `entry` are normalized to posix separators.
  assert.equal(validateEntryRelative('lib\\ui\\main.js'), 'lib/ui/main.js');

  const invalid = [
    [{ ...manifest(), schema: 'assosar.plugin/2' }, /schema/],
    [manifest({ schema: undefined }), /schema/],
    [manifest({ id: 'Bad_ID' }), /id 无效/],
    [manifest({ id: '1plugin' }), /id 无效/],
    [manifest({ id: 'a'.repeat(41) }), /id 无效/],
    [manifest({ id: '../evil' }), /id 无效/],
    [manifest({ id: 'home' }), /内置插件保留/],
    [manifest({ id: 'clock' }), /内置插件保留/],
    [manifest({ name: '   ' }), /name/],
    [manifest({ version: '' }), /version/],
    [manifest({ version: '1.0.0; rm -rf /' }), /version/],
    [manifest({ kind: 'other' }), /kind/],
    [manifest({ kind: 'theme' }), /entry/],
    [themeManifest('theme-null-entry', { entry: null }), /entry/],
    [themeManifest('theme-empty-entry', { entry: '' }), /entry/],
    [manifest({ title: '' }), /title/],
    [manifest({ title: undefined }), /title/],
    [manifest({ kind: 'widget', widgetType: undefined }), /widgetType/],
    [manifest({ kind: 'widget', widgetType: 'Bad_Type' }), /widgetType/],
    [manifest({ kind: 'widget', widgetType: 'a'.repeat(31) }), /widgetType/],
    [manifest({ sync: 'yes' }), /sync/],
    [manifest({ bare: 1 }), /bare/],
    [manifest({ order: '50' }), /order/],
    [manifest({ order: Number.NaN }), /order/],
    [manifest({ entry: '../evil.js' }), /entry/],
    [manifest({ entry: 'lib/../../evil.js' }), /entry/],
    [manifest({ entry: '/abs.js' }), /entry/],
    [manifest({ entry: 'C:/abs.js' }), /entry/],
    [manifest({ entry: 'C:\\abs.js' }), /entry/],
    [manifest({ entry: 'renderer.mjs' }), /entry/],
    [manifest({ entry: '' }), /entry/],
    [manifest({ entry: undefined }), /entry/],
    [manifest({ entry: 'renderer.js\u0000.txt' }), /entry/],
    [manifest({ entry: './renderer.js' }), /entry/],
    [manifest({ entry: 'dir//renderer.js' }), /entry/],
    [manifest({ entry: ' lib/renderer.js' }), /entry/],
    [manifest({ entry: 'lib/renderer.js ' }), /entry/],
    [manifest({ entry: 42 }), /entry/]
  ];
  for (const [raw, pattern] of invalid) {
    assert.throws(() => parsePluginManifest(raw), pattern, JSON.stringify(raw.entry ?? raw.id ?? raw.kind ?? raw.schema));
  }

  // Builtin manifests are allowed to use reserved ids.
  assert.equal(parsePluginManifest(manifest({ id: 'home', title: '首页' }), { builtin: true }).id, 'home');
  assert.equal(parsePluginManifest(
    manifest({ id: 'clock', kind: 'widget', widgetType: 'clock' }),
    { builtin: true }
  ).id, 'clock');
});

test('lists installed plugins with validity diagnostics and applies enable state', async t => {
  const env = await makeEnvironment(t);
  const installedRoot = path.join(env.dataRoot, 'plugins');
  await writePluginDir(path.join(installedRoot, 'ext-a'), manifest({ id: 'ext-a', name: 'A', title: 'A', order: 50 }));
  await writePluginDir(path.join(installedRoot, 'ext-b'), manifest({ id: 'ext-b', name: 'B', title: 'B', order: 20 }));
  await writePluginDir(path.join(installedRoot, 'ext-widget'), manifest({
    id: 'ext-widget', name: 'W', kind: 'widget', widgetType: 'clock', title: undefined, order: 30
  }));
  // A manually placed external plugin using a reserved builtin id must never be valid.
  await writePluginDir(path.join(installedRoot, 'home'), manifest({ id: 'home', title: '首页', order: 1 }));
  // Manifest valid, entry file missing.
  await writePluginDir(path.join(installedRoot, 'broken'), manifest({
    id: 'broken', title: 'Broken', order: 2
  }), {});
  // Manifest valid, directory name does not match manifest id.
  await writePluginDir(path.join(installedRoot, 'mismatch'), manifest({
    id: 'other-id', title: 'Mismatch', order: 3
  }));
  // Invalid JSON manifest.
  await writePluginDir(path.join(installedRoot, 'bad-json'), '{not json', { 'renderer.js': '' });
  // Entries that must be ignored completely.
  await writePluginDir(path.join(installedRoot, 'Bad_Name'), manifest({ id: 'Bad_Name', title: 'Bad' }));
  await writePluginDir(path.join(installedRoot, '.tmp-leftover'), manifest({ id: 'leftover', title: 'Tmp' }));
  await fsp.writeFile(path.join(installedRoot, 'not-a-dir'), 'file');
  await fsp.writeFile(path.join(env.dataRoot, 'plugins-state.json'), JSON.stringify({
    schema: PLUGIN_STATE_SCHEMA,
    enabled: { 'ext-b': false }
  }));

  const manager = createManager(env);
  const plugins = await manager.listPlugins();
  assert.deepEqual(
    plugins.map(plugin => plugin.id),
    ['home', 'broken', 'other-id', 'ext-b', 'ext-widget', 'ext-a', 'bad-json']
  );
  const byId = new Map(plugins.map(plugin => [plugin.id, plugin]));

  assert.equal(byId.get('home').valid, false);
  assert.match(byId.get('home').error, /内置插件保留/);
  assert.equal(byId.get('home').builtin, false);
  assert.equal(byId.get('broken').valid, false);
  assert.match(byId.get('broken').error, /入口文件不存在/);
  assert.equal(byId.get('other-id').valid, false);
  assert.match(byId.get('other-id').error, /目录名/);
  assert.equal(byId.get('bad-json').valid, false);
  assert.match(byId.get('bad-json').error, /JSON/);
  assert.equal(byId.has('Bad_Name'), false);
  assert.equal(byId.has('leftover'), false);

  const extA = byId.get('ext-a');
  assert.equal(extA.valid, true);
  assert.equal(extA.builtin, false);
  assert.equal(extA.enabled, true);
  assert.equal(extA.entryPath, path.join(installedRoot, 'ext-a', 'renderer.js'));
  assert.equal('widgetType' in extA, false);

  const extB = byId.get('ext-b');
  assert.equal(extB.valid, true);
  assert.equal(extB.enabled, false);

  const extWidget = byId.get('ext-widget');
  assert.equal(extWidget.valid, true);
  assert.equal(extWidget.kind, 'widget');
  assert.equal(extWidget.widgetType, 'clock');
  assert.equal(extWidget.enabled, true);
  assert.equal(extWidget.title, 'W');
});

test('marks an entry that resolves outside the plugin directory as invalid', async t => {
  const env = await makeEnvironment(t);
  const outside = path.join(env.root, 'outside.js');
  await fsp.writeFile(outside, 'export default 1;\n', 'utf8');
  const dir = path.join(env.dataRoot, 'plugins', 'link-escape');
  await writePluginDir(dir, manifest({ id: 'link-escape', title: 'Link' }), {});
  try {
    await fsp.symlink(outside, path.join(dir, 'renderer.js'), 'file');
  } catch {
    t.skip('当前环境无法创建符号链接（缺少权限），跳过符号链接逃逸用例');
    return;
  }
  const plugins = await createManager(env).listPlugins();
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].valid, false);
  assert.match(plugins[0].error, /符号链接|超出/);
});

test('getSources exposes whitelisted source config only and normalizes registries', async t => {
  const env = await makeEnvironment(t);
  const sourcesFile = path.join(env.root, 'custom-sources.json');
  await fsp.writeFile(sourcesFile, JSON.stringify({
    schema: PLUGIN_SOURCES_SCHEMA,
    sources: [
      {
        id: 'npm-local', kind: 'npm-registry', label: '本地 npm', enabled: true,
        registry: 'https://npm.example.test/registry///', keyword: 'assosar-plugin',
        token: 'secret-token', headers: { authorization: 'Bearer secret' }
      },
      {
        id: 'git', kind: 'git', label: 'Git 源', enabled: false, hint: '  输入地址  ',
        catalogUrl: 'https://example.test/catalog.json', password: 'secret'
      },
      { id: 'bad-kind', kind: 'svn', label: 'SVN', enabled: true },
      { id: 'npm-local', kind: 'npm-registry', label: '重复 ID', registry: 'https://dup.example.test' },
      { id: 'Bad Id', kind: 'git', label: 'Bad' },
      { id: 'no-registry', kind: 'npm-registry', label: '缺 registry' },
      { id: 'bad-registry', kind: 'npm-registry', label: '协议不支持', registry: 'ftp://example.test' },
      { id: 'creds-registry', kind: 'npm-registry', label: '带凭据', registry: 'https://user:pass@npm.example.test' },
      { id: 'bad-catalog', kind: 'git', label: '无效 catalog', catalogUrl: 'javascript:alert(1)' }
    ]
  }), 'utf8');

  const manager = createManager(env, { sourcesFile });
  const sources = await manager.getSources();
  assert.deepEqual(sources.map(source => source.id), ['npm-local', 'git', 'bad-catalog']);
  assert.deepEqual(sources[0], {
    id: 'npm-local', kind: 'npm-registry', label: '本地 npm', enabled: true,
    registry: 'https://npm.example.test/registry', keyword: 'assosar-plugin'
  });
  assert.deepEqual(sources[1], {
    id: 'git', kind: 'git', label: 'Git 源', enabled: false,
    hint: '输入地址', catalogUrl: 'https://example.test/catalog.json'
  });
  assert.equal('catalogUrl' in sources[2], false);

  const serialized = JSON.stringify(sources);
  assert.equal(serialized.includes('secret'), false);
  assert.equal(serialized.includes('token'), false);
  assert.equal(serialized.includes('password'), false);
  assert.equal(serialized.includes('authorization'), false);

  // Missing or malformed sources files fall back to the built-in defaults.
  const missing = await createManager(env, { sourcesFile: path.join(env.root, 'missing.json') }).getSources();
  assert.deepEqual(missing.map(source => source.id), ['git', 'npm', 'mirror']);
  const malformedFile = path.join(env.root, 'malformed-sources.json');
  await fsp.writeFile(malformedFile, '{not json', 'utf8');
  const malformed = await createManager(env, { sourcesFile: malformedFile }).getSources();
  assert.deepEqual(malformed.map(source => source.id), ['git', 'npm', 'mirror']);
  const wrongSchema = await writeSourcesFile(path.join(env.root, 'wrong-schema.json'), [], 'assosar.plugin-sources/2');
  const fallback = await createManager(env, { sourcesFile: wrongSchema }).getSources();
  assert.deepEqual(fallback.map(source => source.id), ['git', 'npm', 'mirror']);
});

test('search maps npm registry results, falls back to keywords and collects per-source errors', async t => {
  const env = await makeEnvironment(t);
  const sourcesFile = await writeSourcesFile(path.join(env.root, 'sources.json'), [
    { id: 'npm-a', kind: 'npm-registry', label: 'A', enabled: true, registry: 'https://a.example.test', keyword: 'assosar-plugin' },
    { id: 'npm-b', kind: 'npm-registry', label: 'B', enabled: true, registry: 'https://b.example.test', keyword: 'assosar-plugin' },
    { id: 'git-off', kind: 'git', label: 'Git Off', enabled: false },
    { id: 'git-on', kind: 'git', label: 'Git On', enabled: true }
  ]);
  const requests = [];
  const fetchImpl = async url => {
    const text = String(url);
    requests.push(text);
    if (text === 'https://a.example.test/-/v1/search?text=clock%20%E6%8F%92%E4%BB%B6&size=20') {
      return responseJson({
        objects: [
          {
            package: {
              name: 'assosar-clock', version: '1.2.3', description: '时钟插件',
              links: { npm: 'https://www.npmjs.com/package/assosar-clock', homepage: 'https://home.example.test' },
              keywords: ['assosar-plugin', 'clock', 5]
            }
          },
          { package: { name: 'no-links', version: '0.0.1', description: '缺链接', keywords: 'not-an-array' } },
          { package: { description: '缺少名称' } },
          null
        ]
      });
    }
    if (text === 'https://a.example.test/-/v1/search?text=assosar-plugin&size=20') {
      return responseJson({ objects: [{ package: { name: 'kw-package', version: '1.0.0' } }] });
    }
    if (text.startsWith('https://b.example.test/')) return responseJson({ error: 'boom' }, 503);
    throw new Error(`unexpected url: ${text}`);
  };
  const manager = createManager(env, { sourcesFile, fetchImpl });

  const result = await manager.search({ query: '  clock 插件 ' });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^npm-b: /);
  assert.match(result.errors[0], /HTTP 503/);
  assert.deepEqual(result.items.map(item => item.name), ['assosar-clock', 'no-links']);
  assert.deepEqual(result.items[0], {
    sourceId: 'npm-a',
    sourceKind: 'npm-registry',
    name: 'assosar-clock',
    version: '1.2.3',
    description: '时钟插件',
    url: 'https://www.npmjs.com/package/assosar-clock',
    spec: 'assosar-clock',
    keywords: ['assosar-plugin', 'clock']
  });
  assert.equal(result.items[1].url, 'https://a.example.test');
  assert.deepEqual(result.items[1].keywords, []);
  // The enabled git source without a catalog adds a note but no error.
  assert.match(result.message, /catalogUrl/);

  // Empty query uses the source keyword.
  const keywordResult = await manager.search({ sourceId: 'npm-a' });
  assert.equal(keywordResult.ok, true);
  assert.deepEqual(keywordResult.items.map(item => item.name), ['kw-package']);

  // Without sourceId: disabled sources are skipped, git without catalog adds a note.
  const all = await manager.search({});
  assert.equal(all.ok, false);
  assert.equal(all.errors.length, 1);
  assert.match(all.message, /catalogUrl/);
  assert.equal(all.items.some(item => item.name === 'kw-package'), true);

  const unknown = await manager.search({ sourceId: 'nope' });
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.items, []);
  assert.match(unknown.errors[0], /未找到插件源/);
  assert.equal(unknown.message, unknown.errors[0]);

  const disabled = await manager.search({ sourceId: 'git-off' });
  assert.equal(disabled.ok, false);
  assert.match(disabled.errors[0], /已禁用/);
  assert.equal(disabled.message, disabled.errors[0]);

  // Single-source failure: ok:false carries the error detail in `message`.
  const singleFailure = await manager.search({ sourceId: 'npm-b' });
  assert.equal(singleFailure.ok, false);
  assert.deepEqual(singleFailure.items, []);
  assert.equal(singleFailure.errors.length, 1);
  assert.match(singleFailure.message, /HTTP 503/);

  const gitNoCatalog = await manager.search({ sourceId: 'git-on' });
  assert.equal(gitNoCatalog.ok, true);
  assert.deepEqual(gitNoCatalog.items, []);
  assert.match(gitNoCatalog.message, /catalogUrl/);

  assert.equal(requests.every(request => request.startsWith('https://')), true);
});

test('search filters a git catalog and appends refs to install specs', async t => {
  const env = await makeEnvironment(t);
  const sourcesFile = await writeSourcesFile(path.join(env.root, 'sources.json'), [
    { id: 'git', kind: 'git', label: 'Git', enabled: true, catalogUrl: 'https://plugins.example.test/catalog.json' }
  ]);
  const catalog = {
    plugins: [
      {
        name: 'Alpha Clock', version: '1.0.0', description: 'A clock plugin',
        git: 'https://git.example.test/alpha.git', ref: 'main', keywords: ['clock']
      },
      {
        id: 'beta', name: 'Beta Notes', version: '2.0.0',
        git: 'https://git.example.test/beta.git', url: 'https://plugins.example.test/beta'
      },
      { name: 'No Repo', description: 'missing git' },
      null
    ]
  };
  const manager = createManager(env, {
    sourcesFile,
    fetchImpl: async url => {
      assert.equal(String(url), 'https://plugins.example.test/catalog.json');
      return responseJson(catalog);
    }
  });

  const filtered = await manager.search({ sourceId: 'git', query: 'clock' });
  assert.equal(filtered.ok, true);
  assert.deepEqual(filtered.errors, []);
  assert.deepEqual(filtered.items, [{
    sourceId: 'git',
    sourceKind: 'git',
    name: 'Alpha Clock',
    version: '1.0.0',
    description: 'A clock plugin',
    url: 'https://git.example.test/alpha.git',
    spec: 'https://git.example.test/alpha.git#main',
    keywords: ['clock']
  }]);

  const all = await manager.search({ sourceId: 'git' });
  assert.equal(all.ok, true);
  assert.deepEqual(all.items.map(item => item.name), ['Alpha Clock', 'Beta Notes']);
  assert.equal(all.items[1].spec, 'https://git.example.test/beta.git');
  assert.equal(all.items[1].url, 'https://plugins.example.test/beta');

  const failing = createManager(env, {
    sourcesFile,
    fetchImpl: async () => responseJson({ message: 'down' }, 500)
  });
  const failed = await failing.search({ sourceId: 'git' });
  assert.equal(failed.ok, false);
  assert.equal(failed.items.length, 0);
  assert.match(failed.errors[0], /HTTP 500/);

  // A catalog with neither plugins/items nor an array is reported as an error.
  const malformed = createManager(env, {
    sourcesFile,
    fetchImpl: async () => responseJson({ nope: true })
  });
  const malformedResult = await malformed.search({ sourceId: 'git' });
  assert.equal(malformedResult.ok, false);
  assert.match(malformedResult.errors[0], /目录格式无效/);
});

test('installs a plugin from a local git repository, supports #ref and replaces existing installs', async t => {
  if (!gitExists()) {
    t.skip('git 不可用，跳过本地 Git 仓库安装用例');
    return;
  }
  const env = await makeEnvironment(t);
  const repo = path.join(env.root, 'git-repo');
  const repoManifest = manifest({
    id: 'git-demo', name: 'Git 演示', title: 'Git 演示', version: '1.0.0', order: 77
  });
  await initGitRepo(repo, repoManifest, {
    'renderer.js': 'export default "v1";\n',
    'lib/helper.js': 'export const helper = 1;\n',
    'old-only.js': 'export default "old";\n'
  });
  // Second branch with a new version that drops old-only.js.
  runGit(repo, ['checkout', '-q', '-b', 'v2']);
  await writePluginDir(repo, { ...repoManifest, version: '2.0.0' }, {
    'renderer.js': 'export default "v2";\n',
    'lib/helper.js': 'export const helper = 2;\n'
  });
  await fsp.rm(path.join(repo, 'old-only.js'));
  runGit(repo, ['add', '-A']);
  runGit(repo, ['commit', '-q', '-m', 'v2']);
  const v2Commit = execFileSync('git', ['rev-parse', 'v2'], { cwd: repo, encoding: 'utf8' }).trim();
  runGit(repo, ['checkout', '-q', 'main']);

  const manager = createManager(env); // uses the default runCommand (real git)
  const first = await manager.install({ sourceId: 'git', spec: repo });
  assert.equal(first.ok, true, first.message);
  assert.equal(first.plugin.id, 'git-demo');
  assert.equal(first.plugin.version, '1.0.0');
  assert.equal(first.plugin.builtin, false);
  assert.equal(first.plugin.enabled, true);
  assert.equal(first.plugin.valid, true);
  assert.equal(first.plugin.order, 77);
  const pluginsRoot = path.join(env.dataRoot, 'plugins');
  const finalDir = path.join(pluginsRoot, 'git-demo');
  assert.equal(first.plugin.entryPath, path.join(finalDir, 'renderer.js'));
  assert.equal(await readTextNormalized(path.join(finalDir, 'renderer.js')), 'export default "v1";\n');
  assert.equal(await readTextNormalized(path.join(finalDir, 'lib', 'helper.js')), 'export const helper = 1;\n');
  await assert.rejects(fsp.access(path.join(finalDir, '.git')));
  assert.deepEqual(await fsp.readdir(pluginsRoot), ['git-demo']);

  // Replace through a file:// URL carrying a #ref.
  const second = await manager.install({ sourceId: 'git', spec: `${pathToFileURL(repo).href}#v2` });
  assert.equal(second.ok, true, second.message);
  assert.equal(second.plugin.version, '2.0.0');
  assert.equal(await readTextNormalized(path.join(finalDir, 'renderer.js')), 'export default "v2";\n');
  assert.equal(await readTextNormalized(path.join(finalDir, 'lib', 'helper.js')), 'export const helper = 2;\n');
  await assert.rejects(fsp.access(path.join(finalDir, 'old-only.js')));
  assert.deepEqual(await fsp.readdir(pluginsRoot), ['git-demo']);

  // Commit SHA refs are supported through the fetch/checkout fallback.
  const third = await manager.install({ sourceId: 'git', spec: `${repo}#${v2Commit}` });
  assert.equal(third.ok, true, third.message);
  assert.equal(third.plugin.version, '2.0.0');
  assert.equal(await readTextNormalized(path.join(finalDir, 'renderer.js')), 'export default "v2";\n');
  assert.deepEqual(await fsp.readdir(pluginsRoot), ['git-demo']);

  const listed = await manager.listPlugins();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'git-demo');
  assert.equal(listed[0].version, '2.0.0');
  assert.equal(listed[0].builtin, false);

  assert.deepEqual(await manager.uninstall('git-demo'), { ok: true });
  assert.deepEqual(await manager.listPlugins(), []);
  await assert.rejects(fsp.access(finalDir));
});

test('rejects invalid git plugins, reserved ids and unsafe refs without leaving partial installs', async t => {
  if (!gitExists()) {
    t.skip('git 不可用，跳过本地 Git 仓库安装用例');
    return;
  }
  const env = await makeEnvironment(t);
  const pluginsRoot = path.join(env.dataRoot, 'plugins');
  const manager = createManager(env);

  // Repository without plugin.json.
  const emptyRepo = path.join(env.root, 'empty-repo');
  await fsp.mkdir(emptyRepo, { recursive: true });
  runGit(emptyRepo, ['init', '-q']);
  runGit(emptyRepo, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await fsp.writeFile(path.join(emptyRepo, 'README.md'), 'no plugin\n', 'utf8');
  runGit(emptyRepo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A']);
  runGit(emptyRepo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init']);
  const noManifest = await manager.install({ sourceId: 'git', spec: emptyRepo });
  assert.equal(noManifest.ok, false);
  assert.match(noManifest.message, /plugin\.json/);

  // Reserved builtin id inside the repository manifest.
  const reservedRepo = path.join(env.root, 'reserved-repo');
  await initGitRepo(reservedRepo, manifest({ id: 'home', title: '首页' }), {});
  const reserved = await manager.install({ sourceId: 'git', spec: reservedRepo });
  assert.equal(reserved.ok, false);
  assert.match(reserved.message, /内置插件保留/);

  // Entry path traversal inside the repository manifest.
  const traversalRepo = path.join(env.root, 'traversal-repo');
  await initGitRepo(traversalRepo, manifest({ id: 'traversal', entry: '../outside.js' }), {});
  const traversal = await manager.install({ sourceId: 'git', spec: traversalRepo });
  assert.equal(traversal.ok, false);
  assert.match(traversal.message, /entry/);

  // Argument-injection refs are rejected before git is spawned.
  const badRef = await manager.install({ sourceId: 'git', spec: `${emptyRepo}#--upload-pack=evil` });
  assert.equal(badRef.ok, false);
  assert.match(badRef.message, /ref/);

  // Missing local repository and unsupported protocols.
  const missing = await manager.install({ sourceId: 'git', spec: path.join(env.root, 'does-not-exist') });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /本地 Git 仓库不存在/);
  const badProtocol = await manager.install({ sourceId: 'git', spec: 'ftp://example.test/repo.git' });
  assert.equal(badProtocol.ok, false);
  assert.match(badProtocol.message, /协议/);
  const withCredentials = await manager.install({ sourceId: 'git', spec: 'https://user:pass@example.test/repo.git' });
  assert.equal(withCredentials.ok, false);
  assert.match(withCredentials.message, /用户名或密码/);

  // Nothing was installed and no temporary directories remain.
  assert.deepEqual(await readDirectoryIfExists(pluginsRoot), []);
  assert.deepEqual(await manager.listPlugins(), []);
});

test('installs npm plugins from metadata + tarball, resolves tags/versions and replaces existing installs', async t => {
  const env = await makeEnvironment(t);
  const tgzV1 = npmTarball({
    'plugin.json': JSON.stringify(manifest({ id: 'npm-demo', name: 'npm 演示', title: 'npm 演示', version: '1.0.0' })),
    'renderer.js': 'export default "npm-v1";\n',
    'lib/helper.js': 'export const helper = 1;\n'
  });
  const manifestV2 = manifest({ id: 'npm-demo', name: 'npm 演示', title: 'npm 演示', version: '1.2.0' });
  const tgzV2 = npmTarball({
    'plugin.json': JSON.stringify(manifestV2),
    'renderer.js': 'export default "npm-v2";\n'
  });
  const integrityV2 = `sha512-${crypto.createHash('sha512').update(tgzV2).digest('base64')}`;
  const requests = [];
  const fetchImpl = async url => {
    const text = String(url);
    requests.push(text);
    if (text === 'https://registry.npmjs.org/npm-demo') {
      return responseJson({
        'dist-tags': { latest: '1.0.0', next: '1.2.0' },
        versions: {
          '1.0.0': { dist: { tarball: 'https://cdn.example.test/npm-demo-1.0.0.tgz' } },
          '1.2.0': { dist: { tarball: 'https://cdn.example.test/npm-demo-1.2.0.tgz', integrity: integrityV2 } }
        }
      });
    }
    if (text === 'https://registry.npmmirror.com/npm-demo') {
      return responseJson({
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { dist: { tarball: 'https://cdn.example.test/npm-demo-1.0.0.tgz' } } }
      });
    }
    if (text === 'https://cdn.example.test/npm-demo-1.0.0.tgz') return responseBinary(tgzV1);
    if (text === 'https://cdn.example.test/npm-demo-1.2.0.tgz') return responseBinary(tgzV2);
    throw new Error(`unexpected url: ${text}`);
  };
  const manager = createManager(env, { fetchImpl });
  const pluginsRoot = path.join(env.dataRoot, 'plugins');
  const finalDir = path.join(pluginsRoot, 'npm-demo');

  const first = await manager.install({ sourceId: 'npm', spec: 'npm-demo' });
  assert.equal(first.ok, true, first.message);
  assert.equal(first.plugin.id, 'npm-demo');
  assert.equal(first.plugin.version, '1.0.0');
  assert.equal(first.plugin.builtin, false);
  assert.equal(first.plugin.enabled, true);
  assert.equal(first.plugin.valid, true);
  assert.equal(first.plugin.entryPath, path.join(finalDir, 'renderer.js'));
  assert.equal(await fsp.readFile(path.join(finalDir, 'renderer.js'), 'utf8'), 'export default "npm-v1";\n');
  assert.equal(await fsp.readFile(path.join(finalDir, 'lib', 'helper.js'), 'utf8'), 'export const helper = 1;\n');
  assert.deepEqual(await fsp.readdir(pluginsRoot), ['npm-demo']);
  assert.equal(requests.includes('https://registry.npmjs.org/npm-demo'), true);

  // Tag resolution + integrity verification + replacement.
  const second = await manager.install({ sourceId: 'npm', spec: 'npm-demo@next' });
  assert.equal(second.ok, true, second.message);
  assert.equal(second.plugin.version, '1.2.0');
  assert.equal(await fsp.readFile(path.join(finalDir, 'renderer.js'), 'utf8'), 'export default "npm-v2";\n');
  await assert.rejects(fsp.access(path.join(finalDir, 'lib', 'helper.js')));
  assert.deepEqual(await fsp.readdir(pluginsRoot), ['npm-demo']);

  // Exact version through the mirror registry.
  const third = await manager.install({ sourceId: 'mirror', spec: 'npm-demo@1.0.0' });
  assert.equal(third.ok, true, third.message);
  assert.equal(third.plugin.version, '1.0.0');
  assert.equal(await fsp.readFile(path.join(finalDir, 'renderer.js'), 'utf8'), 'export default "npm-v1";\n');
  assert.equal(requests.includes('https://registry.npmmirror.com/npm-demo'), true);

  // Unknown version/tag is reported without touching the current install.
  const missingVersion = await manager.install({ sourceId: 'npm', spec: 'npm-demo@9.9.9' });
  assert.equal(missingVersion.ok, false);
  assert.match(missingVersion.message, /未找到 npm 包版本或标签/);
  assert.equal(await fsp.readFile(path.join(finalDir, 'renderer.js'), 'utf8'), 'export default "npm-v1";\n');
  assert.deepEqual(await fsp.readdir(pluginsRoot), ['npm-demo']);
});

test('installs scoped npm packages and tarballs whose plugin.json sits at the archive root', async t => {
  const env = await makeEnvironment(t);
  const scopedTgz = npmTarball({
    'plugin.json': JSON.stringify(manifest({ id: 'scoped-demo', name: 'Scoped', title: 'Scoped', version: '0.3.0' })),
    'renderer.js': 'export default "scoped";\n'
  });
  const rootTgz = zlib.gzipSync(buildTar([
    {
      name: 'plugin.json',
      content: JSON.stringify(manifest({ id: 'root-demo', name: 'Root', title: 'Root', version: '0.1.0' }))
    },
    { name: 'renderer.js', content: 'export default "root";\n' }
  ]));
  const requests = [];
  const fetchImpl = async url => {
    const text = String(url);
    requests.push(text);
    if (text === 'https://registry.npmjs.org/%40scope%2Fdemo') {
      return responseJson({
        'dist-tags': { latest: '0.3.0' },
        versions: { '0.3.0': { dist: { tarball: 'https://cdn.example.test/scope-demo-0.3.0.tgz' } } }
      });
    }
    if (text === 'https://cdn.example.test/scope-demo-0.3.0.tgz') return responseBinary(scopedTgz);
    if (text === 'https://registry.npmjs.org/root-demo') {
      return responseJson({
        versions: { '0.1.0': { dist: { tarball: 'https://cdn.example.test/root-demo-0.1.0.tgz' } } }
      });
    }
    if (text === 'https://cdn.example.test/root-demo-0.1.0.tgz') return responseBinary(rootTgz);
    throw new Error(`unexpected url: ${text}`);
  };
  const manager = createManager(env, { fetchImpl });

  const scoped = await manager.install({ sourceId: 'npm', spec: '@scope/demo@0.3.0' });
  assert.equal(scoped.ok, true, scoped.message);
  assert.equal(scoped.plugin.id, 'scoped-demo');
  assert.equal(requests.includes('https://registry.npmjs.org/%40scope%2Fdemo'), true);

  // No dist-tags and no selector: falls back to the only published version.
  const root = await manager.install({ sourceId: 'npm', spec: 'root-demo' });
  assert.equal(root.ok, true, root.message);
  assert.equal(root.plugin.id, 'root-demo');
  assert.equal(root.plugin.version, '0.1.0');
  assert.deepEqual((await manager.listPlugins()).map(plugin => plugin.id).sort(), ['root-demo', 'scoped-demo']);
});

test('rejects unsafe or broken npm packages and leaves no partial installs', async t => {
  const env = await makeEnvironment(t);
  const metadataFor = new Map();
  const tarballs = new Map();
  const addPackage = (name, tarball) => {
    metadataFor.set(name, {
      'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: { tarball: `https://cdn.example.test/${name}.tgz` } } }
    });
    tarballs.set(`https://cdn.example.test/${name}.tgz`, tarball);
  };
  const unsafeManifest = (id, extra = {}) => JSON.stringify(manifest({ id, title: 'Unsafe', ...extra }));

  // Path traversal with forward slashes and with backslashes.
  addPackage('traversal-demo', npmTarball({
    'plugin.json': unsafeManifest('traversal-demo'),
    'renderer.js': 'x',
    '../evil.txt': 'evil'
  }));
  addPackage('backslash-demo', npmTarball({
    'plugin.json': unsafeManifest('backslash-demo'),
    'renderer.js': 'x',
    '..\\evil.txt': 'evil'
  }));
  // Absolute path entry.
  addPackage('absolute-demo', zlib.gzipSync(buildTar([
    { name: 'package/plugin.json', content: unsafeManifest('absolute-demo') },
    { name: 'package/renderer.js', content: 'x' },
    { name: '/tmp/evil.txt', content: 'evil' }
  ])));
  // Symlink entry.
  addPackage('link-demo', zlib.gzipSync(buildTar([
    { name: 'package/plugin.json', content: unsafeManifest('link-demo') },
    { name: 'package/renderer.js', content: 'x' },
    { name: 'package/link.js', type: 'symlink', linkname: 'C:/Windows/System32/drivers/etc/hosts' }
  ])));
  // Reserved builtin id in the downloaded manifest.
  addPackage('wants-home', npmTarball({
    'plugin.json': unsafeManifest('home'),
    'renderer.js': 'x'
  }));
  // Garbage that is not a tar archive after gunzip.
  addPackage('garbage-demo', zlib.gzipSync(Buffer.from('this is not a tar archive'.repeat(60), 'utf8')));
  // Tarball with a hash mismatch.
  const integrityTgz = npmTarball({
    'plugin.json': unsafeManifest('integrity-demo'),
    'renderer.js': 'x'
  });
  addPackage('integrity-demo', integrityTgz);
  metadataFor.set('integrity-demo', {
    'dist-tags': { latest: '1.0.0' },
    versions: {
      '1.0.0': {
        dist: {
          tarball: 'https://cdn.example.test/integrity-demo.tgz',
          integrity: `sha512-${Buffer.alloc(64, 7).toString('base64')}`
        }
      }
    }
  });
  // dist.tarball missing.
  metadataFor.set('no-tarball', {
    'dist-tags': { latest: '1.0.0' },
    versions: { '1.0.0': { dist: {} } }
  });

  const fetchImpl = async (url, init) => {
    assert.equal(init.method, 'GET');
    const text = String(url);
    if (text === 'https://registry.npmjs.org/offline-demo') throw new TypeError('fetch failed');
    const match = /^https:\/\/registry\.npmjs\.org\/([^/]+)$/.exec(text);
    if (match) {
      const name = decodeURIComponent(match[1]);
      if (metadataFor.has(name)) return responseJson(metadataFor.get(name));
      return responseJson({ error: 'not found' }, 404);
    }
    if (tarballs.has(text)) return responseBinary(tarballs.get(text));
    throw new Error(`unexpected url: ${text}`);
  };
  const manager = createManager(env, { fetchImpl });
  const pluginsRoot = path.join(env.dataRoot, 'plugins');

  const expectations = [
    ['traversal-demo', /路径穿越/],
    ['backslash-demo', /路径穿越/],
    ['absolute-demo', /绝对路径/],
    ['link-demo', /链接条目/],
    ['wants-home', /内置插件保留/],
    ['no-tarball', /dist\.tarball/],
    ['integrity-demo', /完整性校验失败/],
    ['garbage-demo', /tar|解压|插件包/],
    ['missing-demo', /HTTP 404/],
    ['offline-demo', /网络请求失败/]
  ];
  for (const [name, pattern] of expectations) {
    const result = await manager.install({ sourceId: 'npm', spec: name });
    assert.equal(result.ok, false, `${name} should fail`);
    assert.match(result.message, pattern, `${name}: ${result.message}`);
  }

  assert.deepEqual(await manager.listPlugins(), []);
  assert.deepEqual(await readDirectoryIfExists(pluginsRoot), []);
  await assert.rejects(fsp.access(path.join(pluginsRoot, 'home')));
  await assert.rejects(fsp.access(path.join(env.dataRoot, 'evil.txt')));
  await assert.rejects(fsp.access(path.join(env.root, 'evil.txt')));
});

test('setEnabled and uninstall enforce builtin/unsafe guards and persist external state', async t => {
  const env = await makeEnvironment(t);
  await writeBuiltin(env, manifest({ id: 'home', title: '首页', order: 10 }), { 'renderer.js': '' });
  const installedRoot = path.join(env.dataRoot, 'plugins');
  await writePluginDir(path.join(installedRoot, 'ext-a'), manifest({ id: 'ext-a', title: 'A', order: 50 }));
  await writePluginDir(path.join(installedRoot, 'ext-b'), manifest({ id: 'ext-b', title: 'B', order: 20 }));
  const stateFile = path.join(env.dataRoot, 'plugins-state.json');
  await fsp.writeFile(stateFile, JSON.stringify({
    schema: PLUGIN_STATE_SCHEMA,
    enabled: { 'ext-b': false }
  }), 'utf8');

  const manager = createManager(env);
  const builtin = await manager.setEnabled('home', false);
  assert.equal(builtin.ok, false);
  assert.match(builtin.message, /内置插件/);
  assert.equal((await manager.listPlugins()).find(plugin => plugin.id === 'home').enabled, true);

  const disableA = await manager.setEnabled('ext-a', false);
  assert.equal(disableA.ok, true);
  assert.equal(disableA.plugin.enabled, false);
  assert.equal(disableA.plugin.id, 'ext-a');
  let state = await readStateFile(env);
  assert.equal(state.schema, PLUGIN_STATE_SCHEMA);
  assert.deepEqual(state.enabled, { 'ext-a': false, 'ext-b': false });
  assert.equal('home' in state.enabled, false);

  // A fresh manager instance sees the persisted state.
  const fresh = createManager(env);
  const listed = await fresh.listPlugins();
  assert.deepEqual(
    listed.map(plugin => [plugin.id, plugin.enabled]),
    [['home', true], ['ext-b', false], ['ext-a', false]]
  );
  const reenabled = await fresh.setEnabled('ext-b', true);
  assert.equal(reenabled.ok, true);
  assert.equal(reenabled.plugin.enabled, true);
  state = await readStateFile(env);
  assert.deepEqual(state, { schema: PLUGIN_STATE_SCHEMA, enabled: { 'ext-a': false, 'ext-b': true } });

  const invalidCalls = [
    ['clock builtin', () => manager.setEnabled('clock', false), /内置插件/],
    ['traversal id', () => manager.setEnabled('../escape', false), /ID 无效/],
    ['missing plugin', () => manager.setEnabled('missing', false), /未安装/],
    ['non-boolean', () => manager.setEnabled('ext-a', 'false'), /布尔/],
    ['uninstall builtin', () => manager.uninstall('home'), /内置插件/],
    ['uninstall traversal', () => manager.uninstall('../escape'), /ID 无效/],
    ['uninstall missing', () => manager.uninstall('missing'), /未安装/],
    ['uninstall builtin clock', () => manager.uninstall('clock'), /内置插件/]
  ];
  for (const [label, invoke, pattern] of invalidCalls) {
    const result = await invoke();
    assert.equal(result.ok, false, label);
    assert.match(result.message, pattern, `${label}: ${result.message}`);
  }
  assert.equal((await manager.listPlugins()).find(plugin => plugin.id === 'home').enabled, true);

  // Uninstall removes only the target plugin and its state entry.
  assert.deepEqual(await manager.uninstall('ext-b'), { ok: true });
  await assert.rejects(fsp.access(path.join(installedRoot, 'ext-b')));
  await fsp.access(path.join(installedRoot, 'ext-a', 'plugin.json'));
  await fsp.access(path.join(env.appDir, 'desktop', 'plugins', 'home', 'plugin.json'));
  state = await readStateFile(env);
  assert.deepEqual(state, { schema: PLUGIN_STATE_SCHEMA, enabled: { 'ext-a': false } });
  assert.equal((await manager.uninstall('ext-b')).ok, false);
  assert.deepEqual((await manager.listPlugins()).map(plugin => plugin.id), ['home', 'ext-a']);

  // A corrupt state file is tolerated (external plugins default to enabled).
  await fsp.writeFile(stateFile, 'not-json', 'utf8');
  assert.equal((await manager.listPlugins()).find(plugin => plugin.id === 'ext-a').enabled, true);
  assert.equal((await manager.setEnabled('ext-a', false)).ok, true);
  assert.deepEqual((await readStateFile(env)).enabled, { 'ext-a': false });
});

test('install validates source, spec and package specifiers before touching the filesystem', async t => {
  const env = await makeEnvironment(t);
  const sourcesFile = await writeSourcesFile(path.join(env.root, 'sources.json'), [
    { id: 'git-off', kind: 'git', label: 'Git', enabled: false },
    { id: 'git-on', kind: 'git', label: 'Git', enabled: true },
    { id: 'npm', kind: 'npm-registry', label: 'npm', enabled: true, registry: 'https://registry.npmjs.org', keyword: 'assosar-plugin' }
  ]);
  const manager = createManager(env, { sourcesFile });
  const cases = [
    [{}, /sourceId/],
    [null, /sourceId/],
    [{ sourceId: 42, spec: 'x' }, /sourceId/],
    [{ sourceId: 'nope', spec: 'x' }, /未找到插件源/],
    [{ sourceId: 'git-off', spec: 'x' }, /已禁用/],
    [{ sourceId: 'git-on', spec: '' }, /spec/],
    [{ sourceId: 'git-on', spec: '   ' }, /spec/],
    [{ sourceId: 'npm', spec: 'Bad Name' }, /包名无效/],
    [{ sourceId: 'npm', spec: 'demo@^1.0.0' }, /版本无效/],
    [{ sourceId: 'npm', spec: '@scope' }, /包名无效/],
    [{ sourceId: 'npm', spec: 'demo@' }, /包名无效/]
  ];
  for (const [input, pattern] of cases) {
    const result = await manager.install(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.match(result.message, pattern, `${JSON.stringify(input)}: ${result.message}`);
  }
  // No plugin directory or temp directory was left behind.
  assert.deepEqual(await readDirectoryIfExists(path.join(env.dataRoot, 'plugins')), []);
  assert.deepEqual(await manager.listPlugins(), []);
});

test('switches themes exclusively, persists across managers, and uses the same state through plugin toggles', async t => {
  const env = await makeEnvironment(t);
  const root = path.join(env.dataRoot, 'plugins');
  const themeA = 'theme-a';
  const themeB = 'theme-b';
  const tokens = { titlebar: '#Ab1020', backgroundOpacity: 0.5 };
  const layout = { clock: 'bottom-left', panelStyle: 'frosted' };
  const bundled = 'flour-paper';
  await writeBuiltin(env, themeManifest(bundled), { 'theme.json': themeJson({ layout: { loginPlacement: 'left' } }) });
  await writePluginDir(path.join(root, themeA), themeManifest(themeA), { 'theme.json': themeJson({ tokens, layout }) });
  await writePluginDir(path.join(root, themeB), themeManifest(themeB), { 'theme.json': themeJson() });
  await writePluginDir(path.join(root, 'demo-plugin'), manifest());

  const defaults = { id: null, tokens: {}, layout: {} };
  const manager = createManager(env);
  const rows = async () => (await manager.listPlugins()).filter(plugin => plugin.kind === 'theme');
  const enabled = async () => (await rows()).filter(plugin => plugin.enabled).map(plugin => plugin.id);
  assert.equal(Object.hasOwn(parsePluginManifest(themeManifest('manifest-test')), 'entry'), false);
  assert.deepEqual(await manager.getActiveTheme(), defaults);
  assert.deepEqual(await enabled(), []);
  assert.ok((await rows()).every(plugin => plugin.valid && plugin.entryPath === ''));
  assert.equal((await rows()).find(plugin => plugin.id === bundled).builtin, true);

  assert.deepEqual(await manager.setActiveTheme(themeA), { ok: true, theme: { id: themeA, tokens, layout } });
  assert.deepEqual(await enabled(), [themeA]);
  assert.deepEqual(await createManager(env).getActiveTheme(), { id: themeA, tokens, layout });
  assert.equal((await readStateFile(env)).activeThemeId, themeA);
  assert.equal((await manager.setEnabled(themeB, false)).plugin.enabled, false);
  assert.equal((await manager.getActiveTheme()).id, themeA, 'disabling an inactive theme is a no-op');
  assert.equal((await manager.setEnabled('demo-plugin', false)).ok, true);
  assert.equal((await manager.getActiveTheme()).id, themeA, 'page writes preserve theme selection');

  assert.equal((await manager.setEnabled(themeB, true)).plugin.enabled, true);
  assert.deepEqual(await enabled(), [themeB]);
  assert.deepEqual(await manager.getActiveTheme(), { id: themeB, tokens: {}, layout: {} });
  assert.equal((await manager.setEnabled(bundled, true)).plugin.builtin, true);
  assert.deepEqual(await enabled(), [bundled]);
  assert.deepEqual(await manager.getActiveTheme(), { id: bundled, tokens: {}, layout: { loginPlacement: 'left' } });
  assert.match((await manager.uninstall(bundled)).message, /内置插件/);
  assert.equal((await manager.setEnabled(bundled, false)).plugin.enabled, false);
  assert.deepEqual(await manager.getActiveTheme(), defaults);
  assert.deepEqual(await enabled(), []);

  assert.equal((await manager.setActiveTheme(themeA)).ok, true);
  assert.deepEqual(await manager.setActiveTheme(null), { ok: true, theme: defaults });
  assert.equal(Object.hasOwn(await readStateFile(env), 'activeThemeId'), false);
  assert.equal((await manager.setActiveTheme(themeB)).ok, true);
  assert.equal((await manager.uninstall(themeB)).ok, true);
  assert.deepEqual(await createManager(env).getActiveTheme(), defaults);
  const state = await readStateFile(env);
  assert.equal(Object.hasOwn(state, 'activeThemeId'), false);
  assert.deepEqual(state.enabled, { 'demo-plugin': false });

  for (const bad of [undefined, '../theme-a', 'theme-a\n', {}, 'demo-plugin', 'not-installed']) {
    assert.equal((await manager.setActiveTheme(bad)).ok, false);
  }
});

test('revalidates active themes on every read and falls back for disabled, tampered, or missing data', async t => {
  const env = await makeEnvironment(t);
  const id = 'local-theme';
  const directory = path.join(env.dataRoot, 'plugins', id);
  const manager = createManager(env);
  const defaults = { id: null, tokens: {}, layout: {} };
  const file = path.join(directory, 'theme.json');
  const valid = themeJson({ tokens: { titlebar: '#112244' } });
  await writePluginDir(directory, themeManifest(id), { 'theme.json': valid });
  assert.equal((await manager.setActiveTheme(id)).ok, true);

  const state = await readStateFile(env);
  await fsp.writeFile(manager.stateFile, JSON.stringify({ ...state, enabled: { [id]: false } }));
  assert.deepEqual(await manager.getActiveTheme(), defaults);
  assert.equal((await manager.listPlugins())[0].enabled, false);
  assert.equal((await manager.setActiveTheme(id)).ok, true, 'activation clears legacy disabled state');
  assert.equal((await manager.getActiveTheme()).id, id);

  const external = path.join(env.root, 'other-theme.json');
  await fsp.rename(file, external);
  assert.deepEqual(await manager.getActiveTheme(), defaults);
  let linked = false;
  try {
    await fsp.symlink(external, file, 'file');
    linked = true;
  } catch { /* Windows may prohibit symlink creation outside Developer Mode. */ }
  if (linked) {
    assert.deepEqual(await manager.getActiveTheme(), defaults);
    assert.match((await manager.listPlugins())[0].error, /不是普通文件/);
    await fsp.unlink(file);
  }
  for (const tampered of ['{not json', themeJson({ tokens: { titlebar: 'url(https://example.test)' } }),
    themeJson({ layout: { clock: 'center' } }), themeJson({ css: 'div{}' })]) {
    await fsp.writeFile(file, tampered);
    assert.deepEqual(await manager.getActiveTheme(), defaults);
    const [invalid] = await manager.listPlugins();
    assert.equal(invalid.valid, false);
    assert.equal(invalid.enabled, false);
    assert.equal((await manager.setActiveTheme(id)).ok, false);
  }
  await fsp.writeFile(file, valid);
  await fsp.writeFile(path.join(directory, 'plugin.json'), JSON.stringify(themeManifest(id, { entry: null })));
  assert.deepEqual(await manager.getActiveTheme(), defaults);
  assert.equal((await manager.setEnabled(id, false)).ok, true, 'still resets a tampered active theme');
  assert.equal(Object.hasOwn(await readStateFile(env), 'activeThemeId'), false);
});

test('installs and upgrades npm themes with only validated data files', async t => {
  const env = await makeEnvironment(t);
  const id = 'npm-theme';
  const base = themeManifest(id, { permissions: ['network'], style: 'styles.css' });
  const data = (color = '#224466') => themeJson({ tokens: { titlebar: color } });
  const extraFiles = {
    'package.json': JSON.stringify({ scripts: { preinstall: 'node renderer.js' } }),
    'renderer.js': 'throw new Error("must not execute");',
    'styles.css': 'header { background: red; }',
    'assets/icon.svg': '<svg/>',
    'bin/tool.exe': 'not copied'
  };
  const tarball = (pluginManifest, files) => npmTarball({ 'plugin.json': JSON.stringify(pluginManifest), ...files });
  const packages = {
    '1.0.0': tarball(base, { 'theme.json': data(), ...extraFiles }),
    '1.1.0': tarball({ ...base, version: '1.1.0' }, { 'theme.json': data('#995522'), ...extraFiles }),
    '2.0.0': tarball({ ...base, version: '2.0.0', entry: 'renderer.js' }, { 'theme.json': data(), ...extraFiles }),
    '3.0.0': tarball({ ...base, version: '3.0.0' }, { 'nested/theme.json': data() }),
    '4.0.0': tarball({ ...base, version: '4.0.0' }, { 'theme.json': data('#invalid') }),
    '5.0.0': tarball(manifest({ id, version: '5.0.0' }), { 'renderer.js': extraFiles['renderer.js'] })
  };
  const cdn = 'https://cdn.example.test/';
  const versions = Object.fromEntries(Object.keys(packages).map(version => [version, { dist: { tarball: `${cdn}${version}` } }]));
  const fetchImpl = async url => {
    if (url === `https://registry.npmjs.org/${id}`) return responseJson({ versions, 'dist-tags': { latest: '1.0.0' } });
    const archive = packages[new URL(url).pathname.slice(1)];
    if (!url.startsWith(cdn) || !archive) throw new Error(`unexpected URL ${url}`);
    return responseBinary(archive);
  };
  const manager = createManager(env, { fetchImpl, runCommand: () => assert.fail('npm install must not spawn') });
  const install = version => manager.install({ sourceId: 'npm', spec: `${id}@${version}` });
  const first = await install('latest');
  assert.equal(first.ok, true, first.message);
  assert.equal(first.plugin.enabled, false);
  assert.equal(first.plugin.entryPath, '');
  const installed = path.join(manager.pluginsRoot, id);
  assert.deepEqual((await fsp.readdir(installed)).sort(), ['plugin.json', 'theme.json']);
  const stored = JSON.parse(await fsp.readFile(path.join(installed, 'plugin.json'), 'utf8'));
  for (const key of ['entry', 'permissions', 'style']) assert.equal(Object.hasOwn(stored, key), false);
  assert.equal((await manager.setActiveTheme(id)).ok, true);
  assert.equal((await manager.getActiveTheme()).tokens.titlebar, '#224466');
  const upgrade = await install('1.1.0');
  assert.equal(upgrade.ok, true, upgrade.message);
  assert.equal(upgrade.plugin.enabled, true);
  assert.equal((await manager.getActiveTheme()).tokens.titlebar, '#995522');
  for (const [version, pattern] of [['2.0.0', /entry/], ['3.0.0', /根目录 theme\.json/],
    ['4.0.0', /#RRGGBB/], ['5.0.0', /可执行插件/]]) {
    const invalid = await install(version);
    assert.equal(invalid.ok, false);
    assert.match(invalid.message, pattern);
    assert.equal((await manager.getActiveTheme()).tokens.titlebar, '#995522');
  }
  assert.deepEqual(await fsp.readdir(manager.pluginsRoot), [id]);
  // A fresh install must not restore a stale state from a missing directory.
  await fsp.rename(installed, path.join(env.root, 'removed-theme'));
  assert.equal((await install('latest')).plugin.enabled, false);
  assert.equal((await manager.getActiveTheme()).id, null);
});

test('validates Git themes, installs only data, and protects bundled theme ids', async t => {
  if (!gitExists()) return t.skip('git 不可用');
  const env = await makeEnvironment(t);
  const id = 'git-theme';
  const repository = path.join(env.root, 'git-theme-repo');
  await initGitRepo(repository, themeManifest(id), {
    'theme.json': themeJson({ layout: { contentWidth: 'reading' } }),
    'renderer.js': 'throw new Error("must not execute");',
    'nested/theme.json': '{not read',
    'extra.css': 'header {}'
  });
  const manager = createManager(env);
  const install = () => manager.install({ sourceId: 'git', spec: pathToFileURL(repository).href });
  await writeBuiltin(env, themeManifest(id), { 'theme.json': themeJson() });
  const collision = await install();
  assert.equal(collision.ok, false);
  assert.match(collision.message, /内置插件保留/);
  await fsp.rename(path.join(manager.builtinRoot, id), path.join(env.root, 'unused-built-in'));

  const good = await install();
  assert.equal(good.ok, true, good.message);
  assert.equal(good.plugin.enabled, false);
  assert.deepEqual((await fsp.readdir(path.join(manager.pluginsRoot, id))).sort(), ['plugin.json', 'theme.json']);
  assert.equal((await manager.setEnabled(id, true)).ok, true);
  assert.deepEqual((await manager.getActiveTheme()).layout, { contentWidth: 'reading' });

  await writeFiles(repository, { 'theme.json': themeJson({ layout: { contentWidth: 'out-of-contract' } }) });
  runGit(repository, ['add', 'theme.json']);
  runGit(repository, ['commit', '-q', '-m', 'invalid theme']);
  const invalid = await install();
  assert.equal(invalid.ok, false);
  assert.match(invalid.message, /Git 仓库中的插件无效.*contentWidth/);
  assert.deepEqual((await manager.getActiveTheme()).layout, { contentWidth: 'reading' });
});

test('BUILTIN_PLUGIN_IDS covers the documented builtin ids', () => {
  assert.deepEqual(
    [...BUILTIN_PLUGIN_IDS],
    ['home', 'assignments', 'schedule', 'grades', 'market', 'settings', 'clock']
  );
});
