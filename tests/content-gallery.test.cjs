const {test}=require('node:test'),assert=require('node:assert/strict');
const handler=require('../lib/content-gallery-handler'),maintenance=require('../lib/gallery-backfill-handler');
const user='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
const photo='data:image/jpeg;base64,QUFB',url='https://www.instagram.com/p/Example123/';
const res=()=>({setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
const req={method:'POST',headers:{authorization:'Bearer '+'a'.repeat(40)},body:{content_id:id}};
async function run({cached=false,missing=false}={}){
 const oldEnv={...process.env},oldFetch=global.fetch,calls=[];
 Object.assign(process.env,{SUPABASE_URL:'https://project.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',SUPABASE_SECRET_KEY:'sb_secret_abcdefghijk',PINMAP_EXTRACTOR_ORIGIN:'https://extractor.test',PINMAP_EXTRACTOR_TOKEN:'s'.repeat(30)});
 const row={id,user_id:user,source_url:url,updated_at:'2026-01-01',gallery_images:cached?[photo]:[]};
 global.fetch=async(target,options={})=>{
  const address=String(target);calls.push({address,options});
  if(address.includes('/auth/v1/user'))return Response.json({id:user,is_anonymous:false});
  if(address.includes('/extract-gallery'))return Response.json({results:[{source_url:url,status:'extracted',gallery_images:[photo]}]});
  if(address.includes('/rest/v1/')){
   assert(address.includes('user_id=eq.'+user));assert(address.includes('id=eq.'+id));
   if(options.method==='PATCH'){
    assert.deepEqual(JSON.parse(options.body),{gallery_images:[photo]});
    assert(address.includes('updated_at=eq.2026-01-01'));assert(address.includes('gallery_images=eq.'));
    return Response.json([{...row,gallery_images:[photo]}]);
   }
   return Response.json(missing?[]:[row]);
  }
  throw Error('Unexpected request, including any quota or billing call');
 };
 try{const r=res();await handler(req,r);return {r,calls};}finally{global.fetch=oldFetch;process.env=oldEnv;}
}
test('legacy gallery refresh changes only owned image array without billing or timestamps',async()=>{
 const {r,calls}=await run();assert.equal(r.code,200);assert.deepEqual(r.body.gallery_images,[photo]);assert.equal(r.body.updated,true);
 assert.equal(calls.filter(x=>x.address.includes('extract-gallery')).length,1);
});
test('existing gallery is cached and another account cannot request arbitrary originals',async()=>{
 const {r,calls}=await run({cached:true});assert.equal(r.body.updated,false);assert.equal(calls.length,2);
 const missing=await run({missing:true});assert.equal(missing.r.code,404);assert.equal(missing.calls.length,2);
 const invalid=res();await handler({...req,body:{content_id:id,url}},invalid);assert.equal(invalid.code,400);
 const admin=res();await maintenance({...req,body:{offset:0}},admin);assert.equal(admin.code,401);
});

test('server maintenance can expand a one-image gallery but never shrink or overwrite a completed gallery',async()=>{
 const gallery=require('../lib/post-gallery-backfill'),oldFetch=global.fetch,oldEnv={...process.env};
 Object.assign(process.env,{PINMAP_EXTRACTOR_ORIGIN:'https://extractor.test',PINMAP_EXTRACTOR_TOKEN:'s'.repeat(30)});
 const next='data:image/jpeg;base64,QkJC',row={id,user_id:user,source_url:url,updated_at:'2026-01-01',gallery_images:[photo]};let writes=0;
 global.fetch=async(target,options={})=>{
  const address=String(target);
  if(address.includes('/extract-gallery'))return Response.json({results:[{source_url:url,status:'extracted',collection_status:'collected',gallery_audit:{expected_image_count:2},gallery_images:[photo,next]}]});
  writes++;assert.equal(new URL(address).searchParams.get('gallery_images->1'),'is.null');
  assert.deepEqual(JSON.parse(options.body),{gallery_images:[photo,next]});
  return Response.json([{...row,gallery_images:[photo,next]}]);
 };
 try{
  const result=await gallery.ensure({origin:'https://project.supabase.co',secret:'s'},row,{force:true});
  assert.equal(result.updated,true);assert.equal(result.gallery_images.length,2);assert.equal(result.audit.expected_image_count,2);
  await gallery.ensure({origin:'https://project.supabase.co',secret:'s'},{...row,gallery_images:[photo,next]},{force:true});assert.equal(writes,1);
 }finally{global.fetch=oldFetch;process.env=oldEnv;}
});

test('restricted source preserves its reason instead of throwing a missing-gallery TypeError',async()=>{
 const gallery=require('../lib/post-gallery-backfill'),oldFetch=global.fetch,oldEnv={...process.env};
 Object.assign(process.env,{PINMAP_EXTRACTOR_ORIGIN:'https://extractor.test',PINMAP_EXTRACTOR_TOKEN:'s'.repeat(30)});
 global.fetch=async()=>Response.json({results:[{source_url:url,status:'collection_failed',collection_status:'age_restricted',gallery_images:[],gallery_audit:{method:'browser'}}]});
 try{
  await assert.rejects(gallery.ensure({origin:'https://project.supabase.co',secret:'s'},{id,user_id:user,source_url:url,gallery_images:[]}),error=>error.reason==='age_restricted'&&error.audit.collection_status==='age_restricted');
 }finally{global.fetch=oldFetch;process.env=oldEnv;}
});
