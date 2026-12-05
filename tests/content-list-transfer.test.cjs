const {test} = require('node:test');
const assert = require('node:assert/strict');
const {compactList, listETag, matchesETag} = require('../lib/content-list-transfer');

test('transport sends shared images once without discarding unique place scenes or changing records', () => {
  const cover='data:image/jpeg;base64,'+'QUFB'.repeat(25000);
  const scene='data:image/webp;base64,QkJC';
  const payload={items:[{id:'a',ai_title:'pinmap-media:0',cover_data_url:cover,
    gallery_images:[cover,scene],places:[{name:'one',image_data_url:scene}],
    map_locations:[{name:'one',image_data_url:scene}]},
    {id:'b',cover_data_url:cover}],next_offset:2};
  const before=JSON.stringify(payload), packed=compactList(payload);
  assert.equal(JSON.stringify(payload),before);
  assert.deepEqual(packed.media,[cover,scene]);
  assert.equal(packed.items[0].ai_title,'pinmap-media:0');
  assert.deepEqual(packed.items[0].gallery_images,[{$pinmapMedia:0},{$pinmapMedia:1}]);
  assert.deepEqual(packed.items[1].cover_data_url,{$pinmapMedia:0});
  assert.equal(packed.next_offset,2);
  assert.ok(Buffer.byteLength(JSON.stringify(packed)) < Buffer.byteLength(before)*.4);
});

test('validators bind actual images, page content and owner; gallery backfill cannot return a stale 304', () => {
  const base={items:[{id:'a',updated_at:'same',gallery_images:['data:image/jpeg;base64,AAAA']}],next_offset:null};
  const tag=listETag('owner-a',base);
  assert.notEqual(listETag('owner-b',base),tag);
  assert.notEqual(listETag('owner-a',{...base,next_offset:2}),tag);
  assert.notEqual(listETag('owner-a',{...base,items:[{...base.items[0],gallery_images:['data:image/jpeg;base64,QkJC']}]}),tag);
  assert.notEqual(listETag('owner-a',{items:[],next_offset:null}),listETag('owner-b',{items:[],next_offset:null}));
  assert.ok(matchesETag(tag,tag));
  assert.ok(matchesETag('"unrelated", '+tag.replace(/^W\//,''),tag));
  assert.equal(matchesETag('"old"',tag),false);
  assert.equal(matchesETag(undefined,tag),false);
});

test('record reuse survives page shifts and invalidates every changed image or owner', () => {
  const {recordVersion,knownVersions,syncList}=require('../lib/content-list-transfer');
  const record={id:'a',user_id:'a',updated_at:'same',gallery_images:['data:image/jpeg;base64,AAAA']};
  const version=recordVersion('a',record),known=knownVersions(version);
  assert.match(version,/^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(syncList('a',{items:[{id:'new'},record],next_offset:2},known).items,
    [{id:'new'},{$pinmapRecord:version}]);
  const photoChanged={...record,gallery_images:['data:image/jpeg;base64,QkJC']};
  assert.deepEqual(syncList('a',{items:[photoChanged]},known).items,[photoChanged]);
  assert.notEqual(recordVersion('b',record),version);
  for(const invalid of [[], 'bad',Array(258).fill(version).join(','),version+','])assert.equal(knownVersions(invalid),null);
});

test('sync negotiates with legacy media deduplication so staged client/server rollout preserves savings',()=>{
 const {sendList,recordVersion}=require('../lib/content-list-transfer');
 const row={id:'one',cover_data_url:'data:image/jpeg;base64,AAAA'},version=recordVersion('owner',row);
 function invoke(query){let status,payload;const headers={};const res={setHeader:(name,value)=>headers[name]=value,status(value){status=value;return this;},json(value){payload=value;return this;},end(){return this;}};sendList({query,headers:{}},res,'owner',{items:[row],next_offset:null});return {status,payload,headers};}
 const modern=invoke({media:'dedupe',sync:'1',known:version});assert.equal(modern.status,200);assert.deepEqual(modern.payload.items,[{$pinmapRecord:version}]);
 assert.equal(modern.headers['Vary'],'Authorization');assert.equal(modern.headers['CDN-Cache-Control'],'no-store');
 const legacy=invoke({media:'dedupe',known:version});assert.deepEqual(legacy.payload.items,[row]);assert.equal(legacy.payload.versions,undefined);
 assert.equal(invoke({media:'dedupe',sync:'1',known:'invalid'}).status,400);
});
