const test = require('node:test');
const assert = require('node:assert/strict');
const { listByVersion, shapeOf } = require('../lib/content-list-versions');
const { recordVersion, syncList } = require('../lib/content-list-transfer');

const SELECT = 'id,user_id,title';
const USER = 'user-1';

// A small PostgREST stand-in that records what each request asked for.
function database(rows, {missingColumns = false} = {}) {
  const calls = [];
  const fetcher = async (url, options) => {
    const q = url.searchParams;
    calls.push({method: options.method || 'GET', select: q.get('select'), id: q.get('id'), rev: q.get('content_rev')});
    if (missingColumns) return {ok: false};
    if (options.method === 'PATCH') {
      const row = rows.find(r => `eq.${r.id}` === q.get('id') && `eq.${r.content_rev}` === q.get('content_rev'));
      if (row) row.record_version = JSON.parse(options.body).record_version;
      return {ok: true};
    }
    let found = rows;
    if (q.get('id')) found = rows.filter(r => q.get('id').slice(4, -1).split(',').includes(r.id));
    else found = rows.slice(Number(q.get('offset')), Number(q.get('offset')) + Number(q.get('limit')));
    const columns = q.get('select').split(',');
    return {ok: true, body: found.map(r => Object.fromEntries(columns.map(c => [c, r[c]])))};
  };
  const list = (known = new Set()) => listByVersion({origin: 'https://db.example', headers: () => ({}),
    select: SELECT, userId: USER, limit: 2, offset: 0, known, readJson: async r => r.body, fetcher});
  return {calls, list};
}
const row = (id, title) => ({id, user_id: USER, title, content_rev: 0, record_version: null});
const versionOf = (id, title) => recordVersion(USER, {id, user_id: USER, title});
const reads = calls => calls.filter(c => c.method === 'GET');

test('first visit returns full records without internal columns and stores their hashes', async () => {
  const rows = [row('a', 'one'), row('b', 'two')];
  const result = await database(rows).list();
  assert.deepEqual(result.items, [{id: 'a', user_id: USER, title: 'one'}, {id: 'b', user_id: USER, title: 'two'}]);
  assert.deepEqual(result.versions, [versionOf('a', 'one'), versionOf('b', 'two')]);
  assert.equal(rows[0].record_version, shapeOf(SELECT) + versionOf('a', 'one'));
});

test('a repeat visit reads no post content and matches the full response', async () => {
  const rows = [row('a', 'one'), row('b', 'two')];
  const first = await database(rows).list();
  const known = new Set(first.versions);
  const db = database(rows);
  const second = await db.list(known);
  assert.deepEqual(db.calls.map(c => c.select), ['id,user_id,record_version']);
  assert.deepEqual(syncList(USER, second, known),
    syncList(USER, {items: first.items, next_offset: first.next_offset}, known));
});

test('only a changed post is read again', async () => {
  const rows = [row('a', 'one'), row('b', 'two')];
  const known = new Set((await database(rows).list()).versions);
  Object.assign(rows[1], {title: 'edited', content_rev: 1, record_version: null});
  const db = database(rows);
  const result = await db.list(known);
  assert.equal(reads(db.calls)[1].id, 'in.(b)');
  assert.deepEqual(result.items[1], {id: 'b', user_id: USER, title: 'edited'});
  assert.equal(result.versions[1], versionOf('b', 'edited'));
});

test('a hash stored for another column list is ignored', async () => {
  const rows = [row('a', 'one')];
  rows[0].record_version = 'deadbeef.' + versionOf('a', 'one');
  const db = database(rows);
  const result = await db.list(new Set([versionOf('a', 'one')]));
  assert.equal(reads(db.calls).length, 2);
  assert.deepEqual(result.items[0], {id: 'a', user_id: USER, title: 'one'});
});

test('the hash write is conditional on the revision that was read', async () => {
  const rows = [row('a', 'one')];
  rows[0].content_rev = 7;
  const db = database(rows);
  await db.list();
  assert.equal(db.calls.find(c => c.method === 'PATCH').rev, 'eq.7');
});

test('returns null before the migration so the caller reads full rows', async () => {
  assert.equal(await database([row('a', 'one')], {missingColumns: true}).list(), null);
});
