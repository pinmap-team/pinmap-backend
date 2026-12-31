const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const B=require('../lib/billing'),Save=require('../api/content-save');
const uid='12345678-1234-1234-1234-123456789012';
const IOS='Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 PinmapIOS/1.0';
const OTHER=['Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile/15E148 Safari/604.1',
 'Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36','NotPinmapIOS/1.0','',undefined];
const request=agent=>({headers:{'user-agent':agent}});
test('only the iOS app mark limits a request to the free plan',()=>{
 assert.equal(B.freeOnly(request(IOS)),true);
 for(const agent of OTHER)assert.equal(B.freeOnly(request(agent)),false);
 assert.equal(B.freeOnly(undefined),false);
});
test('iOS analysis reserves the free quota while web and Android keep the paid environment',async t=>{
 const old={...process.env};t.after(()=>{process.env=old;});
 Object.assign(process.env,{PADDLE_BILLING_ENABLED:'1',PADDLE_ENVIRONMENT:'sandbox',PADDLE_API_KEY:'pdl_sdbx_apikey_test',PADDLE_MONTHLY_PRICE_ID:'pri_'+'p'.repeat(26),SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',SUPABASE_SECRET_KEY:'sb_secret_testtest'});
 const sent=[];t.mock.method(globalThis,'fetch',async(url,options)=>{sent.push(JSON.parse(options.body).p_environment);return new Response(JSON.stringify({allowed:true,reservation_id:uid}));});
 await B.reserve(uid,request(IOS));for(const agent of OTHER)await B.reserve(uid,request(agent));
 assert.deepEqual(sent,['ios_free',...OTHER.map(()=>'sandbox')]);
});
test('a paid account looks free in the iOS app and cannot open checkout or the billing portal there',async()=>{
 const paid={subscription_id:'sub_test',status:'active',period_start:'2026-12-01',period_end:'2027-01-01'},routes=[];
 const mock={config:()=>({environment:'live'}),user:async()=>uid,subscriptions:async()=>[paid],entitlement:()=>true,freeOnly:B.freeOnly,
  db:async(_c,path)=>{routes.push(path);return path.startsWith('rpc/')?{monthlyLimit:50,used:3,remaining:47}:[{id:1}];},paddle:async()=>{throw Error('Unexpected payment request');}};
 const context={module:{exports:{}},require:()=>mock,process};vm.runInNewContext(fs.readFileSync('api/billing/account.js','utf8'),context);
 const call=async(method,agent,body)=>{const res={setHeader(){},status(code){this.code=code;return this;},json(value){this.body=value;return this;}};await context.module.exports({method,body,...request(agent)},res);return res;};
 const ios=await call('GET',IOS);assert.equal(ios.body.active,false);assert.equal(ios.body.status,'free');assert.equal(ios.body.monthlyLimit,50);assert.equal(ios.body.periodEnd,null);
 for(const agent of OTHER){const web=await call('GET',agent);assert.equal(web.body.active,true);assert.equal(web.body.monthlyLimit,300);}
 for(const action of ['checkout','portal'])assert.equal((await call('POST',IOS,{action})).code,403);
});
test('the iOS save cap blocks a new post at 100 but still allows an already saved one',async()=>{
 const config={origin:'https://example.supabase.co',secret:'sb_secret_testtest'},post='https://www.instagram.com/p/New/';
 const run=(count,saved)=>Save.freeSaveLimitReached(config,uid,post,async url=>{
  assert.equal(url.searchParams.get('user_id'),'eq.'+uid);
  const rows=url.searchParams.get('source_url')?(saved?1:0):(count>Number(url.searchParams.get('offset'))?1:0);
  return new Response(JSON.stringify(Array.from({length:rows},()=>({id:1}))));});
 assert.equal(await run(99,false),false);assert.equal(await run(100,false),true);assert.equal(await run(250,false),true);assert.equal(await run(250,true),false);
 await assert.rejects(()=>Save.freeSaveLimitReached(config,uid,post,async()=>new Response('',{status:500})));
});
test('the save API stops an iOS save at the cap before reserving or analyzing, and ignores the cap elsewhere',async t=>{
 const old={...process.env};t.after(()=>{process.env=old;});
 Object.assign(process.env,{SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',SUPABASE_SECRET_KEY:'sb_secret_testtest',PINMAP_EXTRACTOR_ORIGIN:'https://extractor.test',PINMAP_EXTRACTOR_TOKEN:'t'.repeat(40)});
 delete process.env.PADDLE_BILLING_ENABLED;
 let extracted=0;t.mock.method(globalThis,'fetch',async target=>{
  const url=new URL(target);
  if(url.host==='extractor.test'){extracted++;return new Response('{}',{status:500});}
  if(url.pathname==='/auth/v1/user')return new Response(JSON.stringify({id:uid,is_anonymous:false, user_metadata:{pinmap_ai_consent:{agreed:true,version:1,provider:'google-gemini',at:'2026-12-31T00:00:00Z'}}}));
  return new Response(url.searchParams.get('offset')==='99'?'[{"id":1}]':'[]');
 });
 const call=async agent=>{const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  await Save({method:'POST',query:{},headers:{authorization:'Bearer '+['a'.repeat(20),'b'.repeat(40),'c'.repeat(40)].join('.'),'user-agent':agent},body:{url:'https://www.instagram.com/p/New/'}},res);return res;};
 const ios=await call(IOS);assert.equal(ios.code,409);assert.equal(ios.body.error,'saved_content_limit');assert.equal(extracted,0);
 const web=await call(OTHER[0]);assert.notEqual(web.body.error,'saved_content_limit');assert.equal(extracted,1);
});
