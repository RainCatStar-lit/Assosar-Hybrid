const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SITE, schoolURL } = require('./policy.cjs');

test('校宝导航只接受学生端 HTTPS origin', () => {
  assert.equal(schoolURL(`${SITE}/login`)?.origin, SITE);
  for (const url of ['file:///x', 'about:blank', 'http://sendeltastudent.schoolis.cn/', `${SITE}.invalid/`, `${SITE}:444/`, `${SITE}@example.org/`, 'https://user@sendeltastudent.schoolis.cn/', undefined]) assert.equal(schoolURL(url), null);
});
