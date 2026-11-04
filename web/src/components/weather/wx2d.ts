// @ts-nocheck
// Renderer C: Canvas2D twin of the GL scene (same state vector, same 8 s loop). Original code.
import { FLASH, flashPulse } from './wxFlash';
const g:any = globalThis;

var TAU=Math.PI*2;
function hash(x,y){var s=Math.sin(x*127.1+y*311.7)*43758.5453;return s-Math.floor(s)}
function sm(a,b,x){var t=Math.min(1,Math.max(0,(x-a)/(b-a)));return t*t*(3-2*t)}
function rgb(v,i,a){return 'rgba('+Math.round(v[i]*255)+','+Math.round(v[i+1]*255)+','+Math.round(v[i+2]*255)+','+(a==null?1:a)+')'}
function mixc(v,i,w,j,t){var o=[];for(var k=0;k<3;k++)o.push(Math.round((v[i+k]*(1-t)+w[j+k]*t)*255));return 'rgb('+o+')'}
function R(){
  var cx,self={};
  function cloudPath(c){c.beginPath();c.moveTo(-.66,-.18);c.lineTo(.66,-.18);c.arc(.66,-.02,.16,-Math.PI/2,Math.PI/2,true);c.closePath();
    c.moveTo(-.48+.3,.14);c.arc(-.48,.14,.3,0,TAU);c.moveTo(.02+.42,.24);c.arc(.02,.24,.42,0,TAU);c.moveTo(.52+.27,.1);c.arc(.52,.1,.27,0,TAU);
    c.moveTo(-.66,-.18);c.arc(-.66,-.02,.16,Math.PI/2*-1,Math.PI/2*-1+0.0001,false);}
  function cloudP(c){ // union via subpaths of circles + capsule (nonzero fill)
    c.beginPath();c.arc(-.66,-.02,.16,0,TAU);c.moveTo(-.66,-.18);c.lineTo(.66,-.18);c.lineTo(.66,.14);c.lineTo(-.66,.14);c.closePath();c.moveTo(.82,-.02);c.arc(.66,-.02,.16,0,TAU);
    c.moveTo(-.18,.14);c.arc(-.48,.14,.3,0,TAU);c.moveTo(.44,.24);c.arc(.02,.24,.42,0,TAU);c.moveTo(.79,.1);c.arc(.52,.1,.27,0,TAU)}
  function cloud(c,v,x,y,s,a,far,lite){
    if(a<.01)return;c.save();c.translate(x,y);c.scale(s,s);c.globalAlpha=a;
    var ol=mixc(v,25,v,13,far),lip=mixc(v,22,v,13,far),top=mixc(v,16,v,13,far),bot=mixc(v,19,v,13,far);
    cloudP(c);c.lineWidth=.03;c.lineJoin='round';c.strokeStyle=ol;c.stroke();
    c.save();cloudP(c);c.clip();c.fillStyle=lip;c.fillRect(-1.2,-.3,2.4,1);
    var gr=c.createLinearGradient(0,-.15,0,.6);gr.addColorStop(0,bot);gr.addColorStop(1,top);c.translate(0,.12);cloudP(c);c.fillStyle=gr;c.fill();c.restore();
    c.restore();
  }
  function star(c,x,y,r,a){c.globalAlpha=a;c.beginPath();for(var i=0;i<10;i++){var rr=i%2?r*.42:r,an=Math.PI/2+i*Math.PI/5;c.lineTo(x+Math.cos(an)*rr,y+Math.sin(an)*rr)}c.closePath();c.fill()}
  function drop(c,x,y,r,ang,col){c.save();c.translate(x,y);c.rotate(-ang);var r2=r*.32,h=r*2.6,b=(r-r2)/h,a=Math.sqrt(1-b*b),f=Math.atan2(b,a);
    c.beginPath();c.moveTo(r*a,r*b);c.lineTo(r2*a,h+r2*b);c.arc(0,h,r2,f,Math.PI-f);c.lineTo(-r*a,r*b);c.arc(0,0,r,Math.PI-f,TAU+f);c.closePath();c.fillStyle=col;c.fill();
    c.fillStyle='rgba(255,255,255,.65)';c.beginPath();c.ellipse(-.35*r,.25*r,.14*r,.3*r,0,0,TAU);c.fill();c.restore()}
  self.init=function(canvas){cx=canvas.getContext('2d');return !!cx};
  self.draw=function(v,ph,q){
    var c=cx,w=q.w,h=q.h,S=h*q.sc,Wx=w/S,Wy=h/S,full=q.full,s1=Math.sin(TAU*ph),i,k;
    c.setTransform(1,0,0,1,0,0);c.globalAlpha=1;
    var gr=c.createLinearGradient(0,0,0,h);gr.addColorStop(0,rgb(v,10));gr.addColorStop(1,rgb(v,13));c.fillStyle=gr;c.fillRect(0,0,w,h);
    c.setTransform(S,0,0,-S,0,h);
    var cover=v[0],cy=v[1],fog=v[2],rain=v[3],snow=v[4],bolt=v[5],sun=v[6],moon=v[7],stars=v[8],day=v[9];
    if(stars>.01){c.fillStyle='#fde68a';var cs=.17,nx=Math.ceil(Wx/cs),ny=Math.ceil(Wy/cs);
      for(var ix=0;ix<nx;ix++)for(var iy=0;iy<ny;iy++){var hh=hash(ix,iy);if(hh<.6)continue;var yf=(iy+.5)*cs/Wy;if(yf<.3)continue;
        var tw=.5+.5*Math.sin(TAU*(ph*(1+Math.floor(hh*3))+hh*13));star(c,(ix+.5+(hash(ix+7.1,iy)-.5)*.5)*cs,(iy+.5+(hash(ix,iy+3.3)-.5)*.5)*cs,(.011+.016*hash(ix+1.7,iy))*(.7+.5*tw)*1.4,stars*(.55+.45*tw)*sm(.3,.55,yf))}c.globalAlpha=1}
    if(sun>.01){var sx=.78*Wx,sy=.66*Wy,bre=Math.sin(TAU*ph*2),Rr=.135*(.55+.45*sun)*(1+.02*bre);
      if(full){var rg=c.createRadialGradient(sx,sy,0,sx,sy,.6);rg.addColorStop(0,'rgba(255,190,70,'+.35*sun+')');rg.addColorStop(1,'rgba(255,190,70,0)');c.fillStyle=rg;c.fillRect(sx-.7,sy-.7,1.4,1.4)}
      c.globalAlpha=sun;c.strokeStyle='#ffc533';c.lineCap='round';c.lineWidth=.025*(.5+.5*sun);c.beginPath();
      for(i=0;i<12;i++){var an=i*TAU/12+TAU*ph/12;c.moveTo(sx+Math.cos(an)*Rr*1.5,sy+Math.sin(an)*Rr*1.5);c.lineTo(sx+Math.cos(an)*(Rr*2+.012*bre),sy+Math.sin(an)*(Rr*2+.012*bre))}c.stroke();
      var cg=c.createLinearGradient(sx-Rr,sy+Rr,sx+Rr*.6,sy-Rr);cg.addColorStop(0,'#ffa324');cg.addColorStop(1,'#ffe46b');c.fillStyle=cg;c.beginPath();c.arc(sx,sy,Rr,0,TAU);c.fill();c.lineWidth=.012;c.strokeStyle='#fb8c14';c.stroke();
      c.fillStyle='rgba(255,245,180,.6)';c.beginPath();c.arc(sx-Rr*.35,sy+Rr*.4,Rr*.28,0,TAU);c.fill();c.globalAlpha=1}
    if(moon>.01){var mx=.78*Wx,my=.64*Wy,Rm=.125*(.6+.4*moon);c.save();c.translate(mx,my);c.rotate(.07*s1);c.globalAlpha=moon;
      if(full){var mg=c.createRadialGradient(0,0,0,0,0,.5);mg.addColorStop(0,'rgba(140,180,255,.3)');mg.addColorStop(1,'rgba(140,180,255,0)');c.fillStyle=mg;c.fillRect(-.6,-.6,1.2,1.2)}
      c.beginPath();c.rect(-1,-1,2,2);c.moveTo(Rm*.62+Rm*.84,Rm*.34);c.arc(Rm*.62,Rm*.34,Rm*.84,0,TAU);c.clip('evenodd');c.beginPath();c.arc(0,0,Rm,0,TAU);var m2=c.createLinearGradient(-Rm,-Rm,Rm,Rm);m2.addColorStop(0,'#f2f9ff');m2.addColorStop(1,'#9fcbe6');c.fillStyle=m2;c.fill();c.restore();c.globalAlpha=1}
    // hills
    c.save();c.setTransform(h,0,0,-h,0,h);var f=S/h;
    function hill(top,col){c.beginPath();c.moveTo(0,0);for(var x=0;x<=w/h+.02;x+=.02)c.lineTo(x,top(x));c.lineTo(w/h+.02,0);c.closePath();c.fillStyle=col;c.fill()}
    hill(function(x){return .115+.022*Math.sin(x*2.3+1.2)+.012*Math.sin(x*5.1+.4)},mixc(v,28,v,13,.35));
    hill(function(x){return .07+.02*Math.sin(x*3.1+.7)+.012*Math.sin(x*7.3+2)},rgb(v,28));c.restore();
    function rainL(seed,colw,r,dens,k0){var amt=rain*dens;if(amt<.01)return;var sl=.16,top=.74/q.sc,gl=.075/q.sc,id0=Math.floor(-sl*top/colw),id1=Math.ceil((Wx+sl*gl)/colw);
      var dc=day>.5?'rgb(77,148,255)':'rgb(158,204,255)';
      for(var id=id0;id<=id1;id++){var hh=hash(id,seed),al=sm(0,.15,amt-hh);if(al<=0)continue;var lane=hash(id+13,seed),kk=k0+Math.floor(lane*3)*2,fr=(ph*kk+lane*7)%1,xc=(id+.25+.5*hash(id,seed+5))*colw;
        if(fr<.86){var y=top-(fr/.86)*(top-gl);c.globalAlpha=al*sm(top,top-.08,y);drop(c,xc-sl*y,y,r,Math.atan(sl),dc)}
        else{var a=(fr-.86)/.14;c.globalAlpha=(1-a)*al*.85;c.strokeStyle='#d9ecff';c.lineWidth=r*.4;c.beginPath();c.ellipse(xc-sl*gl,gl,r*(.9+3.4*a),r*(.9+3.4*a)/2.8,0,0,TAU);c.stroke()}}
      c.globalAlpha=1}
    function snowL(seed,cs,r,dens,k0){var amt=snow*dens;if(amt<.01)return;var top=.95/q.sc,bot=.06/q.sc;c.strokeStyle='#f6faff';c.lineCap='round';
      for(var id=0;id<Wx/cs+1;id++){var hh=hash(id,seed),al=sm(0,.15,amt-hh);if(al<=0)continue;var kk=k0+Math.floor(hh*2),fr=(ph*kk+hh*5)%1,y=top-fr*(top-bot),sw=Math.sin(TAU*(ph*(2+Math.floor(hh*2))+hh*9)),x=(id+.5+.35*(hash(id+3,seed)-.5))*cs+.035*sw,R2=r*(.8+.5*hash(id,seed+9));
        c.globalAlpha=al*sm(0,.12/q.sc,y-bot)*sm(top,top-.1,y);c.lineWidth=R2*.32;c.beginPath();var a0=TAU*ph*(hh>.5?1:-1)/3;
        for(k=0;k<6;k++){var an=a0+k*TAU/6;c.moveTo(x,y);c.lineTo(x+Math.cos(an)*R2,y+Math.sin(an)*R2)}c.stroke()}
      c.globalAlpha=1}
    function clouds(lay){var Wd=lay<1?2.3:3.1,far=lay<1?.22:0,sh=((ph*Wd)%Wd),n=Math.ceil(Wx/Wd)+2,j,defs;
      defs=lay<1?[[.3,.52,.74,.36,sm(.45,.75,cover),s1*.012],[.73,.4,.78,.4,sm(.04,.34,cover),-s1*.012]]:[[.3,.25,.64,.45,sm(.3,.6,cover),-s1*.01],[.76,.17,.57,.37,sm(.62,.92,cover),s1*.01]];
      for(j=-1;j<n;j++)for(k=0;k<2;k++){var d=defs[k];cloud(c,v,j*Wd+sh+d[0]*Wd,Wy*(d[1]+(d[2]-d[1])*cy)+d[5],d[3]*(.7+.3*d[4]),d[4],far)}}
    if(full){rainL(1,.075,.0165,.8,7);snowL(1,.13,.02,.9,1)}
    clouds(0);rainL(2,.105,.025,full?.65:.5,9);snowL(2,.18,.032,full?.75:.6,2);
    // bolt
    var env=0;var e1=flashPulse(FLASH.at[0],ph),e2=flashPulse(FLASH.at[1],ph);env=q.still?.85:(q.full?Math.max(e1,e2):0);env*=bolt;
    if(env>.02){var bx=(q.still||e1>=e2?.5:.36)*Wx,by=.46*Wy,sz=.2;c.save();c.translate(bx,by);c.scale(sz,sz);c.globalAlpha=sm(.04,.3,env);
      var P=[[-.1,1],[.55,1],[.18,.3],[.58,.3],[-.42,-1],[-.1,0],[-.52,0]];c.beginPath();for(i=0;i<7;i++)c.lineTo(P[i][0],P[i][1]);c.closePath();
      var bg=c.createLinearGradient(0,-1,0,1);bg.addColorStop(0,'#ffb42b');bg.addColorStop(1,'#fff08c');c.fillStyle=bg;c.shadowColor='rgba(255,210,90,.8)';c.shadowBlur=full?20:0;c.fill();c.shadowBlur=0;c.lineWidth=.06;c.strokeStyle='#fffbd2';c.lineJoin='round';c.stroke();c.restore();c.globalAlpha=1}
    clouds(1);
    if(fog>.01){var fc=rgb(v,31);c.save();for(i=0;i<5;i++){var yy=Wy*(.09+.1*i)+.01*Math.sin(TAU*(ph+i*.3)),L=.8+.25*Math.sin(i*2.3+1),xc=Wx*(.15+.7*((i*.37+.1)%1))+.32*Math.sin(TAU*(ph+i*.2))*(.6+.4*(i%2)),hh=.05+.015*(i%2);
      c.save();c.translate(xc,yy);c.scale(L,hh);var fg=c.createRadialGradient(0,0,0,0,0,1.6);fg.addColorStop(0,rgb(v,31,fog*(.36+.07*i)));fg.addColorStop(.62,rgb(v,31,fog*(.36+.07*i)*.9));fg.addColorStop(1,rgb(v,31,0));c.fillStyle=fg;c.beginPath();c.arc(0,0,1.6,0,TAU);c.fill();c.restore()}c.restore()}
    if(env>.02&&!q.still){c.setTransform(1,0,0,1,0,0);c.fillStyle='rgba(82,92,140,'+(env*FLASH.wash)+')';c.fillRect(0,0,w,h)}
  };
  return self;
}

export {R as canvas2dRenderer};
