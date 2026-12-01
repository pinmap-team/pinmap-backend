const {test}=require('node:test');
const assert=require('node:assert/strict');
const {lookupNaverPlace,replaceSavedGoogleLocation}=require('../lib/naver-place.cjs');

const env={PINMAP_EXTRACTOR_ORIGIN:'https://extractor.example.com/',PINMAP_EXTRACTOR_TOKEN:'secret'};
const candidate=(name,address,lat=37.550566,lng=126.923418)=>({name,address,coordinates:{lat,lng}});
const response=(provider,candidates)=>({ok:true,json:async()=>({places:[{map_lookup:{provider,candidates}}]})});

test('a unique exact Naver result from the existing extractor provides Korean coordinates',async()=>{
  let request;
  const result=await lookupNaverPlace('우사나 사우나 하우스','마포구',{env,fetcher:async(url,options)=>{
    request={url:String(url),options};
    return response('naver_local_search',[candidate('<b>우사나 사우나 하우스</b>','서울특별시 마포구 동교로12안길 3'),candidate('다른 곳','서울특별시 마포구')]);
  }});
  assert.equal(request.url,'https://extractor.example.com/resolve-places');
  assert.equal(request.options.headers.Authorization,'Bearer secret');
  assert.deepEqual(JSON.parse(request.options.body),{places:[{name:'우사나 사우나 하우스',area_hint:'마포구'}]});
  assert.deepEqual(result,{status:'matched',name:'우사나 사우나 하우스',address:'서울특별시 마포구 동교로12안길 3',lat:37.550566,lng:126.923418,source:'naver_local_search'});
});

test('ambiguous, unrelated, foreign and Google fallback results cannot create a Naver pin',async()=>{
  const rows=[candidate('동명 카페','서울 마포구 A'),candidate('동명 카페','서울 마포구 B',37.56,126.93)];
  assert.equal((await lookupNaverPlace('동명 카페','마포구',{env,fetcher:async()=>response('naver_local_search',rows)})).status,'ambiguous');
  assert.equal((await lookupNaverPlace('다른 카페','마포구',{env,fetcher:async()=>response('naver_local_search',rows)})).status,'not_found');
  assert.equal((await lookupNaverPlace('동명 카페','마포구',{env,fetcher:async()=>response('naver_local_search',[candidate('동명 카페','서울 마포구',35.68,139.69)])})).status,'not_found');
  assert.equal((await lookupNaverPlace('동명 카페','마포구',{env,fetcher:async()=>response('google_places',[rows[0]])})).status,'not_found');
});

test('a confirmed Naver match replaces saved Google coordinates without removing the post',async()=>{
  const original={name:'서울숲',address:'old',coordinates:{lat:37.54,lng:127.03},coordinate_source:'google_places',google_place_id:'legacy'};
  const row={id:'content',user_id:'user',updated_at:'2026-12-01T00:00:00Z',map_locations:[original],places:[{name:'서울숲',coordinates:original.coordinates,map_lookup:{provider:'google_places'}}]};
  let written;
  const fetcher=async(url,options)=>options.method==='PATCH'?(written=JSON.parse(options.body),{ok:true,json:async()=>[{id:'content'}]}):{ok:true,json:async()=>[row]};
  const result=await replaceSavedGoogleLocation('user','content',0,{fetcher,storage:{origin:'https://db.example',secret:'test'},
    lookup:async()=>({status:'matched',address:'서울 성동구 뚝섬로 273',lat:37.5419,lng:127.0385,source:'naver_local_search'})});
  assert.equal(result.status,'matched');
  assert.equal(written.map_locations[0].coordinate_source,'naver_local_search');
  assert.equal(written.map_locations[0].coordinates.lat,37.5419);
  assert.equal(written.map_locations[0].google_place_id,undefined);
  assert.equal(written.places[0].map_lookup.provider,'naver_local_search');
  assert.ok(Number.isFinite(Date.parse(written.updated_at)));
  assert.notEqual(written.updated_at,row.updated_at);
});

test('saved Google address supplies the district for a precise Naver re-search',async()=>{
  const row={id:'content',user_id:'user',updated_at:'now',map_locations:[{name:'신성다방',address:'서울 영등포구 경인로78길 3-14',coordinates:{lat:37.52,lng:126.9},coordinate_source:'google_places'}],places:[]};
  let searchedArea;
  await replaceSavedGoogleLocation('user','content',0,{fetcher:async(url,options)=>options.method==='PATCH'?{ok:true,json:async()=>[{id:'content'}]}:{ok:true,json:async()=>[row]},
    storage:{origin:'https://db.example',secret:'test'},lookup:async(name,area)=>{searchedArea=area;return{status:'matched',address:'서울특별시 영등포구 경인로78길 3-14',lat:37.52,lng:126.9,source:'naver_local_search'};}});
  assert.equal(searchedArea,'영등포구');
});

test('unmatched Naver results remove stale Google place data while keeping its name',async()=>{
  const old={lat:37.54,lng:127.03};
  const row={id:'content',user_id:'user',updated_at:'now',map_locations:[{name:'서울숲',address:'old Google address',coordinates:old,coordinate_source:'google_places',google_place_id:'old-id'}],places:[{name:'서울숲',address:'old Google address',coordinates:old,map_lookup:{provider:'google_places'},google_place_id:'old-id'}]};
  let written;
  const result=await replaceSavedGoogleLocation('user','content',0,{fetcher:async(url,options)=>options.method==='PATCH'?(written=JSON.parse(options.body),{ok:true,json:async()=>[{id:'content'}]}):{ok:true,json:async()=>[row]},
    storage:{origin:'https://db.example',secret:'test'},lookup:async()=>({status:'ambiguous'})});
  assert.equal(result.status,'ambiguous');
  assert.equal(result.cleared,true);
  assert.equal(written.map_locations[0].name,'서울숲');
  assert.equal(written.map_locations[0].coordinates,null);
  assert.equal(written.map_locations[0].address,undefined);
  assert.equal(written.map_locations[0].google_place_id,undefined);
  assert.equal(written.places[0].coordinates,null);
  assert.equal(written.places[0].map_lookup.provider,'naver_local_search');
  assert.equal(written.places[0].google_place_id,undefined);
});

test('a nearby Japanese coordinate is never migrated as a Korean Google place',async()=>{
  const row={id:'content',user_id:'user',updated_at:'now',map_locations:[{name:'후쿠오카 카페',coordinates:{lat:33.59,lng:130.4},coordinate_source:'google_places'}],places:[]};
  let searched=false;
  const result=await replaceSavedGoogleLocation('user','content',0,{fetcher:async()=>({ok:true,json:async()=>[row]}),
    storage:{origin:'https://db.example',secret:'test'},lookup:async()=>{searched=true;return{status:'matched'};}});
  assert.equal(result.status,'skipped');
  assert.equal(searched,false);
});
