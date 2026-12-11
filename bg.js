/* BoschorMap – gemeinsamer Abruf von Lawinenbulletin (SLF) und Wetterprognose (MeteoSchweiz).
   Wird von der App UND vom Service-Worker (Aktualisieren im Hintergrund) verwendet – darum ohne Bezug auf Seite/DOM. */
const LV={low:1,moderate:2,considerable:3,high:4,very_high:5};
const STAC="https://data.geo.admin.ch/api/stac/v1/collections/ch.meteoschweiz.ogd-local-forecasting";
const strip=s=>String(s||"").replace(/<br\s*\/?>/gi,"\n").replace(/<[^>]+>/g,"").replace(/&nbsp;/g," ").trim();
const rnd=c=>Array.isArray(c[0])?c.map(rnd):[Math.round(c[0]*1e4)/1e4,Math.round(c[1]*1e4)/1e4];
async function fetchText1252(u){const r=await fetch(u,{cache:"no-store"});if(!r.ok)throw new Error("MeteoSchweiz: Fehler "+r.status);const b=await r.arrayBuffer();
  try{return new TextDecoder("utf-8",{fatal:true}).decode(b);}catch(e){return new TextDecoder("windows-1252").decode(b);}}
async function bgBulletin(){const r=await fetch("https://aws.slf.ch/api/bulletin/caaml/de/geojson",{cache:"no-store"});if(!r.ok)throw new Error("SLF: Fehler "+r.status);const j=await r.json();
  const feats=(j.features||[]).map(f=>{const p=f.properties||{};return {g:f.geometry?{type:f.geometry.type,coordinates:rnd(f.geometry.coordinates)}:null,
    valid:p.validTime,next:p.nextUpdate,pub:p.publicationTime,regions:(p.regions||[]).map(x=>x.name),
    dr:(p.dangerRatings||[]).map(d=>({v:LV[d.mainValue]||0,sub:((d.customData||{}).CH||{}).subdivision||"",period:d.validTimePeriod,elev:d.elevation||null,aspects:d.aspects||null})),
    ap:(p.avalancheProblems||[]).map(a=>({t:a.problemType,c:strip(a.comment),v:LV[a.dangerRatingValue]||0,elev:a.elevation||null,asp:a.aspects||[],core:strip(((a.customData||{}).CH||{}).coreZoneText),period:a.validTimePeriod})),
    snow:strip((p.snowpackStructure||{}).comment),wx:strip((p.weatherForecast||{}).comment),tend:(p.tendency||[]).map(t=>strip(t.comment)).filter(Boolean).join(" ")};});
  return feats;}
async function bgWeather(metaGet,metaSet,onStep){const its=await (await fetch(STAC+"/items?limit=100",{cache:"no-store"})).json();
  /* neuester VOLLSTÄNDIGER Lauf: MeteoSchweiz lädt einen neuen Lauf schrittweise hoch – fehlt ein Wert noch, den vorherigen nehmen */
  const need=["tre200dx","tre200dn","rka150d0"];let item=null,run=null,ks=[];
  for(const it of (its.features||[]).slice().sort((a,b)=>b.id.localeCompare(a.id))){const k=Object.keys(it.assets||{});
    const runs=[...new Set(k.map(x=>x.split(".")[2]).filter(Boolean))].sort().reverse();
    const r=runs.find(r=>need.every(p=>k.some(x=>x.includes("."+r+".")&&x.includes("."+p+"."))));if(r){item=it;run=r;ks=k;break;}}
  if(!item)throw new Error("Zurzeit keine vollständige Prognose verfügbar – später nochmals versuchen");
  let meta=await metaGet("wxmeta",null);if(!meta||Date.now()-meta.t>30*864e5){onStep&&onStep("Prognosepunkte");const tx=await fetchText1252("https://data.geo.admin.ch/ch.meteoschweiz.ogd-local-forecasting/ogd-local-forecasting_meta_point.csv");
    const rows=tx.split(/\r?\n/).slice(1).map(l=>l.split(";")).filter(c=>c.length>13);meta={t:Date.now(),p:rows.map(c=>[+c[0],c[4],+c[9],+c[12],+c[13],c[5]==="Station"?"S":c[5]==="Point of Interest"?"P":"O"])};await metaSet("wxmeta",meta);}
  const idx=new Map(meta.p.map((p,i)=>[p[0],i]));const par={tx:"tre200dx",tn:"tre200dn",rr:"rka150d0",sy:"jp2000d0",q10:"rreq10p0",q90:"rreq90p0"};const dates=new Set();const raw={};
  for(const [k,p] of Object.entries(par)){onStep&&onStep({tx:"Höchsttemperatur",tn:"Tiefsttemperatur",rr:"Niederschlag",sy:"Wettersymbol",q10:"Niederschlag (Bandbreite)",q90:"Niederschlag (Bandbreite)"}[k]);const key=ks.find(x=>x.includes("."+run+".")&&x.includes("."+p+"."));
    if(!key){if(k==="sy"||k==="q10"||k==="q90"){raw[k]=new Map();continue;}throw new Error("Prognose unvollständig ("+p+")");}
    const tx=await fetchText1252(item.assets[key].href);const m=new Map();for(const l of tx.split(/\r?\n/).slice(1)){const c=l.split(";");if(c.length<4)continue;const d=c[2].slice(0,8);dates.add(d);
      const v=parseFloat(c[3]);(m.get(+c[0])||m.set(+c[0],{}).get(+c[0]))[d]=isFinite(v)?v:null;}raw[k]=m;}
  const D=[...dates].sort();const v={tx:[],tn:[],rr:[],sy:[],q10:[],q90:[]};for(const p of meta.p){for(const k of ["tx","tn","rr","sy","q10","q90"]){const m=raw[k].get(p[0])||{};v[k].push(D.map(d=>m[d]!=null?m[d]:null));}}
  const out={t:Date.now(),run,dates:D.map(d=>`${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`),v};await metaSet("wx",out);return out;}
