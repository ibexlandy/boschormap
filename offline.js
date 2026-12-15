/* BoschorMap – Offline-Regionen (Kacheln in IndexedDB), Ortsnamen, Lawinenbulletin (SLF), Wetter (MeteoSchweiz) */
"use strict";
const LIM_KM2=3000,LIM_TILES=150000,WARN_TILES=30000,TPS=60,ZMIN_OFF=8;let stFree=null;
function storeFree(){try{navigator.storage.estimate().then(e=>{stFree=e.quota?Math.max(0,e.quota-(e.usage||0))/1048576:null;});}catch(e){}}
let regionSel=null,dl=null;

/* ---------- Kacheln eines Ausschnitts ---------- */
function tileRange(b,z){const n=1<<z;const x0=Math.floor(BMap.lonX(b[1])*n),x1=Math.floor(BMap.lonX(b[3])*n),y0=Math.floor(BMap.latY(b[2])*n),y1=Math.floor(BMap.latY(b[0])*n);return [x0,x1,y0,y1];}
function regionLayers(r){const out=[];for(const k of r.bases||[]){const b=BASES[k];if(b)out.push({id:b.id,f:b.f,max:Math.min(b.max,r.zmax),kb:b.kb});}
  for(const k of r.ovs||[]){const o=OVERLAYS[k];if(o)for(const id of o.ids)out.push({id,f:"png",max:Math.min(o.max,r.zmax),min:Math.max(ZMIN_OFF,Math.min(o.from,r.zmax)),kb:o.kb});}return out;}
/* Vieleck: Kachel (x,y) gehört dazu, wenn ihr Mittelpunkt im Vieleck liegt oder näher als eine halbe Kachel-Diagonale an einer Kante */
function polyTest(poly,z){const n=1<<z;const P=poly.map(q=>[BMap.lonX(q[1])*n,BMap.latY(q[0])*n]);const R2=0.5;
  return (x,y)=>{const cx=x+.5,cy=y+.5;let ins=false;for(let i=0,j=P.length-1;i<P.length;j=i++){const [xi,yi]=P[i],[xj,yj]=P[j];
    if(((yi>cy)!==(yj>cy))&&cx<(xj-xi)*(cy-yi)/(yj-yi)+xi)ins=!ins;
    const dx=xj-xi,dy=yj-yi,L=dx*dx+dy*dy;let t=L?((cx-xi)*dx+(cy-yi)*dy)/L:0;t=t<0?0:t>1?1:t;const ex=xi+t*dx-cx,ey=yi+t*dy-cy;if(ex*ex+ey*ey<=R2)return true;}return ins;};}
/* Streifen entlang einer Route: Kachel gehört dazu, wenn ihre Mitte näher als buf Meter (+ halbe Kachel) an der Linie liegt */
function lineTest(line,z,buf){const n=1<<z;const P=line.map(q=>[BMap.lonX(q[1])*n,BMap.latY(q[0])*n]);const mpt=40075016*Math.cos(line[0][0]*RAD)/n,R=buf/mpt+0.71,R2=R*R;
  return (x,y)=>{const cx=x+.5,cy=y+.5;for(let i=1;i<P.length;i++){const [xi,yi]=P[i-1],[xj,yj]=P[i];const dx=xj-xi,dy=yj-yi,L=dx*dx+dy*dy;let t=L?((cx-xi)*dx+(cy-yi)*dy)/L:0;t=t<0?0:t>1?1:t;const ex=xi+t*dx-cx,ey=yi+t*dy-cy;if(ex*ex+ey*ey<=R2)return true;}return false;};}
function* zoomTiles(r,z){const [x0,x1,y0,y1]=tileRange(r.bbox,z);const f=r.line&&r.line.length>1?lineTest(r.line,z,r.buf||800):r.poly&&r.poly.length>2?polyTest(r.poly,z):null;
  for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)if(!f||f(x,y))yield [x,y];}
function zoomCount(r,z){if(!(r.poly&&r.poly.length>2)){const [x0,x1,y0,y1]=tileRange(r.bbox,z);return (x1-x0+1)*(y1-y0+1);}let c=0;for(const _ of zoomTiles(r,z))c++;return c;}
function regionCount(r){let n=0,kb=0;const zc={};for(const L of regionLayers(r))for(let z=L.min||ZMIN_OFF;z<=L.max;z++){const c=zc[z]??(zc[z]=zoomCount(r,z));n+=c;kb+=c*(z<12?L.kb*0.8:L.kb);}return {n,mb:kb/1024};}
function* regionKeys(r){for(const L of regionLayers(r))for(let z=L.min||ZMIN_OFF;z<=L.max;z++)for(const [x,y] of zoomTiles(r,z))
  yield {k:`${L.id}/${z}/${x}/${y}`,u:layerUrl(L.id,L.f).replace("{z}",z).replace("{x}",x).replace("{y}",y)};}
function polyBBox(P){return [Math.min(...P.map(q=>q[0])),Math.min(...P.map(q=>q[1])),Math.max(...P.map(q=>q[0])),Math.max(...P.map(q=>q[1]))];}
function polyKm2(P){const la=P.reduce((a,q)=>a+q[0],0)/P.length,kx=111.32*Math.cos(la*RAD),ky=110.57;let A=0;for(let i=0,j=P.length-1;i<P.length;j=i++)A+=(P[j][1]*kx)*(P[i][0]*ky)-(P[i][1]*kx)*(P[j][0]*ky);return Math.abs(A)/2;}
const regionKm2=r=>r.line&&r.line.length>1?r.line.reduce((a,q,i)=>i?a+distM(r.line[i-1][0],r.line[i-1][1],q[0],q[1]):0,0)/1000*2*(r.buf||800)/1000:r.poly&&r.poly.length>2?polyKm2(r.poly):areaKm2(r.bbox);
const areaKm2=b=>distM(b[0],b[1],b[0],b[3])/1000*distM(b[0],b[1],b[2],b[1])/1000;

/* ---------- Liste der Regionen und Download-Warteschlange ---------- */
/* Übersichtskarte der ganzen Schweiz (grober Umriss mit Rand), ohne die Grössengrenze normaler Regionen */
const CH_POLY=[[46.13,5.93],[46.45,6.03],[46.80,6.38],[47.08,6.88],[47.37,6.98],[47.52,7.48],[47.62,7.53],[47.62,8.20],[47.72,8.48],[47.84,8.65],[47.74,9.05],[47.62,9.62],[47.52,9.72],[47.20,9.57],[47.06,9.62],[46.97,10.17],[46.87,10.52],[46.53,10.52],[46.43,10.22],[46.23,10.17],[46.33,9.95],[46.43,9.45],[46.28,9.30],[45.80,9.00],[46.03,8.78],[46.08,8.45],[45.96,8.00],[45.90,7.68],[45.88,7.03],[46.03,6.83],[46.18,6.78],[46.38,6.73],[46.18,6.08]];
function chRegion(zmax){return {special:"ch",name:"Übersicht Schweiz",bbox:polyBBox(CH_POLY),poly:CH_POLY,bases:["lk"],ovs:[],zmax};}
function chPanel(){const c14=regionCount(chRegion(14)),c15=regionCount(chRegion(15));
  return {title:"Übersichtskarte Schweiz",icon:`<svg><use href="#i-layers"/></svg>`,half:true,html:`<p class="muted" style="margin:0 0 10px">Landeskarte der ganzen Schweiz als Grundkarte, damit offline nirgends ein leeres Gebiet ist. Für Touren lädst du die Gebiete wie bisher als Regionen in voller Detailstufe. Am besten im WLAN, App dabei offen lassen.</p>
    <div class="btns" style="flex-direction:column;align-items:stretch">
     <button class="btn pri" data-chz="14">bis Zoom 14 (etwa 1:100'000) · ca. ${fmtN(Math.round(c14.mb))} MB · ${durTxt(c14.n)}</button>
     <button class="btn" data-chz="15">bis Zoom 15 (etwa 1:50'000) · ca. ${fmtN(Math.round(c15.mb))} MB · ${durTxt(c15.n)}</button></div>`,
    after(P){$$("[data-chz]",P).forEach(b=>b.onclick=async()=>{if(!navigator.onLine)return toast("Kein Internet");const c=regionCount(chRegion(+b.dataset.chz));
      if(stFree!=null&&c.mb>stFree*0.9)return toast(`Zu wenig Speicher frei (ca. ${fmtN(Math.round(stFree))} MB)`,5000);
      const r=Object.assign(chRegion(+b.dataset.chz),{id:uid(),state:"wait",done:0,bytes:0,created:Date.now(),noNames:true});r.total=c.n;await put("regions",r,await tdb());toast("Download gestartet");pumpQueue();replacePanel(regionsPanel);});}};}
async function regionsPanel(){const R=(await getAll("regions",await tdb())).sort((a,b)=>(a.created||0)-(b.created||0));
  const st={done:["erledigt","st-done"],run:["läuft","st-run"],wait:["kommt noch","st-wait"],paused:["angehalten","st-wait"],err:["unterbrochen","st-err"],names:["läuft (Namen)","st-run"]};
  let est="";try{const e=await navigator.storage.estimate();est=`Belegt insgesamt: ${MB(e.usage||0)} von ca. ${MB(e.quota||0)}`;}catch(e){}
  /* Aufräumen: Regionen von Touren, die erledigt («gemacht») oder gelöscht sind */
  const tOf=r=>r.tour?S.tours.find(t=>t.id===r.tour):null,old=R.filter(r=>r.tour&&(!tOf(r)||tOf(r).del||tOf(r).status==="gemacht")),oldMB=old.reduce((a,r)=>a+(r.bytes||0),0),allB=R.reduce((a,r)=>a+(r.bytes||0),0);
  return {title:"Offline-Regionen",icon:`<svg><use href="#i-down"/></svg>`,html:`
   <p class="muted">Gespeicherte swisstopo-Karten (und gewählte Ebenen) sind auch ohne Netz da. Grenzen pro Region: ${fmtN(LIM_KM2)} km² und ${fmtN(LIM_TILES)} Kacheln.</p>
   <button class="btn pri full" id="rNew"><svg><use href="#i-plus"/></svg>Neue Region auf der Karte wählen</button>
   ${R.some(r=>r.special==="ch")?"":`<button class="btn full" id="rCH" style="margin-top:8px"><svg><use href="#i-layers"/></svg>Übersichtskarte ganze Schweiz</button>`}
   <div class="card" style="margin-top:10px">${R.length?R.map(r=>{const s=st[r.state]||st.wait;const pct=r.total?Math.round((r.done||0)/r.total*100):0;
     return `<div class="q"><div class="grow"><b>${esc(r.name)}</b> <small class="${s[1]}">${s[0]}</small>${old.includes(r)?` <small class="st-wait">${tOf(r)&&!tOf(r).del?"Tour erledigt":"Tour gelöscht"}</small>`:""}<br><small class="muted">${(r.bases||[]).map(k=>BASES[k].n).concat((r.ovs||[]).filter(k=>OVERLAYS[k]).map(k=>OVERLAYS[k].n)).join(", ")} · bis Zoom ${r.zmax} · ${fmtN(r.done||0)} / ${fmtN(r.total||0)} Kacheln · ${MB(r.bytes||0)}${r.names?` · ${fmtN(r.names)} Namen`:""}${r.fail?` · ${r.fail} fehlten`:""}</small>
       ${r.state!=="done"?`<div class="pbar"><i style="width:${pct}%"></i></div>`:""}</div>
      <div class="btns" style="flex-direction:column;gap:4px">${r.state==="run"||r.state==="names"?`<button class="btn sm" data-pause="${r.id}">Anhalten</button>`:r.state!=="done"?`<button class="btn sm pri" data-go="${r.id}">Fortsetzen</button>`:""}
       <button class="btn sm" data-show="${r.id}">Zeigen</button><button class="btn sm red" data-del="${r.id}">Löschen</button></div></div>`;}).join(""):`<div class="muted">Noch keine Regionen gespeichert.</div>`}</div>
   ${R.length?`<div class="card"><h3>Speicher</h3><div class="q"><span class="grow">Offline-Regionen zusammen</span><b>${MB(allB)}</b></div>${R.slice().sort((a,b)=>(b.bytes||0)-(a.bytes||0)).slice(0,3).map(r=>`<div class="q"><span class="grow muted">${esc(r.name)}</span><span>${MB(r.bytes||0)}</span></div>`).join("")}
     ${old.length?`<button class="btn full" id="rClean" style="margin-top:8px"><svg><use href="#i-trash"/></svg>Aufräumen: ${old.length} Tour-Region${old.length>1?"en":""} (${MB(oldMB)}) löschen</button><p class="muted small">Regionen von erledigten oder gelöschten Touren. Kartenteile, die auch zu anderen Regionen gehören, bleiben.</p>`:`<p class="muted small">Nichts aufzuräumen – keine Regionen von erledigten oder gelöschten Touren.</p>`}</div>`:""}
   <p class="muted small">${est}</p>`,
   after(P){$("#rNew",P).onclick=startRegionSelect;if($("#rCH",P))$("#rCH",P).onclick=()=>openPanel(chPanel,{half:true});
     $$("[data-go]",P).forEach(b=>b.onclick=()=>resumeRegion(b.dataset.go));$$("[data-pause]",P).forEach(b=>b.onclick=()=>{if(dl)dl.stop=true;});
     $$("[data-show]",P).forEach(b=>b.onclick=async()=>{const r=R.find(x=>x.id===b.dataset.show);closePanel();map.fitBounds(r.bbox,30);if(r.poly){S._rpoly=r.poly;map.addDrawer(drawRegionPoly);setTimeout(()=>{S._rpoly=null;map.removeDrawer(drawRegionPoly);},4000);}else{showFrame(r.bbox);setTimeout(hideFrame,4000);}});
     if($("#rClean",P))$("#rClean",P).onclick=async()=>{if(!confirm(`${old.length} Tour-Region${old.length>1?"en":""} löschen (${MB(oldMB)})?`))return;for(const r of old){if(dl&&dl.id===r.id)dl.stop=true;await deleteRegion(r,true);}toast(`${old.length} Region${old.length>1?"en":""} gelöscht, ${MB(oldMB)} frei`,3000);offIndSoon();refreshPanel();};
     $$("[data-del]",P).forEach(b=>b.onclick=async()=>{const r=R.find(x=>x.id===b.dataset.del);if(!confirm(`Region «${r.name}» auf diesem Gerät löschen?`))return;if(dl&&dl.id===r.id)dl.stop=true;await deleteRegion(r);refreshPanel();});}};}

/* ---------- Ausschnitt wählen (Rahmen mit vier Griffen) ---------- */
let frameEl=null,frameHandles=[];
function showFrame(b){hideFrame();frameEl=document.createElement("div");frameEl.className="fframe";$("#map").appendChild(frameEl);const upd=()=>{if(!frameEl)return;const a=map.project(b[2],b[1]),c=map.project(b[0],b[3]);
  Object.assign(frameEl.style,{left:a.x+"px",top:a.y+"px",width:(c.x-a.x)+"px",height:(c.y-a.y)+"px"});};frameEl._u=upd;frameEl._b=b;map.on("move",upd);upd();}
function hideFrame(){if(frameEl){map.off("move",frameEl._u);frameEl.remove();frameEl=null;}frameHandles.forEach(h=>map.removeMarker(h));frameHandles=[];}
function startRegionSelect(){if(planState)return toast("Zuerst die Planung beenden");storeFree();closePanel();const bb=map.getBounds();const dy=(bb[2]-bb[0])*0.18,dx=(bb[3]-bb[1])*0.15;
  regionSel={shape:"rect",rb:[bb[0]+dy,bb[1]+dx,bb[2]-dy,bb[3]-dx],poly:[],pmk:[],b:null,bases:["lk"],ovs:Object.keys(viewPrefs().ov||{}).filter(k=>viewPrefs().ov[k]&&OVERLAYS[k]),zmax:17};regionSel.b=regionSel.rb.slice();
  if(map.z<10)toast("Tipp: zuerst näher an das Gebiet zoomen",3500);
  map.on("markerdrag",onHandleDrag);map.on("markerclick",onPolyMkClick);map.addDrawer(drawRegionPoly);setRegionShape("rect");}
function regionSelR(){const rs=regionSel;return {bbox:rs.b,poly:rs.shape==="poly"?rs.poly:null,bases:rs.bases,ovs:rs.ovs,zmax:rs.zmax};}
function setRegionShape(sh){const rs=regionSel;rs.shape=sh;hideFrame();rs.pmk.forEach(m=>map.removeMarker(m));rs.pmk=[];
  if(sh==="rect"){rs.b=rs.rb.slice();showFrame(rs.b);const b=rs.b;
    const mk=(i)=>{const pos=[[b[2],b[1]],[b[2],b[3]],[b[0],b[3]],[b[0],b[1]]][i];const h=map.addMarker({lat:pos[0],lon:pos[1],anchor:[0,0],drag:true,z:80,html:`<div class="hdl"></div>`});h.corner=i;return h;};
    frameHandles=[0,1,2,3].map(mk);}
  else{rs.poly.forEach((q,i)=>rs.pmk.push(polyMk(q,i)));polyUpd();}
  modebar(`<div class="rsrow"><button class="chip${sh==="rect"?" on":""}" data-rsh="rect">Rechteck</button><button class="chip${sh==="poly"?" on":""}" data-rsh="poly">Freie Form</button><span class="rsbt">${sh==="poly"?`<button class="btn sm ic" id="rsU" title="Letzten Punkt entfernen" aria-label="Letzten Punkt entfernen"><svg><use href="#i-undo"/></svg></button>`:""}<button class="btn sm ic" id="rsX" title="Abbrechen" aria-label="Abbrechen"><svg><use href="#i-close"/></svg></button><button class="btn sm pri" id="rsOk">Weiter</button></span></div>
   <div class="rstx"><b>${sh==="rect"?"Ecken ziehen, um den Ausschnitt zu wählen":"Punkte rund um das Gebiet antippen"}</b> <small class="muted" id="rsEst"></small>${sh==="poly"?`<br><small class="muted">Punkt ziehen = verschieben · antippen = entfernen</small>`:""}</div>`);
  $$("[data-rsh]").forEach(b=>b.onclick=()=>{if(b.dataset.rsh!==rs.shape)setRegionShape(b.dataset.rsh);});
  if($("#rsU"))$("#rsU").onclick=polyUndo;
  $("#rsX").onclick=endRegionSelect;$("#rsOk").onclick=()=>{if(rs.shape==="poly"&&rs.poly.length<3)return toast("Mindestens 3 Punkte setzen");openPanel(regionFormPanel,{half:true});};regionSelEst();map.render();}
function polyMk(q,i){const m=map.addMarker({lat:q[0],lon:q[1],anchor:[0,0],drag:true,z:80,html:`<div class="hdl sm"></div>`});m.pv=q;return m;}
function polyUpd(){const rs=regionSel;if(!rs)return;rs.b=rs.poly.length?polyBBox(rs.poly):rs.rb.slice();map.render();clearTimeout(rs._t);rs._t=setTimeout(()=>{const el=$("#rfEst");if(el)el.innerHTML=regionEstHTML();regionSelEst();},120);}
function polyClick(e){const rs=regionSel,P=rs.poly,q=[e.lat,e.lon];let at=P.length;
  if(P.length>=3){let best=Infinity;const d=(a,b)=>distM(a[0],a[1],b[0],b[1]);for(let k=0;k<P.length;k++){const a=P[k],b=P[(k+1)%P.length];const c=d(a,q)+d(q,b)-d(a,b);if(c<best){best=c;at=k+1;}}}
  P.splice(at,0,q);rs.pmk.splice(at,0,polyMk(q,at));(rs.hist||(rs.hist=[])).push(q);polyUpd();}
function polyRemove(q){const rs=regionSel,k=rs.poly.indexOf(q);if(k<0)return;rs.poly.splice(k,1);map.removeMarker(rs.pmk[k]);rs.pmk.splice(k,1);rs.hist=(rs.hist||[]).filter(x=>x!==q);polyUpd();}
function polyUndo(){const rs=regionSel;const q=(rs.hist||[]).pop()||rs.poly[rs.poly.length-1];if(q)polyRemove(q);}
function onPolyMkClick(e){if(regionSel&&regionSel.shape==="poly"&&e.marker.pv)polyRemove(e.marker.pv);}
function drawRegionPoly(c,m){const P=regionSel&&regionSel.shape==="poly"?regionSel.poly:S._rpoly;if(!P||P.length<2)return;c.beginPath();P.forEach((q,i)=>{const p=m.project(q[0],q[1]);i?c.lineTo(p.x,p.y):c.moveTo(p.x,p.y);});
  if(P.length>2){c.closePath();c.fillStyle="rgba(200,16,46,.10)";c.fill();}c.lineWidth=3;c.lineJoin="round";c.strokeStyle="#c8102e";c.stroke();}
function regionSelEst(){const el=$("#rsEst");if(!el||!regionSel)return;if(regionSel.shape==="poly"&&regionSel.poly.length<3){el.textContent=`${regionSel.poly.length} von mind. 3 Punkten`;return;}const r=regionSelR();const c=regionCount(r);const a=regionKm2(r);
  const bad=a>LIM_KM2||c.n>LIM_TILES||(stFree!=null&&c.mb>stFree*0.9);el.innerHTML=`${fmtN(a)} km² · ca. ${fmtN(c.mb)} MB · ${durTxt(c.n)}${bad?' · <span style="color:var(--rot)">zu gross</span>':""}`;}
function durTxt(n){const m=Math.max(1,Math.round(n/TPS/60));return m<60?`ca. ${m} min`:`ca. ${(m/60).toFixed(1)} h`;}
function onHandleDrag(e){if(!regionSel)return;if(e.marker.pv){const q=e.marker.pv;q[0]=e.lat;q[1]=e.lon;polyUpd();return;}if(e.marker.corner==null)return;const b=regionSel.b,i=e.marker.corner;
  if(i===0){b[2]=e.lat;b[1]=e.lon;}else if(i===1){b[2]=e.lat;b[3]=e.lon;}else if(i===2){b[0]=e.lat;b[3]=e.lon;}else{b[0]=e.lat;b[1]=e.lon;}
  if(b[0]>b[2])[b[0],b[2]]=[b[2],b[0]];if(b[1]>b[3])[b[1],b[3]]=[b[3],b[1]];regionSel.rb=b.slice();
  const pos=[[b[2],b[1]],[b[2],b[3]],[b[0],b[3]],[b[0],b[1]]];frameHandles.forEach((h,k)=>{if(h!==e.marker)map.moveMarker(h,pos[k][0],pos[k][1]);});frameEl._u();
  clearTimeout(regionSel._t);regionSel._t=setTimeout(()=>{const el=$("#rfEst");if(el)el.innerHTML=regionEstHTML();regionSelEst();},120);}
function endRegionSelect(){map.off("markerdrag",onHandleDrag);map.off("markerclick",onPolyMkClick);map.removeDrawer(drawRegionPoly);hideFrame();if(regionSel)regionSel.pmk.forEach(m=>map.removeMarker(m));regionSel=null;modebar(null);closePanel();}
function regionEstHTML(){const r=regionSelR();const c=regionCount(r);const a=regionKm2(r);
  const full=stFree!=null&&c.mb>stFree*0.9;const bad=a>LIM_KM2||c.n>LIM_TILES||full;setTimeout(regionSelEst,0);regionSel.ok=!bad&&(r.bases.length+r.ovs.length)>0&&!(regionSel.shape==="poly"&&regionSel.poly.length<3);
  return `<b>${fmtN(a)} km²</b> · <b>${fmtN(c.n)}</b> Kacheln · ca. <b>${fmtN(c.mb)} MB</b><br><span class="muted">Dauer ${durTxt(c.n)} (je nach Netz)</span>${full?`<div class="st-err">Zu wenig Speicher frei auf dem Gerät (frei ca. ${fmtN(Math.round(stFree))} MB).</div>`:bad?`<div class="st-err">Zu gross – Ausschnitt verkleinern oder Zoomstufe senken (max. ${fmtN(LIM_KM2)} km², ${fmtN(LIM_TILES)} Kacheln).</div>`:c.n>WARN_TILES?`<div class="muted small" style="color:#b26a00">Grosse Region: am besten im WLAN, App dabei offen lassen. Ein unterbrochener Download lässt sich mit «Fortsetzen» dort weiterführen, wo er stehen blieb.</div>`:""}`;}
function regionFormPanel(){if(!regionSel)return {title:"Region",html:""};const rs=regionSel;
  return {title:"Neue Offline-Region",icon:`<svg><use href="#i-down"/></svg>`,half:true,html:`
   <div class="card"><label class="f">Name</label><input class="inp" id="rfN" placeholder="z. B. Val Bever">
    <label class="f">Karten</label>${Object.entries(BASES).map(([k,b])=>`<label class="chk"><input type="checkbox" data-b="${k}"${rs.bases.includes(k)?" checked":""}><span>${b.n}</span></label>`).join("")}
    <label class="f">Ebenen</label>${Object.entries(OVERLAYS).map(([k,o])=>`<label class="chk"><input type="checkbox" data-o="${k}"${rs.ovs.includes(k)?" checked":""}><span>${o.n}</span></label>`).join("")}
    <label class="f">Genauigkeit (höchste Zoomstufe)</label><select class="inp" id="rfZ">${[[14,"14 – Übersicht"],[15,"15"],[16,"16 – Wandern"],[17,"17 – genau (empfohlen)"],[18,"18 – sehr genau, viermal grösser"]].map(([z,n])=>`<option value="${z}"${rs.zmax===z?" selected":""}>${n}</option>`).join("")}</select>
    <p class="muted small">Gespeichert wird ab Zoom ${ZMIN_OFF}. Dazu kommen die Orts- und Gipfelnamen für die Suche ohne Netz.</p>
    <div id="rfEst" style="margin-top:8px">${regionEstHTML()}</div></div>
   <button class="btn pri full" id="rfGo"><svg><use href="#i-down"/></svg>Herunterladen</button>`,
   after(P){const upd=()=>{rs.bases=$$("[data-b]",P).filter(c=>c.checked).map(c=>c.dataset.b);rs.ovs=$$("[data-o]",P).filter(c=>c.checked).map(c=>c.dataset.o);rs.zmax=+$("#rfZ",P).value;$("#rfEst",P).innerHTML=regionEstHTML();};
     $$("input[type=checkbox],select",P).forEach(x=>x.onchange=upd);
     $("#rfGo",P).onclick=async()=>{upd();if(!rs.ok)return toast("Zu gross oder keine Karte gewählt");if(!navigator.onLine)return toast("Kein Internet");
       const r={id:uid(),name:$("#rfN",P).value.trim()||`Region ${fmtDate(today())}`,bbox:rs.b.map(v=>+v.toFixed(5)),poly:rs.shape==="poly"?rs.poly.map(q=>[+q[0].toFixed(5),+q[1].toFixed(5)]):undefined,bases:rs.bases,ovs:rs.ovs,zmax:rs.zmax,state:"wait",done:0,bytes:0,created:Date.now()};
       r.total=regionCount(r).n;await put("regions",r,await tdb());endRegionSelect();toast("Download gestartet");pumpQueue();openPanel(regionsPanel);};}};}

/* ---------- Download: 12 Abrufe gleichzeitig als laufender Strom, Speichern blockweise nebenher, Abbruch jederzeit ---------- */
async function resumeRegion(id){const T=await tdb();const r=await getOne("regions",id,T);if(!r)return;if(!navigator.onLine)return toast("Kein Internet");r.state="wait";await put("regions",r,T);pumpQueue();refreshPanel();}
/* Während eines Downloads den Bildschirm wach halten (nur solange die App offen ist) */
let dlLock=null;async function dlWake(on){try{if(on&&!dlLock&&navigator.wakeLock&&document.visibilityState==="visible"){dlLock=await navigator.wakeLock.request("screen");dlLock.addEventListener("release",()=>{dlLock=null;});}
  else if(!on&&dlLock){await dlLock.release();dlLock=null;}}catch(e){}}
document.addEventListener("visibilitychange",()=>{if(document.visibilityState!=="visible")return;if(dl)dlWake(true);else resumeInterrupted();});
addEventListener("online",()=>setTimeout(resumeInterrupted,1500));
/* Unterbrochene Downloads (App geschlossen, Bildschirm aus, Netz weg) automatisch fortsetzen – von Hand angehaltene nicht */
async function resumeInterrupted(){if(dl||!navigator.onLine)return;try{const T=await tdb();const R=(await getAll("regions",T)).filter(r=>r.intr&&(r.state==="paused"||r.state==="err"));
  if(!R.length)return;for(const r of R){r.state="wait";delete r.errMsg;await put("regions",r,T);}toast(R.length>1?`${R.length} Offline-Downloads werden fortgesetzt`:`Download «${R[0].name}» wird fortgesetzt`,3000);pumpQueue();}catch(e){}}
async function pumpQueue(){if(dl)return;const T=await tdb();const R=(await getAll("regions",T)).filter(r=>r.state==="wait").sort((a,b)=>a.created-b.created);if(!R.length){updPill();dlWake(false);return;}
  const r=R[0];dl={id:r.id,stop:false};r.state="run";r.intr=true;await put("regions",r,T);updPill(r);refreshRegionsPanel();dlWake(true);
  try{await downloadRegion(r,T);if(!dl.stop&&!r.noNames){r.state="names";await put("regions",r,T);refreshRegionsPanel();await downloadNames(r,T);if(!dl.stop&&((r.bases||[]).includes("winter")||(r.ovs||[]).includes("ski")))await skiPrefetch(r.bbox);}
    r.state=dl.stop?"paused":"done";if(dl.stop)r.intr=false;/* von Hand angehalten */}catch(e){console.warn(e);r.state="err";r.errMsg=e.message;
    if(document.visibilityState==="visible"&&navigator.onLine)toast("Download unterbrochen: "+e.message,5000);}
  if(r.state==="done")delete r.intr;
  await put("regions",r,T);dl=null;refreshRegionsPanel();updPill();offIndSoon();if(r.state==="done")toast(`«${r.name}» ist offline verfügbar`,4000);pumpQueue();}
function refreshRegionsPanel(){if(nav.length&&nav[nav.length-1].fn===regionsPanel)refreshPanel();}
const DL_CONC=12,DL_CHUNK=240;
async function downloadRegion(r,T){const keys=[...regionKeys(r)];r.total=keys.length;let done=0,bytes=0,fail=0,last=0;const b0=r.bytes||0;
  let wbuf=[],wpend=Promise.resolve();const flush=()=>{if(!wbuf.length)return wpend;const items=wbuf;wbuf=[];wpend=wpend.then(()=>putMany("tiles",items,T));return wpend;};
  const report=async force=>{if(!force&&Date.now()-last<700)return;last=Date.now();r.done=done;r.bytes=b0+bytes;r.fail=fail;await put("regions",r,T);updPill(r);refreshRegionsPanel();};
  const haveOf=batch=>new Promise((res,rej)=>{const tx=T.transaction("tiles");const st=tx.objectStore("tiles");const out=new Map();for(const k of batch){const q=st.get(k.k);q.onsuccess=()=>{if(q.result)out.set(k.k,q.result);};}tx.oncomplete=()=>res(out);tx.onerror=()=>rej(tx.error);});
  let nextHave=keys.length?haveOf(keys.slice(0,DL_CHUNK)):null;
  for(let i=0;i<keys.length&&!dl.stop;i+=DL_CHUNK){const batch=keys.slice(i,i+DL_CHUNK);const have=await nextHave;
    nextHave=i+DL_CHUNK<keys.length?haveOf(keys.slice(i+DL_CHUNK,i+2*DL_CHUNK)):null;/* nächsten Block schon prüfen, während dieser lädt */
    for(const [k,v] of have){if(!v.r.includes(r.id)){v.r=v.r.concat(r.id);wbuf.push(v);}}done+=have.size;
    const todo=batch.filter(k=>!have.has(k.k));let err=null;
    const worker=async()=>{while(todo.length&&!dl.stop&&!err){const k=todo.shift();let tries=0;
      for(;;){try{if(!navigator.onLine)throw new Error("offline");const res=await fetch(k.u,{mode:"cors",credentials:"omit",cache:"no-store"});
          if(res.ok){const b=await res.blob();wbuf.push({k:k.k,b,r:[r.id]});bytes+=b.size;}else fail++;done++;break;}
        catch(e){if(++tries>=4){err=new Error(navigator.onLine?"Netzfehler":"Netz weg");return;}await sleep(1500*tries);}}
      if(wbuf.length>=120)flush();report(false);}};
    await Promise.all(Array.from({length:DL_CONC},worker));
    if(err){dl.stop=true;await flush();await report(true);throw err;}
    await flush();}
  await wpend;r.done=Math.min(done,r.total);r.bytes=b0+bytes;r.fail=fail;}
function updPill(r){const p=$("#dlpill");if(!r||!dl){p.hidden=true;return;}p.hidden=false;p.textContent=r.state==="names"?`Offline: Namen für «${r.name}» …`:`Offline: ${r.name} ${fmtN(r.done||0)} / ${fmtN(r.total||0)}`;p.onclick=()=>openPanel(regionsPanel);}
async function deleteRegion(r,quiet){const T=await tdb();progress("Region löschen",0,0,r.name);
  await new Promise((res,rej)=>{const tx=T.transaction(["tiles","names"],"readwrite");for(const st of ["tiles","names"]){const c=tx.objectStore(st).openCursor();
      c.onsuccess=()=>{const cur=c.result;if(!cur)return;const v=cur.value;if(v.r&&v.r.includes(r.id)){v.r=v.r.filter(x=>x!==r.id);if(v.r.length)cur.update(v);else cur.delete();}cur.continue();};}
    tx.oncomplete=res;tx.onerror=()=>rej(tx.error);});
  await del("regions",r.id,T);namesCache=null;progressDone();if(!quiet)toast("Region gelöscht");}

/* ---------- Orts- und Gipfelnamen (swissNAMES3D) für die Suche ohne Netz ---------- */
async function downloadNames(r,T){const [E0,N0]=toLV95(r.bbox[0],r.bbox[1]),[E1,N1]=toLV95(r.bbox[2],r.bbox[3]);const cells=[];const step=5000;
  for(let e=Math.min(E0,E1);e<Math.max(E0,E1);e+=step)for(let n=Math.min(N0,N1);n<Math.max(N0,N1);n+=step)cells.push([e,n,Math.min(e+step,Math.max(E0,E1)),Math.min(n+step,Math.max(N0,N1)),0]);
  const out=new Map();
  while(cells.length&&!dl.stop){const c=cells.shift();const g=c.slice(0,4).map(v=>Math.round(v)).join(",");
    const u=`https://api3.geo.admin.ch/rest/services/api/MapServer/identify?geometryType=esriGeometryEnvelope&geometry=${g}&imageDisplay=500,500,96&mapExtent=${g}&layers=all:ch.swisstopo.swissnames3d&tolerance=0&sr=2056&returnGeometry=true&geometryFormat=geojson&limit=200&lang=de`;
    let j=null;for(let k=0;k<3&&!j;k++){try{const res=await fetch(u);if(res.ok)j=await res.json();}catch(e){await sleep(2000);}}if(!j)continue;
    const L=j.results||[];if(L.length>=200&&c[4]<2){const mx=(c[0]+c[2])/2,my=(c[1]+c[3])/2;cells.push([c[0],c[1],mx,my,c[4]+1],[mx,c[1],c[2],my,c[4]+1],[c[0],my,mx,c[3],c[4]+1],[mx,my,c[2],c[3],c[4]+1]);continue;}
    for(const f of L){const a=f.attributes||f.properties||{};const bb=f.bbox;if(!bb||!a.name)continue;const ll=fromLV95((bb[0]+bb[2])/2,(bb[1]+bb[3])/2);
      out.set("n"+f.featureId,{id:"n"+f.featureId,name:a.name,kind:a.objektart||"",lat:+ll[0].toFixed(5),lon:+ll[1].toFixed(5)});}
    await sleep(800);}
  const exist=await getAll("names",T);const ex=new Map(exist.map(x=>[x.id,x]));const rows=[];
  for(const [id,v] of out){const o=ex.get(id);rows.push(o?Object.assign(o,{r:o.r.includes(r.id)?o.r:o.r.concat(r.id)}):Object.assign(v,{r:[r.id]}));}
  await putMany("names",rows,T);r.names=out.size;namesCache=null;}
let namesCache=null;
async function searchOfflineNames(q){if(!namesCache){try{namesCache=await getAll("names",await tdb());}catch(e){namesCache=[];}}const out=[];
  for(const n of namesCache){if(n.name.toLowerCase().includes(q)){out.push(n);if(out.length>60)break;}}
  out.sort((a,b)=>(a.name.toLowerCase().startsWith(q)?0:1)-(b.name.toLowerCase().startsWith(q)?0:1)||a.name.length-b.name.length);return out;}

/* ---------- Lawinenbulletin (SLF, CAAML als GeoJSON mit Warnregionen) ---------- */
let slfMem=null;const LVN=["","gering","mässig","erheblich","gross","sehr gross"];
const PROB={new_snow:"Neuschnee",wind_slab:"Triebschnee",persistent_weak_layers:"Altschnee",wet_snow:"Nassschnee",gliding_snow:"Gleitschnee",favourable_situation:"Günstige Situation",no_distinct_avalanche_problem:"Kein ausgeprägtes Problem",cornices:"Wechten"};
async function fetchBulletin(){const feats=await bgBulletin();slfMem={t:Date.now(),f:feats};await metaSet("slf",slfMem);return slfMem;}
async function bulletinAt(lat,lon){if(!slfMem)slfMem=await metaGet("slf",null);if(!slfMem)return null;const f=slfMem.f.find(x=>inGeom(lat,lon,x.g));if(!f)return {none:true,t:slfMem.t};
  const lv=Math.max(0,...f.dr.map(d=>d.v),...f.ap.map(a=>a.v));const d0=f.dr.find(d=>d.v===lv)||{};const sub=d0.sub==="plus"?"+":d0.sub==="minus"?"-":d0.sub==="neutral"?"=":"";
  let lo=null,hi=null;for(const a of f.ap){if(!a.elev||a.t==="favourable_situation"||a.t==="no_distinct_avalanche_problem")continue;const l=parseFloat(a.elev.lowerBound),h=parseFloat(a.elev.upperBound);
    if(isFinite(l))lo=lo==null?l:Math.min(lo,l);else lo=lo==null?0:lo;if(isFinite(h))hi=hi==null?h:Math.max(hi,h);}
  const end=f.valid&&f.valid.endTime?Date.parse(f.valid.endTime):0;return Object.assign({},f,{level:lv,sub,critLow:lo,critHigh:hi,stale:end&&end<Date.now(),t:slfMem.t});}
function rose(asp){const all=["N","NE","E","SE","S","SW","W","NW"];let s=`<svg class="rose" viewBox="-32 -32 64 64" style="stroke:#62707d;stroke-width:.8">`;
  all.forEach((a,i)=>{const a0=(i*45-22.5-90)*RAD,a1=(i*45+22.5-90)*RAD;s+=`<path d="M0 0L${(28*Math.cos(a0)).toFixed(1)} ${(28*Math.sin(a0)).toFixed(1)}A28 28 0 0 1 ${(28*Math.cos(a1)).toFixed(1)} ${(28*Math.sin(a1)).toFixed(1)}z" fill="${asp.includes(a)?"#1f3a52":"#e6f0f7"}"/>`;});
  return s+`<text x="0" y="-21" font-size="9" text-anchor="middle" fill="#fff" stroke="none">N</text></svg>`;}
const DCOL=["#e6f0f7","#ccff66","#ffff00","#ff9900","#ff0000","#ff0000"];
function rose2(asp){const all=["N","NE","E","SE","S","SW","W","NW"],lab={N:"N",E:"O",S:"S",W:"W"};let s=`<svg class="rose2" viewBox="-34 -34 68 68" aria-label="Expositionen: ${asp.map(a=>a.replace(/E/g,"O")).join(", ")||"keine"}">`;
  const P=(r,a)=>`${(r*Math.sin(a*RAD)).toFixed(1)} ${(-r*Math.cos(a*RAD)).toFixed(1)}`;
  all.forEach((a,i)=>{const c=i*45,on=asp.includes(a);s+=`<path d="M0 0L${P(17,c-22.5)}L${P(31,c)}L${P(17,c+22.5)}Z" fill="${on?"#24507a":"#fff"}" stroke="#24507a" stroke-width="1.4" stroke-linejoin="round"/>`;
    if(lab[a])s+=`<text x="${(20*Math.sin(c*RAD)).toFixed(1)}" y="${(-20*Math.cos(c*RAD)+3.2).toFixed(1)}" font-size="9" font-weight="700" text-anchor="middle" stroke="none" fill="${on?"#fff":"#24507a"}">${lab[a]}</text>`;});
  return s+`</svg>`;}
function elevTxt(v){if(v==null||v==="")return "";if(/treeline/i.test(v))return "Waldgrenze";const n=parseFloat(v);return isFinite(n)?fmtN(n)+" m":esc(v);}
function elevIcon(e){const lo=e&&e.lowerBound,hi=e&&e.upperBound;const mt="M4 46L24 10L31 20L36 14L56 46Z";const top=lo&&!hi,bot=hi&&!lo;
  const lbl=lo&&hi?`${elevTxt(lo)} – ${elevTxt(hi)}`:top?`über ${elevTxt(lo)}`:bot?`unter ${elevTxt(hi)}`:"alle Höhen";
  return `<span class="elev"><svg viewBox="0 0 60 50"><defs><clipPath id="ec"><path d="${mt}"/></clipPath></defs><path d="${mt}" fill="#fff" stroke="#24507a" stroke-width="2" stroke-linejoin="round"/>
   <g clip-path="url(#ec)">${top?`<rect x="0" y="0" width="60" height="29" fill="#24507a"/>`:bot?`<rect x="0" y="29" width="60" height="21" fill="#24507a"/>`:lo&&hi?`<rect x="0" y="20" width="60" height="16" fill="#24507a"/>`:`<rect width="60" height="50" fill="#24507a"/>`}</g>
   ${top||bot?`<path d="M0 29H60" stroke="#24507a" stroke-width="1.6"/>`:""}</svg><b>${lbl}</b></span>`;}
const PROB_IC={new_snow:`<path d="M12 22a7 7 0 0 1 1-14 9 9 0 0 1 17 2 6 6 0 0 1 0 12z" fill="#fff" stroke="#24507a" stroke-width="1.8"/><g stroke="#24507a" stroke-width="1.6" stroke-linecap="round"><path d="M12 28v6M9 31h6M24 28v6M21 31h6"/><path d="M18 34v5M15.5 36.5h5"/></g>`,
 wind_slab:`<g fill="none" stroke="#24507a" stroke-width="2" stroke-linecap="round"><path d="M5 12h18a4 4 0 1 0-4-4"/><path d="M5 19h26a4 4 0 1 1-4 4"/></g><path d="M4 40c10-10 22-12 34-11v11z" fill="#9ec5e2" stroke="#24507a" stroke-width="1.6"/>`,
 persistent_weak_layers:`<rect x="5" y="8" width="32" height="7" rx="2" fill="#fff" stroke="#24507a" stroke-width="1.6"/><path d="M5 21h32" stroke="#c8102e" stroke-width="2.2" stroke-dasharray="3 2.4"/><rect x="5" y="27" width="32" height="9" rx="2" fill="#9ec5e2" stroke="#24507a" stroke-width="1.6"/>`,
 wet_snow:`<path d="M21 5c6 9 11 15 11 21a11 11 0 0 1-22 0c0-6 5-12 11-21z" fill="#9ec5e2" stroke="#24507a" stroke-width="1.8"/><path d="M16 27a5 5 0 0 0 5 5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/>`,
 gliding_snow:`<path d="M3 38L39 10v28z" fill="#fff" stroke="#24507a" stroke-width="1.8" stroke-linejoin="round"/><path d="M22 23l3 5-2 3 3 5" fill="none" stroke="#c8102e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
 cornices:`<path d="M3 38V18h20c8 0 14 2 16 6-4-1-8 0-11 3v11z" fill="#fff" stroke="#24507a" stroke-width="1.8" stroke-linejoin="round"/><path d="M32 30l-3 5" stroke="#c8102e" stroke-width="2" stroke-linecap="round"/>`,
 favourable_situation:`<circle cx="21" cy="21" r="15" fill="#e8f5e9" stroke="#2e7d32" stroke-width="2"/><path d="M14 21l5 5 9-10" fill="none" stroke="#2e7d32" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`};
PROB_IC.no_distinct_avalanche_problem=PROB_IC.favourable_situation;
function bulletinHTML(b,h){if(!b)return `<div class="card"><h3><svg><use href="#i-snow"/></svg>Lawinenbulletin</h3><div class="muted">Noch nicht gespeichert. Mit Netz «Jetzt aktualisieren» tippen.</div></div>`;
  if(b.none)return `<div class="card"><h3><svg><use href="#i-snow"/></svg>Lawinenbulletin</h3><div class="muted">Für diesen Ort gibt es im gespeicherten Bulletin (Stand ${fmtDT(b.t)}) keine Warnregion – z. B. ausserhalb der Saison oder ausserhalb der Schweizer Alpen.</div></div>`;
  const v=b.valid||{};const fromTo=v.startTime?`${fmtDT(Date.parse(v.startTime))} – ${fmtDT(Date.parse(v.endTime))}`:"";const L=b.level||0;
  const dt=x=>{const t=Date.parse(x);return isFinite(t)?fmtDT(t):"–";};
  return `<div class="card bul"><h3><svg><use href="#i-snow"/></svg>Lawinenbulletin</h3>${b.stale?`<div class="note"><b>Abgelaufen.</b> Gültig war es ${esc(fromTo)}. Mit Netz aktualisieren.</div>`:""}
   <div class="breg">${esc(b.regions.slice(0,3).join(", "))}${b.regions.length>3?" …":""}</div>
   <div class="bvals"><div><small>Gültig ab</small><b>${v.startTime?dt(v.startTime):"–"}</b></div><div><small>Gültig bis</small><b>${v.endTime?dt(v.endTime):"–"}</b></div><div><small>Nächstes Update</small><b>${b.next?dt(b.next):"–"}</b></div></div>
   <div class="bband d${L||1}"><span class="blv">${L||"–"}${esc(b.sub)}</span><b>${L?LVN[L].replace(/^./,c=>c.toUpperCase()):"Keine Angabe"}</b></div>
   ${b.ap.map(a=>{const ic=PROB_IC[a.t];const show=a.t!=="favourable_situation"&&a.t!=="no_distinct_avalanche_problem";
     return `<div class="bprob" style="border-color:${DCOL[a.v||L]||DCOL[0]}">${show?`<div class="bpt">${rose2(a.asp)}${elevIcon(a.elev)}</div>`:""}
     <div class="bpb">${ic?`<span class="bpi"><svg viewBox="0 0 42 42">${ic}</svg></span>`:""}<div class="grow"><b>${esc(PROB[a.t]||a.t)}</b>${a.c?`<p style="white-space:pre-wrap">${esc(a.c)}</p>`:""}${a.core?`<p class="muted small">${esc(a.core)}</p>`:""}</div></div></div>`;}).join("")}
   ${h&&b.critLow!=null&&h>=b.critLow?`<div class="note">Der Zielort (${fmtN(h)} m) liegt im Höhenbereich der Lawinenprobleme.</div>`:""}
   ${b.snow?`<div class="bsec"><b class="small">Schneedecke</b><p class="small" style="white-space:pre-wrap">${esc(b.snow)}</p></div>`:""}
   ${b.tend?`<div class="bsec"><b class="small">Tendenz</b><p class="small">${esc(b.tend)}</p></div>`:""}
   <p class="muted small">Quelle: WSL-Institut für Schnee- und Lawinenforschung SLF, www.slf.ch · gespeichert ${fmtDT(b.t)}</p></div>`;}
function bindBulletin(){}

/* ---------- Wetter: Lokalprognosen MeteoSchweiz (Tageswerte, ganze Schweiz, offline gespeichert) ---------- */
const WX_DAYS=4;let wxMem=null;
async function fetchWeather(onStep){wxMem=await bgWeather(metaGet,metaSet,onStep);wxMetaMem=null;return wxMem;}
async function weatherAt(lat,lon,h){if(!wxMem)wxMem=await metaGet("wx",null);const meta=await getWxMeta();if(!wxMem||!meta)return null;
  /* Tageswerte gibt es nur für die Messstationen (nicht für Postleitzahl-Punkte): nur Punkte mit Werten wählen */
  const has=i=>wxMem.v.tx[i]&&wxMem.v.tx[i].some(v=>v!=null);
  const c=meta.p.map((p,i)=>({i,p,d:distM(lat,lon,p[3],p[4])/1000})).filter(x=>x.d<40&&has(x.i)).sort((a,b)=>a.d-b.d).slice(0,12);if(!c.length)return null;
  const best=h?c.reduce((m,x)=>(x.d+Math.abs(x.p[2]-h)/150<m.d+Math.abs(m.p[2]-h)/150?x:m),c[0]):c[0];const i=best.i;const td=today();
  /* Symbol gibt es für alle Punkte (auch Postleitzahlen, Gipfel): vom nächsten Punkt nehmen, bei Höhenangabe auch nach Höhe */
  const hasS=j=>wxMem.v.sy&&wxMem.v.sy[j]&&wxMem.v.sy[j].some(v=>v!=null);
  const cs=meta.p.map((p,j)=>({j,p,d:distM(lat,lon,p[3],p[4])/1000})).filter(x=>x.d<10&&hasS(x.j)).sort((a,b)=>a.d-b.d).slice(0,10);
  const sb=cs.length?(h?cs.reduce((m,x)=>(x.d+Math.abs(x.p[2]-h)/150<m.d+Math.abs(m.p[2]-h)/150?x:m),cs[0]):cs[0]):null;const si=sb?sb.j:i;
  return {lat,lon,qh:h||null,pid:sb?sb.p[0]:best.p[0],name:best.p[1],h:best.p[2],dist:best.d,sname:sb?sb.p[1]:best.p[1],sh:sb?sb.p[2]:best.p[2],t:wxMem.t,run:wxMem.run,days:wxMem.dates.map((d,k)=>({date:d,tx:wxMem.v.tx[i][k],tn:wxMem.v.tn[i][k],rr:wxMem.v.rr[i][k],q10:wxMem.v.q10&&wxMem.v.q10[i]?wxMem.v.q10[i][k]:null,q90:wxMem.v.q90&&wxMem.v.q90[i]?wxMem.v.q90[i][k]:null,sy:wxMem.v.sy&&wxMem.v.sy[si]?wxMem.v.sy[si][k]:null})).filter(x=>x.date>=td&&x.tx!=null).slice(0,WX_DAYS)};}
let wxMetaMem=null;async function getWxMeta(){if(!wxMetaMem)wxMetaMem=await metaGet("wxmeta",null);return wxMetaMem;}
const WD=["So","Mo","Di","Mi","Do","Fr","Sa"];
/* Wettersymbole von MeteoSchweiz: Nummer → Text (offizielle Liste); gezeichnet mit eigenen Symbolen */
const WXT=["","sonnig","ziemlich sonnig","teilweise sonnig","wechselnd bewölkt","bedeckt","Aufhellungen, einzelne Regenschauer","Aufhellungen, einzelne Regen- oder Schneeschauer","Aufhellungen, einzelne Schneeschauer",
 "bewölkt, einige Regenschauer","bewölkt, einige Regen- oder Schneeschauer","bewölkt, einige Schneeschauer","Aufhellungen, leicht gewitterhaft","Aufhellungen und gewitterhaft","stark bewölkt, schwacher Regen",
 "stark bewölkt, schwacher Schnee oder Regen","stark bewölkt, schwacher Schnee","stark bewölkt, zeitweise Regen","stark bewölkt, zeitweise Schnee oder Regen","stark bewölkt, zeitweise Schnee","stark bewölkt, anhaltender Regen",
 "stark bewölkt, anhaltender Regen oder Schnee","stark bewölkt, anhaltender Schnee","stark bewölkt, leicht gewitterhaft","stark bewölkt, gewitterhaft","stark bewölkt, stark gewitterhaft","Hohe Bewölkung","Hochnebel","Nebel",
 "leicht bewölkt, einzelne Regenschauer","leicht bewölkt, leichter Schneefall","teilweise sonnig, einige Schnee- oder Regenschauer","teilweise sonnig, einige Regenschauer","bewölkt, häufige Regenschauer","bewölkt, häufige Schneeschauer",
 "bedeckt und trocken","teilweise sonnig, gewitterhaft","teilweise sonnig, Gewitter und Schneeschauer","bewölkt, Gewitter und häufige Regenschauer","bewölkt, Gewitter und häufige Schneeschauer","stark bewölkt, leicht gewitterhaft",
 "bewölkt, leicht gewitterhaft","stark bewölkt, Gewitter und häufige Schneeschauer"];
const WXN={101:"klar",102:"leicht bewölkt",103:"zum Teil bewölkt",131:"leicht bewölkt, einige Schnee- oder Regenschauer",132:"leicht bewölkt, einige Regenschauer",136:"Aufhellungen, gewitterhaft",137:"leicht bewölkt, Gewitter und Schneeschauer"};
const wxText=c=>{c=+c;if(!c)return "";if(c>100)return WXN[c]||WXT[c-100]||"";return WXT[c]||"";};
function wxIcon(c,sz){const t=wxText(c).toLowerCase();if(!t)return "";sz=sz||34;const night=+c>100;
  const thunder=/gewitter/.test(t),snow=/schnee/.test(t),rain=/regen/.test(t),fog=/nebel/.test(t)&&!/hochnebel/.test(t)||/hochnebel/.test(t);
  const sunOnly=/^(sonnig|klar)$/.test(t),fewCl=/ziemlich sonnig|leicht bewölkt/.test(t),part=/teilweise|aufhellungen|zum teil|wechselnd|hohe bewölkung/.test(t),heavy=/stark bewölkt|bedeckt/.test(t);
  const sunC=night?"#9aa4ad":"#f2b100";let g="";
  const sun=(x,y,r)=>night?`<path d="M${x+r*0.4} ${y-r}a${r} ${r} 0 1 0 ${r*0.6} ${r*1.6}a${r*0.8} ${r*0.8} 0 0 1 ${-r*0.6} ${-r*1.6}z" fill="${sunC}"/>`:`<circle cx="${x}" cy="${y}" r="${r}" fill="${sunC}"/>`+[0,45,90,135,180,225,270,315].map(a=>{const q=a*Math.PI/180;return `<line x1="${x+Math.cos(q)*(r+2)}" y1="${y+Math.sin(q)*(r+2)}" x2="${x+Math.cos(q)*(r+5)}" y2="${y+Math.sin(q)*(r+5)}" stroke="${sunC}" stroke-width="2" stroke-linecap="round"/>`;}).join("");
  const cloud=(x,y,s,col)=>`<path transform="translate(${x} ${y}) scale(${s})" d="M6 18h17a5 5 0 0 0 .6-10 7 7 0 0 0-13.3 2A4 4 0 0 0 6 18z" fill="${col}" stroke="#7b8792" stroke-width="${1/s}"/>`;
  if(sunOnly)g=sun(20,20,8);
  else if(fog){g=cloud(4,2,1.1,"#cfd6dc")+`<path d="M6 28h28M9 33h22" stroke="#9aa4ad" stroke-width="2.5" stroke-linecap="round"/>`;}
  else{if(fewCl||part)g+=sun(14,13,6.5);g+=cloud(fewCl?10:part?7:4,fewCl?10:part?7:3,fewCl?0.95:1.15,heavy?"#b9c2ca":"#e8edf1");}
  const y0=29;if(rain&&!thunder)g+=[12,19,26].map((x,i)=>i<(/schwach|einzelne|leicht/.test(t)?2:3)?`<line x1="${x}" y1="${y0}" x2="${x-2}" y2="${y0+6}" stroke="#1e88e5" stroke-width="2.2" stroke-linecap="round"/>`:"").join("");
  if(snow)g+=[[rain?27:14,y0+3],[rain?33:23,y0+5],[30,y0+1]].slice(0,rain?1:/schwach|einzelne|leicht/.test(t)?2:3).map(([x,y])=>`<g stroke="#5c8fbf" stroke-width="1.6" stroke-linecap="round"><line x1="${x-3}" y1="${y}" x2="${x+3}" y2="${y}"/><line x1="${x-1.5}" y1="${y-2.6}" x2="${x+1.5}" y2="${y+2.6}"/><line x1="${x+1.5}" y1="${y-2.6}" x2="${x-1.5}" y2="${y+2.6}"/></g>`).join("");
  if(thunder)g+=`<path d="M20 25l-4 8h4l-2 6 7-9h-4l2-5z" fill="#f2b100" stroke="#b07f00" stroke-width=".8"/>`;
  return `<svg viewBox="0 0 40 40" style="width:${sz}px;height:${sz}px;stroke:none;fill:none" role="img" aria-label="${esc(wxText(c))}"><title>${esc(wxText(c))}</title>${g}</svg>`;}
function weatherHTML(w){if(!w)return `<div class="card"><h3><svg><use href="#i-sun"/></svg>Wetter</h3><div class="muted">Noch keine Prognose gespeichert. Mit Netz «Jetzt aktualisieren» tippen.</div></div>`;
  const old=Date.now()-w.t>36*3600e3;
  const td=w.days.find(d=>d.date===today());
  /* gemeinsame Skala für alle Tage: 0 bis M mm (mind. 10, auf 5 aufgerundet) */
  const M=Math.max(10,Math.ceil(Math.max(...w.days.map(d=>Math.max(d.rr||0,d.q90||0)))/5)*5);const pc=v=>Math.max(0,Math.min(100,v/M*100));const hasQ=w.days.some(d=>d.q90!=null);
  return `<div class="card"><h3>${td&&td.sy?wxIcon(td.sy,26):`<svg><use href="#i-sun"/></svg>`}Prognose${td&&td.sy?` <small class="muted" style="text-transform:none;letter-spacing:0;font-weight:400">· heute ${esc(wxText(td.sy))}</small>`:""}</h3><p class="muted small">${w.sname&&w.sname!==w.name?`Symbol: <b>${esc(w.sname)}</b> (${fmtN(w.sh)} m) · Temperatur und Niederschlag: <b>${esc(w.name)}</b> (${fmtN(w.h)} m, ${fmtN(w.dist,1)} km)`:`Prognosepunkt <b>${esc(w.name)}</b> (${fmtN(w.h)} m, ${fmtN(w.dist,1)} km entfernt)`} · gespeichert ${fmtDT(w.t)}</p>
   ${old?`<div class="note">Die Prognose ist älter als 36 Stunden.</div>`:""}
   <div class="wx">${w.days.map(d=>{const dt=new Date(d.date+"T12:00");const snow=d.rr>0.5&&d.tx<1.5;const ic=d.sy?wxIcon(d.sy,34):`<svg style="width:20px;height:20px;color:${d.rr>0.5?"#1e88e5":"#e0a100"}"><use href="#i-${snow?"snow":d.rr>0.5?"cloud":"sun"}"/></svg>`;
     const k5=Math.round((dt-new Date(today()+"T12:00"))/864e5);const tap=w.pid!=null&&k5>=0&&k5<WXH_DAYS;
     return `<div title="${esc(wxText(d.sy))}"${tap?` class="wxtap" data-wxd="${w.pid}|${d.date}|${w.lat}|${w.lon}" data-wxn="${esc(w.sname||w.name)}" role="button"`:""}><b>${WD[dt.getDay()]} ${dt.getDate()}.${dt.getMonth()+1}.</b>${ic}<div>${fmtN(d.tn)}° / <b style="display:inline">${fmtN(d.tx)}°</b></div>
     <div class="muted">${fmtN(d.rr,1)} mm${d.q90!=null&&d.q90-(d.q10||0)>=0.5?`<br><small>${fmtN(d.q10||0,d.q10<10?1:0)}–${fmtN(d.q90,d.q90<10?1:0)}</small>`:""}</div>
     ${(()=>{const su=w.lat!=null?sunTimes(d.date,w.lat,w.lon):null;return su?`<div class="sunt" title="Sonnenaufgang – Sonnenuntergang (ohne Abschattung durch Berge)"><svg><use href="#i-sun"/></svg>${fmtClock(su.up)}–${fmtClock(su.down)}</div>`:"";})()}<div class="rtrack" title="0–${M} mm">${d.q90!=null?`<i class="rq" style="left:${pc(d.q10||0)}%;width:${Math.max(1.5,pc(d.q90)-pc(d.q10||0))}%"></i>`:""}<i class="rm" style="left:${pc(d.rr||0)}%"></i></div>${d.sy?`<div class="wxt">${esc(wxText(d.sy))}</div>`:""}</div>`;}).join("")}</div><p class="muted small" style="margin:6px 0 0">Sonnenzeiten für freien Horizont – in Tälern und Nordhängen kommt die Sonne später.</p></div>`;}

/* ---------- Jetzt gemessen: SwissMetNet-Stationen (10-Minuten-Werte von heute) ---------- */
const SMN="https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn";
async function smnStations(){let m=await metaGet("smnmeta",null);if(m&&Date.now()-m.t<30*864e5)return m;if(!navigator.onLine)return m;
  const tx=await fetchText1252(SMN+"/ogd-smn_meta_stations.csv");const L=tx.split(/\r?\n/).filter(Boolean);const h=L[0].split(";").map(x=>x.replace(/"/g,""));
  const ix=re=>h.findIndex(c=>re.test(c));const iA=ix(/^station_abbr$/),iN=ix(/^station_name$/),iH=ix(/height_masl/),iLa=ix(/wgs84_lat/),iLo=ix(/wgs84_lon/);
  if(iA<0||iLa<0||iLo<0)throw new Error("Stationsliste unbekannt");
  m={t:Date.now(),s:L.slice(1).map(l=>l.split(";").map(x=>x.replace(/^"|"$/g,""))).filter(c=>isFinite(+c[iLa])&&+c[iLa]>40).map(c=>({a:c[iA],n:iN>=0?c[iN]:c[iA],h:iH>=0?Math.round(+c[iH]):null,lat:+c[iLa],lon:+c[iLo]}))};
  await metaSet("smnmeta",m);return m;}
/* Kandidaten in Reihenfolge: zwei nächste, dann die höhenmässig passendste, dann weitere nach Nähe (für Ersatz, falls eine Station gerade nichts meldet) */
function pickStations(list,lat,lon,h){const c=list.map(s=>Object.assign({d:distM(lat,lon,s.lat,s.lon)/1000},s)).filter(s=>s.d<40).sort((a,b)=>a.d-b.d);const out=c.slice(0,2);
  if(h){const b=c.slice(0,12).reduce((m,x)=>!m||Math.abs(x.h-h)<Math.abs(m.h-h)?x:m,null);if(b&&!out.includes(b))out.push(b);}
  for(const x of c.slice(0,8))if(!out.includes(x))out.push(x);return out.slice(0,7);}
const usable=v=>v&&(v.ta!=null||v.ff!=null);
async function smnNow(abbr){const a=abbr.toLowerCase();let href=`${SMN}/${a}/ogd-smn_${a}_t_now.csv`;let r=await fetch(href,{cache:"no-store"});
  if(!r.ok){const it=await (await fetch(`https://data.geo.admin.ch/api/stac/v1/collections/ch.meteoschweiz.ogd-smn/items/${a}`,{cache:"no-store"})).json();const k=Object.keys(it.assets||{}).find(x=>/_t_now\.csv$/.test(x));if(!k)throw new Error("keine aktuellen Werte");href=it.assets[k].href;r=await fetch(href,{cache:"no-store"});}
  const tx=await r.text();const L=tx.split(/\r?\n/).filter(Boolean);const hd=L[0].split(";");const rows=L.slice(1).map(l=>l.split(";"));const col=k=>hd.indexOf(k);
  const num=(row,k)=>{const i=col(k);if(i<0)return null;const v=parseFloat(row[i]);return isFinite(v)?v:null;};
  const full=rows.filter(rw=>num(rw,"tre200s0")!=null||num(rw,"fu3010z0")!=null);const last=full[full.length-1];if(!last)throw new Error("keine aktuellen Werte");
  const ts=(last[col("reference_timestamp")]||"").match(/(\d+)\.(\d+)\.(\d+) (\d+):(\d+)/);const t=ts?Date.UTC(+ts[3],+ts[2]-1,+ts[1],+ts[4],+ts[5]):Date.now();
  const lastN=k=>{for(let i=rows.length-1;i>=0;i--){const v=num(rows[i],k);if(v!=null)return v;}return null;};
  const li=rows.indexOf(last);let rr=0,any=false;for(let i=Math.max(0,li-5);i<=li;i++){const v=num(rows[i],"rre150z0");if(v!=null){rr+=v;any=true;}}
  return {t,ta:num(last,"tre200s0"),rh:num(last,"ure200s0"),ff:num(last,"fu3010z0"),fx:num(last,"fu3010z1"),dd:num(last,"dkl010z0"),rr:any?Math.round(rr*10)/10:null,hs:lastN("htoauts0"),sun:num(last,"sre000z0")};}
/* Beim Aktualisieren: Messwerte der nächsten Stationen aller Orte, Touren und Zuhause mitspeichern (für offline) */
async function fetchNowAll(){const m=await smnStations();if(!m)return 0;const need=new Map();
  const add=(lat,lon,h)=>{if(lat==null)return;for(const s of pickStations(m.s,lat,lon,h).slice(0,3))need.set(s.a,s);};
  for(const p of S.points)if(!p.del)add(p.lat,p.lon,p.hoehe);
  for(const t of S.tours)if(!t.del&&t.bbox)add((t.bbox[0]+t.bbox[2])/2,(t.bbox[1]+t.bbox[3])/2,t.emax);
  if(S.settings.home)add(S.settings.home.lat,S.settings.home.lon,null);
  const L=[...need.values()];if(!L.length)return 0;const cache=await nowCached();let i=0,done=0;
  const w=async()=>{while(i<L.length){const s=L[i++];try{cache[s.a]=Object.assign(await smnNow(s.a),{fetched:Date.now()});}catch(e){if(!cache[s.a])cache[s.a]={none:1,fetched:Date.now()};}
    progress("Messwerte laden",++done,L.length,`${L.length} Stationen · MeteoSchweiz`);}};
  await Promise.all(Array.from({length:8},w));await metaSet("smnnow",cache);ls("nowT",Date.now());return L.length;}
async function nowCached(){return (await metaGet("smnnow",null))||{};}
async function fetchNowFor(sts){const cache=await nowCached();let ok=0;
  /* der Reihe nach, bis drei Stationen brauchbare Werte haben (spart Abfragen) */
  for(let i=0;i<sts.length&&ok<3;i+=3){await Promise.all(sts.slice(i,i+3).map(async s=>{try{cache[s.a]=Object.assign(await smnNow(s.a),{fetched:Date.now()});}catch(e){cache[s.a]={none:1,fetched:Date.now()};}}));
    ok=sts.slice(0,i+3).filter(s=>usable(cache[s.a])).length;}
  await metaSet("smnnow",cache);return cache;}
const DIRS=["N","NO","O","SO","S","SW","W","NW"];const dirTxt=d=>d==null?"":DIRS[Math.round(d/45)%8];
function nowHTML(sts,cache,loading){if(!sts)return `<div class="card"><h3><svg><use href="#i-gauge"/></svg>Jetzt gemessen</h3><div class="muted">${navigator.onLine?"Stationen werden geladen …":"Stationsliste noch nicht gespeichert (einmal mit Netz öffnen)."}</div></div>`;
  if(!sts.length)return `<div class="card"><h3><svg><use href="#i-gauge"/></svg>Jetzt gemessen</h3><div class="muted">Keine Messstation im Umkreis von 35 km.</div></div>`;
  const withV=sts.filter(s=>usable(cache[s.a]));const show=(withV.length?withV:sts).slice(0,3);
  return `<div class="card"><h3><svg><use href="#i-gauge"/></svg>Jetzt gemessen${loading?` <small class="muted">· wird aktualisiert …</small>`:""}</h3>${show.map(s=>{const v=usable(cache[s.a])?cache[s.a]:null;const age=v?Math.round((Date.now()-v.t)/60000):null;
    return `<div class="q"><div class="grow"><b>${esc(s.n)}</b> <small class="muted">${s.h!=null?fmtN(s.h)+" m · ":""}${fmtN(s.d,1)} km</small><br>
     ${v?`<span style="font-size:17px;font-weight:700;color:var(--nacht)">${v.ta!=null?fmtN(v.ta,1)+" °C":"–"}</span>
      <small>${v.ff!=null?` · Wind ${fmtN(v.ff)} km/h ${dirTxt(v.dd)}${v.fx!=null?`, Böen ${fmtN(v.fx)}`:""}`:""}${v.rr!=null?` · ${fmtN(v.rr,1)} mm/h`:""}${v.hs!=null?` · Schnee ${fmtN(v.hs)} cm`:""}${v.rh!=null?` · ${fmtN(v.rh)} % Feuchte`:""}</small>
      <br><small class="${age>90?"st-err":"muted"}">gemessen ${fmtDT(v.t)}${age!=null?` (vor ${age<120?age+" min":fmtN(age/60,1)+" h"})`:""}</small>`:`<small class="muted">noch keine Werte gespeichert</small>`}</div></div>`;}).join("")}
   <p class="muted small">Quelle: MeteoSchweiz (SwissMetNet, 10-Minuten-Werte).</p></div>`;}
/* ---------- Bulletin und Wetter zusammen holen ---------- */
/* auto: beim Öffnen – ohne Messwerte (die bleiben beim Knopf), Fehler nur kurz melden */
let condBusy=false;
/* Jeder Teil hat seine eigene Zeit: beim Öffnen wird nur geladen, was älter als 6 Stunden ist;
   ein fehlgeschlagener Teil wird frühestens nach 30 Minuten wieder versucht (nicht bei jedem Öffnen). */
const COND_MAXAGE=6*3600e3,COND_RETRY=30*60e3;
async function condAges(){const age=x=>x?Date.now()-x:1e15;return {slf:age(((await metaGet("slf",null))||{}).t),wx:age(((await metaGet("wx",null))||{}).t),wxh:age(((await wxhGet())||{}).t)};}
const condFailOk=k=>Date.now()-(+ls("condFail_"+k)||0)>COND_RETRY;
async function condNeeds(){const a=await condAges();return ["slf","wx","wxh"].filter(k=>a[k]>COND_MAXAGE&&condFailOk(k));}
async function fetchConditions(auto){if(condBusy)return;const need=auto?await condNeeds():["slf","wx","wxh"];if(!need.length)return;condBusy=true;const fail=[];
  const err=(k,w,e)=>{fail.push(w);ls("condFail_"+k,Date.now());logErr(auto?"Automatisch":"Aktualisieren",w+": "+e.message);if(!auto)toast(w+": "+e.message,4000);};
  const okk=k=>ls("condFail_"+k,null);
  try{if(need.includes("slf")){progress("Lawinenbulletin laden",0,0,"SLF");try{await fetchBulletin();okk("slf");}catch(e){err("slf","Bulletin",e);}}
    if(need.includes("wx")){try{await fetchWeather(s=>progress("Wetter laden",0,0,"MeteoSchweiz: "+s));okk("wx");}catch(e){err("wx","Wetter",e);}}
    if(need.includes("wxh")||need.includes("wx")){try{await fetchHourlyAll();const c=(await wxhGet())||{run:null,pts:{}};c.t=Date.now();await metaSet("wxh",c);wxhMem=c;okk("wxh");}catch(e){err("wxh","Tagesverlauf",e);}}
    if(!auto){try{progress("Messwerte laden",0,0,"SwissMetNet");await fetchNowAll();}catch(e){err("now","Messwerte",e);}}}
  finally{progressDone();condBusy=false;}
  if(!fail.length){ls("condT",Date.now());if(!auto)toast("Bulletin und Wetter gespeichert",2500);}
  else if(auto)toast(fail.join(" und ")+" nicht geladen – nächster Versuch in 30 Minuten",3500);
  if(typeof refreshPanel==="function"&&$("#ccGo"))refreshPanel();}
/* Aktualisieren im Hintergrund (Service-Worker «periodicsync», nur Chrome/Android bei installierter App) */
let bgState="";
async function bgSyncSetup(){try{if(!("serviceWorker" in navigator)){bgState="nicht unterstützt";return;}const reg=await Promise.race([navigator.serviceWorker.ready,new Promise(r=>setTimeout(()=>r(null),1500))]);if(!reg){bgState="Service-Worker noch nicht bereit";return;}
  if(!reg.periodicSync){bgState="auf diesem Gerät nicht möglich";return;}const pm=await navigator.permissions.query({name:"periodic-background-sync"}).catch(()=>null);
  if(!pm||pm.state!=="granted"){bgState="nur in der installierten App (Android)";return;}
  if(ls("autocond")==="0"){await reg.periodicSync.unregister("bm-cond").catch(()=>{});bgState="aus";return;}
  await reg.periodicSync.register("bm-cond",{minInterval:6*3600e3});bgState="aktiv";}catch(e){bgState="nicht möglich ("+e.message+")";}}
async function condCenterPanel(){const s=await metaGet("slf",null),w=await metaGet("wx",null),hT=(await metaGet("wxh",null)||{}).t;const auto=ls("autocond")!=="0";const bg=await metaGet("bgcond",null);if(!bgState)await bgSyncSetup();
  return {title:"Lawinenbulletin & Wetter",icon:`<svg><use href="#i-snow"/></svg>`,html:`
   <div class="card"><h3>Gespeicherter Stand</h3><div class="q"><span class="grow">Lawinenbulletin (SLF)</span><b>${s?fmtDT(s.t):"–"}</b></div><div class="q"><span class="grow">Wetterprognose (MeteoSchweiz)</span><b>${w?fmtDT(w.t):"–"}</b></div><div class="q"><span class="grow">Tagesverlauf 4 Tage</span><b>${hT?fmtDT(hT):"–"}</b></div><div class="q"><span class="grow">Messwerte der Stationen<br><small class="muted">nur mit «Jetzt aktualisieren»</small></span><b>${ls("nowT")?fmtDT(+ls("nowT")):"–"}</b></div>
    <p class="muted small">Ganze Schweiz rund 3 MB, dazu für deine Orte, Touren und Zuhause der Tagesverlauf (4 Tage, stündlich) und die Messwerte der nächsten Stationen. Danach alles ohne Netz verfügbar.</p>
    <button class="btn pri full" id="ccGo"><svg><use href="#i-down"/></svg>Jetzt aktualisieren</button></div>
   <label class="tg card"><span>Automatisch aktualisieren<br><small class="muted">beim Öffnen (mit Netz, Stand älter als 6 Stunden): Bulletin, Prognose und Tagesverlauf. Zusätzlich im Hintergrund, auch wenn die App zu ist: Bulletin und Prognose – ${esc(bgState||"–")}${bg?`, zuletzt ${fmtDT(bg.t)}${bg.ok<2?" (unvollständig)":""}`:""}.</small></span><span class="sw2"><input type="checkbox" id="ccA"${auto?" checked":""}><i></i></span></label>
   <div class="btns"><button class="btn" id="ccHere"><svg><use href="#i-pin"/></svg>Für die Kartenmitte anzeigen</button></div>`,
   after(P){$("#ccGo",P).onclick=async()=>{if(!navigator.onLine)return toast("Kein Internet");await fetchConditions();refreshPanel();};
     $("#ccA",P).onchange=async e=>{ls("autocond",e.target.checked?"1":"0");await bgSyncSetup();refreshPanel();};$("#ccHere",P).onclick=()=>{const c=map.getCenter();openPanel(()=>conditionsPanel(c.lat,c.lon,null,"Kartenmitte"));};}};}

async function bootOffline(){bootPlanEvents();try{const T=await tdb();const R=await getAll("regions",T);for(const r of R)if(r.state==="run"||r.state==="names"){r.state="paused";r.intr=true;await put("regions",r,T);}
    if(R.some(r=>r.intr&&(r.state==="paused"||r.state==="err")))setTimeout(()=>{if(navigator.onLine)resumeInterrupted();else toast("Ein Offline-Download ist unterbrochen – er geht weiter, sobald Netz da ist",5000);},2500);
    else if(R.some(r=>r.state==="wait"))setTimeout(pumpQueue,2500);
    else if(R.some(r=>r.state==="paused"))setTimeout(()=>toast("Ein Offline-Download ist angehalten – unter Mehr › Offline-Regionen fortsetzen",5000),2500);}catch(e){}
  if(ls("autocond")!=="0"&&navigator.onLine&&(await condNeeds()).length)setTimeout(()=>{if(navigator.onLine)fetchConditions(true).catch(()=>{});},4000);}

/* Zeichen oben neben der Zoomstufe: ist der sichtbare Kartenausschnitt (aktuelle Karte, aktuelle Kachel-Zoomstufe) offline gespeichert? */
let offIndT=0,offIndS=null;
function offIndSoon(){clearTimeout(offIndT);offIndT=setTimeout(offIndUpdate,280);}
async function offIndUpdate(){const el=$("#offInd");if(!el||!baseLayer||!baseLayer.need||!baseLayer.need.size)return;const b=BASES[viewPrefs().base||"lk"]||BASES.lk;
  const keys=[...baseLayer.need].map(k=>b.id+"/"+k);let have=0;
  try{const T=await tdb();have=await new Promise(res=>{const tx=T.transaction("tiles"),st=tx.objectStore("tiles");let n=0;for(const k of keys){const q=st.getKey(k);q.onsuccess=()=>{if(q.result!==undefined)n++;};}tx.oncomplete=()=>res(n);tx.onerror=()=>res(n);});}catch(e){}
  const st=have===keys.length?"ok":have?"part":"no",pc=Math.round(100*have/keys.length);offIndS={st,pc,z:+[...baseLayer.need][0].split("/")[0],map:b.n};
  el.hidden=false;el.className="oi "+st;el.innerHTML=`<svg><use href="#i-${st==="no"?"dlx":"dl"}"/></svg>`;
  el.setAttribute("aria-label",st==="ok"?"Dieser Ausschnitt ist offline gespeichert":st==="part"?`Dieser Ausschnitt ist zu ${pc} % offline gespeichert`:"Dieser Ausschnitt ist nicht offline gespeichert");}
function offIndTap(){const s=offIndS;if(!s)return;const t=s.st==="ok"?`Offline gespeichert: ${s.map}, dieser Ausschnitt in der aktuellen Zoomstufe.`:s.st==="part"?`Teilweise offline (${s.pc} %): ${s.map}, aktuelle Zoomstufe. Rest nur mit Netz.`:`Nicht offline gespeichert (${s.map}, aktuelle Zoomstufe). Unter Mehr › Offline-Regionen speichern.`;toast(t,4200);}

/* ---------- Tour: bereit für unterwegs? Karte entlang der Route, Wetter, Tagesverlauf, Bulletin ---------- */
function thinLine(line,minM){const out=[line[0]];for(const q of line){const l=out[out.length-1];if(distM(l[0],l[1],q[0],q[1])>=minM)out.push(q);}const e=line[line.length-1];if(out[out.length-1]!==e)out.push(e);return out.map(q=>[q[0],q[1]]);}
function tourRegion(t,line){const L=thinLine(line,line.length>2000?80:40),a=ARTS[t.art]||{},pad=0.012;
  const bb=[Math.min(...L.map(q=>q[0]))-pad,Math.min(...L.map(q=>q[1]))-pad*1.5,Math.max(...L.map(q=>q[0]))+pad,Math.max(...L.map(q=>q[1]))+pad*1.5];
  return {name:"Tour: "+t.name,tour:t.id,line:L,buf:800,bbox:bb,bases:a.ski?["lk","winter"]:["lk"],ovs:a.ski?["hang"]:[],zmax:17,noNames:true};}
async function tilesHave(keys){const T=await tdb();return new Promise(res=>{const tx=T.transaction("tiles"),st=tx.objectStore("tiles");let n=0;for(const k of keys){const q=st.getKey(k);q.onsuccess=()=>{if(q.result!==undefined)n++;};}tx.oncomplete=()=>res(n);tx.onerror=()=>res(n);});}
async function tourReady(t){const line=await tourLine(t.id);if(!line||line.length<2)return null;const a=ARTS[t.art]||{},out={};
  const r=tourRegion(t,line),keys=[...regionKeys(r)].map(k=>k.k),have=await tilesHave(keys);out.map={r,n:keys.length,have,mb:regionCount(r).mb*(1-have/keys.length),ok:have===keys.length};
  const prof=t.prof&&t.prof.length?t.prof:profFromLine(line);const top=prof.length&&prof[0].lat!=null?prof.reduce((m,p)=>p.h>m.h?p:m,prof[0]):(()=>{let m=line[0];for(const q of line)if((q[2]||0)>(m[2]||0))m=q;return {lat:m[0],lon:m[1],h:m[2]};})();out.top=top;
  const age=x=>x?Date.now()-x:1e15,wx=await metaGet("wx",null),w=await weatherAt(top.lat,top.lon,top.h).catch(()=>null);
  out.wx={t:wx&&wx.t,ok:!!(w&&w.days.some(d=>d.date===today()))&&age(wx&&wx.t)<12*3600e3};
  const meta=await getWxMeta(),pt=meta&&wxhPointFor(meta,top.lat,top.lon,top.h),H=await wxhGet(),hh=pt&&H&&H.pts?H.pts[pt[0]]:null;
  out.hour={pt,t:H&&H.t,ok:!!(hh&&wxhDay(hh,today()))&&age(H&&H.t)<24*3600e3};
  if(!a.bike){const sl=await metaGet("slf",null);out.bul={t:sl&&sl.t,ok:!!sl&&age(sl.t)<24*3600e3};}
  out.ok=out.map.ok&&out.wx.ok&&out.hour.ok&&(!out.bul||out.bul.ok);return out;}
async function tourReadyPanel(id){const t=S.tours.find(x=>x.id===id);if(!t)return {title:"Bereit für unterwegs?",html:""};const R=await tourReady(t);
  const T="Bereit für unterwegs?",ic=`<svg><use href="#i-dl"/></svg>`;if(!R)return {title:T,icon:ic,html:`<div class="note">Für diese Tour ist keine Linie gespeichert.</div>`};
  const row=(ok,h,tx)=>`<div class="q rdy ${ok?"ok":"no"}"><svg><use href="#i-${ok?"check":"warn"}"/></svg><span class="grow"><b>${h}</b><br><small class="muted">${tx}</small></span></div>`,st=x=>x?"Stand "+fmtDT(x):"noch nicht gespeichert";
  const m=R.map,miss=!R.ok;
  return {title:T,icon:ic,html:`<div class="card"><h3>${esc(t.name)}</h3>
    ${row(m.ok,"Karte entlang der Route",m.ok?`${(t.art&&ARTS[t.art]&&ARTS[t.art].ski)?"Landeskarte, Winterkarte und Hangneigung":"Landeskarte"} bis Zoom 17, 800 m beidseits – vollständig offline`:`${Math.round(100*m.have/m.n)} % offline – es fehlen ${fmtN(m.n-m.have)} Kacheln (ca. ${m.mb<1?"< 1":Math.round(m.mb)} MB)`)}
    ${row(R.wx.ok,"Wetterprognose",R.wx.ok?st(R.wx.t):R.wx.t?`${st(R.wx.t)} – älter als 12 Stunden`:"noch nicht gespeichert")}
    ${row(R.hour.ok,"Tagesverlauf (stündlich)",R.hour.ok?`für den höchsten Punkt, ${st(R.hour.t)}`:R.hour.pt?"für den höchsten Punkt fehlt":"kein Prognosepunkt in der Nähe")}
    ${R.bul?row(R.bul.ok,"Lawinenbulletin",R.bul.ok?st(R.bul.t):R.bul.t?`${st(R.bul.t)} – älter als 24 Stunden`:"noch nicht gespeichert"):""}
    ${miss?(navigator.onLine?`<button class="btn pri full" id="rdyGo" style="margin-top:10px"><svg><use href="#i-dl"/></svg>Fehlendes jetzt laden</button>`:`<div class="note" style="margin-top:8px">Zum Laden wird Netz gebraucht.</div>`):`<div class="note ok" style="margin-top:8px">Alles bereit – die Tour funktioniert auch ohne Netz.</div>`}</div>
    <p class="muted small">Die Karte wird als Offline-Region «Tour: ${esc(t.name)}» gespeichert und erscheint unter Mehr › Offline-Regionen.</p>`,
   after(P){const b=$("#rdyGo",P);if(b)b.onclick=async()=>{b.disabled=true;
     if(!m.ok){const Tt=await tdb();const old=(await getAll("regions",Tt)).find(x=>x.tour===t.id);const r=Object.assign(old||{id:uid(),created:Date.now(),done:0,bytes:0},m.r,{state:"wait"});r.total=regionCount(r).n;await put("regions",r,Tt);pumpQueue();}
     if(!R.wx.ok||(R.bul&&!R.bul.ok))await fetchConditions(true).catch(()=>{});
     else if(!R.hour.ok&&R.hour.pt){try{progress("Tagesverlauf laden",0,0,"MeteoSchweiz");await fetchHourly([R.hour.pt]);}catch(e){toast("Tagesverlauf: "+e.message,4000);}finally{progressDone();}}
     toast(m.ok?"Wetter aktualisiert":"Karte wird im Hintergrund geladen – Fortschritt oben",3500);refreshPanel();};}};}
