const { supabaseConfig, bearerToken, authenticatedUser } = require('../api/content-extract');
const { extractorConfig } = require('../api/place-extract');
const { storageConfig } = require('../api/content-save');

const clean = value => String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const comparable = value => clean(value).normalize('NFKC').toLocaleLowerCase('ko').replace(/[^\p{L}\p{N}]/gu, '');
const addressArea = address => clean(address).split(' ').filter(part => /^[가-힣]+(?:구|군|시)$/.test(part)).at(-1) || '';
const peninsula = [[126.1,38.6],[127.1,38.7],[128.4,38.5],[129.5,37.2],[129.5,35.5],[129.2,35],[128.3,34.3],[127.3,34.2],[126.1,34.3],[125.9,35],[126,36.3],[126.2,37.3]];
function koreanPoint(lat,lng) {
  if(!Number.isFinite(lat)||!Number.isFinite(lng))return false;
  let inside=false;
  for(let i=0,j=peninsula.length-1;i<peninsula.length;j=i++){
    const [xi,yi]=peninsula[i],[xj,yj]=peninsula[j];
    if((yi>lat)!==(yj>lat)&&lng<(xj-xi)*(lat-yi)/(yj-yi)+xi)inside=!inside;
  }
  return inside||(lat>=33.1&&lat<=33.65&&lng>=126.1&&lng<=127.05)
    ||(lat>=37.3&&lat<=37.7&&lng>=130.7&&lng<=131.2)
    ||(lat>=37.1&&lat<=37.4&&lng>=131.7&&lng<=132);
}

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

async function replaceSavedGoogleLocation(userId, contentId, index, { fetcher = fetch, storage: providedStorage, lookup = lookupNaverPlace } = {}) {
  const publicConfig = supabaseConfig();
  const storage = providedStorage || storageConfig(publicConfig);
  if (!storage) return { status: 'unavailable' };
  const url = new URL('/rest/v1/pinmap_saved_content', storage.origin);
  url.searchParams.set('id', `eq.${contentId}`);
  url.searchParams.set('user_id', `eq.${userId}`);
  url.searchParams.set('select', 'id,user_id,map_locations,places,updated_at');
  url.searchParams.set('limit', '1');
  const headers = { apikey: storage.secret, Accept: 'application/json' };
  const response = await fetcher(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok) return { status: 'unavailable' };
  const rows = await response.json();
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  const location = row?.map_locations?.[index];
  if (!row || row.user_id !== userId || !location || !/^google_places$/i.test(location.coordinate_source || location.provider || ''))
    return { status: 'skipped' };
  const point = location.coordinates;
  if (!koreanPoint(point?.lat, point?.lng)) return { status: 'skipped' };
  const name = clean(location.name);
  if (!name || name.length > 100) return { status: 'skipped' };
  const area = clean(location.area_hint);
  const district = addressArea(location.address);
  let result = await lookup(name, district || area, { fetcher });
  if (result.status === 'not_found' && area && area !== district) result = await lookup(name, area, { fetcher });
  const matched = result.status === 'matched';
  if (!matched && !['not_found', 'ambiguous'].includes(result.status)) return result;
  const replacement = matched ? { ...location, address: result.address,
    coordinates: { lat: result.lat, lng: result.lng }, coordinate_source: result.source, provider: result.source }
    : { ...location, coordinates: null, coordinate_source: 'naver_unresolved', provider: 'naver_unresolved' };
  if (!matched) delete replacement.address;
  for (const key of Object.keys(replacement)) if (/^google(?:_|[A-Z])|^place_id$/i.test(key)) delete replacement[key];
  const mapLocations = [...row.map_locations];
  mapLocations[index] = replacement;
  const places = Array.isArray(row.places) ? row.places.map(place => {
    if (comparable(place?.name) !== comparable(name) || place?.coordinates?.lat !== point.lat || place?.coordinates?.lng !== point.lng) return place;
    const updated = matched ? { ...place, address: result.address, coordinates: { lat: result.lat, lng: result.lng },
      map_lookup: { status: 'matched', provider: result.source } }
      : { ...place, coordinates: null, map_lookup: { status: result.status, provider: 'naver_local_search' } };
    if (!matched) delete updated.address;
    for (const key of Object.keys(updated)) if (/^google(?:_|[A-Z])|^place_id$/i.test(key)) delete updated[key];
    return updated;
  }) : [];
  const patch = new URL('/rest/v1/pinmap_saved_content', storage.origin);
  patch.searchParams.set('id', `eq.${contentId}`);
  patch.searchParams.set('user_id', `eq.${userId}`);
  patch.searchParams.set('updated_at', `eq.${row.updated_at}`);
  patch.searchParams.set('select', 'id');
  const saved = await fetcher(patch, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ map_locations: mapLocations, places, updated_at: new Date().toISOString() }), signal: AbortSignal.timeout(10000) });
  if (!saved.ok) return { status: 'unavailable' };
  const changed = await saved.json();
  return Array.isArray(changed) && changed.length === 1 ? { ...result, cleared: !matched } : { status: 'conflict' };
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
  if (req.body?.action === 'replace_saved_google_location') {
    const contentId = req.body.content_id, index = req.body.location_index;
    if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(contentId || '') ||
      !Number.isInteger(index) || index < 0 || index > 39 || Object.keys(req.body).some(key => !['action','content_id','location_index'].includes(key)))
      return res.status(400).json({ error: 'invalid_place' });
    try { return res.status(200).json(await replaceSavedGoogleLocation(auth.userId, contentId, index)); }
    catch { return res.status(503).json({ status: 'unavailable' }); }
  }
  const name = clean(req.body?.name), areaHint = clean(req.body?.area_hint);
  if (!name || name.length > 100 || areaHint.length > 100 || /[\u0000-\u001f\u007f]/u.test(name + areaHint)) return res.status(400).json({ error: 'invalid_place' });
  try { return res.status(200).json(await lookupNaverPlace(name, areaHint)); }
  catch { return res.status(503).json({ status: 'unavailable' }); }
};
module.exports.lookupNaverPlace = lookupNaverPlace;
module.exports.replaceSavedGoogleLocation = replaceSavedGoogleLocation;
