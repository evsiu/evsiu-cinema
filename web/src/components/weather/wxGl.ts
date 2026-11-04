// @ts-nocheck
// Renderer A: one WebGL1 fragment shader, SDF cartoon weather scene. Original code, no third-party art.
// SDF helper formulas (sdCircle-style distance functions, smooth-min) follow Inigo Quilez, iquilezles.org/articles/distfunctions2d.
import { FLASH_GLSL } from './wxFlash';
const g:any = globalThis;

var FS=[
'#ifdef GL_FRAGMENT_PRECISION_HIGH','precision highp float;','#else','precision mediump float;','#endif',
'uniform vec2 u_res;uniform float u_ph,u_sc;',
'uniform vec4 u_a;', // cover, cloudY, fog, rain
'uniform vec4 u_b;', // snow, bolt, sun, moon
'uniform vec4 u_c;', // stars, full(1/0), still(1/0), day
'uniform vec3 u_skyT,u_skyB,u_clT,u_clB,u_clL,u_clO,u_gnd,u_fogc;',
'const float TAU=6.2831853;float ph,px,SC;bool FULL;',
'float hash2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}',
'float cov(float d){return smoothstep(px,-px,d);}',
'float sdBox(vec2 p,vec2 b,float r){vec2 d=abs(p)-b+r;return length(max(d,0.))+min(max(d.x,d.y),0.)-r;}',
'float sdSeg(vec2 p,vec2 a,vec2 b){vec2 pa=p-a,ba=b-a;return length(pa-ba*clamp(dot(pa,ba)/dot(ba,ba),0.,1.));}',
'float sdUneven(vec2 p,float r1,float r2,float h){p.x=abs(p.x);float b=(r1-r2)/h,a=sqrt(1.-b*b),k=dot(p,vec2(-b,a));',
' if(k<0.)return length(p)-r1;if(k>a*h)return length(p-vec2(0.,h))-r2;return dot(p,vec2(a,b))-r1;}',
'float sdStar5(vec2 p,float r,float rf){const vec2 k1=vec2(.809017,-.587785);const vec2 k2=vec2(-.809017,-.587785);',
' p.x=abs(p.x);p-=2.*max(dot(k1,p),0.)*k1;p-=2.*max(dot(k2,p),0.)*k2;p.x=abs(p.x);p.y-=r;',
' vec2 ba=rf*vec2(-k1.y,k1.x)-vec2(0.,1.);float h=clamp(dot(p,ba)/dot(ba,ba),0.,r);return length(p-ba*h)*sign(p.y*ba.x-p.x*ba.y);}',
'void pe(vec2 p,vec2 a,vec2 b,inout float d,inout float s){vec2 e=b-a,w=p-a,q=w-e*clamp(dot(w,e)/dot(e,e),0.,1.);d=min(d,dot(q,q));',
' bvec3 c=bvec3(p.y>=a.y,p.y<b.y,e.x*w.y>e.y*w.x);if(all(c)||all(not(c)))s=-s;}',
'float sdBolt(vec2 p){vec2 v0=vec2(-.1,1.),v1=vec2(.55,1.),v2=vec2(.18,.3),v3=vec2(.58,.3),v4=vec2(-.42,-1.),v5=vec2(-.1,0.),v6=vec2(-.52,0.);',
' float d=dot(p-v0,p-v0),s=1.;pe(p,v0,v1,d,s);pe(p,v1,v2,d,s);pe(p,v2,v3,d,s);pe(p,v3,v4,d,s);pe(p,v4,v5,d,s);pe(p,v5,v6,d,s);pe(p,v6,v0,d,s);return s*sqrt(d);}',
// ---- stars
'vec3 stars(vec3 col,vec2 p,float W_y,float a){float cs=.17;vec2 id=floor(p/cs),f=p/cs-id-.5;float h=hash2(id);if(h<.6)return col;',
' float yf=p.y/W_y;if(yf<.3)return col;vec2 off=vec2(hash2(id+7.1),hash2(id+3.3))-.5;',
' float tw=.5+.5*sin(TAU*(ph*(1.+floor(h*3.))+h*13.));float r=(.011+.016*hash2(id+1.7))*(.7+.5*tw);',
' float d=sdStar5((f-off*.5)*cs,r,.42);return mix(col,vec3(1.,.93,.6),cov(d)*a*(.55+.45*tw)*smoothstep(.3,.55,yf));}',
// ---- sun
'vec3 sun(vec3 col,vec2 p,vec2 c,float v){vec2 d=p-c;float r=length(d);float bre=sin(TAU*ph*2.);float R=.135*(.55+.45*v)*(1.+.02*bre);',
' if(FULL)col+=vec3(1.,.74,.28)*.3*v*exp(-r*4.2)*(1.+.1*bre);',
' float ang=atan(d.y,d.x)-TAU*ph/12.;float sec=TAU/12.;float s=mod(ang+sec*.5,sec)-sec*.5;vec2 q=r*vec2(cos(s),sin(s));',
' float dr=sdSeg(q,vec2(R*1.5,0.),vec2(R*2.+.012*bre,0.))-.0125*(.5+.5*v);col=mix(col,vec3(1.,.77,.2),cov(dr)*v);',
' float dc=r-R;vec3 cc=mix(vec3(1.,.9,.42),vec3(1.,.64,.14),smoothstep(-R,R,-(d.x*.5)+(-d.y)*.8+R*.2));',
' cc=mix(cc,vec3(.98,.55,.08),smoothstep(-px*2.5-.007,-.007,dc)*.9);',
' cc=mix(cc,vec3(1.,.96,.7),cov(length(d-vec2(-R*.35,R*.4))-R*.28)*.55);',
' return mix(col,cc,cov(dc)*v);}',
// ---- moon
'vec3 moon(vec3 col,vec2 p,vec2 c,float v){vec2 d=p-c;float sw=.07*sin(TAU*ph);d=mat2(cos(sw),-sin(sw),sin(sw),cos(sw))*d;float R=.125*(.6+.4*v);',
' if(FULL)col+=vec3(.55,.7,1.)*.22*v*exp(-length(d)*5.);',
' float dm=max(length(d)-R,-(length(d-vec2(R*.62,R*.34))-R*.84));',
' vec3 mc=mix(vec3(.62,.79,.93),vec3(.95,.98,1.),smoothstep(-R,R,d.y*.6-d.x*.7+R*.5));',
' mc=mix(mc,vec3(.5,.68,.86),smoothstep(-px*2.5-.006,-.006,dm)*.8);return mix(col,mc,cov(dm)*v);}',
// ---- clouds
'float cSDF(vec2 q){float d=sdBox(q-vec2(0.,-.02),vec2(.82,.16),.16);d=min(d,length(q-vec2(-.48,.14))-.3);',
' d=min(d,length(q-vec2(.02,.24))-.42);return min(d,length(q-vec2(.52,.1))-.27);}',
'vec3 cloud(vec3 col,vec2 p,vec2 c,float s,float a,float far){if(a<.01)return col;vec2 q=(p-c)/s;',
' if(abs(q.x)>1.1||q.y>.75||q.y<-.3)return col;float d=cSDF(q)*s;if(d>px*2.)return col;',
' vec3 top=mix(u_clT,u_skyB,far),bot=mix(u_clB,u_skyB,far),lip=mix(u_clL,u_skyB,far),ol=mix(u_clO,u_skyB,far);',
' vec3 c0=mix(bot,top,smoothstep(-.15,.55,q.y));',
' c0=mix(lip,c0,cov(cSDF(q-vec2(0.,.12))*s));',
' if(FULL)c0=mix(c0,mix(top,vec3(1.),.35),(1.-cov(cSDF(q+vec2(.1,-.1))*s))*cov(d+.02)*.5*step(.1,q.y));',
' float ow=.011+.004*s;c0=mix(c0,ol,(cov(d)-cov(d+ow))*.9);return mix(col,c0,cov(d)*a);}',
'vec3 clouds(vec3 col,vec2 p,vec2 W,float lay){float cover=u_a.x,cy=u_a.y,s=sin(TAU*ph);',
' float Wd=lay<.5?2.3:3.1;vec2 q=vec2(mod(p.x-ph*Wd,Wd),p.y);float far=lay<.5?.22:0.;',
' float g1,g2;vec2 yy;',
' if(lay<.5){g1=smoothstep(.45,.75,cover);g2=smoothstep(.04,.34,cover);',
'  col=cloud(col,q,vec2(Wd*.3,W.y*mix(.52,.74,cy)+.012*s),.36*(.7+.3*g1),g1,far);',
'  col=cloud(col,q,vec2(Wd*.73,W.y*mix(.40,.78,cy)-.012*s),.40*(.7+.3*g2),g2,far);}',
' else{g1=smoothstep(.3,.6,cover);g2=smoothstep(.62,.92,cover);',
'  col=cloud(col,q,vec2(Wd*.3,W.y*mix(.25,.64,cy)-.01*s),.45*(.7+.3*g1),g1,0.);',
'  col=cloud(col,q,vec2(Wd*.76,W.y*mix(.17,.57,cy)+.01*s),.37*(.7+.3*g2),g2,0.);}',
' return col;}',
// ---- rain
'vec3 rainLayer(vec3 col,vec2 p,float seed,float colw,float R,float dens,float k0){float amt=u_a.w*dens;if(amt<.01)return col;',
' const float sl=.16;float u=p.x+sl*p.y,id=floor(u/colw),h=hash2(vec2(id,seed));float al=smoothstep(0.,.15,amt-h);if(al<=0.)return col;',
' float lane=hash2(vec2(id+13.,seed)),k=k0+floor(lane*3.)*2.,f=fract(ph*k+lane*7.);',
' float top=.74/SC,gl=.075/SC,fall=.86,xc=(id+.25+.5*hash2(vec2(id,seed+5.)))*colw;',
' vec3 dc=mix(vec3(.62,.8,1.),vec3(.3,.58,1.),u_c.w);',
' if(f<fall){float y=top-(f/fall)*(top-gl);vec2 q=p-vec2(xc-sl*y,y);const vec2 ax=vec2(.15617,.98773);q=vec2(dot(q,vec2(ax.y,-ax.x)),dot(q,ax));',
'  float d=sdUneven(q,R,R*.32,R*2.6);vec3 c=mix(dc*.72,dc,smoothstep(-R,R,q.x*-1.+q.y*.3));',
'  c=mix(c,vec3(1.),cov(length((q-vec2(-.35*R,.25*R))*vec2(2.2,1.))-.3*R)*.65);return mix(col,c,cov(d)*al*smoothstep(top,top-.08,y));}',
' float age=(f-fall)/(1.-fall);vec2 q=(p-vec2(xc-sl*gl,gl))*vec2(1.,2.8);float rs=R*(.9+3.4*age);',
' float d=abs(length(q)-rs)-R*.3*(1.-.6*age);return mix(col,vec3(.85,.93,1.),cov(d)*(1.-age)*al*.85);}',
// ---- snow
'float flake(vec2 q,float R){float a=atan(q.y,q.x),sc=TAU/6.,s=mod(a+sc*.5,sc)-sc*.5,r=length(q);vec2 v=r*vec2(cos(s),abs(sin(s)));',
' return min(sdSeg(v,vec2(0.),vec2(R,0.))-R*.16,sdSeg(v,vec2(R*.5,0.),vec2(R*.82,R*.3))-R*.13);}',
'vec3 snowLayer(vec3 col,vec2 p,float seed,float cs,float R,float dens,float k0){float amt=u_b.x*dens;if(amt<.01)return col;',
' float top=.95/SC,bot=.06/SC;',
' float fx=p.x/cs,nb=fract(fx)>.5?1.:-1.;for(int j=0;j<2;j++){float id=floor(fx)+(j==0?0.:nb),h=hash2(vec2(id,seed));float al=smoothstep(0.,.15,amt-h);',
'  if(al>0.){float k=k0+floor(h*2.),f=fract(ph*k+h*5.),y=top-f*(top-bot),sw=sin(TAU*(ph*(2.+floor(h*2.))+h*9.));',
'   float x=(id+.5+.35*(hash2(vec2(id+3.,seed))-.5))*cs+.035*sw;vec2 q=p-vec2(x,y);if(dot(q,q)<R*R*3.){float a=TAU*ph*(h>.5?1.:-1.)/3.;q=mat2(cos(a),-sin(a),sin(a),cos(a))*q;',
'   float d=flake(q,R*(.8+.5*hash2(vec2(id,seed+9.))));float v=al*smoothstep(0.,.12/SC,y-bot)*smoothstep(top,top-.1,y);',
'   col=mix(col,vec3(.97,.985,1.),cov(d)*v);}}}',
' return col;}',
// ---- fog
'vec3 fogBands(vec3 col,vec2 p,vec2 W){float a=u_a.z;if(a<.01)return col;',
' col=mix(col,u_fogc,a*.5*smoothstep(.75,.0,p.y*SC));',
' for(int i=0;i<5;i++){float fi=float(i),y=W.y*(.09+.1*fi)+.01*sin(TAU*(ph+fi*.3)),L=.8+.25*sin(fi*2.3+1.),xc=W.x*(.15+.7*fract(fi*.37+.1))+.32*sin(TAU*(ph+fi*.2))*(.6+.4*mod(fi,2.));',
'  float hh=.05+.015*mod(fi,2.),d=(length((p-vec2(xc,y))/vec2(L,hh))-1.)*hh;col=mix(col,u_fogc,smoothstep(.035,-.035,d)*a*(.36+.07*fi));}',
' return col;}',
// ---- lightning
FLASH_GLSL[0],
FLASH_GLSL[1],
'vec3 bolt(vec3 col,vec2 p,vec2 W,float env){if(env<.02)return col;float x=(flash(.27)>=flash(.69)?.5:.36)*W.x;if(u_c.z>.5)x=.5*W.x;',
' vec2 c=vec2(x,.46*W.y);float sz=.2;vec2 q=(p-c)/sz;float d=sdBolt(q)*sz;',
' col+=vec3(1.,.82,.35)*.3*env*exp(-max(d,0.)*13.);',
' vec3 bc=mix(vec3(1.,.7,.15),vec3(1.,.96,.55),smoothstep(-.5,.9,q.y));bc=mix(bc,vec3(1.,.99,.85),smoothstep(-px*2.-.008,-.008,d));',
' return mix(col,bc,cov(d)*smoothstep(.04,.3,env));}',
// ---- ground hills
'vec3 hills(vec3 col,vec2 p,float snowy,float rainy){vec2 f=p*SC;float pxs=px*SC;',
' float t2=.115+.022*sin(f.x*2.3+1.2)+.012*sin(f.x*5.1+.4);float t1=.07+.02*sin(f.x*3.1+.7)+.012*sin(f.x*7.3+2.);',
' vec3 g1=u_gnd,g2=mix(u_gnd,u_skyB,.35);',
' col=mix(col,g2,smoothstep(pxs,-pxs,f.y-t2));',
' vec3 gc=g1*(1.-.12*smoothstep(0.,.07,t1-f.y));',
' gc=mix(gc,vec3(1.),.35*snowy*smoothstep(pxs*3.,0.,abs(f.y-t1+.01)));',
' gc+=rainy*vec3(.35,.5,.7)*.3*smoothstep(pxs*2.,0.,abs(f.y-t1+.006));',
' return mix(col,gc,smoothstep(pxs,-pxs,f.y-t1));}',
'void main(){float A=u_res.x/u_res.y;SC=u_sc;vec2 W=vec2(A,1.)/SC;vec2 p=gl_FragCoord.xy/(u_res.y*SC);px=1./(u_res.y*SC);ph=u_ph;FULL=u_c.y>.5;',
' vec3 col=mix(u_skyB,u_skyT,smoothstep(0.,1.,p.y/W.y));',
'#ifdef F_STARS','col=stars(col,p,W.y,u_c.x);','#endif',
'#ifdef F_SUN','col=sun(col,p,vec2(.78*W.x,.66*W.y),u_b.z);','#endif',
'#ifdef F_MOON','col=moon(col,p,vec2(.78*W.x,.64*W.y),u_b.w);','#endif',
' col=hills(col,p,u_b.x,u_a.w);',
'#ifdef F_RAIN','if(FULL)col=rainLayer(col,p,1.,.075,.0165,.8,7.);','#endif',
'#ifdef F_SNOW','if(FULL)col=snowLayer(col,p,1.,.13,.02,.9,1.);','#endif',
' col=clouds(col,p,W,0.);',
'#ifdef F_RAIN','col=rainLayer(col,p,2.,.105,.025,FULL?.65:.5,9.);','#endif',
'#ifdef F_SNOW','col=snowLayer(col,p,2.,.18,.032,FULL?.75:.6,2.);','#endif',
' float env=0.;',
'#ifdef F_BOLT','env=boltEnv()*u_b.y;if(env>.02)col=bolt(col,p,W,env);','#endif',
' col=clouds(col,p,W,1.);',
'#ifdef F_FOG','col=fogBands(col,p,W);','#endif',
' col+=vec3(.32,.36,.55)*env*.3;',
' gl_FragColor=vec4(col+(hash2(gl_FragCoord.xy)-.5)/255.,1.);}'
].join('\n');
var VS='attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
function R(){
  var gl,progs={},cur=null,U=null,onLostCb,cv,self={},vs,buf,aloc;
  function sh(t,src){var o=gl.createShader(t);gl.shaderSource(o,src);gl.compileShader(o);if(!gl.getShaderParameter(o,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(o));return o}
  // only the features that are on (amount > .01) are compiled in: a clear sky never pays for rain, snow, fog or lightning code
  function mask(v){return (v[8]>.01?1:0)|(v[6]>.01?2:0)|(v[7]>.01?4:0)|(v[3]>.01?8:0)|(v[4]>.01?16:0)|(v[2]>.01?32:0)|(v[5]>.01?64:0)}
  self.mask=mask;
  function prog(m){
    if(progs[m])return progs[m];
    var d='',n=['STARS','SUN','MOON','RAIN','SNOW','FOG','BOLT'],i;for(i=0;i<7;i++)if(m&(1<<i))d+='#define F_'+n[i]+'\n';
    var p=gl.createProgram();gl.attachShader(p,vs);gl.attachShader(p,sh(gl.FRAGMENT_SHADER,d+(g.WX_FS||FS)));gl.linkProgram(p);
    if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
    var u={};['u_res','u_ph','u_sc','u_a','u_b','u_c','u_skyT','u_skyB','u_clT','u_clB','u_clL','u_clO','u_gnd','u_fogc'].forEach(function(k){u[k]=gl.getUniformLocation(p,k)});
    return progs[m]={p:p,u:u};
  }
  self.warm=function(v){if(gl&&!gl.isContextLost())prog(mask(v))};
  self.init=function(canvas,lost,restore,o){
    cv=canvas;onLostCb=lost;
    gl=canvas.getContext('webgl',{antialias:false,alpha:false,depth:false,stencil:false,preserveDrawingBuffer:!!g.WX_PRESERVE,powerPreference:'low-power'})||canvas.getContext('experimental-webgl');
    if(!gl)return false;
    // software GL (SwiftShader, llvmpipe, blocklisted GPU) is slower than Canvas2D for this shader: refuse it so the caller degrades to the 2D renderer
    var dx=gl.getExtension('WEBGL_debug_renderer_info');self.gpu=dx?String(gl.getParameter(dx.UNMASKED_RENDERER_WEBGL)):'';
    if(!(o&&o.allowSoftware)&&/swiftshader|llvmpipe|software|basic render/i.test(self.gpu)){gl=null;return false}
    canvas.addEventListener('webglcontextlost',function(e){e.preventDefault();if(onLostCb)onLostCb()},false);
    vs=sh(gl.VERTEX_SHADER,VS);buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    return true;
  };
  self.draw=function(v,ph,q){
    if(gl.isContextLost())return;
    var P=prog(q.mask!=null?q.mask:mask(v));if(P!==cur){cur=P;U=P.u;gl.useProgram(P.p);aloc=gl.getAttribLocation(P.p,'a');gl.enableVertexAttribArray(aloc);gl.vertexAttribPointer(aloc,2,gl.FLOAT,false,0,0)}
    gl.viewport(0,0,q.w,q.h);
    gl.uniform2f(U.u_res,q.w,q.h);gl.uniform1f(U.u_ph,ph);gl.uniform1f(U.u_sc,q.sc);
    gl.uniform4f(U.u_a,v[0],v[1],v[2],v[3]);gl.uniform4f(U.u_b,v[4],v[5],v[6],v[7]);gl.uniform4f(U.u_c,v[8],q.full?1:0,q.still?1:0,v[9]);
    gl.uniform3f(U.u_skyT,v[10],v[11],v[12]);gl.uniform3f(U.u_skyB,v[13],v[14],v[15]);gl.uniform3f(U.u_clT,v[16],v[17],v[18]);gl.uniform3f(U.u_clB,v[19],v[20],v[21]);
    gl.uniform3f(U.u_clL,v[22],v[23],v[24]);gl.uniform3f(U.u_clO,v[25],v[26],v[27]);gl.uniform3f(U.u_gnd,v[28],v[29],v[30]);gl.uniform3f(U.u_fogc,v[31],v[32],v[33]);
    gl.drawArrays(gl.TRIANGLES,0,3);
  };
  self.destroy=function(){try{var e=gl.getExtension('WEBGL_lose_context');if(e)e.loseContext()}catch(x){}};
  return self;
}

export {R as glRenderer,FS as GL_FS};
