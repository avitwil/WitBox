// The WitUI gallery page (ui-gallery.html). A file of its own so that the page carries no inline script.
const q=new URLSearchParams(location.search); let lang=q.get('lang')||'he', only=q.get('only');
if(q.get('theme'))document.documentElement.dataset.theme=q.get('theme');
// ?answer=<base64url of a whole chat answer>: draws that one answer the way the chat does (text + interface blocks), for checking what a bot wrote
function one(){const b=q.get('answer').replace(/-/g,'+').replace(/_/g,'/');const text=new TextDecoder().decode(Uint8Array.from(atob(b),c=>c.charCodeAt(0)));lang=q.get('lang')||(/[\u0590-\u05ff]/.test(text)?'he':'en');
 document.documentElement.lang=lang;document.documentElement.dir=lang==='he'?'rtl':'ltr';document.querySelector('.top').remove();const g=document.getElementById('g');g.style.display='block';g.style.maxWidth=(q.get('w')||'600')+'px';
 const box=document.createElement('div');box.className='ex';box.id='answer';let i=0;const re=/```ui[^\n]*\n([\s\S]*?)(```|$)/g;let m;const txt=(t)=>{t=t.trim();if(!t)return;const d=document.createElement('div');d.dir='auto';d.style.whiteSpace='pre-wrap';d.style.margin='8px 2px';d.textContent=t;box.append(d);};
 while((m=re.exec(text))){txt(text.slice(i,m.index));const el=WitUI.render(m[1],{dir:lang==='he'?'rtl':'ltr',lang,onAction:()=>{}});el.style.margin='8px 0';box.append(el);i=m.index+m[0].length;}txt(text.slice(i));g.append(box);document.title='ready';}
function draw(){if(q.get('answer'))return one();document.documentElement.lang=lang;document.documentElement.dir=lang==='he'?'rtl':'ltr';const g=document.getElementById('g');g.replaceChildren();
 let list=EXAMPLES.filter(e=>e.lang===lang&&(!only||only.split(',').includes(e.id)));if(only)list.sort((x,y)=>only.split(',').indexOf(x.id)-only.split(',').indexOf(y.id));document.getElementById('n').textContent=list.length+' examples';
 for(const ex of list){const box=document.createElement('div');box.className='ex';box.id='ex-'+ex.id;const h=document.createElement('h3');h.textContent=ex.id+' · '+ex.title;box.append(h);
  box.append(WitUI.render(ex.src,{fresh:true,data:ex.data,dir:lang==='he'?'rtl':'ltr',onAction:a=>{const l=document.getElementById('log');l.textContent=a.type+': '+a.value;l.style.display='block';clearTimeout(l.t);l.t=setTimeout(()=>l.style.display='none',2600);}}));
  const d=document.createElement('details');d.innerHTML='<summary>source</summary>';const pre=document.createElement('pre');pre.textContent=ex.src;d.append(pre);box.append(d);g.append(box);}}
if(q.get('clean')){const st=document.createElement('style');st.textContent='.top,.ex>h3,.ex details{display:none!important}body{padding:26px}.g{gap:22px;grid-template-columns:repeat('+(q.get('cols')||3)+',1fr)}';document.head.append(st);}
document.getElementById('th').onclick=()=>{const r=document.documentElement;r.dataset.theme=r.dataset.theme==='light'?'dark':'light';};
document.getElementById('lg').onclick=()=>{lang=lang==='he'?'en':'he';draw();};draw();
