'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parsePluginManifest } = require('../desktop/plugin-manager.cjs');
const { THEME_FILENAME, parseThemeDocument } = require('../desktop/theme-contract.cjs');

try {
  if (process.argv.length !== 3) throw new Error('用法：npm run desktop:validate-theme -- <主题包目录>');
  const directory = path.resolve(process.argv[2]);
  const read = name => {
    const file = path.join(directory, name);
    const size = fs.lstatSync(file);
    if (!size.isFile() || size.size > 256 * 1024) throw new Error(`${name} 必须是普通文件，大小不超过 256 KiB`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  };
  const plugin = parsePluginManifest(read('plugin.json'));
  if (plugin.kind !== 'theme') throw new Error('plugin.json 的 kind 必须是 theme');
  const theme = parseThemeDocument(read(THEME_FILENAME));
  console.log(`${plugin.id}@${plugin.version} · ${theme.schema} · 校验通过`);
} catch (error) {
  console.error(`校验失败：${error.message}`);
  process.exitCode = 1;
}
