const { createHash } = require('node:crypto');

function setPrivateImageCache(req, res, version) {
  const tag = `"${createHash('sha256').update(version).digest('hex')}"`;
  res.set({ 'Cache-Control': 'private, no-cache', ETag: tag });
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const candidates = String(req.get?.('If-None-Match') || req.headers?.['if-none-match'] || '');
  return candidates.split(',').some(value => {
    const candidate = value.trim().replace(/^W\//, '');
    return candidate === '*' || candidate === tag;
  });
}

module.exports = { setPrivateImageCache };
