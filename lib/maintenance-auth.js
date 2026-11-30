const {timingSafeEqual}=require('node:crypto');
function authorized(header,token){if(typeof token!=='string'||token.length<20)return false;const a=Buffer.from(String(header||'')),b=Buffer.from('Bearer '+token);return a.length===b.length&&timingSafeEqual(a,b);}
module.exports={authorized};
