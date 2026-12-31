const {test}=require('node:test'),assert=require('node:assert/strict');
const {granted}=require('../lib/ai-consent');
const Save=require('../api/content-save'),Extract=require('../api/content-extract'),Course=require('../lib/course-recommend.cjs');
const uid='123e4567-e89b-42d3-a456-426614174000',post='https://www.instagram.com/p/New/';
const ok={agreed:true,version:1,provider:'openai',at:'2026-12-31T00:00:00Z'};
const denied={missing:undefined,withdrawn:{...ok,agreed:false},older:{...ok,version:0},'another provider':{...ok,provider:'google-gemini'},undated:{...ok,at:''},text:'true'};
test('only a current, dated consent for the current provider counts',()=>{
 assert.equal(granted({pinmap_ai_consent:ok}),true);assert.equal(granted(undefined),false);
 for(const [name,value] of Object.entries(denied))assert.equal(granted({pinmap_ai_consent:value}),false,name);
});
test('no route sends content to AI without consent, while reading and deleting still work',async t=>{
 const old={...process.env};t.after(()=>{process.env=old;});
 Object.assign(process.env,{SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',SUPABASE_SECRET_KEY:'sb_secret_testtest',PINMAP_EXTRACTOR_ORIGIN:'https://extractor.test',PINMAP_EXTRACTOR_TOKEN:'t'.repeat(40),GEMINI_API_KEY:'test-key'});
 delete process.env.PADDLE_BILLING_ENABLED;
 let consent,calls=[];
 t.mock.method(globalThis,'fetch',async target=>{
  const url=new URL(target);calls.push(url.host+url.pathname);
  if(url.pathname==='/auth/v1/user')return new Response(JSON.stringify({id:uid,is_anonymous:false,user_metadata:{pinmap_ai_consent:consent}}));
  if(url.host==='extractor.test')return new Response('{}',{status:500});
  return new Response('[]');
 });
 const run=async(handler,method,body)=>{calls=[];const res={setHeader(){},write(){},end(){},status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
  await handler({method,query:{},headers:{authorization:'Bearer '+['a'.repeat(20),'b'.repeat(40),'c'.repeat(40)].join('.')},body},res);return res;};
 const routes=[[Save,'POST',{url:post}],[Save,'POST',{capture_image:'data:image/jpeg;base64,AAAA'}],[Save,'PATCH',{url:post}],[Extract,'POST',{url:post}],
  [Course,'POST',{place_ids:[0,1,2].map(i=>`place:${uid}:${i}`),count:3,theme:''}]];
 for(const [name,value] of Object.entries(denied))for(const [handler,method,body] of routes){
  consent=value;const res=await run(handler,method,body);
  assert.equal(res.code,403,name+' '+method);assert.equal(res.body.error,'ai_consent_required');
  assert.deepEqual(calls,['example.supabase.co/auth/v1/user']);
 }
 consent=undefined;
 assert.equal((await run(Save,'GET')).code,200);
 assert.notEqual((await run(Save,'DELETE',{url:post})).code,403);
 consent=ok;await run(Save,'POST',{url:post});assert(calls.some(call=>call.startsWith('extractor.test')));
});
