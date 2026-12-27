import {loadSchoolEvidence} from '../src/lib/coachNcaabSchoolEvidence.ts';
import {SCHOOL_SOURCES} from '../src/lib/coachNcaabSchoolSources.ts';
import {readSchoolPage} from '../src/lib/coachNcaabSchoolCache.ts';
// Deliberate public-source audit only. Not part of the offline suite.
if(process.env.RUN_LIVE_SCHOOL_PROBE!=="1"){console.error("Set RUN_LIVE_SCHOOL_PROBE=1 to explicitly run public-source reads");process.exit(1);}
const ids=process.argv.slice(2).length?process.argv.slice(2):Object.keys(SCHOOL_SOURCES);
if(ids.some(id=>!Object.hasOwn(SCHOOL_SOURCES,id)))throw Error("Unknown school team ID");
const now=Date.now();const results=[];let requests=0;
let running=0;const queue=[];
const limit=async(fn)=>{if(running>=4)await new Promise(r=>queue.push(r));running++;try{return await fn();}finally{running--;queue.shift()?.();}};
const memo=new Map();
const read=(url)=>{let p=memo.get(url);if(!p){p=limit(()=>{requests++;return readSchoolPage(url);});memo.set(url,p);}return p;};
for(let i=0;i<ids.length;i+=3)await Promise.all(ids.slice(i,i+3).map(async id=>{const t=Date.now();try{const p=await loadSchoolEvidence(id,now,read);const r={id,team:p?.officialBoxGames??0,position:p?.officialPositionGames??0,max:Math.max(0,...(p?.positionAllowances?.thresholds??[]).map(r=>r.games.filter(g=>g.values.length).length)),rows:p?.rows.length??0,ms:Date.now()-t};console.log(JSON.stringify(r));results.push(r);}catch(e){const r={id,error:String(e)};console.log(JSON.stringify(r));results.push(r);}}));
console.log(JSON.stringify({requests,results}));
