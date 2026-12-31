const {test} = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../lib/course-recommend.cjs');
const mapConfig = require('../api/map-config');

const userId = '123e4567-e89b-42d3-a456-426614174000';
const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.signature';
const placeIds = [0,1,2].map(index => `place:${userId}:${index}`);
const oldEnv = {};
const keys = ['SUPABASE_URL','SUPABASE_SECRET_KEY','SUPABASE_PUBLISHABLE_KEY','PINMAP_EXTRACTOR_ORIGIN',
  'PINMAP_EXTRACTOR_TOKEN','PADDLE_BILLING_ENABLED'];
function configure() {
  for (const key of keys) oldEnv[key] = process.env[key];
  Object.assign(process.env, {SUPABASE_URL:'https://example.supabase.co',
    SUPABASE_SECRET_KEY:'sb_secret_test_only',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',PINMAP_EXTRACTOR_ORIGIN:'https://extractor.example.test',
    PINMAP_EXTRACTOR_TOKEN:'extractor-private-token',PADDLE_BILLING_ENABLED:'0'});
  return () => keys.forEach(key => oldEnv[key] === undefined ? delete process.env[key] : process.env[key] = oldEnv[key]);
}
function response() {return {code:200,headers:{},setHeader(k,v){this.headers[k]=v;return this;},
  status(n){this.code=n;return this;},json(body){this.body=body;return this;}};}
const json = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const record = {id:userId,user_id:userId,ai_title:'장소',classification:{label:'카페'},
  map_locations:[0,1,2].map(index=>({name:`장소 ${index}`,address:'서울',coordinates:{lat:37.5+index*.01,lng:127}}))};

test('map API dispatches recommendation requests without another Vercel function', async () => {
  const res=response();
  await mapConfig({method:'POST',headers:{},body:{action:'course_recommend'}},res);
  assert.equal(res.code,400);
  assert.equal(res.body.error,'invalid_request');
});

test('authenticated recommendation uses only owned saved places and validates AI IDs', async () => {
  const restore=configure(),originalFetch=global.fetch,calls=[];
  try {
    global.fetch=async (url,options)=>{
      calls.push({url:String(url),options});
      if(String(url).endsWith('/auth/v1/user'))return json({id:userId,is_anonymous:false, user_metadata:{pinmap_ai_consent:{agreed:true,version:1,provider:'google-gemini',at:'2026-12-31T00:00:00Z'}}});
      if(String(url).includes('/rest/v1/pinmap_saved_content'))return json([record]);
      if(String(url).endsWith('/recommend-course'))return json({title:'서울 산책',reason:'가까운 장소를 연결했어요.',place_ids:placeIds});
      throw Error('unexpected fetch');
    };
    const res=response();
    await handler({method:'POST',headers:{authorization:`Bearer ${token}`},body:{place_ids:placeIds,count:3,theme:'산책'}},res);
    assert.equal(res.code,200);
    assert.deepEqual(res.body.place_ids,placeIds);
    assert.equal(calls.length,3);
    assert.match(calls[1].url,/user_id=eq/);
    assert.equal(calls[1].options.headers.apikey,'sb_secret_test_only');
    assert.equal(calls[1].options.headers.Authorization,undefined);
    const forwarded=JSON.parse(calls[2].options.body);
    assert.equal(forwarded.places.length,3);
    assert.equal(calls[2].options.headers.Authorization,'Bearer extractor-private-token');
  } finally {global.fetch=originalFetch;restore();}
});

test('unknown place and model supplied place IDs cannot become a course', async () => {
  const restore=configure(),originalFetch=global.fetch;
  try {
    let calledExtractor=false;
    global.fetch=async (url)=>{
      if(String(url).endsWith('/auth/v1/user'))return json({id:userId,is_anonymous:false, user_metadata:{pinmap_ai_consent:{agreed:true,version:1,provider:'google-gemini',at:'2026-12-31T00:00:00Z'}}});
      if(String(url).includes('/rest/v1/pinmap_saved_content'))return json([]);
      calledExtractor=true;throw Error('unexpected extractor call');
    };
    let res=response();
    await handler({method:'POST',headers:{authorization:`Bearer ${token}`},body:{place_ids:placeIds,count:3,theme:''}},res);
    assert.equal(res.code,400);assert.equal(calledExtractor,false);
    global.fetch=async (url)=>{
      if(String(url).endsWith('/auth/v1/user'))return json({id:userId,is_anonymous:false, user_metadata:{pinmap_ai_consent:{agreed:true,version:1,provider:'google-gemini',at:'2026-12-31T00:00:00Z'}}});
      if(String(url).includes('/rest/v1/pinmap_saved_content'))return json([record]);
      return json({title:'가짜 코스',reason:'설명',place_ids:[...placeIds.slice(0,2),'place:ffffffff-ffff-ffff-ffff-ffffffffffff:0']});
    };
    res=response();
    await handler({method:'POST',headers:{authorization:`Bearer ${token}`},body:{place_ids:placeIds,count:3,theme:''}},res);
    assert.equal(res.code,502);
  } finally {global.fetch=originalFetch;restore();}
});

test('invalid input and missing authentication are rejected before reading places', async () => {
  const restore=configure(),originalFetch=global.fetch;
  try {
    global.fetch=()=>{throw Error('unexpected network');};
    let res=response();await handler({method:'POST',headers:{},body:{place_ids:placeIds,count:3,theme:''}},res);
    assert.equal(res.code,401);
    res=response();await handler({method:'POST',headers:{},body:{place_ids:[...placeIds,placeIds[0]],count:3,theme:''}},res);
    assert.equal(res.code,400);
  } finally {global.fetch=originalFetch;restore();}
});

test('meeting window and category input are validated before any AI request',()=>{
 const base={place_ids:placeIds,count:3,theme:'',categories:['cafe'],start_time:'14:30',end_time:'18:00'};
 assert.equal(handler.input(base).start_time,'14:30');
 for(const patch of [{categories:[]},{categories:['unknown']},{categories:['cafe','cafe']},{start_time:'25:00'},{end_time:'14:00'},{end_time:'15:00'},{start_time:12}])assert.throws(()=>handler.input({...base,...patch}));
});
test('preferences reach AI and returned stop times stay within the selected window',async()=>{
 const payload={places:placeIds.map((id,i)=>({id,category:i===0?'맛집':'카페'})),count:3,theme:'',categories:['food','cafe'],start_time:'14:30',end_time:'18:00'};
 const env={PINMAP_EXTRACTOR_ORIGIN:'https://extractor.example.test',PINMAP_EXTRACTOR_TOKEN:'test'};
 let received;
 const result=await handler.recommend(payload,env,async(_,options)=>{received=JSON.parse(options.body);return json({title:'만남',reason:'조건에 맞아요',place_ids:placeIds})});
 assert.equal(result.status,200);assert.equal(received.start_time,'14:30');assert.deepEqual(received.categories,['food','cafe']);
 assert.deepEqual(result.body.stop_times,['14:30','15:40','16:50']);
 const invalid=await handler.recommend({...payload,categories:['nature']},env,async()=>json({title:'만남',reason:'조건',place_ids:placeIds}));
 assert.equal(invalid.status,502);
});

test('categories without enough owned places never call AI',async()=>{
 const restore=configure(),originalFetch=global.fetch;
 try {
  global.fetch=async(url)=>{
   if(String(url).endsWith('/auth/v1/user'))return json({id:userId,is_anonymous:false, user_metadata:{pinmap_ai_consent:{agreed:true,version:1,provider:'google-gemini',at:'2026-12-31T00:00:00Z'}}});
   if(String(url).includes('/rest/v1/pinmap_saved_content'))return json([record]);
   throw Error('AI must not be called');
  };
  const res=response();
  await handler({method:'POST',headers:{authorization:`Bearer ${token}`},body:{place_ids:placeIds,count:3,theme:'',categories:['food'],start_time:'12:00',end_time:'18:00'}},res);
  assert.equal(res.code,400);assert.equal(res.body.error,'insufficient_category_places');
 }finally{global.fetch=originalFetch;restore();}
});

test('storage response belonging to another user is rejected',async()=>{
 await assert.rejects(()=>handler.ownedPlaces({origin:'https://example.supabase.co',secret:'server-only'},token,userId,placeIds,async()=>json([{...record,user_id:'another-user'}])),/saved_places_unavailable/);
});

test('place indexes match account UI after unlocated entries are removed',async()=>{
 const mixed={...record,map_locations:[{name:'위치 미확인'},...record.map_locations]};
 const result=await handler.ownedPlaces({origin:'https://example.supabase.co',secret:'server-only'},token,userId,placeIds,async()=>json([mixed]));
 assert.deepEqual(result.map(p=>p.name),['장소 0','장소 1','장소 2']);
});

test('authenticated account JWT may exceed 8KB while retaining a finite bound',()=>{
 const {bearerToken}=require('../api/content-extract');
 const token='a'.repeat(8724);assert.equal(bearerToken('Bearer '+token),token);
 assert.equal(bearerToken('Bearer '+'a'.repeat(32769)),null);
 assert.equal(bearerToken('Bearer invalid token'),null);
});
