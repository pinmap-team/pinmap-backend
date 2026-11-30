const { supabaseConfig, bearerToken, authenticatedUser } = require('./content-extract');
const { extractorConfig } = require('./place-extract');

const clean = value => String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const comparable = value => clean(value).normalize('NFKC').toLocaleLowerCase('ko').replace(/[^\p{L}\p{N}]/gu, '');
const koreanPoint = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132;

async function lookupNaverPlace(name, areaHint = '', { env = process.env, fetcher = fetch } = {}) {
  const config = extractorConfig(env);
  if (!config) return { status: 'unavailable' };
  const response = await fetcher(new URL('/resolve-places', config.target), {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ places: [{ name, area_hint: areaHint }] }),
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) return { status: 'unavailable' };
  const body = await response.json();
  const lookup = body?.places?.[0]?.map_lookup;
  if (lookup?.provider !== 'naver_local_search' || !Array.isArray(lookup.candidates)) return { status: 'not_found' };
  const target = comparable(name), area = comparable(areaHint);
  const matches = lookup.candidates.filter(item => comparable(item.name) === target && (!area || comparable(item.address).includes(area)))
    .map(item => ({ name: clean(item.name), address: clean(item.address), lat: Number(item.coordinates?.lat), lng: Number(item.coordinates?.lng) }))
    .filter(item => item.address && koreanPoint(item.lat, item.lng));
  const unique = [...new Map(matches.map(item => [`${item.lat},${item.lng}`, item])).values()];
  return unique.length === 1 ? { status: 'matched', ...unique[0], source: 'naver_local_search' } : { status: unique.length ? 'ambiguous' : 'not_found' };
}

module.exports = async function naverPlace(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'method_not_allowed' }); }
  const config = supabaseConfig(), token = bearerToken(req.headers.authorization);
  if (!config) return res.status(503).json({ error: 'auth_unavailable' });
  if (!token) return res.status(401).json({ error: 'authentication_required' });
  const auth = await authenticatedUser(config, token);
  if (auth.status !== 200) return res.status(auth.status).json({ error: 'authentication_required' });
  const name = clean(req.body?.name), areaHint = clean(req.body?.area_hint);
  if (!name || name.length > 100 || areaHint.length > 100 || /[\u0000-\u001f\u007f]/u.test(name + areaHint)) return res.status(400).json({ error: 'invalid_place' });
  try { return res.status(200).json(await lookupNaverPlace(name, areaHint)); }
  catch { return res.status(503).json({ status: 'unavailable' }); }
};
module.exports.lookupNaverPlace = lookupNaverPlace;
