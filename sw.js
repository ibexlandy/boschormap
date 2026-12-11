/* BoschorMap – Service-Worker (Scope /boschormap/). Eigene Cache-Namen «boschormap-…»;
   es werden ausschliesslich eigene Caches gelöscht, nie die von IbexMap auf derselben Herkunft. */
const V="10.1",APP="boschormap-app-v"+V,VIEW="boschormap-view",SHARE="boschormap-share",MAXVIEW=4000;
const SHELL=["./","index.html","app.css","core.js","map.js","gpx.js","app.js","tours.js","offline.js","sync.js","admin.js","check.js","wxhour.js","bg.js","boot.js",
  "manifest.webmanifest","icon-192.png","icon-512.png","icon-maskable-512.png","favicon.png","apple-touch-icon.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(APP).then(c=>Promise.all(SHELL.map(u=>fetch(u,{cache:"no-store"}).then(r=>{if(r.ok)return c.put(new URL(u,self.registration.scope).href,r);}).catch(()=>{})))).then(()=>self.skipWaiting()));});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith("boschormap-")&&n!==APP&&n!==VIEW&&n!==SHARE).map(n=>caches.delete(n)))).then(()=>self.clients.claim()));});
/* ---------- Aktualisieren im Hintergrund (Chrome/Android, installierte App): Lawinenbulletin und Wetterprognose ----------
   Android bestimmt selbst, wann (etwa alle 6–12 Stunden, nur mit Netz). Gleicher Abruf-Code wie in der App (bg.js). */
try{importScripts("bg.js");}catch(e){}
function swDB(){return new Promise((res,rej)=>{const r=indexedDB.open("boschormap");r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);r.onupgradeneeded=()=>{try{r.transaction.abort();}catch(e){}};});}
async function swMetaGet(id,d){try{const db=await swDB();return await new Promise(res=>{const q=db.transaction("meta").objectStore("meta").get(id);q.onsuccess=()=>res(q.result?q.result.v:d);q.onerror=()=>res(d);});}catch(e){return d;}}
async function swMetaSet(id,v){const db=await swDB();return new Promise((res,rej)=>{const tx=db.transaction("meta","readwrite");tx.objectStore("meta").put({id,v});tx.oncomplete=()=>res();tx.onerror=()=>rej(tx.error);});}
async function bgUpdate(){const log=[];let ok=0;
  try{const f=await bgBulletin();await swMetaSet("slf",{t:Date.now(),f});ok++;}catch(e){log.push("Bulletin: "+e.message);}
  try{await bgWeather(swMetaGet,swMetaSet);ok++;}catch(e){log.push("Wetter: "+e.message);}
  await swMetaSet("bgcond",{t:Date.now(),ok,log}).catch(()=>{});}
self.addEventListener("periodicsync",e=>{if(e.tag==="bm-cond")e.waitUntil(bgUpdate());});
/* Offline-Kacheln liegen in IndexedDB «boschormap-tiles» (sicher vor dem Aufräumen anderer Apps) */
let tdbP=null;
function tdb(){if(!tdbP)tdbP=new Promise((res,rej)=>{const r=indexedDB.open("boschormap-tiles",1);r.onupgradeneeded=()=>{const d=r.result;
  if(!d.objectStoreNames.contains("regions"))d.createObjectStore("regions",{keyPath:"id"});if(!d.objectStoreNames.contains("tiles"))d.createObjectStore("tiles",{keyPath:"k"});if(!d.objectStoreNames.contains("names"))d.createObjectStore("names",{keyPath:"id"});};
  r.onsuccess=()=>{const d=r.result;d.onversionchange=()=>{d.close();tdbP=null;};res(d);};r.onerror=()=>{tdbP=null;rej(r.error);};});return tdbP;}
async function offTile(k){try{const d=await tdb();return await new Promise(res=>{const q=d.transaction("tiles").objectStore("tiles").get(k);q.onsuccess=()=>res(q.result||null);q.onerror=()=>res(null);});}catch(e){return null;}}
let putN=0;async function trim(){if(++putN%50)return;const c=await caches.open(VIEW);const k=await c.keys();for(let i=0;i<k.length-MAXVIEW;i++)await c.delete(k[i]);}
async function tile(req,u){const m=u.pathname.match(/^\/1\.0\.0\/([^/]+)\/default\/[^/]+\/3857\/(\d+)\/(\d+)\/(\d+)\.(\w+)$/);
  if(m){const t=await offTile(`${m[1]}/${m[2]}/${m[3]}/${m[4]}`);if(t&&t.b)return new Response(t.b,{headers:{"Content-Type":t.b.type||(m[5]==="png"?"image/png":"image/jpeg")}});}
  const c=await caches.open(VIEW);const hit=await c.match(req.url);if(hit)return hit;
  try{const r=await fetch(req.url,{mode:"cors",credentials:"omit"});if(r.ok){c.put(req.url,r.clone());trim();}return r;}catch(e){return Response.error();}}
const appHit=async u=>{try{return await (await caches.open(APP)).match(u);}catch(e){return undefined;}};
/* «Teilen an BoschorMap» (Android): Dateien zwischenspeichern, dann die App öffnen */
async function shareIn(req){try{const fd=await req.formData();const c=await caches.open(SHARE);let n=0;
    const all=[];for(const [k,v] of fd.entries())if(v&&typeof v!=="string")all.push(v);
    for(const f of all){if(!f.size)continue;n++;
      await c.put(new URL("./share/"+Date.now()+"-"+n,self.registration.scope).href,new Response(f,{headers:{"Content-Type":f.type||"application/octet-stream","x-name":encodeURIComponent(f.name||"datei"),"x-mod":String(f.lastModified||Date.now())}}));}
    const t=[fd.get("title"),fd.get("text"),fd.get("url")].filter(x=>x&&typeof x==="string").join(" ");
    if(t)await c.put(new URL("./share/text-"+Date.now(),self.registration.scope).href,new Response(t,{headers:{"Content-Type":"text/plain","x-name":"text"}}));}catch(err){}
  return Response.redirect(new URL("./?share=1",self.registration.scope).href,303);}
self.addEventListener("fetch",e=>{const req=e.request;
  if(req.method==="POST"&&new URL(req.url).pathname.endsWith("/share-target")){e.respondWith(shareIn(req));return;}
  if(req.method!=="GET")return;const u=new URL(req.url);
  if(u.hostname==="wmts.geo.admin.ch"){if(req.cache==="no-store")return;e.respondWith(tile(req,u));return;}
  if(u.origin!==location.origin||!u.href.startsWith(self.registration.scope))return;
  /* App-Dateien: sofort aus dem Speicher, im Hintergrund frisch holen (neue Versionen kommen über ein neues sw.js) */
  const key=u.origin+u.pathname;const isNav=req.mode==="navigate";
  if(req.cache==="no-store"||req.cache==="reload"){e.respondWith(fetch(req).catch(()=>appHit(key).then(m=>m||Response.error())));return;}
  const net=fetch(key,{cache:"no-cache",credentials:"same-origin"}).then(async r=>{if(r.ok&&!r.redirected){const c=await caches.open(APP);await c.put(key,r.clone());}return r;});
  e.respondWith((async()=>{const hit=await appHit(key)||(isNav?await appHit(self.registration.scope):undefined);if(hit){e.waitUntil(net.catch(()=>{}));return hit;}
    try{return await net;}catch(err){return (await appHit(self.registration.scope))||Response.error();}})());});
