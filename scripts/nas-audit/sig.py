# game-state feed vs channel-marker latency logger (run on the NAS next to lib.py). Edit the constants for the game/channel; writes ~/n6o/sig.jsonl
import sys,os,json,time,re,threading,datetime,urllib.request
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from lib import *
from urllib.parse import urljoin
START=datetime.datetime(2026,11,4,0,58,tzinfo=datetime.timezone.utc).timestamp()
END=datetime.datetime(2026,11,4,1,32,tzinfo=datetime.timezone.utc).timestamp()
GID='401866454'; LG='college-football'; SPORT='football'; CH='jf-859ac865f515405e28843bb20ba98e16'
while time.time()<START: time.sleep(5)
s,_=login()
out=open(os.path.expanduser('~/n6o/sig.jsonl'),'a'); lk=threading.Lock()
def log(kind,**k):
    k['k']=kind; k['t']=round(time.time(),2)
    with lk: out.write(json.dumps(k)+'\n'); out.flush(); os.fsync(out.fileno())
def ts(x):
    try: return datetime.datetime.fromisoformat(x.replace('Z','+00:00')).timestamp()
    except: return None
def playlist():
    st,b,ms,_=req('/api/play/'+CH,'POST',{},s,60); p=json.loads(b); u=urljoin(B+'/',p['url'])
    st,b,_,_=req(u,sess=s,timeout=40); t=b.decode('utf8','ignore'); nx=[x for x in t.splitlines() if x and not x.startswith('#')]
    mu=urljoin(u,nx[0]) if '#EXT-X-STREAM-INF' in t else u
    log('play',url=mu[:80]); return mu,p
def hls():
    mu,p=playlist(); seen=set()
    std=('#EXTINF','#EXT-X-MEDIA-SEQUENCE','#EXT-X-TARGET','#EXT-X-VERSION','#EXTM3U','#EXT-X-PROGRAM-DATE-TIME','#EXT-X-ALLOW','#EXT-X-PLAYLIST')
    while time.time()<END:
        t0=time.time(); st,b,ms,_=req(mu,sess=s,timeout=20)
        if st!=200:
            log('hlserr',st=st)
            if st in(401,403,404):
                try: mu,p=playlist()
                except Exception as e: log('replayerr',e=str(e)[:80])
            time.sleep(3); continue
        t=b.decode('utf8','ignore'); L=t.splitlines()
        pdts=[ts(l.split(':',1)[1]) for l in L if l.startswith('#EXT-X-PROGRAM-DATE-TIME')]
        durs=[float(l[8:].split(',')[0]) for l in L if l.startswith('#EXTINF')]
        if pdts and durs: log('hls',ms=round(ms),seq=re.search(r'MEDIA-SEQUENCE:(\d+)',t).group(1),lastpdt=pdts[-1],tailend=round(pdts[-1]+durs[-1],2),n=len(durs))
        for l in L:
            if l.startswith('#') and not l.startswith(std):
                key=l[:120]
                if key not in seen: seen.add(key); log('tag',tag=key,pdt=pdts[-1] if pdts else None)
        time.sleep(max(0.5,2-(time.time()-t0)))
def app():
    while time.time()<END:
        t0=time.time()
        st,b,ms,_=req('/api/sports/game?league=%s&id=%s'%(LG,GID),sess=s,timeout=20)
        try:
            d=json.loads(b); g=d['game']; lv=d.get('live') or {}; lp=lv.get('lastPlay') or {}; ap=d.get('allPlays') or []
            log('app_game',st=st,ms=round(ms),state=g.get('state'),detail=g.get('detail'),score=[x.get('score') for x in g.get('sides',[])],lp_id=lp.get('id'),lp_text=(lp.get('text') or '')[:60],ap_n=len(ap),ap_last=(ap[-1].get('text')[:60] if ap else None),situation=lv.get('situation'))
        except Exception as e: log('app_game',st=st,err=str(e)[:80])
        st,b,ms,_=req('/api/sports/scoreboard?league='+LG,sess=s,timeout=20)
        try:
            g=[x for x in json.loads(b)['games'] if x['id']==GID][0]; log('app_sb',ms=round(ms),state=g['state'],detail=g['detail'])
        except Exception as e: log('app_sb',err=str(e)[:80])
        time.sleep(max(0.5,5-(time.time()-t0)))
def espn():
    seenp=set()
    while time.time()<END:
        t0=time.time()
        try:
            r=urllib.request.urlopen('https://site.api.espn.com/apis/site/v2/sports/%s/%s/summary?event=%s'%(SPORT,LG,GID),timeout=15); d=json.loads(r.read())
            st=d['header']['competitions'][0]['status']; plays=d.get('plays') or d.get('drives',{}).get('current',{}).get('plays') or []
            lp=plays[-1] if plays else {}
            log('espn',period=st.get('period'),clock=st.get('displayClock'),detail=st['type'].get('detail'),state=st['type'].get('state'),n=len(plays),lp_id=lp.get('id'),lp_text=(lp.get('text') or '')[:60],lp_wall=lp.get('wallclock'),lp_type=(lp.get('type') or {}).get('text'))
            for p in plays:
                if p['id'] not in seenp:
                    seenp.add(p['id']); tx=(p.get('text') or '')+' '+((p.get('type') or {}).get('text') or '')
                    if re.search(r'timeout|end of|halftime|official|delay|review|two-minute|2-minute',tx,re.I): log('espn_flag',id=p['id'],text=tx[:80],wall=p.get('wallclock'),per=(p.get('period') or {}).get('number'),clock=(p.get('clock') or {}).get('displayValue'))
        except Exception as e: log('espn',err=str(e)[:80])
        time.sleep(max(0.5,5-(time.time()-t0)))
for f in (hls,app,espn): threading.Thread(target=f,daemon=True).start()
while time.time()<END+5: time.sleep(5)
log('done')
