export const minimumReviewVersion='0.3.0-rc.4';

// SemVer precedence ignores build metadata. Compare numeric identifiers as
// decimal strings to avoid rounding large values in newer version numbers.
function parse(s){
  if(typeof s!=='string')return;
  const m=/^v?(\d+)\.(\d+)\.(\d+)(?:-([\w-]+(?:\.[\w-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(s);
  if(!m||s.includes('_'))return;
  const core=m.slice(1,4), pre=m[4]?.split('.')??[];
  if([...core,...pre].some(x=>/^0\d+$/.test(x)))return;
  return {core,pre};
}
function compare(a,b){
  const x=/^\d+$/.test(a),y=/^\d+$/.test(b);
  if(x!==y)return x?-1:1;
  if(x&&a.length!==b.length)return a.length-b.length;
  return a===b?0:a>b?1:-1;
}
const minimum=parse(minimumReviewVersion);
export function compatible(version) {
  const v=parse(version);
  if(!v)return false;
  for(let i=0;i<3;i++){
    const order=compare(v.core[i],minimum.core[i]);
    if(order)return order>0;
  }
  if(!v.pre.length||!minimum.pre.length)return !v.pre.length;
  for(let i=0;i<Math.min(v.pre.length,minimum.pre.length);i++){
    const order=compare(v.pre[i],minimum.pre[i]);
    if(order)return order>0;
  }
  return v.pre.length>=minimum.pre.length;
}
export function supportsNative(mode,version){
  return mode==='sandbox' || (version===2 && ['tiered','graded','supervised'].includes(mode)) ||
    (version===3 && mode==='tiered');
}
