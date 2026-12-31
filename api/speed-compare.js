// Test branch only: run one link on the current or the candidate extractor.
const crypto = require('node:crypto');
const { getKey } = require('../config/keys.cjs');
const { extractionRequest, forwardExtraction } = require('./place-extract');

const digest = value => crypto.createHash('sha256').update(String(value || '')).digest();

// Everything needed to judge accuracy, without the embedded pictures.
const HIDDEN = new Set(['gallery_images', 'author_profile_data_url', 'cover_data_url', 'image_data_url']);
function readable(value) {
  if (Array.isArray(value)) return value.map(readable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !HIDDEN.has(key)).map(([key, entry]) => [key, readable(entry)]));
  return typeof value === 'string' ? value.slice(0, value.startsWith('data:') ? 0 : 1500) : value;
}

module.exports = async function speedCompare(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.VERCEL_ENV !== 'preview') return res.status(404).json({ error: 'not_found' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const code = getKey('PINMAP_TEST_ACCESS_CODE');
  if (!code || !process.env.PINMAP_EXTRACTOR_CANDIDATE_ORIGIN) return res.status(503).json({ error: 'not_configured' });
  if (!crypto.timingSafeEqual(digest(req.headers['x-pinmap-test-code']), digest(code)))
    return res.status(401).json({ error: 'unauthorized' });
  let payload;
  try { payload = extractionRequest(req.body, ['place', 'event']); }
  catch { return res.status(400).json({ error: 'invalid_request' }); }
  const env = req.query?.version === 'candidate'
    ? { ...process.env, PINMAP_EXTRACTOR_ORIGIN: process.env.PINMAP_EXTRACTOR_CANDIDATE_ORIGIN } : process.env;
  const started = Date.now();
  const { status, body } = await forwardExtraction(payload, { env });
  const seconds = (Date.now() - started) / 1000;
  const item = body.results?.[0];
  if (!item) return res.status(status).json({ seconds, error: body.error || 'no_result' });
  return res.status(200).json({ seconds, status: item.status, title: item.ai_title, summary: item.ai_summary,
    places: (item.places || []).map(place => place.name), events: (item.events || []).map(event => event.title),
    pins: (item.map_locations || []).length, timings: item.analysis_metrics?.timings || {}, detail: readable(item) });
};
