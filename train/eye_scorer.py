"""Train the eye scorer in web/eyetrack.js. Input: cand0.json and cand1.json from collect_candidates.js.
Prints held-out results against the current scorer; writes scorer_<size>_<alpha>.json, whose content goes into SCORER.
The website uses scorer_32_0.03. Usage: python eye_scorer.py <work_folder> ../web/eyetrack.js
"""
import json,sys,re,numpy as np
from sklearn.neural_network import MLPClassifier
S=sys.argv[1]+'/'   # work folder
R=json.load(open(S+'acc/cand0.json'))+json.load(open(S+'acc/cand1.json'))
X=np.array([r['f'] for r in R]);y=np.array([r['y'] for r in R]);g=np.array([r['g'] for r in R]);tr=np.char.startswith(g,'train')
old=json.loads(re.search(r'const SCORER = (\{.*?\});',open(sys.argv[2]).read()).group(1))
def oldp(X):
    h=np.maximum(0,((X-old['mu'])/old['sd'])@np.array(old['w1']).T+old['b1']);return 1/(1+np.exp(-(h@np.array(old['w2'])+old['b2'])))
neg=np.char.endswith(g,'neg');slit=np.char.endswith(g,'slit');eye=~neg&~slit
def rep(n,p):
    for t in(.5,.7,.85):print(n,t,'eyes %.2f slit %.2f | wrong circle on eyes %.3f, hands/objects %.4f'%(np.mean(p[~tr&eye&(y==1)]>=t),np.mean(p[~tr&slit&(y==1)]>=t),np.mean(p[~tr&eye&(y==0)]>=t),np.mean(p[~tr&neg]>=t)))
print({k:(int((g==k).sum()),int(y[g==k].sum())) for k in np.unique(g) if 'test' in k});rep('OLD',oldp(X))
mu=X[tr].mean(0);sd=X[tr].std(0)+1e-6;Z=(X-mu)/sd;rng=np.random.default_rng(0)
w=lambda m:np.where(tr&m)[0]
idx=np.concatenate([rng.choice(w((y==1)&slit),6000),rng.choice(w((y==1)&eye),9000),w((y==0)&~neg),np.repeat(w(neg),4)])
print('train rows',len(idx))
best=None
for h in(20,32):
  for a in(3e-2,3e-1):
    m=MLPClassifier((h,),alpha=a,max_iter=60,early_stopping=True,random_state=0,batch_size=256).fit(Z[idx],y[idx]);p=m.predict_proba(Z)[:,1];print('NEW',h,a);rep('  ',p)
    json.dump({'mu':mu.round(5).tolist(),'sd':sd.round(5).tolist(),'w1':m.coefs_[0].T.round(5).tolist(),'b1':m.intercepts_[0].round(5).tolist(),'w2':m.coefs_[1][:,0].round(5).tolist(),'b2':round(float(m.intercepts_[1][0]),5)},open(S+f'acc/scorer_{h}_{a}.json','w'),separators=(',',':'))
