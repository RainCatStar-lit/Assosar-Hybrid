'use strict';

const THEME_SCHEMA = 'assosar.theme/1';
const THEME_FILENAME = 'theme.json';
const THEME_COLOR_SCHEMES = Object.freeze(['light', 'dark']);
const THEME_COLOR_TOKENS = Object.freeze([
  'background', 'surface', 'surfaceRaised', 'text', 'muted', 'border', 'accent',
  'accentHover', 'accentText', 'titlebar', 'sidebar', 'focus', 'danger', 'overlayTint'
]);
const THEME_NUMBER_RANGES = Object.freeze({
  radiusControl: Object.freeze([0, 24]),
  radiusPanel: Object.freeze([0, 36]),
  radiusPill: Object.freeze([0, 999]),
  spacing: Object.freeze([4, 32]),
  railWidth: Object.freeze([52, 110]),
  railExpandedWidth: Object.freeze([200, 340]),
  backgroundOpacity: Object.freeze([0, 1]),
  motionMs: Object.freeze([0, 350])
});
const THEME_LAYOUT_VALUES = Object.freeze({
  clock: Object.freeze(['bottom-right', 'bottom-left', 'top-right', 'top-left']),
  contentWidth: Object.freeze(['full', 'reading']),
  loginPlacement: Object.freeze(['center', 'left', 'right']),
  panelStyle: Object.freeze(['solid', 'frosted'])
});
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function isJsonObject(value) {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readSection(document, key) {
  if (!Object.hasOwn(document, key)) return {};
  const value = document[key];
  if (!isJsonObject(value)) throw new Error(`${THEME_FILENAME} 的 ${key} 必须是 JSON 对象`);
  return value;
}

function parseThemeDocument(raw) {
  if (!isJsonObject(raw)) throw new Error(`${THEME_FILENAME} 必须是 JSON 对象`);
  if (!Object.hasOwn(raw, 'schema') || raw.schema !== THEME_SCHEMA) {
    throw new Error(`${THEME_FILENAME} 的 schema 必须是 ${THEME_SCHEMA}`);
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'schema' && key !== 'tokens' && key !== 'layout') {
      throw new Error(`${THEME_FILENAME} 包含未知字段：${key}`);
    }
  }

  const tokens = {};
  for (const [key, value] of Object.entries(readSection(raw, 'tokens'))) {
    const label = `${THEME_FILENAME} 的 tokens.${key}`;
    if (key === 'colorScheme') {
      if (!THEME_COLOR_SCHEMES.includes(value)) throw new Error(`${label} 必须是 light 或 dark`);
    } else if (THEME_COLOR_TOKENS.includes(key)) {
      // Length check also rejects the final newline accepted by the `$` regex anchor.
      if (typeof value !== 'string' || value.length !== 7 || !HEX_COLOR_PATTERN.test(value)) {
        throw new Error(`${label} 必须是 #RRGGBB 颜色`);
      }
    } else if (Object.hasOwn(THEME_NUMBER_RANGES, key)) {
      const [min, max] = THEME_NUMBER_RANGES[key];
      if (!Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${label} 必须是 ${min} 到 ${max} 之间的数字`);
      }
    } else {
      throw new Error(`${label} 是未知字段`);
    }
    tokens[key] = value;
  }

  const layout = {};
  for (const [key, value] of Object.entries(readSection(raw, 'layout'))) {
    const label = `${THEME_FILENAME} 的 layout.${key}`;
    if (!Object.hasOwn(THEME_LAYOUT_VALUES, key)) throw new Error(`${label} 是未知字段`);
    const choices = THEME_LAYOUT_VALUES[key];
    if (!choices.includes(value)) throw new Error(`${label} 必须是 ${choices.join('、')} 之一`);
    layout[key] = value;
  }

  return { schema: THEME_SCHEMA, tokens, layout };
}

module.exports = {
  THEME_SCHEMA,
  THEME_FILENAME,
  THEME_COLOR_SCHEMES,
  THEME_COLOR_TOKENS,
  THEME_NUMBER_RANGES,
  THEME_LAYOUT_VALUES,
  parseThemeDocument
};
