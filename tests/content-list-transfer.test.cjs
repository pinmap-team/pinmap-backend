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
