"""Real-photo check: 35 openly licensed (CC BY) eye photos from published articles, never used for training the model.
Usage: python eval_real.py <model_dir> <check.json> [v]
check.json: [{name, truth, file, eye:{x,y,r}}] with the cornea circle in pixels (see real_eyes.json; images are not in the repo).
 single = each of 40 jittered frames judged alone; multi = 5 frames averaged (logit), 8 rounds."""
import json,sys,random,numpy as np,onnxruntime as ort
from PIL import Image,ImageFilter
D=sys.argv[1];M=json.load(open(D+'/model_meta.json'));L=M['labels'];T=np.array([M['thresholds'][l] for l in L])
o=ort.SessionOptions();o.intra_op_num_threads=1;s=ort.InferenceSession(D+'/model.onnx',o)
E=json.load(open(sys.argv[2]));rng=random.Random(7)
lg=lambda p:np.log(np.clip(p,1e-5,1-1e-5)/(1-np.clip(p,1e-5,1-1e-5)));sg=lambda z:1/(1+np.exp(-z))
R={}
for e in E:
    im=Image.open(e['file']).convert('RGB');x,y,r=e['eye']['x'],e['eye']['y'],e['eye']['r'];b=[]
    for k in range(40):
        h=rng.uniform(2.3,3.2)*r/2;cx=x+rng.uniform(-.15,.15)*r;cy=y+rng.uniform(-.15,.15)*r
        c=im.transform((256,256),Image.EXTENT,(cx-h,cy-h,cx+h,cy+h),Image.BILINEAR)
        if k%3==0:c=c.filter(ImageFilter.GaussianBlur(rng.uniform(.3,1.5)))
        a=np.asarray(c,np.float32)/255*rng.uniform(.88,1.12);b.append((np.clip(a,0,1)-np.array(M['mean'],np.float32))/np.array(M['std'],np.float32))
    p=s.run(None,{'image':np.stack(b).transpose(0,3,1,2).astype(np.float32)})[0]
    R[e['name']]=(e['truth'],p,sg(lg(p).reshape(8,5,-1).mean(1)))
if __name__=='__main__':
    X=set(M.get('experimental',[]));C=[j for j,l in enumerate(L) if l not in X]
    def state(p):  # website rule: 10 views, average passes and >=70% agree -> yes; either alone -> unsure
        m=sg(lg(p).mean(0));ag=(p>=T).mean(0);return ['yes' if m[j]>=T[j] and ag[j]>=.7 else 'unsure' if m[j]>=T[j] or ag[j]>=.4 else 'no' for j in C]
    for t in('healthy','pterygium','keratitis'):
        c=dict(right=0,other=0,unsure=0,none=0);n=0
        for v in R.values():
            if v[0]!=t: continue
            for k in range(4):
                st=dict(zip([L[j] for j in C],state(v[1][k*10:k*10+10])));y=[l for l in st if st[l]=='yes'];n+=1
                c['right' if t in y else 'other' if y else 'unsure' if 'unsure' in st.values() else 'none']+=1
        print(f'WEBSITE RULE {t:10s}',{k:f'{100*q/n:.0f}%' for k,q in c.items()})
    for lab,i in(('single',1),('multi',2)):
        a=lambda t,f:np.mean([f(v[i]>=T) for v in R.values() if v[0]==t]);J={l:L.index(l) for l in L}
        print(lab,'healthy: any flag %.0f%%, pterygium %.0f%%, keratitis %.0f%% | pterygium found %.0f%% | infection found %.0f%%, any flag %.0f%%'%tuple(100*v for v in(a('healthy',lambda f:f.any(1).mean()),a('healthy',lambda f:f[:,J['pterygium']].mean()),a('healthy',lambda f:f[:,J['keratitis']].mean()),a('pterygium',lambda f:f[:,J['pterygium']].mean()),a('keratitis',lambda f:f[:,J['keratitis']].mean()),a('keratitis',lambda f:f.any(1).mean()))))
    if len(sys.argv)>3:
        for n,(t,p,m) in R.items():
            q=m.mean(0);print(f'{n:24s}{t:10s}',' '.join(f'{L[j][:9]}={q[j]:.2f}{"*" if q[j]>=T[j] else ""}' for j in np.argsort(-q/T)[:4]))
