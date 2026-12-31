const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Apple = require('../lib/apple-account');

const ec = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
const rsa = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
const env = {APPLE_SERVICES_ID: 'com.example.web', APPLE_BUNDLE_ID: 'com.example.app', APPLE_TEAM_ID: 'ABCDE12345',
  APPLE_KEY_ID: 'KEY1234567', APPLE_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
  APPLE_PRIVATE_KEY: ec.privateKey.export({type: 'pkcs8', format: 'pem'}).replace(/\n/g, '\\n')};
const config = Apple.appleConfig(env);
const userId = '12345678-1234-1234-1234-123456789012';
const sub = '820417.faa325acbc78e1be1668ba852d492d8a.0219';
const keys = async () => ({ok: true, json: async () => ({keys: [{...rsa.publicKey.export({format: 'jwk'}), kid: 'apple1'}]})});
const now = Date.now();

function notice(claims = {}, header = {}, key = rsa.privateKey) {
  const body = [{alg: 'RS256', kid: 'apple1', ...header}, {iss: 'https://appleid.apple.com', aud: 'com.example.web',
    iat: Math.floor(now / 1000), events: {type: 'consent-revoked', sub, event_time: Math.floor(now / 1000)}, ...claims}]
    .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
  return body + '.' + crypto.sign('RSA-SHA256', Buffer.from(body), key).toString('base64url');
}

test('Apple stays off until every value is set', () => {
  for (const name of Object.keys(env).filter(name => name !== 'APPLE_BUNDLE_ID'))
    assert.equal(Apple.appleConfig({...env, [name]: ''}), null, name);
});

test('the client secret is a short-lived ES256 token for this Services ID', () => {
  const [header, claims, signature] = Apple.clientSecret(config, now).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), {alg: 'ES256', kid: 'KEY1234567'});
  const body = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.deepEqual([body.iss, body.sub, body.aud, body.exp - body.iat], ['ABCDE12345', 'com.example.web', 'https://appleid.apple.com', 300]);
  assert(crypto.verify('sha256', Buffer.from(header + '.' + claims), {key: ec.publicKey, dsaEncoding: 'ieee-p1363'}, Buffer.from(signature, 'base64url')));
});

test('a stored token is unreadable without the key and cannot move to another account', () => {
  const stored = Apple.encrypt(config, userId, 'r.secret-token');
  assert(!stored.includes('secret'));
  assert.equal(Apple.decrypt(config, userId, stored), 'r.secret-token');
  assert.throws(() => Apple.decrypt(config, userId.replace('1', '2'), stored));
  assert.throws(() => Apple.decrypt({...config, encryptionKey: 'cd'.repeat(32)}, userId, stored));
});

test('revocation sends the documented form, retries outages once and reports refusals', async () => {
  const calls = [];
  const answer = statuses => async (url, options) => {calls.push([url, options]); const status = statuses.shift(); return {ok: status === 200, status};};
  assert.equal(await Apple.revoke(config, 'token-1', answer([503, 200])), true);
  const form = new URLSearchParams(calls[0][1].body);
  assert.equal(calls[0][0], 'https://appleid.apple.com/auth/revoke');
  assert.deepEqual([form.get('client_id'), form.get('token'), form.get('token_type_hint')], ['com.example.web', 'token-1', 'refresh_token']);
  assert.equal(await Apple.revoke(config, 'token-1', answer([400])), false);
  assert.equal(calls.length, 3);
});

test('only notices signed by Apple for this app are accepted', async () => {
  const at = new Date(Math.floor(now / 1000) * 1000).toISOString();
  assert.deepEqual(await Apple.verifyNotification(notice(), config, keys, now), {type: 'consent-revoked', sub, at});
  const text = JSON.stringify({type: 'account-deleted', sub, event_time: now});
  assert.equal((await Apple.verifyNotification(notice({aud: 'com.example.app', events: text}), config, keys, now)).type, 'account-deleted');
  const stranger = crypto.generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey;
  const good = notice().split('.');
  const forged = [good[0], notice({aud: 'com.example.app'}).split('.')[1], good[2]].join('.');
  for (const [name, bad] of Object.entries({stranger: notice({}, {}, stranger), forged, audience: notice({aud: 'other.app'}),
    issuer: notice({iss: 'https://example.com'}), algorithm: notice({}, {alg: 'none'}), key: notice({}, {kid: 'unknown'}),
    future: notice({events: {type: 'consent-revoked', sub, event_time: now + 3600000}}), empty: '', missing: undefined, broken: 'a.b.c'}))
    assert.equal(await Apple.verifyNotification(bad, config, keys, now), null, name);
});

function response() {
  return {code: null, body: null, setHeader() {}, status(code) {this.code = code; return this;}, json(body) {this.body = body; return this;}};
}

test('the shared function answers Apple routes and never deletes an account from them', async t => {
  const saved = {...process.env}, realFetch = global.fetch;
  t.after(() => {process.env = saved; global.fetch = realFetch;});
  Object.assign(process.env, env, {SUPABASE_URL: 'https://example.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test123456', SUPABASE_SECRET_KEY: 'sb_secret_serveronly123'});
  const calls = [];
  let providers = ['apple'], storageOk = true;
  global.fetch = async (url, options = {}) => {
    const path = new URL(url).pathname; calls.push({path, method: options.method || 'GET', body: options.body});
    if (path === '/auth/keys') return keys();
    const ok = body => ({ok: true, status: 200, json: async () => body});
    if (path === '/auth/v1/user') return ok({id: userId, is_anonymous: false, user_metadata: {}});
    if (path.includes('/admin/users/')) return ok({email: 'a@example.com', app_metadata: {providers}});
    return storageOk ? ok(true) : {ok: false, status: 500};
  };
  const handler = require('../api/account-delete');
  const call = async (apple, body, method = 'POST') => {const res = response(); await handler({method, query: {apple}, body, headers: {authorization: 'Bearer ' + 'a'.repeat(30) + '.' + 'b'.repeat(30) + '.' + 'c'.repeat(30)}}, res); return res;};
  const token = 'r.' + 'x'.repeat(40);
  assert.equal((await call('token', {refresh_token: token})).code, 200);
  assert(!calls.find(item => item.path.endsWith('/pinmap_apple_tokens')).body.includes(token));
  assert.equal((await call('token', {refresh_token: 'short'})).code, 400);
  providers = ['google'];
  assert.equal((await call('token', {refresh_token: token})).code, 403);
  assert.equal((await call('notification', {payload: notice()})).code, 200);
  assert(calls.some(item => item.path.endsWith('/rpc/pinmap_apple_revoked')));
  assert.equal((await call('notification', {payload: 'fake.fake.fake'})).code, 400);
  storageOk = false;
  assert.equal((await call('notification', {payload: notice()})).code, 503);
  for (const route of ['token', 'notification']) assert.equal((await call(route, {}, 'DELETE')).code, 405);
  assert(!calls.some(item => item.method === 'DELETE'));
});
