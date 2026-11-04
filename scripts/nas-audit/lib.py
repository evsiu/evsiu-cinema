import json, time, urllib.request, urllib.error
B='http://127.0.0.1:8473'
def req(path, method='GET', body=None, sess=None, timeout=30, raw=False):
    h={'accept':'*/*'}
    if sess: h['x-evsiu-session']=sess
    data=None
    if body is not None:
        data=json.dumps(body).encode(); h['content-type']='application/json'
    u=path if path.startswith('http') else B+path
    r=urllib.request.Request(u,data=data,headers=h,method=method)
    t=time.time()
    try:
        with urllib.request.urlopen(r,timeout=timeout) as x:
            b=x.read(); st=x.status; hd=dict(x.headers)
    except urllib.error.HTTPError as e:
        b=e.read(); st=e.code; hd=dict(e.headers)
    except Exception as e:
        return 0,str(e).encode(),(time.time()-t)*1000,{}
    return st,b,(time.time()-t)*1000,hd
def login():
    st,b,_,_=req('/api/profiles'); ps=json.loads(b)
    p=[x for x in ps if not x.get('isKids')][0]
    st,b,_,hd=req('/api/login','POST',{'profileId':p['id']})
    hd={k.lower():v for k,v in hd.items()}
    return hd.get('x-evsiu-session') or json.loads(b).get('session'), p
