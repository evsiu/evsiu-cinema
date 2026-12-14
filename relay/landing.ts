// The page a short party link opens (https://<relay>/<code>). It runs in the friend's browser: derives the link's id and
// key from the code, fetches the sealed invite, opens it, says whose party and which title, and sends the friend on to
// their own evsiu Media (the address is asked once and remembered in this browser), whose join page takes it from there.
// No sign-in, no account: the link itself is the invite.

export const LANDING_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const landingHtml = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>Watch party</title>
<style>
:root{color-scheme:dark;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","Segoe UI Variable Display","Segoe UI",Inter,Roboto,sans-serif;font-weight:300}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;color:#f5f5f7;
background:radial-gradient(120% 90% at 20% 0%,#2a3550 0%,transparent 55%),radial-gradient(100% 80% at 100% 100%,#3a2440 0%,transparent 55%),#07080c}
.card{width:min(440px,100%);padding:32px 28px;border-radius:28px;text-align:center;
background:linear-gradient(180deg,rgba(255,255,255,.10),rgba(255,255,255,.04));backdrop-filter:blur(30px) saturate(160%);-webkit-backdrop-filter:blur(30px) saturate(160%);
box-shadow:inset 0 1px 0 rgba(255,255,255,.18),0 24px 60px rgba(0,0,0,.45)}
.eyebrow{margin:0 0 6px;font-size:15px;letter-spacing:.02em;color:rgba(245,245,247,.7)}
h1{margin:0 0 22px;font-size:30px;font-weight:300;line-height:1.15;letter-spacing:-.01em}
p.note{margin:14px 0 0;font-size:14px;line-height:1.45;color:rgba(245,245,247,.62)}
input{width:100%;padding:14px 16px;border-radius:14px;border:0;outline:0;font:inherit;font-size:16px;color:#f5f5f7;background:rgba(255,255,255,.09);box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}
input:focus{background:rgba(255,255,255,.14)}
button{width:100%;margin-top:12px;padding:14px 18px;border-radius:999px;border:0;font:inherit;font-size:17px;font-weight:400;cursor:pointer;color:#0b0b0f;background:rgba(255,255,255,.92)}
button.quiet{color:#f5f5f7;background:rgba(255,255,255,.1)}
button:focus-visible{outline:0;box-shadow:0 0 0 3px rgba(255,255,255,.35)}
.hide{display:none}
</style></head>
<body><main class="card" id="card">
<p class="eyebrow" id="who">Watch party</p>
<h1 id="what">Opening the invite…</h1>
<form id="ask" class="hide" autocomplete="on">
<input id="home" name="url" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="Your evsiu Media address" aria-label="Your evsiu Media address">
<button type="submit" id="go">Join</button>
<p class="note">The address you open evsiu Media at, like 192.168.1.20:8095. This browser remembers it.</p>
</form>
<div id="known" class="hide">
<button type="button" id="join">Join</button>
<button type="button" class="quiet" id="change">Use another server</button>
<p class="note" id="where"></p>
</div>
<p class="note hide" id="err"></p>
</main>
<script>
(async function(){
  var $=function(i){return document.getElementById(i)};
  var KEY='evsiu.home';
  function fail(t){$('what').textContent='This party link has ended';$('err').textContent=t;$('err').classList.remove('hide');$('ask').classList.add('hide');$('known').classList.add('hide')}
  function b64u(b){var s='';for(var i=0;i<b.length;i++)s+=String.fromCharCode(b[i]);return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')}
  function unb64u(s){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),function(c){return c.charCodeAt(0)})}
  async function sha(t){return new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(t)))}
  var code=(location.pathname.replace(/^\\/+|\\/+$/g,'')||location.hash.slice(1));
  if(!/^[A-Za-z0-9_-]{12}$/.test(code))return fail('Ask for a new link.');
  history.replaceState(null,'','/'+code);
  var long,inv;
  try{
    var id=b64u((await sha('evsiu-link-id:'+code)).subarray(0,16));
    var raw=await sha('evsiu-link-key:'+code);
    var r=await fetch('/link/'+id,{cache:'no-store'});
    if(!r.ok)return fail('Ask for a new link.');
    var e=await r.json();
    var b=unb64u(e.c);
    var key=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['decrypt']);
    var pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:b.subarray(0,12),additionalData:new TextEncoder().encode('evsiu-link-1:'+id)},key,b.subarray(12));
    long=new TextDecoder().decode(pt);
    var m=/^evsiu-party-1\\.([A-Za-z0-9_-]+)$/.exec(long);
    inv=JSON.parse(new TextDecoder().decode(unb64u(m[1])));
    if(!inv||inv.x<Date.now())return fail('Ask for a new link.');
  }catch(_){return fail('Ask for a new link.')}
  var t=inv.t||{};
  $('who').textContent=String(inv.h||'Someone').slice(0,32)+'\\u2019s watch party';
  $('what').textContent=String(t.name||'').slice(0,200)+(t.kind==='show'&&t.season!=null?' \\u00b7 S'+t.season+' E'+t.episode:'');
  document.title=$('who').textContent;
  function norm(v){v=String(v||'').trim();if(!v)return null;if(!/^https?:\\/\\//i.test(v))v='http://'+v;try{var u=new URL(v);if(!/^https?:$/.test(u.protocol)||!u.hostname)return null;return u.origin}catch(_){return null}}
  function go(home){location.href=home+'/together/join#'+long}
  var saved=null;try{saved=norm(localStorage.getItem(KEY))}catch(_){}
  function ask(){$('known').classList.add('hide');$('ask').classList.remove('hide');$('home').value=saved?saved.replace(/^http:\\/\\//,''):'';$('home').focus()}
  if(saved){$('where').textContent=saved.replace(/^https?:\\/\\//,'');$('known').classList.remove('hide');$('join').focus()}else ask();
  $('join').onclick=function(){go(saved)};
  $('change').onclick=ask;
  $('ask').onsubmit=function(ev){ev.preventDefault();var h=norm($('home').value);if(!h){$('home').focus();return}try{localStorage.setItem(KEY,h)}catch(_){}go(h)};
})();
</script></body></html>`;
