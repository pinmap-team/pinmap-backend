const {test} = require('node:test');
const assert = require('node:assert/strict');
const {generate,validTitle,titleWidth} = require('../lib/summary-title.cjs');
const {backfill} = require('../lib/summary-title-backfill');
const handler = require('../lib/summary-title-backfill');
const row={id:'saved-1',user_id:'user-1',ai_title:'2027 장수트레일레이스 개최',
  ai_summary:'2027년 4월 2일부터 4월 4일까지 전북 장수에서 열립니다. 70km, 38km, 20km, 5km 코스가 있습니다.',
  ai_summary_title:null,updated_at:'2026-11-28T00:00:00Z'};
const reply = value => new Response(JSON.stringify(value));
const output = (title,evidence='70km, 38km, 20km, 5km 코스가 있습니다.') => reply({candidates:[{
  finishReason:'STOP',content:{parts:[{text:JSON.stringify({title,evidence})}]}}]});

test('summary headings reject repeated content titles, ungrounded numbers and markup',()=>{
  assert(!validTitle('2027 장수트레일레이스 개최!',row.ai_title,row.ai_summary));
  assert(!validTitle('2027 장수트레일레이스 개최 핵심 정보',row.ai_title,row.ai_summary));
  assert(!validTitle('100km 코스로 달리는 레이스',row.ai_title,row.ai_summary));
  assert(!validTitle('<script>레이스</script>',row.ai_title,row.ai_summary));
  assert(validTitle('5~70km 코스 선택',row.ai_title,row.ai_summary));
});
test('headings obey the mobile width budget without truncating words',async()=>{
  assert.equal(titleWidth('가'.repeat(15)),30);
  assert(!validTitle('가'.repeat(16),row.ai_title,row.ai_summary));
  assert(!validTitle('W'.repeat(16),row.ai_title,row.ai_summary));
  assert(!validTitle('w'.repeat(16),row.ai_title,row.ai_summary));
  assert(!validTitle('코스 선택…',row.ai_title,row.ai_summary));
  assert(!validTitle('코스 선택...',row.ai_title,row.ai_summary));
  let calls=0;
  const heading=await generate(row,{provider:'google-gemini',key:'test',fetcher:async()=>output(++calls<3
    ? '70km부터 5km 키즈 코스까지 다양한 거리 선택 가능':'5~70km 코스 선택')});
  assert.equal(calls,3);assert.equal(heading,'5~70km 코스 선택');
});
test('generation retries repeated titles and requires exact description evidence',async()=>{
  let calls=0;
  const title=await generate(row,{provider:'google-gemini',key:'test-key',fetcher:async(url,options)=>{
    assert.equal(options.headers['x-goog-api-key'],'test-key');
    const prompt=JSON.parse(options.body).contents[0].parts[0].text;
    assert(prompt.includes('단순히 바꿔 쓰지'));
    return output(++calls===1?row.ai_title:'5~70km 코스 선택');
  }});
  assert.equal(calls,2);assert.equal(title,'5~70km 코스 선택');
  assert.equal(await generate(row,{provider:'google-gemini',key:'test',fetcher:async()=>output('무료로 즐기는 레이스','무료 참가')}),null);
  assert.equal(await generate(row,{provider:'google-gemini',key:'test',fetcher:async()=>{throw Error('timeout');}}),null);
});
test('backfill changes only the heading with account and concurrent-edit guards',async()=>{
  const title='5~70km 코스 선택';let writes=0;
  const result=await backfill({origin:'https://example.test',secret:'server-secret'},0,{
    generator:async()=>title,fetcher:async(url,options)=>{
      if(String(url).includes('/auth/v1/admin/users/')){assert.equal(options.headers.apikey,'server-secret');return reply({id:'user-1',user_metadata:{pinmap_ai_consent:{agreed:true,version:1,provider:'openai',at:'2026-12-31T00:00:00Z'}}});}
      if(!options.method)return reply([row]);
      writes++;
      assert.equal(url.searchParams.get('user_id'),'eq.user-1');
      assert.equal(url.searchParams.get('updated_at'),'eq.'+row.updated_at);
      assert.equal(url.searchParams.get('ai_summary'),'eq.'+row.ai_summary);
      assert.equal(url.searchParams.get('ai_summary_title'),'is.null');
      assert.deepEqual(JSON.parse(options.body),{ai_summary_title:title});
      return reply([{id:row.id,ai_summary_title:title}]);
    }});
  assert.equal(writes,1);assert(result.updated);assert.equal(result.summary_title,title);
});
test('backfill skips absent descriptions and existing headings, and reports conflicting edits',async()=>{
  const options={generator:async()=>{throw Error('must not call');},fetcher:async()=>reply([{...row,ai_summary:null}])};
  assert.equal((await backfill({origin:'https://example.test'},0,options)).reason,'no_description');
  options.fetcher=async()=>reply([{...row,ai_summary_title:'5~70km 코스 선택'}]);
  assert.equal((await backfill({origin:'https://example.test'},0,options)).reason,'already_generated');
  assert.equal((await backfill({origin:'https://example.test'},0,{generator:async()=> '5~70km 코스 선택',
    fetcher:async(u,o)=>String(u).includes('/auth/')?reply({id:'user-1',user_metadata:{pinmap_ai_consent:{agreed:true,version:1,provider:'openai',at:'2026-12-31T00:00:00Z'}}}):reply(o.method?[]:[row])})).reason,'content_changed');
  let sent=0;
  assert.equal((await backfill({origin:'https://example.test'},0,{generator:async()=>{sent++;},
    fetcher:async u=>String(u).includes('/auth/')?reply({id:'user-1',user_metadata:{}}):reply([row])})).reason,'ai_consent_required');
  assert.equal(sent,0);
});
test('maintenance endpoint requires the server token and bounded pagination',async()=>{
  const old=process.env.PINMAP_EXTRACTOR_TOKEN;process.env.PINMAP_EXTRACTOR_TOKEN='server-token-long-enough-for-test';
  const res=()=>({code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
  try {
    const denied=res();await handler({method:'POST',headers:{},body:{offset:0}},denied);assert.equal(denied.code,401);
    const invalid=res();await handler({method:'POST',headers:{authorization:'Bearer '+process.env.PINMAP_EXTRACTOR_TOKEN},body:{offset:-1}},invalid);
    assert.equal(invalid.code,400);
  } finally {if(old===undefined)delete process.env.PINMAP_EXTRACTOR_TOKEN;else process.env.PINMAP_EXTRACTOR_TOKEN=old;}
});
test('no summary is sent to Google while users consent to another provider',async()=>{
  assert.equal(await generate(row,{key:'test',fetcher:async()=>{throw Error('must not call');}}),null);
  let calls=0;await generate(row,{key:'test',fetcher:async()=>{calls++;return output('5~70km 코스 선택');}});
  assert.equal(calls,0);
});
