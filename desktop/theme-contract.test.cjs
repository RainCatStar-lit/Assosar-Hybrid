'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  THEME_SCHEMA,
  THEME_COLOR_SCHEMES,
  THEME_COLOR_TOKENS,
  THEME_NUMBER_RANGES,
  THEME_LAYOUT_VALUES,
  parseThemeDocument
} = require('./theme-contract.cjs');

const document = (fields = {}) => ({ schema: THEME_SCHEMA, ...fields });

test('theme documents normalize optional sections without inventing overrides', () => {
  assert.deepEqual(parseThemeDocument(document()), { schema: THEME_SCHEMA, tokens: {}, layout: {} });
  const partial = document({ layout: { contentWidth: 'reading' } });
  const normalized = parseThemeDocument(partial);
  assert.deepEqual(normalized, { schema: THEME_SCHEMA, tokens: {}, layout: { contentWidth: 'reading' } });
  partial.layout.contentWidth = 'full';
  assert.equal(normalized.layout.contentWidth, 'reading');
});

test('theme validates each supported token and layout enum at its boundaries', () => {
  const colors = Object.fromEntries(THEME_COLOR_TOKENS.map(key => [key, '#aBcD09']));
  for (const colorScheme of THEME_COLOR_SCHEMES) {
    const tokens = { ...colors, colorScheme };
    assert.deepEqual(parseThemeDocument(document({ tokens })).tokens, tokens);
  }
  for (const [key, [min, max]] of Object.entries(THEME_NUMBER_RANGES)) {
    for (const value of [min, max, (min + max) / 2]) {
      assert.equal(parseThemeDocument(document({ tokens: { [key]: value } })).tokens[key], value);
    }
    for (const value of [min - 0.1, max + 0.1, Infinity, NaN, null, true, String(min)]) {
      assert.throws(() => parseThemeDocument(document({ tokens: { [key]: value } })), new RegExp(`tokens\\.${key}`));
    }
  }
  for (const [key, choices] of Object.entries(THEME_LAYOUT_VALUES)) {
    for (const value of choices) {
      assert.equal(parseThemeDocument(document({ layout: { [key]: value } })).layout[key], value);
    }
    assert.throws(() => parseThemeDocument(document({ layout: { [key]: 'unknown' } })), new RegExp(`layout\\.${key}`));
  }
});

test('theme rejects other schemas, non-objects, and non-declarative content', () => {
  for (const raw of [null, [], 'assosar.theme/1', {}, { schema: 'assosar.ui-theme/1' }]) {
    assert.throws(() => parseThemeDocument(raw), /theme\.json/);
  }
  for (const raw of [
    document({ entry: null }), document({ css: 'a{}' }), document({ background: {} }),
    document({ tokens: [] }), document({ tokens: null }), document({ layout: false }),
    document({ tokens: { image: 'asset.png' } }), document({ layout: { custom: 'full' } }),
    document({ tokens: { colorScheme: 'system' } })
  ]) {
    assert.throws(() => parseThemeDocument(raw), /theme\.json/);
  }
  for (const value of [null, 123456, '#123', '#123456ff', '#123456\n', ' #123456', '#12345g', 'red',
    'url(https://example.test/image.png)', '#123456; color: red']) {
    assert.throws(() => parseThemeDocument(document({ tokens: { titlebar: value } })), /#RRGGBB/);
  }
  assert.throws(() => parseThemeDocument(JSON.parse('{"schema":"assosar.theme/1","tokens":{"__proto__":{"background":"#123456"}}}')), /__proto__/);
});
