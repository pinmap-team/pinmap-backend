// The account stores one consent record in Supabase user metadata, so no database change is needed.
// PROVIDER must match MULTIUSER_AI_PROVIDER on the extractor. Changing it asks every user again.
// Raise VERSION together with the web app's ai-consent.js when the recipient or the data sent changes.
const KEY='pinmap_ai_consent',VERSION=1,PROVIDER='openai';
function granted(metadata){
 const value=metadata?.[KEY];
 return !!value&&typeof value==='object'&&value.agreed===true&&value.version===VERSION&&
  value.provider===PROVIDER&&Number.isFinite(Date.parse(value.at));
}
// Maintenance jobs act without the user's session, so they read the current record with the server key.
async function userGranted(config,userId,fetcher=fetch){
 const response=await fetcher(new URL('/auth/v1/admin/users/'+encodeURIComponent(userId),config.origin),{
  headers:{apikey:config.secret,Authorization:`Bearer ${config.secret}`,Accept:'application/json'},signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error('auth_unavailable');
 const body=await response.json(),user=body?.user||body;
 return user?.id===userId&&granted(user.user_metadata);
}
module.exports={KEY,VERSION,PROVIDER,granted,userGranted};
