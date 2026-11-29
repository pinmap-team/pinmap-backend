const {test} = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/auth/test-login');
function response() {return {headers:{},setHeader(k,v){this.headers[k]=v;},status(s){this.code=s;return this;},json(v){this.body=v;return this;}};}
test('test login is disabled by default and rejects supplied credentials', async()=>{
  const old={...process.env};
  try {
    delete process.env.PINMAP_TEST_LOGIN_ENABLED;
    let r=response();await handler({method:'POST'},r);assert.equal(r.code,404);
    process.env.PINMAP_TEST_LOGIN_ENABLED='true';process.env.PINMAP_TEST_LOGIN_PASSWORD='a'.repeat(32);
    r=response();await handler({method:'POST',body:{email:'other@example.com'}},r);assert.equal(r.code,400);
  } finally {process.env=old;}
});
test('existing team account returns only session tokens and never changes users',async()=>{
  const old={...process.env}, original=global.fetch, calls=[];
  Object.assign(process.env,{PINMAP_TEST_LOGIN_ENABLED:'true',PINMAP_TEST_LOGIN_PASSWORD:'a'.repeat(32),SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',SUPABASE_SECRET_KEY:'sb_secret_test'});
  global.fetch=async(url,options)=>{
    calls.push({url,options});
    return {ok:true,json:async()=>({access_token:'access',refresh_token:'refresh',user:{email:'pinmap2026@gmail.com',app_metadata:{pinmap_test_account:true},is_anonymous:false}})};
  };
  try {
    const r=response();await handler({method:'POST',body:{}},r);
    assert.equal(r.code,200);assert.deepEqual(r.body,{access_token:'access',refresh_token:'refresh'});
    assert.equal(calls.length,1);
    assert.match(calls[0].url,/token\?grant_type=password$/);
    assert.equal(r.headers['Cache-Control'],'private, no-store');
    global.fetch=async()=>({ok:true,json:async()=>({access_token:'x',refresh_token:'y',user:{email:'personal@example.com'}})});
    const rejected=response();await handler({method:'POST'},rejected);assert.equal(rejected.code,503);
  } finally {global.fetch=original;process.env=old;}
});

test('new test mode creates a distinct empty user on every request and returns only its session',async()=>{
  const old={...process.env},original=global.fetch,created=[];let current;
  Object.assign(process.env,{PINMAP_TEST_LOGIN_ENABLED:'true',PINMAP_TEST_LOGIN_PASSWORD:'a'.repeat(32),SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',SUPABASE_SECRET_KEY:'sb_secret_test'});
  global.fetch=async(url,options)=>{
    const body=JSON.parse(options.body);
    if(url.endsWith('/admin/users')){
      assert.equal(options.headers.Authorization,'Bearer sb_secret_test');
      assert.equal(body.email_confirm,true);assert.equal(body.app_metadata.pinmap_fresh_test_account,true);
      assert.equal(body.user_metadata,undefined);
      current={id:`user-${created.length}`,email:body.email,password:body.password};created.push(current);
      return {ok:true,json:async()=>current};
    }
    assert.match(url,/token\?grant_type=password$/);
    assert.equal(body.email,current.email);assert.equal(body.password,current.password);
    return {ok:true,json:async()=>({access_token:'access',refresh_token:'refresh',user:{id:current.id,email:current.email,is_anonymous:false}})};
  };
  try{
    for(let i=0;i<2;i++){const r=response();await handler({method:'POST',body:{mode:'new'}},r);assert.equal(r.code,200);assert.deepEqual(r.body,{access_token:'access',refresh_token:'refresh'});}
    assert.notEqual(created[0].email,created[1].email);assert.notEqual(created[0].password,created[1].password);
    const bad=response();await handler({method:'POST',body:{mode:'new',email:'other@example.com'}},bad);assert.equal(bad.code,400);assert.equal(created.length,2);
  }finally{process.env=old;global.fetch=original;}
});
