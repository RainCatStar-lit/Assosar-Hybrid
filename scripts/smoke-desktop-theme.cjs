'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const electron = require('electron');
const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assosar-theme-test-'));
const source = path.join(tmp, 'source');
const env = { ...process.env, ASSOSAR_DATA_ROOT: path.join(tmp, 'data'), ASSOSAR_THEME_SMOKE_FIXTURE: source, ASSOSAR_THEME_SMOKE_TEMP: tmp };
delete env.ELECTRON_RUN_AS_NODE;
function run(executable, args, cwd, timeout) {
  const result = spawnSync(executable, args, { cwd, env, timeout, stdio: 'inherit', windowsHide: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(executable)} exited with ${result.status ?? result.signal}`);
}
try {
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'plugin.json'), JSON.stringify({ schema: 'assosar.plugin/1', id: 'theme-smoke-fixture', name: 'Theme smoke fixture', version: '1.0.0', kind: 'theme' }));
  fs.writeFileSync(path.join(source, 'theme.json'), JSON.stringify({ schema: 'assosar.theme/1', tokens: { colorScheme: 'dark', radiusPanel: 8, titlebar: '#20484e' }, layout: { clock: 'top-left', contentWidth: 'full', panelStyle: 'solid' } }));
  run('git', ['init', '-q'], source, 20_000);
  run('git', ['add', 'plugin.json', 'theme.json'], source, 20_000);
  run('git', ['-c', 'user.name=UI Smoke', '-c', 'user.email=ui-smoke@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.', 'commit', '-qm', 'Theme smoke fixture'], source, 20_000);
  run(electron, ['.', '--desktop-smoke', '--theme-smoke=exercise'], root, 35_000);
  run(electron, ['.', '--desktop-smoke', '--theme-smoke=restore'], root, 35_000);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 });
}
