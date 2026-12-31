const {authorized} = require('./maintenance-auth');
const {getKey} = require('../config/keys.cjs');
const store = require('./saved-photo-store');
const {userGranted} = require('./ai-consent');
const {generate, validTitle} = require('./summary-title.cjs');

async function backfill(config, offset, {fetcher = fetch, generator = generate} = {}) {
  const url = new URL('/rest/v1/pinmap_saved_content', config.origin);
  url.searchParams.set('select', 'id,user_id,ai_title,ai_summary,ai_summary_title,updated_at');
  url.searchParams.set('order', 'id.asc');url.searchParams.set('limit','1');url.searchParams.set('offset',String(offset));
  const headers = {apikey:config.secret,Accept:'application/json'};
  const response = await fetcher(url,{headers,signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error('storage_unavailable');
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length > 1) throw Error('invalid_storage_response');
  const row = rows[0];
  if (!row) return {done:true};
  const base = {done:false,next:offset+1,id:row.id,content_title:row.ai_title};
  if (!row.ai_summary?.trim()) return {...base,updated:false,reason:'no_description'};
  if (validTitle(row.ai_summary_title,row.ai_title,row.ai_summary))
    return {...base,updated:false,summary_title:row.ai_summary_title,reason:'already_generated'};
  if (!await userGranted(config,row.user_id,fetcher)) return {...base,updated:false,reason:'ai_consent_required'};
  const title = await generator(row);
  if (!validTitle(title,row.ai_title,row.ai_summary)) return {...base,updated:false,reason:'generation_failed'};
  const patch = new URL('/rest/v1/pinmap_saved_content',config.origin);
  patch.searchParams.set('id','eq.'+row.id);patch.searchParams.set('user_id','eq.'+row.user_id);
  patch.searchParams.set('updated_at','eq.'+row.updated_at);
  patch.searchParams.set('ai_title',row.ai_title == null ? 'is.null' : 'eq.'+row.ai_title);
  patch.searchParams.set('ai_summary','eq.'+row.ai_summary);
  patch.searchParams.set('ai_summary_title',row.ai_summary_title == null ? 'is.null' : 'eq.'+row.ai_summary_title);
  patch.searchParams.set('select','id,ai_summary_title');
  const saved = await fetcher(patch,{method:'PATCH',headers:{...headers,'Content-Type':'application/json',Prefer:'return=representation'},
    body:JSON.stringify({ai_summary_title:title}),signal:AbortSignal.timeout(10000)});
  if (!saved.ok) throw Error('storage_unavailable');
  const changed = await saved.json();
  if (!Array.isArray(changed) || changed.length !== 1 || changed[0].id !== row.id) return {...base,updated:false,reason:'content_changed'};
  return {...base,updated:true,summary_title:changed[0].ai_summary_title};
}

module.exports = async (req,res) => {
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  if (req.method !== 'POST') return res.status(405).json({error:'method_not_allowed'});
  if (!authorized(req.headers.authorization,getKey('PINMAP_EXTRACTOR_TOKEN'))) return res.status(401).json({error:'unauthorized'});
  let body;try {body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;} catch {}
  if (!body || Object.keys(body).some(key => key !== 'offset') || !Number.isInteger(body.offset) || body.offset < 0 || body.offset > 10000)
    return res.status(400).json({error:'invalid_request'});
  const config = store.config();if (!config) return res.status(503).json({error:'not_configured'});
  try {return res.status(200).json(await backfill(config,body.offset));}
  catch {return res.status(503).json({error:'summary_title_backfill_unavailable'});}
};
module.exports.backfill = backfill;
