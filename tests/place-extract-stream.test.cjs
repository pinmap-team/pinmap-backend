const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readExtractionStream,forwardExtractionStream}=require('../api/place-extract');

function stream(lines) {
  const bytes=new TextEncoder().encode(lines.join('\n')+'\n');
  return new Response(new ReadableStream({start(controller) {
    for(let i=0;i<bytes.length;i+=5) controller.enqueue(bytes.slice(i,i+5));
    controller.close();
  }}),{headers:{'Content-Type':'application/x-ndjson'}});
}

test('extractor progress events are forwarded before final report',async()=>{
  const seen=[];
  const result=await readExtractionStream(stream([
    JSON.stringify({type:'progress',completed:1,total:8,stage:'수집 완료'}),
    JSON.stringify({type:'progress',completed:5,total:8,stage:'AI 분석 완료'}),
    JSON.stringify({type:'result',data:{results:[{status:'extracted'}]}})
  ]),event=>seen.push(event.completed));
  assert.deepEqual(seen,[1,5]);
  assert.equal(result.results[0].status,'extracted');
});

test('extractor stream rejects backward progress and missing result',async()=>{
  await assert.rejects(readExtractionStream(stream([
    JSON.stringify({type:'progress',completed:2,total:8,stage:'수집'}),
    JSON.stringify({type:'progress',completed:1,total:8,stage:'역행'})
  ])),/invalid_extractor_progress/);
  await assert.rejects(readExtractionStream(stream([
    JSON.stringify({type:'progress',completed:1,total:8,stage:'수집'})
  ])),/missing_extractor_result/);
});

test('new backend endpoint falls back to old one during rollout',async()=>{
  const urls=[];
  const result=await forwardExtractionStream({url:'https://www.instagram.com/p/x/'},{
    env:{PINMAP_EXTRACTOR_ORIGIN:'https://extract.example',PINMAP_EXTRACTOR_TOKEN:'test-token'},
    fetcher:async url=>{
      urls.push(String(url));
      return urls.length===1 ? new Response('',{status:404}) :
        new Response(JSON.stringify({results:[]}),{status:200});
    }
  });
  assert.equal(result.status,200);
  assert.deepEqual(urls,['https://extract.example/extract-link-stream',
    'https://extract.example/extract-link']);
});
