// collect.js <shard> <of>: candidate measurements for the eye scorer, from real photos rendered like camera frames
const {chromium}=require('playwright');const fs=require('fs');const S=process.env.WORK+'/';   // work folder with slid/cache, out3/split.json, acc/check.json, figs, figs2const [sh,of]=process.argv.slice(2).map(Number);
const split=JSON.parse(fs.readFileSync(S+'out3/split.json'));
const slid=fs.readFileSync(S+'slid/cache/labels.csv','utf8').trim().split('\n').slice(1).map(l=>l.split(',')).filter(r=>split[r[0]]!=='val');
const tr=slid.filter(r=>split[r[0]]==='train').filter((_,i)=>i%4==0),te=slid.filter(r=>split[r[0]]==='test').filter((_,i)=>i%5==0);
const J=[];for(const[g,l]of[['train_slit',tr],['test_slit',te]])for(const r of l)J.push({g,file:S+'slid/cache/img/'+r[0],x:+r[1],y:+r[2],r:+r[3],n:3});
// real eyes split by source article, so a test eye never comes from an article used for training
for(const e of JSON.parse(fs.readFileSync(S+'acc/check.json'))){const t=/^(h_old|p_phone|h_pair|k\d|g004|h_clinic|p_mild|p_big)/.test(e.name);J.push({g:(t?'train':'test')+'_eye_'+e.name,file:e.file,...e.eye,n:24});}
for(const e of JSON.parse(fs.readFileSync(S+'rig/man.json')).filter(e=>/^n\d/.test(e.name)))J.push({g:'test_eye_'+e.name,file:e.file,...e.eye,n:24});
const F=(d,re)=>fs.readdirSync(S+d).filter(f=>re.test(f)).map(f=>S+d+'/'+f);
const T=[...F('figs2',/8466674.*g001|12997579.*g01|8864994.*figure[345]|10133467.*g00[12]|9117841/),...F('figs',/2437_Fig[12]_|fmed.*g0001/)],V=F('figs',/sensors.*g001|TJO.*g[12]\b/);
for(const f of T)J.push({g:'train_neg',file:f,n:60,neg:1});for(const f of V)J.push({g:'test_neg',file:f,n:80,neg:1,hand:/sensors/.test(f)});
(async()=>{const b=await chromium.launch(),p=await b.newPage();await p.addScriptTag({content:fs.readFileSync(require('path').join(__dirname,'../web/eyetrack.js'),'utf8')+';window.EyeTrack=EyeTrack;'});
await p.evaluate(s=>{window.sd=s;window.rnd=()=>(sd=sd*16807%2147483647)/2147483647;window.c=document.createElement('canvas');c.width=c.height=640;window.g=c.getContext('2d',{willReadFrequently:true});},sh*7919+13);
const out=[];const mine=J.filter((_,i)=>i%of===sh);
for(const j of mine)try{const d='data:image/jpeg;base64,'+fs.readFileSync(j.file,'base64');
 out.push(...await p.evaluate(async({j,d})=>{const im=await new Promise((r,e)=>{const i=new Image();i.onload=()=>r(i);i.onerror=e;i.src=d;});const rows=[];
  const t=document.createElement('canvas');t.width=t.height=1;const tg=t.getContext('2d');const col=(x,y)=>{tg.drawImage(im,x,y,8,8,0,0,1,1);const q=tg.getImageData(0,0,1,1).data;return[q[0],q[1],q[2]];};
  for(let k=0;k<j.n;k++){g.filter='none';let X=0,Y=0,R=0;
   const fil=`blur(${(rnd()*2.2).toFixed(1)}px) brightness(${(.65+rnd()*.6).toFixed(2)}) contrast(${(.8+rnd()*.35).toFixed(2)}) saturate(${(.7+rnd()*.5).toFixed(2)})`;
   if(j.neg){let s=Math.min(im.width,im.height)*(.2+.5*rnd()),x=rnd()*(im.width-s),y=rnd()*(im.height-s);if(j.hand){y=im.height*.5+rnd()*(im.height*.5-s);x=rnd()<.5?0:im.width-s;s=Math.min(s,190);if(x)x=im.width-s;}g.filter=fil;g.drawImage(im,x,y,s,s,0,0,640,640);}
   else{R=.08+rnd()*rnd()*.2;X=.5+(rnd()-.5)*.5;Y=.5+(rnd()-.5)*.5;const z=R*640/j.r;const q=rnd()<.6?[150+rnd()*90,105+rnd()*85,80+rnd()*80]:col(rnd()*(im.width-8),0);const gr=g.createLinearGradient(0,0,640*rnd(),640);gr.addColorStop(0,`rgb(${q.map(v=>v*(.75+.2*rnd())|0)})`);gr.addColorStop(1,`rgb(${q.map(v=>v|0)})`);g.fillStyle=gr;g.fillRect(0,0,640,640);g.filter=fil;g.drawImage(im,X*640-j.x*z,Y*640-j.y*z,im.width*z,im.height*z);}
   g.filter='none';EyeTrack.collect(true);
   // the whole picture, then a closer look, as the live search does
   const looks=[[0,0,640]];if(R&&R<.14){const s=640*Math.min(.6,Math.max(.25,(3.5+3*rnd())*R));looks.push([X*640-s/2+(rnd()-.5)*.2*s,Y*640-s/2+(rnd()-.5)*.2*s,s]);}else if(j.neg)looks.push([160,160,320]);
   for(const[x0,y0,s]of looks){EyeTrack.load(c,x0,y0,s);EyeTrack.detect();for(const m of EyeTrack.collected()){let y=0;if(!j.neg){const cx=(x0+m.x*s)/640,cy=(y0+m.y*s)/640,q=m.r*s/640/R,o=Math.hypot(cx-X,cy-Y)/R;if(o<.25&&q>.78&&q<1.28)y=1;else if(o<.4&&q>.65&&q<1.5)continue;}rows.push({f:m.f.map(v=>+v.toFixed(4)),y,g:j.g});}}
   EyeTrack.collect(false);}
  return rows;},{j,d}));}catch(e){console.log('SKIPPED',j.file,String(e).slice(0,60));}
fs.writeFileSync(S+`acc/cand${sh}.json`,JSON.stringify(out));console.log(sh,mine.length,out.length,out.filter(r=>r.y).length);await b.close();})();
