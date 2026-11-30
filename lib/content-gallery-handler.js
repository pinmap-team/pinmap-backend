const {supabaseConfig,bearerToken,authenticatedUser}=require('../api/content-extract');
const {storageConfig}=require('../api/content-save');
const gallery=require('./post-gallery-backfill');
const UUID=/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Authorization');
 if(req.method!=='POST')return res.status(405).json({error:'method_not_allowed'});
 let body;try{body=typeof req.body==='string'?JSON.parse(req.body):req.body;}catch{}
 if(!body||Object.keys(body).length!==1||!UUID.test(body.content_id||''))return res.status(400).json({error:'invalid_request'});
 const c=supabaseConfig(),storage=storageConfig(c);
 if(!storage)return res.status(503).json({error:'not_configured'});
 const token=bearerToken(req.headers.authorization);if(!token)return res.status(401).json({error:'authentication_required'});
 const auth=await authenticatedUser(c,token);if(auth.status!==200)return res.status(auth.status).json({error:'authentication_required'});
 try{
  const row=await gallery.read(storage,{id:body.content_id,userId:auth.userId});
  if(!row)return res.status(404).json({error:'not_found'});
  return res.status(200).json(await gallery.ensure(storage,row));
 }catch(error){
  if(['age_restricted','login_required'].includes(error.reason))return res.status(403).json({error:error.reason});
  return res.status(503).json({error:'gallery_unavailable'});
 }
};
