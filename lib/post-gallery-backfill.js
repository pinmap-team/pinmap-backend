const {forwardExtraction}=require('../api/place-extract');
const {sanitizeReport}=require('../api/content-save');
const fields='id,user_id,source_url,gallery_images,updated_at';
const headers=c=>({apikey:c.secret,Accept:'application/json'});
async function read(c,{id,userId,offset}={}){
 const url=new URL('/rest/v1/pinmap_saved_content',c.origin);
 url.searchParams.set('select',fields);url.searchParams.set('limit','1');
 if(id)url.searchParams.set('id','eq.'+id);
 if(userId)url.searchParams.set('user_id','eq.'+userId);
 if(offset!==undefined){url.searchParams.set('order','id.asc');url.searchParams.set('offset',String(offset));}
 const response=await fetch(url,{headers:headers(c),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error('storage_unavailable');
 const rows=await response.json();
 if(!Array.isArray(rows)||rows.length>1||rows[0]&&(userId&&rows[0].user_id!==userId||id&&rows[0].id!==id))throw Error('storage_unavailable');
 return rows[0]||null;
}
const active=new Map();
async function ensure(c,row,{force=false}={}){
 const current=Array.isArray(row.gallery_images)?row.gallery_images:[];
 if(current.length&&(!force||current.length>1))return {gallery_images:row.gallery_images,updated:false};
 if(!/^https:\/\/(?:www\.)?instagram\.com\/p\/[A-Za-z0-9_-]+\/$/.test(row.source_url))return {gallery_images:[],updated:false};
 const key=row.user_id+':'+row.id;
 if(active.has(key))return active.get(key);
 const task=(async()=>{
  const result=await forwardExtraction({url:row.source_url},{path:'/extract-gallery',timeoutMs:180000});
  const raw=result.status===200&&result.body.results?.length===1?result.body.results[0]:null;
  const normalized=raw?.status==='extracted'?sanitizeReport(raw,row.source_url,row.user_id):null;
  const audit={...raw?.gallery_audit,collection_status:raw?.collection_status,extracted_images:normalized?.gallery_images?.length||0};
  if(!normalized?.gallery_images?.length){const error=Error('gallery_unavailable');error.reason=raw?.collection_status||'extractor_unavailable';error.audit=audit;throw error;}
  if(normalized.gallery_images.length<=current.length)return {gallery_images:current,updated:false,audit};
  const url=new URL('/rest/v1/pinmap_saved_content',c.origin);
  url.searchParams.set('id','eq.'+row.id);url.searchParams.set('user_id','eq.'+row.user_id);
  url.searchParams.set('updated_at','eq.'+row.updated_at);url.searchParams.set('select',fields);
  // Patch only the missing photo array. Preserve timestamps, analysis and user changes.
  if(current.length===0)url.searchParams.set('gallery_images','eq.[]');
  else url.searchParams.set('gallery_images->1','is.null');
  const response=await fetch(url,{method:'PATCH',headers:{...headers(c),'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify({gallery_images:normalized.gallery_images}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('storage_unavailable');
  const saved=await response.json();
  if(!Array.isArray(saved)||saved.length!==1)throw Error('saved_content_changed');
  return {gallery_images:saved[0].gallery_images,updated:true,audit};
 })();active.set(key,task);
 try{return await task;}finally{active.delete(key);}
}
module.exports={read,ensure};
