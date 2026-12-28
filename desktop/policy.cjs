const SITE = 'https://sendeltastudent.schoolis.cn';
function schoolURL(input) {
  if (typeof input !== 'string') return null;
  try {
    const url = new URL(input);
    return url.origin === SITE && !url.username && !url.password ? url : null;
  } catch { return null; }
}
module.exports = { SITE, schoolURL };
