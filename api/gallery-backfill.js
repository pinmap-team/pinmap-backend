const {authorized}=require('./photo-backfill');
const {getKey}=require('../config/keys.cjs');
const store=require('../lib/saved-photo-store');
const gallery=require('../lib/post-gallery-backfill');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'method_not_allowed'});
 if(!authorized(req.headers.authorization,getKey('PINMAP_EXTRACTOR_TOKEN')))return res.status(401).json({error:'unauthorized'});
 let body;try{body=typeof req.body==='string'?JSON.parse(req.body):req.body;}catch{}
 const offset=body?.offset??0;
 if(!Number.isInteger(offset)||offset<0||offset>10000)return res.status(400).json({error:'invalid_request'});
 const c=store.config();if(!c)return res.status(503).json({error:'not_configured'});
 try{
  const row=await gallery.read(c,{offset});if(!row)return res.status(200).json({done:true});
  const result=await gallery.ensure(c,row).catch(()=>({updated:false,failed:true}));
  return res.status(200).json({done:false,next:offset+1,updated:result.updated,failed:result.failed===true,images:result.gallery_images?.length||0});
 }catch{return res.status(503).json({error:'backfill_unavailable'});}
};
