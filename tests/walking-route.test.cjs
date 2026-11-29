const { test } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/map-config.js');

function response() {
  return { statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

test('walking route returns pedestrian geometry and distance without exposing the key', async () => {
  const oldKey = process.env.TMAP_APP_KEY, oldFetch = global.fetch;
  process.env.TMAP_APP_KEY = 'test-private-key';
  let request;
  global.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ features: [
      { geometry: { type: 'Point', coordinates: [127, 37] }, properties: { totalDistance: 220 } },
      { geometry: { type: 'LineString', coordinates: [[127, 37], [127.0005, 37.001], [127.001, 37.001]] } }
    ] }) };
  };
  try {
    const res = response();
    await handler({ method: 'POST', headers: { origin: 'https://pinmap-prototype.vercel.app' },
      body: { action: 'walking_route', start: [37, 127], end: [37.001, 127.001] } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { path: [[37, 127], [37.001, 127.0005], [37.001, 127.001]], meters: 220 });
    assert.equal(request.options.headers.appKey, 'test-private-key');
    assert.equal(JSON.stringify(res.body).includes('test-private-key'), false);
    assert.equal(JSON.parse(request.options.body).searchOption, '10');
  } finally {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.TMAP_APP_KEY; else process.env.TMAP_APP_KEY = oldKey;
  }
});

test('walking route rejects invalid coordinates and missing configuration', async () => {
  const res = response();
  await handler({ method: 'POST', headers: {}, body: { action: 'walking_route', start: [0, 0], end: [37, 127] } }, res);
  assert.equal(res.statusCode, 400);
  const oldKey = process.env.TMAP_APP_KEY;
  delete process.env.TMAP_APP_KEY;
  try {
    const missing = response();
    await handler({ method: 'POST', headers: {}, body: { action: 'walking_route', start: [37, 127], end: [37.001, 127.001] } }, missing);
    assert.equal(missing.statusCode, 503);
  } finally { if (oldKey !== undefined) process.env.TMAP_APP_KEY = oldKey; }
});

test('walking route retries a temporary provider error and returns the recovered leg', async () => {
  const oldKey = process.env.TMAP_APP_KEY, oldFetch = global.fetch, oldWarn = console.warn;
  process.env.TMAP_APP_KEY = 'test-private-key';
  console.warn = () => {};
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return calls === 1 ? { ok: false, status: 503 } : { ok: true, json: async () => ({ features: [
      { properties: { totalDistance: 120 }, geometry: { type: 'Point', coordinates: [127, 37] } },
      { geometry: { type: 'LineString', coordinates: [[127, 37], [127.001, 37.001]] } }
    ] }) };
  };
  try {
    const res = response();
    await handler({ method: 'POST', headers: {}, body: { action: 'walking_route', start: [37, 127], end: [37.001, 127.001] } }, res);
    assert.equal(calls, 2);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.meters, 120);
  } finally {
    global.fetch = oldFetch; console.warn = oldWarn;
    if (oldKey === undefined) delete process.env.TMAP_APP_KEY; else process.env.TMAP_APP_KEY = oldKey;
  }
});

test('walking route does not retry a rejected request', async () => {
  const oldKey = process.env.TMAP_APP_KEY, oldFetch = global.fetch, oldWarn = console.warn;
  process.env.TMAP_APP_KEY = 'test-private-key';
  console.warn = () => {};
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: false, status: 401 }; };
  try {
    const res = response();
    await handler({ method: 'POST', headers: {}, body: { action: 'walking_route', start: [37, 127], end: [37.001, 127.001] } }, res);
    assert.equal(calls, 1);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.providerStatus, 401);
  } finally {
    global.fetch = oldFetch; console.warn = oldWarn;
    if (oldKey === undefined) delete process.env.TMAP_APP_KEY; else process.env.TMAP_APP_KEY = oldKey;
  }
});
