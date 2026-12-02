const peninsula = [[126.1,38.6],[127.1,38.7],[128.4,38.5],[129.5,37.2],
  [129.5,35.5],[129.2,35],[128.3,34.3],[127.3,34.2],[126.1,34.3],
  [125.9,35],[126,36.3],[126.2,37.3]];

function koreanPoint(lat,lng) {
  if(!Number.isFinite(lat)||!Number.isFinite(lng))return false;
  let inside=false;
  for(let i=0,j=peninsula.length-1;i<peninsula.length;j=i++){
    const [xi,yi]=peninsula[i],[xj,yj]=peninsula[j];
    if((yi>lat)!==(yj>lat)&&lng<(xj-xi)*(lat-yi)/(yj-yi)+xi)inside=!inside;
  }
  return inside||(lat>=33.1&&lat<=33.65&&lng>=126.1&&lng<=127.05)
    ||(lat>=37.3&&lat<=37.7&&lng>=130.7&&lng<=131.2)
    ||(lat>=37.1&&lat<=37.4&&lng>=131.7&&lng<=132);
}

const koreanAddress = address => /^(?:대한민국\s+)?(?:서울(?:특별시)?|부산(?:광역시)?|대구(?:광역시)?|인천(?:광역시)?|광주(?:광역시)?|대전(?:광역시)?|울산(?:광역시)?|세종(?:특별자치시)?|경기(?:도)?|강원(?:특별자치도|도)?|충청[남북]도|충[남북]|전라[남북]도|전북(?:특별자치도)?|전남|경상[남북]도|경[남북]|제주(?:특별자치도|도)?)(?:\s|$)/u.test(String(address||'').trim());

const domesticLocation = location => koreanPoint(location?.coordinates?.lat,location?.coordinates?.lng)||
  koreanAddress(location?.address)||String(location?.country_code||location?.countryCode||'').toUpperCase()==='KR';
const domesticGoogleLocation = location =>
  /^google_places$/i.test(location?.coordinate_source||location?.provider||location?.map_lookup?.provider||'') &&
  domesticLocation(location);

module.exports={koreanPoint,domesticLocation,domesticGoogleLocation};
