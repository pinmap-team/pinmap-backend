// Runs migration 011 on a throwaway in-memory database. It never contacts Supabase.
const {PGlite}=require(process.env.PINMAP_PGLITE_MODULE || '@electric-sql/pglite');const fs=require('fs');const assert=require('assert/strict');
(async()=>{const db=new PGlite();
await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;
create table auth.users(id uuid primary key);
create table auth.identities(provider text,provider_id text,user_id uuid references auth.users(id) on delete cascade);
create table auth.sessions(user_id uuid references auth.users(id) on delete cascade,created_at timestamptz);`);
const sql=fs.readFileSync('database/011_apple_signin.sql','utf8');
await db.exec(sql);await db.exec(sql);
const a='12345678-1234-1234-1234-123456789012',b='12345678-1234-1234-1234-123456789013',token='v1.'+'x'.repeat(50);
for(const id of [a,b]){await db.query('insert into auth.users values ($1)',[id]);await db.query("insert into auth.sessions values ($1,now()-interval '1 hour')",[id]);
 await db.query("insert into public.pinmap_apple_tokens values ($1,$2,now()-interval '1 hour')",[id,token]);}
await db.query("insert into auth.identities values ('apple','sub-a',$1),('google','sub-b',$2)",[a,b]);
const count=async(table,id)=>(await db.query(`select count(*)::int n from ${table} where user_id=$1`,[id])).rows[0].n;
const revoked=async(sub,at)=>(await db.query(`select public.pinmap_apple_revoked($1,${at}) r`,[sub])).rows[0].r;
await revoked('sub-a',"now()-interval '2 hours'");
assert.deepEqual([await count('auth.sessions',a),await count('public.pinmap_apple_tokens',a)],[1,1],'a replayed old notice keeps a newer sign-in');
assert.equal(await revoked('sub-b','now()'),false,'another provider with the same id is not touched');
assert.equal(await revoked('sub-a','now()'),true);
assert.deepEqual([await count('auth.sessions',a),await count('public.pinmap_apple_tokens',a),await count('auth.sessions',b),await count('public.pinmap_apple_tokens',b)],[0,0,1,1]);
assert.equal((await db.query('select count(*)::int n from auth.users')).rows[0].n,2,'no account is deleted');
await db.query('delete from auth.users where id=$1',[b]);assert.equal(await count('public.pinmap_apple_tokens',b),0);
for(const role of ['anon','authenticated']){await db.exec('set role '+role);
 await assert.rejects(()=>db.query('select * from public.pinmap_apple_tokens'));await assert.rejects(()=>db.query("select public.pinmap_apple_revoked('sub-a',now())"));await db.exec('reset role');}
console.log('SQL PASS: 011 applies twice, replay safety, provider match, cascade, access controls');await db.close();})().catch(e=>{console.error(e);process.exit(1)});
