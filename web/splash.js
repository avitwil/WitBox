// The intro film on the splash screen: plays once, falls back to the still logo, and tells the app when it is over
// (window.__intro). A file of its own so that the page carries no inline script (Content-Security-Policy: script-src 'self').
(function(){var s=document.getElementById('splash');if(!s)return;var v=s.querySelector('video'),done,fin;
window.__intro=new Promise(function(r){done=r});
function end(){if(fin)return;fin=1;done()}
function still(){if(fin||s.classList.contains('still'))return;s.classList.add('still');try{v.pause()}catch(e){}setTimeout(end,4700)}
if(!v||!v.canPlayType||matchMedia('(prefers-reduced-motion:reduce)').matches){still();return}
v.addEventListener('ended',end);v.addEventListener('error',still);
var last=v.querySelector('source:last-of-type');if(last)last.addEventListener('error',still);
var p;try{p=v.play()}catch(e){still()}if(p&&p.catch)p.catch(still);
setTimeout(function(){if(!(v.currentTime>0))still()},3500);
setTimeout(end,15000);
s.addEventListener('click',end)})()
