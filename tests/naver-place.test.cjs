const {test}=require('node:test');
const assert=require('node:assert/strict');
const {lookupNaverPlace}=require('../api/naver-place');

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
