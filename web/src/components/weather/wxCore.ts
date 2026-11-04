// @ts-nocheck
// Single-element weather renderer controller: tiers, cross-blend, adaptive downgrade, fallback ladder (WebGL -> Canvas2D -> static).
// Ported from the fx3 prototype (original code). The renderers register themselves in `renderers` (see wx.ts).
const g:any = globalThis;

var LOOP=8, BLEND_MS=1500;
const renderers:any={};
function hex(s){return [parseInt(s.substr(1,2),16)/255,parseInt(s.substr(3,2),16)/255,parseInt(s.substr(5,2),16)/255]}
// amounts per condition: cover, cloudY(0 low,1 high), fog, rain, snow, bolt, sun, moon, stars
var AMT={clear:[.38,0,0,0,0,0,1,1,1],partly:[.55,0,0,0,0,0,.95,.9,.8],cloudy:[1,.4,0,0,0,0,0,0,.2],
 rain:[1,1,0,1,0,0,0,0,0],storm:[1,1,0,1.2,0,1,0,0,0],snow:[1,1,0,0,1,0,0,0,0],fog:[.55,.5,1,0,0,0,0,0,0]};
// palette: skyTop, skyBot, cloudTop, cloudBot, cloudLip, cloudOutline, ground, fog
var PAL={
 clear:{d:['#2a78d6','#8fcaf7','#ffffff','#e4eefb','#b4c9e6','#8fa9d0','#5f9f6e','#ffffff'],n:['#091031','#22306b','#8b97c4','#6773a6','#4b5688','#363f70','#14304a','#8190b8']},
 partly:{d:['#2f7cd6','#8cc8f5','#ffffff','#e4eefb','#b4c9e6','#8fa9d0','#5f9f6e','#ffffff'],n:['#0b1233','#26356f','#8b97c4','#6773a6','#4b5688','#363f70','#14304a','#8190b8']},
 cloudy:{d:['#5f7392','#aab9cc','#f2f6fb','#c9d4e3','#94a5bf','#7788a6','#5a8466','#d5dce6'],n:['#0f1630','#2b3558','#7d89b0','#5b678f','#444f78','#323b62','#14283e','#74819f']},
 rain:{d:['#3f5068','#7a8ba2','#a9b4c8','#7b88a1','#56627d','#434d66','#456a5c','#aab6c6'],n:['#0a0f1f','#212b47','#5d6a90','#444f74','#323b5c','#262d4a','#0f2234','#56627f']},
 storm:{d:['#2a3045','#555d78','#8b93ab','#5f6785','#444b66','#343a52','#3a5550','#7d869c'],n:['#07091a','#1a2040','#4a5478','#353d5f','#262c47','#1b2038','#0c1b2b','#454e6c']},
 snow:{d:['#6781a6','#bccbe2','#f2f6fc','#cdd9ea','#9fb1cd','#8196b8','#f1f6ff','#dbe5f3'],n:['#0e1633','#34436f','#8b97c4','#6773a6','#4f5a8d','#394376','#c4d2ee','#7f8db4']},
 fog:{d:['#8a97aa','#c6cfdb','#f4f6fa','#d3dae5','#a7b3c4','#8d9bb0','#8e9fa0','#eef2f7'],n:['#1a2236','#3a4560','#7a86a6','#59647f','#434d68','#333b55','#26343f','#8a96b0']}
};
var N=34;
function vec(c,isDay){
  var a=AMT[c]||AMT.clear,p=(PAL[c]||PAL.clear)[isDay?'d':'n'],v=new Float32Array(N),i,j,o=10;
  v[0]=a[0];v[1]=a[1];v[2]=a[2];v[3]=a[3];v[4]=a[4];v[5]=a[5];
  v[6]=isDay?a[6]:0; v[7]=isDay?0:a[7]; v[8]=isDay?0:a[8]*(1-.85*Math.max(0,a[0]-.2)); v[9]=isDay?1:0;
  for(i=0;i<8;i++){var h=hex(p[i]);for(j=0;j<3;j++)v[o++]=h[j]}
  return v;
}
function ease(t){return t<=0?0:t>=1?1:t*t*(3-2*t)}
function tierOf(t){
  if(t==='auto'||!t){var fx=document.documentElement.getAttribute('data-fx');
    if(fx==='off'||fx==='lite'||fx==='full')return fx;
    return (g.matchMedia&&g.matchMedia('(prefers-reduced-motion: reduce)').matches)?'off':'full'}
  return t;
}
function sizeOf(host,s){if(s&&s!=='auto')return s;var w=host.clientWidth,h=host.clientHeight;return(w*h>420000||h>=360)?'hero':'chip'}
// quality per tier: pixel budget (internal resolution cap), dpr cap, fps cap, lite shader path
var RANK={full:0,lite:1,off:2};
var Q={full:{px:1.3e6,dpr:2,fps:60,full:1},lite:{px:.5e6,dpr:1,fps:30,full:0},off:{px:.5e6,dpr:1,fps:0,full:0}};

function create(host,o){
  o=o||{};
  var eff=null,ema=0,since=0,sinceT=0,fps=0;
  var kind=o.renderer||'gl', R=renderers[kind](), canvas=null, cur={cond:'clear',isDay:true,tier:o.tier||'auto',size:o.size||'auto'},
      A=null,B=null,t0=0,dur=0,live=vec('clear',true),raf=0,last=0,start=performance.now(),vis=true,inView=true,dead=false,
      api={now:function(){return performance.now()},paint:function(){paint(true)},kind:kind,fallback:false,frames:0,ro:null,io:null},w=0,h=0,sc=1,scale=1,dirty=true,drawn=false;
  function mk(){
    var c=document.createElement('canvas');c.setAttribute('aria-hidden','true');
    c.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%;display:block;pointer-events:none';
    return c;
  }
  function attach(c){if(canvas&&canvas.parentNode)canvas.parentNode.removeChild(canvas);canvas=c;api.canvas=c;host.insertBefore(c,host.firstChild)}
  function curTier(){var t=tierOf(cur.tier);return eff&&RANK[eff]>RANK[t]?eff:t}
  function init(){
    attach(mk());
    var ok=false;try{ok=R.init(canvas,onLost,onRestore,o)}catch(e){ok=false}
    if(!ok&&kind==='gl'&&renderers['2d']){api.degraded=true;api.kind='2d';attach(mk());R=renderers['2d']();try{ok=R.init(canvas)}catch(e){ok=false}}
    if(!ok)toFallback();
  }
  function toFallback(){
    api.fallback=true;
    var fb=renderers['2d']; // static frame through the 2D renderer if it is bundled, else plain CSS gradient
    attach(mk());R=null;
    if(fb){R=fb();if(!R.init(canvas)){R=null}}
    if(!R){var v=live;canvas.style.background='linear-gradient(rgb('+[0,1,2].map(function(i){return Math.round(v[10+i]*255)})+'),rgb('+[0,1,2].map(function(i){return Math.round(v[13+i]*255)})+'))'}
    dirty=true;cancelAnimationFrame(raf);raf=0;fit();paint(true);
  }
  function onLost(){api.lost=true;toFallback()}
  function onRestore(){}
  function fit(){
    var cw=host.clientWidth||1,ch=host.clientHeight||1,q=Q[curTier()]||Q.full,dpr=Math.min(g.devicePixelRatio||1,q.dpr);
    scale=Math.min(dpr,Math.sqrt(q.px/(cw*ch)));
    var nw=Math.max(1,Math.round(cw*scale)),nh=Math.max(1,Math.round(ch*scale));
    if(nw!==w||nh!==h){w=nw;h=nh;canvas.width=w;canvas.height=h;dirty=true}
    sc=sizeOf(host,cur.size)==='hero'?.5:1;
  }
  function paint(force){
    if(!R||!canvas||w<1||h<1)return;
    var tier=curTier(),now=api.now(),k=1;
    if(dur>0){k=ease((now-t0)/dur);if(k>=1){live=B;A=B=null;dur=0}else{var i;live=new Float32Array(N);for(i=0;i<N;i++)live[i]=A[i]+(B[i]-A[i])*k}}
    var staticFrame=tier==='off'||api.fallback;
    var ph=staticFrame?.31:(((now-start)/1000)%LOOP)/LOOP;
    if(api.forcePhase!=null)ph=api.forcePhase;
    R.draw(live,ph,{w:w,h:h,sc:sc,full:Q[tier]&&Q[tier].full,still:staticFrame,cond:cur.cond,mask:(dur>0&&R.mask)?(R.mask(A)|R.mask(B)):null});
    api.frames++;drawn=true;
  }
  function loop(now){
    raf=0;if(dead)return;
    var tier=curTier(),q=Q[tier]||Q.full;
    if(tier==='off'||api.fallback||!vis||!inView){if(dur>0&&vis&&inView){/* finish blend on static */}else{return}}
    var gap=q.fps&&q.fps<60?1000/q.fps-4:0;
    if(!last||now-last>=gap){var dt=last?now-last:0;last=now;paint();if(dt&&!api.noAdapt){ema=ema?ema*.9+dt*.1:dt;fps=Math.round(1000/ema);if(!sinceT)sinceT=now;if((++since>=45||(since>=5&&now-sinceT>3000))&&ema>(tier==='full'?38:50)){var nx=tier==='full'?'lite':'off';eff=nx;since=0;sinceT=0;ema=0;fit();paint(true);if(api.onTier)api.onTier(nx,'slow')}}}
    if(tier!=='off'&&!api.fallback)raf=requestAnimationFrame(loop);
    else if(dur>0)raf=requestAnimationFrame(loop);
  }
  function kick(){if(!raf&&!dead&&vis&&inView)raf=requestAnimationFrame(loop)}
  api.render=function(cond,isDay,tier,size,opt){
    cur.cond=cond;cur.isDay=!!isDay;if(tier)cur.tier=tier;if(size)cur.size=size;
    var tt=curTier(),target=vec(cond,!!isDay);
    if(tt==='off'||!drawn||(opt&&opt.instant)){live=target;A=B=null;dur=0}
    else{A=live;B=target;t0=api.now();dur=(opt&&opt.ms)||BLEND_MS}
    if(R&&R.warm){R.warm(target);if(A&&B){var u=new Float32Array(N),i;for(i=0;i<N;i++)u[i]=Math.max(A[i],B[i]);R.warm(u)}} // compile now, not mid-blend
    fit();paint(true);kick();return api;
  };
  api.destroy=function(){dead=true;cancelAnimationFrame(raf);if(api.ro)api.ro.disconnect();if(api.io)api.io.disconnect();document.removeEventListener('visibilitychange',onVis);if(R&&R.destroy)R.destroy();if(canvas&&canvas.parentNode)canvas.parentNode.removeChild(canvas)};
  function onVis(){vis=!document.hidden;if(vis){last=0;kick()}else{cancelAnimationFrame(raf);raf=0}}
  document.addEventListener('visibilitychange',onVis);
  if(g.ResizeObserver){api.ro=new ResizeObserver(function(){if(!canvas)return;fit();paint(true)});api.ro.observe(host)}
  if(g.IntersectionObserver){api.io=new IntersectionObserver(function(e){inView=e[e.length-1].isIntersecting;if(inView){last=0;kick()}});api.io.observe(host)}
  api.info=function(){return{w:w,h:h,scale:scale,tier:curTier(),size:sizeOf(host,cur.size),fallback:api.fallback,frames:api.frames,gpuBytes:w*h*4*3,fps:fps}};
  init();
  return api;
}

export {LOOP,BLEND_MS,vec,N,create,tierOf,sizeOf,renderers,Q};
