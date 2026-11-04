# python port of scripts/live-bench.mjs for the NAS (no node there). First 60 guide channels + 10 sports channels, 2 workers, one start per 2.4 s.
# needs /tmp/n6/guide.json = GET /api/live?hours=0 (saved by the caller). Writes /tmp/n6/bench.json
import sys, json, time, re, threading
sys.path.insert(0,'/tmp/n6')
from lib import *
from urllib.parse import urljoin
sess,_=login()
g=json.load(open('/tmp/n6/guide.json'))
chans=g[:60]
ids={c['id'] for c in chans}
sp=[c for c in g[60:] if c.get('group')=='Sports' and c['id'] not in ids][:10]
chans+=sp
gap=2.4; lock=threading.Lock(); last=[0]; idx=[0]; rows=[]
def pm(text,base):
    segs=[];d=0
    for l in text.splitlines():
        l=l.strip()
        if l.startswith('#EXTINF:'):
            try:d=float(l[8:].split(',')[0])
            except:d=0
        elif l and not l.startswith('#'): segs.append((urljoin(base,l),d)); d=0
    m=re.search(r'#EXT-X-TARGETDURATION:(\d+)',text); td=int(m.group(1)) if m else 6
    return segs,td
def one(ch):
    r={'id':ch['id'],'name':ch['name'],'n':ch.get('number')}
    for att in range(3):
        st,b,ms,hd=req('/api/play/'+ch['id'],'POST',{},sess,60); r['play']=ms
        if st==429: time.sleep(min(60,float({k.lower():v for k,v in hd.items()}.get('retry-after',5)))); continue
        break
    if st>=400 or st==0: r['fail']=f'play {st} '+b[:100].decode('utf8','ignore'); return r
    p=json.loads(b)
    def stop():
        req('/api/playback/report','POST',{'itemId':p.get('itemId'),'mediaSourceId':p.get('mediaSourceId'),'playSessionId':p.get('playSessionId'),'positionSec':0,'event':'stop'},sess,10)
    try:
        if not p.get('url') or p.get('protocol')!='hls': r['fail']='no hls url'; return r
        r['path']='relay' if '/api/livehls/' in p['url'] else 'jellyfin'
        u=urljoin(B+'/',p['url'])
        st,b,ms,_=req(u,sess=sess,timeout=40); r['master']=ms
        if st!=200 or not b.lstrip().startswith(b'#EXTM3U'): r['fail']=f'master {st} '+b[:80].decode('utf8','ignore'); return r
        t=b.decode('utf8','ignore'); mu=u
        vs=[]; L=t.splitlines()
        for i,l in enumerate(L):
            if l.startswith('#EXT-X-STREAM-INF'):
                nx=next((x for x in L[i+1:] if x and not x.startswith('#')),None)
                bw=int((re.search(r'BANDWIDTH=(\d+)',l) or [0,0])[1]); hv=bool(re.search(r'hvc1|hev1|dvh1',l,re.I))
                rs=(re.search(r'RESOLUTION=(\d+x\d+)',l) or [0,''])[1]
                if nx: vs.append((urljoin(u,nx),bw,hv,rs))
        if vs:
            fit=[v for v in vs if v[1]<=19e6]; h=[v for v in fit if not v[2]]
            pool=h or fit or sorted(vs,key=lambda v:v[1])[:1]
            pk=max(pool,key=lambda v:v[1]); r['rend']=f'{pk[3]} {pk[1]/1e6:.1f}M'
            st,b,ms,_=req(pk[0],sess=sess,timeout=40); r['variant']=ms
            if st!=200 or not b.lstrip().startswith(b'#EXTM3U'): r['fail']=f'variant {st}'; return r
            t=b.decode('utf8','ignore'); mu=pk[0]
        else: r['rend']='media'
        segs,td=pm(t,mu)
        if not segs: r['fail']='no segments'; return r
        total=sum(d or td for _,d in segs); pos=max(0,total-5*td); acc=0; i=0
        for i,(_,d) in enumerate(segs):
            acc+=d or td
            if acc>pos: break
        i=min(i,len(segs)-2 if len(segs)>3 else len(segs)-1)
        st,b,ms,_=req(segs[i][0],sess=sess,timeout=40); r['seg']=ms; r['segKB']=len(b)//1024
        if st!=200 or not b: r['fail']=f'segment {st} {len(b)}B'; return r
        r['ttfs']=r['play']+r['master']+r.get('variant',0)+ms
        return r
    except Exception as e: r['fail']='exc '+str(e)[:100]; return r
    finally: stop()
def lane():
    while True:
        with lock:
            if idx[0]>=len(chans): return
            c=chans[idx[0]]; idx[0]+=1
            w=last[0]+gap-time.time()
            if w>0: time.sleep(w)
            last[0]=time.time()
        r=one(c); rows.append(r)
        print(len(rows),r['name'][:24],'FAIL '+r['fail'] if 'fail' in r else f"{r['ttfs']:.0f}ms {r.get('rend')} {r.get('path')}",flush=True)
        json.dump(rows,open('/tmp/n6/bench.json','w'))
ts=[threading.Thread(target=lane) for _ in range(2)]
[t.start() for t in ts]; [t.join() for t in ts]
print('DONE',flush=True)
