const {supabaseConfig, bearerToken, authenticatedUser} = require('../api/content-extract');
const {extractorConfig} = require('../api/place-extract');
const Billing = require('./billing');

const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const PLACE_ID = /^place:([a-f\d-]{36}):(\d{1,2})$/i;
const point = value => Number.isFinite(value?.lat) && Number.isFinite(value?.lng) &&
  Math.abs(value.lat) <= 90 && Math.abs(value.lng) <= 180;

function input(body) {
  if (typeof body === 'string' && Buffer.byteLength(body) > 16384) throw Error('invalid_request');
  const value = typeof body === 'string' ? JSON.parse(body) : body;
  if (typeof body !== 'string' && Buffer.byteLength(JSON.stringify(value)) > 16384) throw Error('invalid_request');
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Array.isArray(value.place_ids) || value.place_ids.length < 3 || value.place_ids.length > 20 ||
      new Set(value.place_ids).size !== value.place_ids.length ||
      value.place_ids.some(id => typeof id !== 'string' || !PLACE_ID.test(id) || !UUID.test(PLACE_ID.exec(id)[1])) ||
      !Number.isInteger(value.count) || value.count < 3 || value.count > 5 || value.count > value.place_ids.length ||
      typeof value.theme !== 'string' || value.theme.length > 80) throw Error('invalid_request');
  return {placeIds:value.place_ids, count:value.count, theme:value.theme.trim()};
}

async function ownedPlaces(config, token, userId, ids, fetcher = fetch) {
  const recordIds = [...new Set(ids.map(id => PLACE_ID.exec(id)[1].toLowerCase()))];
  const url = new URL('/rest/v1/pinmap_saved_content', config.origin);
  url.searchParams.set('select', 'id,ai_title,map_locations,classification');
  url.searchParams.set('user_id', `eq.${userId}`);
  url.searchParams.set('id', `in.(${recordIds.join(',')})`);
  url.searchParams.set('limit', String(recordIds.length));
  const response = await fetcher(url, {headers:{apikey:config.key, Authorization:`Bearer ${token}`},
    signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw Error('saved_places_unavailable');
  const records = await response.json();
  if (!Array.isArray(records) || records.length > recordIds.length) throw Error('saved_places_unavailable');
  const byId = new Map(records.map(record => [String(record.id).toLowerCase(), record]));
  return ids.map(id => {
    const [, recordId, rawIndex] = PLACE_ID.exec(id);
    const record = byId.get(recordId.toLowerCase());
    const location = record?.map_locations?.[Number(rawIndex)];
    if (!point(location?.coordinates)) throw Error('place_not_found');
    return {id, name:String(location.name || record.ai_title || '').slice(0, 80),
      address:String(location.address || '').slice(0, 160),
      category:String(record.classification?.label || '').slice(0, 40),
      lat:location.coordinates.lat, lng:location.coordinates.lng};
  });
}

async function recommend(payload, env = process.env, fetcher = fetch) {
  const extractor = extractorConfig(env);
  if (!extractor) return {status:503, body:{error:'recommendation_unavailable'}};
  try {
    const response = await fetcher(new URL('/recommend-course', extractor.target), {
      method:'POST', headers:{'Content-Type':'application/json', Authorization:`Bearer ${extractor.token}`},
      body:JSON.stringify(payload), signal:AbortSignal.timeout(60000)
    });
    if (!response.ok) return {status:502, body:{error:'recommendation_unavailable'}};
    if (Number(response.headers.get('content-length') || 0) > 16384)
      return {status:502, body:{error:'recommendation_unavailable'}};
    const raw = await response.text();
    if (Buffer.byteLength(raw) > 16384) return {status:502, body:{error:'recommendation_unavailable'}};
    const data = JSON.parse(raw);
    const allowed = new Set(payload.places.map(place => place.id));
    if (!Array.isArray(data.place_ids) || data.place_ids.length !== payload.count ||
        new Set(data.place_ids).size !== data.place_ids.length ||
        data.place_ids.some(id => !allowed.has(id)) || typeof data.title !== 'string' ||
        typeof data.reason !== 'string') throw Error('invalid_recommendation');
    return {status:200, body:{title:data.title.slice(0, 50), reason:data.reason.slice(0, 240),
      place_ids:data.place_ids}};
  } catch {
    return {status:502, body:{error:'recommendation_unavailable'}};
  }
}

module.exports = async function courseRecommend(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Authorization');
  if (req.method !== 'POST') {res.setHeader('Allow', 'POST'); return res.status(405).json({error:'method_not_allowed'});}
  let request;
  try {request = input(req.body);} catch {return res.status(400).json({error:'invalid_request'});}
  const config = supabaseConfig();
  if (!config) return res.status(503).json({error:'recommendation_unavailable'});
  const token = bearerToken(req.headers.authorization);
  if (!token) return res.status(401).json({error:'authentication_required'});
  const auth = await authenticatedUser(config, token);
  if (auth.status !== 200) return res.status(auth.status).json({error:'authentication_required'});
  let places;
  try {places = await ownedPlaces(config, token, auth.userId, request.placeIds);}
  catch (error) {return res.status(error.message === 'place_not_found' ? 400 : 503)
    .json({error:error.message === 'place_not_found' ? 'place_not_found' : 'saved_places_unavailable'});}
  let reservation;
  try {reservation = await Billing.reserve(auth.userId);}
  catch (error) {return res.status(error.status || 503).json({error:error.status ? error.message : 'billing_unavailable'});}
  const result = await recommend({places, count:request.count, theme:request.theme});
  await Billing.finish(reservation, result.status === 200);
  return res.status(result.status).json(result.body);
};

module.exports.input = input;
module.exports.ownedPlaces = ownedPlaces;
module.exports.recommend = recommend;
