// Read only the saved posts the client does not already hold. Rows carry embedded
// photos, so reading every row on every visit dominates database egress.
// The client verifies a version by hashing the record it received, so the stored
// value is that same content hash (see database/012_record_version.sql).
const { createHash } = require('node:crypto');
const { recordVersion } = require('./content-list-transfer');

const EXTRA = ['content_rev', 'record_version'];

// A change to the selected columns changes every record hash, so stored values
// written for another column list must be ignored.
const shapeOf = select => createHash('sha256').update(select).digest('hex').slice(0, 8) + '.';

function storedVersion(shape, value) {
  return typeof value === 'string' && value.startsWith(shape) ? value.slice(shape.length) : null;
}

// Returns null when the version columns cannot be used (for example before the
// migration is applied); the caller then reads the full rows as before.
async function listByVersion({ origin, headers, select, userId, limit, offset, known, readJson, fetcher = fetch }) {
  const shape = shapeOf(select);
  const table = params => {
    const url = new URL('/rest/v1/pinmap_saved_content', origin);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  };
  const read = async params => {
    const response = await fetcher(table({ ...params, user_id: `eq.${userId}` }), {
      headers: headers(), signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw Error('versions_unavailable');
    const rows = await readJson(response);
    if (!Array.isArray(rows) || rows.some(row => row?.user_id !== userId)) throw Error('invalid_storage_response');
    return rows;
  };
  const remember = async (row, version) => {
    try {
      // content_rev rejects the write if the row changed after it was read.
      await fetcher(table({ id: `eq.${row.id}`, user_id: `eq.${userId}`, content_rev: `eq.${row.content_rev}` }), {
        method: 'PATCH',
        headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
        body: JSON.stringify({ record_version: shape + version }),
        signal: AbortSignal.timeout(3000)
      });
    } catch { /* The next visit reads this row again. */ }
  };
  try {
    const fullSelect = `${select},${EXTRA.join(',')}`;
    const page = await read({
      select: known.size ? 'id,user_id,record_version' : fullSelect,
      order: 'updated_at.desc,id.desc', limit: String(limit), offset: String(offset)
    });
    if (page.length > limit) throw Error('invalid_storage_response');
    const reused = page.map(row => {
      const version = storedVersion(shape, row.record_version);
      return version && known.has(version) ? version : null;
    });
    let rows = page;
    if (known.size) {
      const missing = page.filter((row, index) => !reused[index]).map(row => row.id);
      rows = missing.length ? await read({ select: fullSelect, id: `in.(${missing.join(',')})` }) : [];
    }
    const byId = new Map(rows.map(row => [row.id, row]));
    const items = [], versions = [], writes = [];
    page.forEach((entry, index) => {
      if (reused[index]) {
        items.push({ $pinmapRecord: reused[index] });
        versions.push(reused[index]);
        return;
      }
      const row = byId.get(entry.id);
      if (!row) throw Error('row_changed');
      const record = Object.fromEntries(Object.entries(row).filter(([key]) => !EXTRA.includes(key)));
      const version = recordVersion(userId, record);
      items.push(record);
      versions.push(version);
      if (storedVersion(shape, row.record_version) !== version) writes.push(remember(row, version));
    });
    await Promise.all(writes);
    return { items, next_offset: page.length === limit ? offset + limit : null, versions };
  } catch { return null; }
}

module.exports = { listByVersion, shapeOf };
