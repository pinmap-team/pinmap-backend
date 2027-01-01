const { createHash } = require('node:crypto');

// Keep every original image, but send repeated cover/gallery/place bytes once.
// This is negotiated by the new client; older clients still receive full rows.
function compactList(payload) {
  const media = [], indices = new Map(), counts = new Map();
  const image = value => typeof value === 'string' && /^data:image\/(?:jpeg|png|webp);base64,/.test(value);
  function count(value) {
    if (image(value)) counts.set(value, (counts.get(value) || 0) + 1);
    else if (Array.isArray(value)) value.forEach(count);
    else if (value && typeof value === 'object') Object.values(value).forEach(count);
  }
  count(payload);
  if (![...counts.values()].some(total => total > 1)) return payload;
  function visit(value) {
    if (image(value) && counts.get(value) > 1) {
      if (!indices.has(value)) { indices.set(value, media.length); media.push(value); }
      return { $pinmapMedia: indices.get(value) };
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry)]));
    return value;
  }
  return { ...visit(payload), media };
}

function listETag(owner, payload) {
  // Hash the actual body, not only updated_at: photo backfills can change bytes
  // without changing that column. Bind empty pages to their verified owner too.
  const digest = createHash('sha256').update(owner).update('\0').update(JSON.stringify(payload)).digest('hex');
  return `W/"pm-list-v1-${digest}"`;
}

function matchesETag(header, etag) {
  return typeof header === 'string' && header.length <= 4096 &&
    header.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''));
}

function recordVersion(owner, record) {
  // Include all photo bytes: backfills do not always update updated_at.
  return createHash('sha256').update(owner).update('\0').update(JSON.stringify(record))
    .digest().subarray(0, 16).toString('base64url');
}

function knownVersions(value) {
  if (value === undefined || value === '') return new Set();
  if (typeof value !== 'string' || value.length > 5887) return null;
  const versions = value.split(',');
  return versions.length <= 256 && versions.every(version => /^[A-Za-z0-9_-]{22}$/.test(version))
    ? new Set(versions) : null;
}

function syncList(owner, full, known) {
  // Rows that were not re-read arrive with their versions already known.
  const versions = full.versions || full.items.map(record => recordVersion(owner, record));
  return {...full, versions, items:full.items.map((record, index) => known.has(versions[index])
    ? {$pinmapRecord:versions[index]} : record)};
}

function sendList(req, res, owner, full) {
  const sync = req.query?.media === 'sync' || (req.query?.media === 'dedupe' && req.query?.sync === '1');
  const known = sync ? knownVersions(req.query?.known) : new Set();
  if (!known) return res.status(400).json({error:'invalid_known_versions'});
  const payload = sync ? compactList(syncList(owner, full, known))
    : req.query?.media === 'dedupe' ? compactList(full) : full;
  const etag = listETag(owner, payload);
  // Only an authenticated caller may reach this function. Shared caches must
  // never retain account records, and browser copies always need revalidation.
  res.setHeader('Cache-Control', 'private, no-cache, max-age=0, must-revalidate');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  res.setHeader('Vary', 'Authorization');
  res.setHeader('ETag', etag);
  if (matchesETag(req.headers?.['if-none-match'], etag)) return res.status(304).end();
  return res.status(200).json(payload);
}

module.exports = { compactList, listETag, matchesETag, sendList, recordVersion, knownVersions, syncList };
