const crypto = require('node:crypto');

const APPLE = 'https://appleid.apple.com';
const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

// APPLE_PRIVATE_KEY is the text of the .p8 file. Hosting dashboards often store its line breaks as \n.
function appleConfig(env = process.env) {
  const value = {servicesId: env.APPLE_SERVICES_ID || '', bundleId: env.APPLE_BUNDLE_ID || '',
    teamId: env.APPLE_TEAM_ID || '', keyId: env.APPLE_KEY_ID || '',
    privateKey: String(env.APPLE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim(),
    encryptionKey: env.APPLE_TOKEN_ENCRYPTION_KEY || ''};
  return /^[\w.-]{3,200}$/.test(value.servicesId) && /^[A-Z0-9]{10}$/.test(value.teamId) &&
    /^[A-Z0-9]{10}$/.test(value.keyId) && value.privateKey.startsWith('-----BEGIN PRIVATE KEY-----') &&
    /^[a-f\d]{64}$/i.test(value.encryptionKey) ? value : null;
}

// Signed for each request, so nobody has to renew this one every six months.
function clientSecret(config, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const body = b64({alg: 'ES256', kid: config.keyId}) + '.' +
    b64({iss: config.teamId, iat, exp: iat + 300, aud: APPLE, sub: config.servicesId});
  return body + '.' + crypto.sign('sha256', Buffer.from(body),
    {key: config.privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url');
}

// The user id is bound to the ciphertext, so a row copied to another account cannot be opened.
function encrypt(config, userId, token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(config.encryptionKey, 'hex'), iv);
  cipher.setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map(part => typeof part === 'string' ? part : part.toString('base64url')).join('.');
}

function decrypt(config, userId, value) {
  const [version, iv, tag, data] = String(value).split('.');
  if (version !== 'v1') throw Error('apple_token_unreadable');
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(config.encryptionKey, 'hex'), Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

async function rest(storage, path, options, fetcher) {
  const response = await fetcher(new URL('/rest/v1/' + path, storage.origin), {...options,
    headers: {apikey: storage.secret, Authorization: `Bearer ${storage.secret}`, 'Content-Type': 'application/json', ...options.headers},
    signal: AbortSignal.timeout(8000)});
  if (!response.ok) throw Error('apple_storage_unavailable');
  return response;
}

async function saveToken(storage, config, userId, token, fetcher = fetch) {
  await rest(storage, 'pinmap_apple_tokens?on_conflict=user_id', {method: 'POST',
    headers: {Prefer: 'resolution=merge-duplicates,return=minimal'},
    body: JSON.stringify({user_id: userId, token: encrypt(config, userId, token), updated_at: new Date().toISOString()})}, fetcher);
}

async function readToken(storage, config, userId, fetcher = fetch) {
  const rows = await (await rest(storage, `pinmap_apple_tokens?select=token&user_id=eq.${userId}`, {method: 'GET'}, fetcher)).json();
  return rows?.[0]?.token ? decrypt(config, userId, rows[0].token) : null;
}

// True only when Apple confirms. Apple also answers 200 for a token that was already invalid.
async function revoke(config, token, fetcher = fetch) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetcher(APPLE + '/auth/revoke', {method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({client_id: config.servicesId, client_secret: clientSecret(config),
          token, token_type_hint: 'refresh_token'}).toString(),
        signal: AbortSignal.timeout(6000)});
      if (response.ok) return true;
      if (response.status < 500) return false;
    } catch { /* One retry covers a dropped connection. */ }
  }
  return false;
}

let keyCache = {at: 0, keys: []};
async function appleKey(kid, fetcher, now) {
  const find = () => keyCache.keys.find(key => key.kid === kid && key.kty === 'RSA');
  // An unknown key id may refresh the list at most once a minute.
  if (now - keyCache.at > 3600000 || (!find() && now - keyCache.at > 60000)) {
    const response = await fetcher(APPLE + '/auth/keys', {signal: AbortSignal.timeout(6000)});
    if (!response.ok) throw Error('apple_keys_unavailable');
    keyCache = {at: now, keys: (await response.json()).keys || []};
  }
  return find();
}

// Returns {type, sub, at} for a genuine Apple notice and null for anything else.
async function verifyNotification(payload, config, fetcher = fetch, now = Date.now()) {
  if (typeof payload !== 'string' || payload.length > 10000) return null;
  const parts = payload.split('.');
  if (parts.length !== 3) return null;
  let header, claims;
  try { [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))); } catch { return null; }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  const jwk = await appleKey(header.kid, fetcher, now);
  if (!jwk || !crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]),
    crypto.createPublicKey({key: jwk, format: 'jwk'}), Buffer.from(parts[2], 'base64url'))) return null;
  if (claims?.iss !== APPLE || ![config.servicesId, config.bundleId].filter(Boolean).includes(claims.aud)) return null;
  let event = claims.events;
  if (typeof event === 'string') { try { event = JSON.parse(event); } catch { return null; } }
  let at = Number(event?.event_time ?? claims.iat);
  if (at < 1e11) at *= 1000; // Seconds in Apple's examples; milliseconds are accepted too.
  if (typeof event?.type !== 'string' || !/^[\w.-]{10,200}$/.test(event.sub || '') || !(at > 0) || at > now + 300000) return null;
  return {type: event.type, sub: event.sub, at: new Date(at).toISOString()};
}

async function forgetUser(storage, event, fetcher = fetch) {
  return (await rest(storage, 'rpc/pinmap_apple_revoked', {method: 'POST',
    body: JSON.stringify({p_sub: event.sub, p_at: event.at})}, fetcher)).json();
}

module.exports = {appleConfig, clientSecret, encrypt, decrypt, saveToken, readToken, revoke, verifyNotification, forgetUser};
