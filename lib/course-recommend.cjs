const {supabaseConfig, bearerToken, authenticatedUser} = require('../api/content-extract');
const {extractorConfig} = require('../api/place-extract');
const Billing = require('./billing');
const {storageConfig} = require('../api/content-save');

const catalog = require('../categories.json');
const categoryId = value => catalog.find(c => [c.id,c.label,...c.aliases].includes(value))?.id || 'other';
const minute = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? Number(value.slice(0,2))*60+Number(value.slice(3)) : NaN;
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
  const preferences = value.categories !== undefined || value.start_time !== undefined || value.end_time !== undefined;
  if(preferences && (!Array.isArray(value.categories)||!value.categories.length||value.categories.length>value.count||new Set(value.categories).size!==value.categories.length||value.categories.some(id=>!catalog.some(c=>c.id===id))||!Number.isFinite(minute(value.start_time))||!Number.isFinite(minute(value.end_time))||minute(value.end_time)-minute(value.start_time)<value.count*30))throw Error('invalid_request');
  return {placeIds:value.place_ids, count:value.count, theme:value.theme.trim(),...(preferences?{categories:value.categories,start_time:value.start_time,end_time:value.end_time}:{})};
}

async function ownedPlaces(config, token, userId, ids, fetcher = fetch) {
  const recordIds = [...new Set(ids.map(id => PLACE_ID.exec(id)[1].toLowerCase()))];
  const url = new URL('/rest/v1/pinmap_saved_content', config.origin);
  url.searchParams.set('select', 'id,user_id,ai_title,map_locations,classification');
  url.searchParams.set('user_id', `eq.${userId}`);
  url.searchParams.set('id', `in.(${recordIds.join(',')})`);
  url.searchParams.set('limit', String(recordIds.length));
  const response = await fetcher(url, {headers:{apikey:config.secret, Accept:'application/json'},
    signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw Error('saved_places_unavailable');
  const records = await response.json();
  if (!Array.isArray(records) || records.length > recordIds.length || records.some(record=>record.user_id!==userId)) throw Error('saved_places_unavailable');
  const byId = new Map(records.map(record => [String(record.id).toLowerCase(), record]));
  return ids.map(id => {
    const [, recordId, rawIndex] = PLACE_ID.exec(id);
    const record = byId.get(recordId.toLowerCase());
    // The account app indexes only coordinate-bearing map locations.
    const location = record?.map_locations?.filter(location=>point(location?.coordinates))[Number(rawIndex)];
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
    if(payload.categories?.some(category=>!data.place_ids.some(id=>categoryId(payload.places.find(p=>p.id===id)?.category)===category)))throw Error('missing_category');
    const start=minute(payload.start_time||'10:00'),end=minute(payload.end_time||'20:00');
    const step=Math.floor((end-start)/payload.count/5)*5;
    const stop_times=data.place_ids.map((_,index)=>{const value=start+index*step;return `${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;});
    return {status:200, body:{stop_times,title:data.title.slice(0, 50), reason:data.reason.slice(0, 240),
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
  if (!auth.aiConsent) return res.status(403).json({ error: 'ai_consent_required' });
  let places;
  try {const storage=storageConfig(config);if(!storage)throw Error('saved_places_unavailable');places = await ownedPlaces(storage, token, auth.userId, request.placeIds);}
  catch (error) {return res.status(error.message === 'place_not_found' ? 400 : 503)
    .json({error:error.message === 'place_not_found' ? 'place_not_found' : 'saved_places_unavailable'});}
  if(request.categories){
    places=places.filter(place=>request.categories.includes(categoryId(place.category)));
    if(places.length<request.count||request.categories.some(category=>!places.some(place=>categoryId(place.category)===category)))return res.status(400).json({error:'insufficient_category_places'});
  }
  let reservation;
  try {reservation = await Billing.reserve(auth.userId, req);}
  catch (error) {return res.status(error.status || 503).json({error:error.status ? error.message : 'billing_unavailable'});}
  const result = await recommend({places, count:request.count, theme:request.theme,...(request.categories?{categories:request.categories,start_time:request.start_time,end_time:request.end_time}:{})});
  await Billing.finish(reservation, result.status === 200);
  return res.status(result.status).json(result.body);
};

module.exports.input = input;
module.exports.ownedPlaces = ownedPlaces;
module.exports.recommend = recommend;
