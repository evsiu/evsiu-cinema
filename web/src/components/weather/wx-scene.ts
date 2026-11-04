// @ts-nocheck
// Ported from the fx2 prototype (plain DOM + CSS-animated scene; one-shot render, no timers, no rAF). Typed at its edges in WeatherBackdrop.tsx.
/* wx-scene.ts - cartoon weather backdrop (7 conditions x day/night x 3 tiers).
 *  THIRD-PARTY NOTICE: the sun, moon, star, cloud, raindrop, snowflake and lightning-bolt shapes (wx-sprites.js) are path data
 *  taken verbatim from the "flat" set of Meteocons, Copyright (c) Bas Milius, MIT licence (npm @meteocons/svg 0.1.0).
 *  Composition, colours, gradients and CSS animation are ours.  Weather data: see wx-data.js (Open-Meteo, CC BY 4.0).
 *  API: WXScene.mount(host,{condition,isDay,tier,size,intensity}) -> {set(o),destroy(),root,count}
 *  condition: clear|partly|cloudy|rain|storm|snow|fog   tier: full|lite|off|auto   size: chip|hero|auto  */
import { WXSprites } from './wx-sprites';

var S=WXSprites,doc=document,STYLE_ID='wx-sprite-style';
function uri(vb,inner){return 'url("data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+vb+'">'+inner+'</svg>')+'")'}
function grad(id,a,b){return '<defs><linearGradient id="'+id+'" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="'+a+'"/><stop offset="1" stop-color="'+b+'"/></linearGradient></defs>'}
function cloud(a,b,lip){return uri('22 38 84 56',grad('g',a,b)+'<path d="'+S.cloud+'" fill="'+lip+'" transform="translate(0 2.6)"/><path d="'+S.cloud+'" fill="url(#g)"/>')}
function injectStyle(){
  if(doc.getElementById(STYLE_ID))return;
  var r={
    'cloud-l':cloud('#ffffff','#e3edfa','#b9cde8'),'cloud-g':cloud('#f0f4fa','#c3cfe0','#8c9db8'),
    'cloud-d':cloud('#a3aec4','#717d96','#4c566e'),'cloud-n':cloud('#7584ad','#4a5885','#303b62'),
    rays:uri('12 12 104 104','<g fill="#ffc233">'+'<path d="'+S.rays+'"/></g>'),
    moon:uri('41 41 46 46',grad('g','#e4f2fa','#8cc6e0')+'<path d="'+S.moon+'" fill="url(#g)" stroke="#9fd0e6" stroke-width=".8" stroke-linejoin="round"/>'),
    star:uri('34 34 60 60','<path d="'+S.star+'" fill="#fde68a"/>'),
    bolt:uri('50 41 28 46',grad('g','#fff08a','#f6a823')+'<path d="'+S.bolt+'" fill="url(#g)" stroke="#fff4c2" stroke-width="1" stroke-linejoin="round"/>'),
    flake:uri('36 33 56 62','<path fill-rule="evenodd" d="'+S.flake+'" fill="#f4f9ff"/>'),
    'drop-d':uri('44 33 41 62',grad('g','#5aa6ff','#2563eb')+'<path d="'+S.drop+'" fill="url(#g)"/><ellipse cx="55" cy="75" rx="3" ry="7" fill="#fff" opacity=".55" transform="rotate(14 55 75)"/>'),
    'drop-n':uri('44 33 41 62',grad('g','#9fd0ff','#4d8df5')+'<path d="'+S.drop+'" fill="url(#g)"/><ellipse cx="55" cy="75" rx="3" ry="7" fill="#fff" opacity=".6" transform="rotate(14 55 75)"/>')
  },css='';
  for(var k in r)css+='.wxs-'+k+'{background-image:'+r[k]+'}';
  var st=doc.createElement('style');st.id=STYLE_ID;st.textContent=css;doc.head.appendChild(st);
}
function rng(s){return function(){s|=0;s=s+0x6D2B79F5|0;var t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
function V(o){var s='';for(var k in o)s+='--'+k+':'+(typeof o[k]==='number'?+o[k].toFixed(2):o[k])+';';return s}
function D(cls,o,inner){return '<div class="'+cls+'" style="'+V(o)+'">'+(inner||'')+'</div>'}
function lerp(a,b,t){return a+(b-a)*t}

/* ---- scene builders: return HTML string. P = {r,night,hero,lite,k(intensity multiplier)} ---- */
function cl(P,x,y,s,tone,depth,a,t,o){ // drifting + bobbing cloud
  var r=P.r;
  return D('wx-p wx-c',{x:x,y:y,s:s,h:.667,a:a,t:t,d:-(r()*t).toFixed(1)+'s',o:o==null?1:o},
    '<div class="wxs wxs-cloud-'+tone+'"></div>');
}
function cloudBank(P,rows,tone){ // rows: [x,y,s,depth]
  var h='',n=P.lite?Math.min(rows.length,Math.max(3,Math.ceil(rows.length*.7))):rows.length;
  for(var i=0;i<n;i++){var c=rows[i];var back=c[3]===0;h+=cl(P,c[0],c[1],c[2],back&&tone==='l'?'g':tone,c[3],back?5:9,back?44:26,back?.9:1)}
  return h;
}
function sun(P,x,y,s){
  return D('wx-p wx-sun',{x:x,y:y,s:s},(P.lite?'':'<div class="wx-glow wx-breathe"></div>')+'<div class="wx-rays"><div class="wxs wxs-rays wx-spin"></div></div><div class="wx-core'+(P.lite?'':' wx-breathe')+'"></div>');
}
function moon(P,x,y,s){return D('wx-p',{x:x,y:y,s:s},(P.lite?'':'<div class="wx-moonglow"></div>')+D('wxs wxs-moon wx-sway',{}))}
function stars(P,n,x0,x1,y0,y1){
  var r=P.r,h='';n=P.lite?Math.ceil(n/2):n;
  for(var i=0;i<n;i++){var t=2+r()*3;h+=D('wx-p wxs wxs-star wx-tw',{x:lerp(x0,x1,r()),y:lerp(y0,y1,r()),s:(P.hero?1.6:2.2)+r()*(P.hero?2.6:3),t:t.toFixed(1)+'s',d:-(r()*t).toFixed(1)+'s'})}
  return h;
}
function rain(P,n,ground){
  var r=P.r,h='',night=P.night,i,t,x,y1=ground-5;
  n=Math.round(n*P.k*(P.lite?.55:1));
  for(i=0;i<n;i++){t=1.05+r()*.7;x=lerp(3,97,(i+r()*.8)/n);
    var d=-(r()*t).toFixed(2)+'s';
    var ds=(P.hero?2.4:3.2)+r()*(P.hero?1.8:2.2);
    h+=D('wx-lane wx-drop',{x:x,s:ds,h:1.5,t:t.toFixed(2)+'s',d:d},'<div class="wxs wxs-drop-'+(night?'n':'d')+'"></div>');
    if(!P.lite&&i%2===0)h+=D('wx-sp',{x:x,y:ground,sl:-1.1*ds,s:3.2+r()*2,t:t.toFixed(2)+'s',d:d});
  }
  return h;
}
function snow(P,n){
  var r=P.r,h='',i,t;n=Math.round(n*P.k*(P.lite?.55:1));
  for(i=0;i<n;i++){t=7+r()*7;var st=1.8+r()*1.8;
    h+=D('wx-lane wx-sf',{x:lerp(2,98,(i+r()*.8)/n),s:(P.hero?2.6:3.6)+r()*(P.hero?3:4.2),h:1.1,o:(.65+r()*.35).toFixed(2),t:t.toFixed(1)+'s',d:-(r()*t).toFixed(1)+'s'},
      '<div class="wxs wxs-flake wx-sw" style="'+V({st:st.toFixed(1)+'s',sd:-(r()*st).toFixed(1)+'s'})+'"></div>');
  }
  return h;
}
function bolt(P,x,y,s){var t=7+P.r()*0;return (P.lite?'':'<div class="wx-flash" style="'+V({t:t+'s',d:'-1.5s'})+'"></div>')+D('wx-p',{x:x,y:y,s:s,h:1.64,t:t+'s',d:'-1.5s'},(P.lite?'':'<div class="wx-bolt-glow wx-bolt" style="'+V({t:t+'s',d:'-1.5s'})+'"></div>')+'<div class="wxs wxs-bolt wx-bolt" style="'+V({t:t+'s',d:'-1.5s'})+'"></div>')}
function fogBands(P,n){
  var r=P.r,h='',i;n=P.lite?Math.ceil(n*.7):n;
  for(i=0;i<n;i++){var t=14+r()*10;h+=D('wx-fog',{x:-14+r()*10,y:lerp(48,92,(i+.5)/n),w:92+r()*30,s:(P.hero?9:13)+r()*5,o:(.35+r()*.3).toFixed(2),t:t.toFixed(1)+'s',d:-(r()*t).toFixed(1)+'s'})}
  return h;
}
function build(c,night,P){
  var h='',dn=night?'n':'d',hero=P.hero,L=P.lite;
  switch(c){
  case 'clear':
    h+=night?stars(P,hero?26:16,3,97,6,62)+moon(P,hero?72:80,hero?32:42,hero?30:44)
            :sun(P,hero?72:80,hero?36:46,hero?40:66)+cl(P,hero?30:34,hero?64:74,hero?22:26,'l',0,6,46,.9)+(L?'':cl(P,hero?88:94,hero?72:70,hero?15:18,'l',0,4,50,.8));
    break;
  case 'partly':
    h+=night?stars(P,hero?18:10,4,60,6,50)+moon(P,hero?66:70,hero?30:40,hero?26:38):sun(P,hero?66:72,hero?30:40,hero?36:50);
    h+=cloudBank(P,[[hero?40:38,hero?64:68,hero?50:62,0],[hero?78:90,hero?66:72,hero?30:40,0],[hero?58:56,hero?54:56,hero?46:58,1],[hero?16:12,hero?74:80,hero?30:38,1]],night?'n':'l');
    break;
  case 'cloudy':
    h+=(night?stars(P,6,10,90,5,25):'')+cloudBank(P,[[18,34,hero?32:54,0],[56,28,hero?36:62,0],[88,38,hero?29:50,0],[34,56,hero?35:60,1],[72,58,hero?37:66,1],[8,70,hero?24:40,1],[94,76,hero?22:36,1]],night?'n':'g');
    break;
  case 'rain':
    h+='<div class="wx-puddle"></div>'+rain(P,hero?40:34,88)+cloudBank(P,[[14,25,hero?36:44,0],[48,19,hero?42:51,0],[84,25,hero?37:45,0],[30,37,hero?36:47,1],[66,35,hero?39:50,1]],night?'n':'d');
    break;
  case 'storm':
    h+='<div class="wx-puddle"></div>'+rain(P,hero?36:30,88)+cloudBank(P,[[14,23,hero?37:45,0],[48,17,hero?43:55,0],[84,23,hero?39:47,0],[30,35,hero?37:48,1],[68,35,hero?40:51,1]],'d')+bolt(P,hero?40:45,hero?37:44,hero?24:33);
    break;
  case 'snow':
    h+=cloudBank(P,[[16,23,hero?33:42,0],[50,17,hero?40:50,0],[84,24,hero?35:44,0],[34,33,hero?33:44,1],[70,33,hero?36:47,1]],night?'n':'g')
      +snow(P,hero?30:24)
      +'<div class="wx-hill" style="'+V({x:22,y:90,w:70,hh:hero?17:23,c:night?'#bcd0ee':'#e4eefb'})+'"></div><div class="wx-hill" style="'+V({x:78,y:92,w:74,hh:hero?19:25,c:night?'#d3e1f6':'#f5f9ff'})+'"></div>';
    break;
  case 'fog':
    h+=(night?'':'')+cloudBank(P,[[26,22,hero?44:52,0],[72,26,hero?50:58,0]],night?'n':'g')+fogBands(P,hero?5:4);
    break;
  }
  return h;
}
function sizeMode(el,o){if(o.size&&o.size!=='auto')return o.size;var w=el.clientWidth,h=el.clientHeight;return(w*h>420000||h>=360)?'hero':'chip'}
function tierOf(t){return t==='off'||t==='lite'?t:'full'}
function mount(host,o){
  injectStyle();
  o=o||{};var root=doc.createElement('div'),ro=null,cur={},api={root:root,count:0};
  root.setAttribute('aria-hidden','true');host.appendChild(root);
  function unit(){var hh=root.clientHeight||host.clientHeight||100;root.style.setProperty('--u',(hh/100).toFixed(3)+'px')}
  function render(){
    var tier=tierOf(cur.tier),size=sizeMode(host,cur),c=cur.condition||'clear',night=cur.isDay===false||cur.isDay===0;
    var P={r:rng(c.length*977+(night?131:7)+(size==='hero'?5:0)),night:night,hero:size==='hero',lite:tier!=='full',k:({1:.6,2:1,3:1.5})[cur.intensity||2]||1};
    root.className='wx wx-k-'+c+'-'+(night?'n':'d')+(tier==='off'?' wx-still wx-lite':tier==='lite'?' wx-lite':'')+(cur.scrim===false?' wx-noscrim':'')+(cur.force?' wx-force':'');
    unit();root.innerHTML=build(c,night,P);api.count=root.getElementsByTagName('*').length;api.tier=tier;api.size=size;
  }
  api.set=function(n){for(var k in n)cur[k]=n[k];render();return api};
  api.destroy=function(){if(ro)ro.disconnect();if(root.parentNode)root.parentNode.removeChild(root)};
  if(window.ResizeObserver){var last=0;ro=new ResizeObserver(function(){var hh=root.clientHeight;if(hh&&Math.abs(hh-last)>1){last=hh;unit()}});ro.observe(host)}
  return api.set({condition:o.condition,isDay:o.isDay,tier:o.tier,size:o.size,intensity:o.intensity,scrim:o.scrim,force:o.force});
}
export { mount as mountScene };
export const CONDITIONS = ['clear','partly','cloudy','rain','storm','snow','fog'];
