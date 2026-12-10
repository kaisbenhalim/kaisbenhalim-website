"use strict";

const repo = "https://github.com/kaisbenhalim/shanghai-food-recs";
const cities = Object.assign(Object.create(null),{
  Shanghai: {name:"上海", centre:[31.220,121.457]},
  Guangzhou: {name:"广州", centre:[23.123,113.294]},
  Chengdu: {name:"成都", centre:[30.656,104.083]},
  Shenzhen: {name:"深圳", centre:[22.534,113.998]}
});
const unknownCity = "City to confirm";
const nearby = "@nearby";
const radiusKm = 5;
const pageSize = 60;
const $ = id => document.getElementById(id);
const node = (tag, text = "", cls = "") => {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = cls;
  return element;
};
function link(text, url, cls = "") {
  let href;
  try { href = new URL(url); } catch { return node("span",text); }
  if (!["https:","http:"].includes(href.protocol)) return node("span",text);
  const el = node("a",text,cls);
  el.href = href.href; el.target = "_blank"; el.rel = "noopener noreferrer";
  return el;
}
const cityOf = place => place.city || "Shanghai";
const norm = text => String(text || "").normalize("NFKC").toLowerCase().replace(/[’']/g,"'");
const data = {places:{}, pins:[], filter:"all", city:"Shanghai", open:null, branch:"", user:null, watch:null, userLayer:null, accuracy:null};
let basePlaces = {};
let basePins = [];
let library = {places:[], visits:[], captures:[], filed:[]};
let loadSequence = 0, listLimit = pageSize;
let map, points, streetTiles, mapReady=false;
let allowedKeys = new Set(), markerFrame = 0;
const fallbackCities = new Set(), markers = new Map();
const aliasKeys = new Map();
const resolveKey = key => aliasKeys.get(key) || key;
const pinsByKey = new Map(), closest = new Map(), searchText = new Map(), recommenders = new Map(), visitFlags = new Map();
// Invert the mainland Amap offset before placing a pin on the WGS84 street map.
function fromGaode(lat,lon) {
  if(lon<72.004 || lon>137.8347 || lat<0.8293 || lat>55.8271) return [lat,lon];
  const x=lon-105,y=lat-35,pi=Math.PI,sin=Math.sin;
  const waves=(sin(6*x*pi)+sin(2*x*pi))*40/3;
  let a=-100+2*x+3*y+.2*y*y+.1*x*y+.2*Math.sqrt(Math.abs(x))+waves;
  let o=300+x+2*y+.1*x*x+.1*x*y+.1*Math.sqrt(Math.abs(x))+waves;
  a+=(20*sin(y*pi)+40*sin(y*pi/3)+160*sin(y*pi/12)+320*sin(y*pi/30))*2/3;
  o+=(20*sin(x*pi)+40*sin(x*pi/3)+150*sin(x*pi/12)+300*sin(x*pi/30))*2/3;
  const r=lat*pi/180,m=1-.00669342162296594323*sin(r)**2,root=Math.sqrt(m);
  return [lat-a*180/(6335552.717000426/(m*root)*pi),lon-o*180/(6378245/root*Math.cos(r)*pi)];
}
function km(a,b) {
  const rad=Math.PI/180, dl=(a[0]-b[0])*rad, dn=(a[1]-b[1])*rad;
  const h=Math.sin(dl/2)**2+Math.cos(a[0]*rad)*Math.cos(b[0]*rad)*Math.sin(dn/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(h,1)));
}
const distanceLabel = n => n<1 ? Math.round(n*1000/10)*10+" m" : (n<10?n.toFixed(1):Math.round(n))+" km";

function mapLink(p,b={},label="") {
  if (p.google && label===(p.google.address||"")) return p.google.url;
  if (b.amap) return b.amap;
  if (b.poi) return "https://uri.amap.com/marker?"+new URLSearchParams({poiid:b.poi,callnative:"1",src:"shanghai-food-recs"});
  const keyword=b.query || [p.query||p.chinese||p.name,b.address].filter(Boolean).join(" ");
  const city=cityOf(p);
  if (p.google || !cities[city]) return "https://www.google.com/maps/search/?"+new URLSearchParams({api:"1",query:[keyword,city===unknownCity?"":city].filter(Boolean).join(" ")});
  return "https://uri.amap.com/search?"+new URLSearchParams({keyword,city:cities[city].name,callnative:"1",src:"shanghai-food-recs"});
}
const pinsFor = key => pinsByKey.get(key) || [];
const savedInMap = p => Object.values(p.branches).some(b=>b.saved) || p.tips.some(t=>t.origin?.startsWith("Amap saved places"));
const distance = key => closest.get(key)?.km ?? Infinity;
const isFavourite = (key,p) => {
  const verdict = visitFlags.get(key)?.verdict;
  return verdict ? verdict==="favourite" : Boolean(p.favourite);
};
function updateDistances() {
  closest.clear();
  if (!data.user) return;
  for (const pin of data.pins) {
    const d = km(data.user,pin.xy);
    if (d<distance(pin.key)) closest.set(pin.key,{km:d,pin});
  }
}
function googlePlace(row) {
  const branch = row.address || "";
  return {name:row.name,city:row.city || unknownCity,category:"Google Maps save",google:row,
    tips:[],branches:branch?{[branch]:{address:branch}}:{}};
}
function updateCatalogue() {
  aliasKeys.clear();
  const places = Object.assign(Object.create(null),basePlaces);
  const pins = basePins.filter(pin=>places[pin.key]);
  for (const row of library.places) {
    const key = "google:"+row.identity;
    places[key] = googlePlace(row);
    for (const alias of row.aliases||[]) aliasKeys.set(alias.startsWith("google:")?alias:"google:"+alias,key);
    if (Number.isFinite(row.lat) && Number.isFinite(row.lng)) {
      pins.push({key,branch:row.address||"",xy:[row.lat,row.lng],precision:"Google Maps export"});
    }
  }
  if (data.open) data.open=resolveKey(data.open);
  library.visits=library.visits.map(v=>resolveKey(v.key)===v.key?v:{...v,key:resolveKey(v.key)});
  const captureImages=new Map(library.captures.filter(c=>c.imageUrl).map(c=>[c.id,c.imageUrl]));
  const filedKeys = new Set();
  for (const item of library.filed) {
    if (!item.key || !item.name) continue;
    const key = resolveKey(item.key);
    if (!filedKeys.has(key)) {
      const existing = places[key] || {name:item.name,city:item.city||unknownCity,category:"Recommendation",tips:[],branches:{}};
      places[key] = {...existing,branches:Object.assign(Object.create(null),existing.branches),tips:existing.tips.slice()};
      filedKeys.add(key);
    }
    const p = places[key];
    if (item.branch && !p.branches[item.branch]) p.branches[item.branch] = {address:item.branch};
    p.tips.push({who:item.sender||"Source unrecorded",branch:item.branch,order:item.order,original:item.text,sourceImage:captureImages.get(item.captureId),origin:"Inbox"});
  }
  data.places = places; data.pins = pins; pinsByKey.clear(); searchText.clear(); recommenders.clear(); visitFlags.clear();
  for (const pin of pins) {
    if (!pinsByKey.has(pin.key)) pinsByKey.set(pin.key,[]);
    pinsByKey.get(pin.key).push(pin);
  }
  for (const v of library.visits) {
    const when = v.date+" "+(v.created||"");
    const flag = visitFlags.get(v.key) || {when:"",verdict:""};
    if (v.verdict!=="been" && when>flag.when) { flag.when=when; flag.verdict=v.verdict; }
    visitFlags.set(v.key,flag);
  }
  for (const [key,p] of Object.entries(places)) {
    const row = p.google;
    const people=new Map();
    for (const t of p.tips) {
      const who=t.who?.trim();
      if (who && norm(who)!=="source unrecorded" && t.origin!=="Personal note" && !people.has(norm(who))) people.set(norm(who),who);
    }
    recommenders.set(key,[...people.values()]);
    searchText.set(key,norm([p.name,p.chinese,p.style,p.category,cityOf(p),JSON.stringify(p.branches),
      ...p.tips.map(t=>[t.who,t.order,t.note].join(" ")),...(row?.lists||[]),...(row?.notes||[]),...(row?.tags||[]),
      ...(row?.memberships||[]).map(m=>[m.note,m.comment,m.tags].join(" ")),row?.address,row?.country,row?.url].join(" ")));
  }
  updateDistances();
  const names=[...new Set(Object.values(places).map(cityOf))].sort((a,b)=>a==="Shanghai"?-1:b==="Shanghai"?1:a.localeCompare(b));
  const options = names.map(city=>new Option(city,city));
  const nearOpt = new Option("Near me · "+radiusKm+" km",nearby);
  nearOpt.disabled = !data.user;
  $("city").replaceChildren(nearOpt,...options);
  if (data.city!==nearby && !names.includes(data.city)) data.city=names[0]||"Shanghai";
  $("city").value = data.city;
  $("map-summary").textContent=Object.keys(places).length+" places · "+pins.length+" mapped locations";
}
function grouped() {
  const query=norm($("search").value.trim());
  return Object.entries(data.places).filter(([key,p])=>{
    if (data.city===nearby ? distance(key)>radiusKm : cityOf(p)!==data.city) return false;
    if (data.filter==="shared" && recommenders.get(key).length<2) return false;
    if (data.filter==="faves" && !isFavourite(key,p)) return false;
    if (data.filter==="been" && !visitFlags.has(key)) return false;
    if (data.filter==="google" && !p.google) return false;
    if (data.filter==="saved" && !savedInMap(p)) return false;
    if (data.filter==="pinned" && !pinsFor(key).length) return false;
    return !query || searchText.get(key).includes(query);
  }).sort(([ka,a],[kb,b])=>{
    const da=distance(ka), db=distance(kb);
    if (da!==db) return da<db?-1:1;
    return Number(isFavourite(kb,b))-Number(isFavourite(ka,a)) || recommenders.get(kb).length-recommenders.get(ka).length || a.name.localeCompare(b.name);
  });
}
function icon(active=false){
  return L.divIcon({className:active?"food-pin focus-pin":"food-pin",iconSize:active?[19,19]:[14,14],iconAnchor:active?[9,9]:[7,7]});
}
function scheduleMarkers() {
  if (!mapReady || markerFrame) return;
  markerFrame = requestAnimationFrame(()=>{
    markerFrame = 0;
    const bounds = map.getBounds().pad(.12);
    const centre = map.getCenter();
    const visible = data.pins.filter(pin=>allowedKeys.has(pin.key) && bounds.contains(pin.xy) &&
      (data.city!==nearby || (data.user && km(data.user,pin.xy)<=radiusKm)));
    if (visible.length>250) {
      const centreXY=[centre.lat,centre.lng];
      const priority=new Map(visible.map(pin=>[pin,pin.key===data.open && pin.branch===data.branch?-1:km(centreXY,pin.xy)]));
      visible.sort((a,b)=>priority.get(a)-priority.get(b)); visible.length=250;
    }
    const keep=new Set(visible);
    for (const [pin,m] of markers) if (!keep.has(pin)) {points.removeLayer(m); markers.delete(pin);}
    for (const pin of visible) {
      const active = pin.key===data.open && pin.branch===data.branch;
      const existing=markers.get(pin);
      if (existing) {
        if (existing.options.active!==active) {existing.options.active=active;existing.setIcon(icon(active));}
        continue;
      }
      const p=data.places[pin.key], title=[p.name,pin.branch].filter(Boolean).join(" · ");
      const marker=L.marker(pin.xy,{icon:icon(active),active,title,alt:title,autoPanOnFocus:false})
        .bindTooltip(node("span",title)).on("click",()=>selectPlace(pin.key,pin.branch,false)).addTo(points);
      markers.set(pin,marker);
    }
  });
}
const flagLabels = {favourite:"♥ My favourite",return:"Would return",pass:"Pass"};
function visitLabel(key,p) {
  if (isFavourite(key,p)) return "♥ My favourite";
  const flag=visitFlags.get(key);
  return flag ? flagLabels[flag.verdict] || "Visited" : "";
}
function renderList() {
  const entries=grouped();
  allowedKeys=new Set(entries.map(([key])=>key));
  if (data.open) allowedKeys.add(data.open);
  scheduleMarkers();
  $("count").textContent=entries.length+" places";
  if (data.open) return;
  const list=$("list"), content=document.createDocumentFragment();
  if (!entries.length) content.append(node("p",data.city===nearby?"No matching saves within "+radiusKm+" km. Change the city or filters to see more places.":"No matching places. Try another city, filter or search.","empty"));
  for (const [key,p] of entries.slice(0,listLimit)) {
    const row=node("button","","row"); row.type="button";
    const near=closest.get(key), chosen=near?.pin.branch || "";
    row.append(node("div",p.name,"row-name"));
    row.append(node("div",[p.chinese,p.style||p.category,data.city===nearby?cityOf(p):"",near?distanceLabel(near.km):pinsFor(key).length?"On map":"Pin unconfirmed",visitLabel(key,p)].filter(Boolean).join(" · "),"row-meta"));
    const by = recommenders.get(key).join(", ");
    const names = by || (p.google?(p.google.lists||[]).join(", "):savedInMap(p)?"Saved in Amap · sender unknown":"Sender unknown");
    row.append(node("div",[chosen,names].filter(Boolean).join(" · "),"row-sub"));
    const order = (chosen && p.tips.find(t=>t.branch===chosen && t.order)) || p.tips.find(t=>!t.branch && t.order);
    if (order) row.append(node("div","Order · "+order.order,"row-sub"));
    row.onclick=()=>selectPlace(key,near?.pin.branch??null);
    content.append(row);
  }
  if (entries.length>listLimit) {
    const more=node("button","Show "+Math.min(pageSize,entries.length-listLimit)+" more","list-more"); more.type="button";
    more.onclick=()=>{listLimit+=pageSize;renderList();}; content.append(more);
  }
  list.replaceChildren(content);
}
function closeDetail() {
  data.open=null; data.branch="";
  $("detail").hidden=true; $("browse").hidden=false; $("list").hidden=false;
  renderList();
}
function appendTips(tips,target) {
  for (const t of tips) {
    const tip=node("div","","tip");tip.append(node("div",t.who==="Source unrecorded"?"Sender unknown":t.who,"who"));
    if (t.order) tip.append(node("div","Order · "+t.order,"dish"));
    if (t.note) tip.append(node("div",t.note));
    if (t.original || t.sourceImage) {
      const details=node("details");
      details.append(node("summary","Original recommendation"));
      if (t.original) {
        const original=node("p");
        for (const part of t.original.split(/(https?:\/\/[^\s<>"，。]+)/gi)) original.append(/^https?:\/\//i.test(part)?link(part,part):part);
        details.append(original);
      }
      if (typeof t.sourceImage==="string" && t.sourceImage.startsWith("/api/captures/")) {
        details.append(link("View original screenshot",window.Munches ? Munches.photoUrl(t.sourceImage) : new URL(t.sourceImage,location.origin).href));
      }
      tip.append(details);
    }
    target.append(tip);
  }
}
function appendGoogle(row,el) {
  const section=node("section","","branch");
  section.append(node("h3","Google Maps lists"));
  const shown=new Set(), memberships=row.memberships||[];
  for (const m of memberships) {
    const item=node("div","","tip");
    item.append(node("strong",m.list));
    for (const note of new Set([m.note,m.comment].filter(Boolean))) {item.append(node("p",note,"google-note"));shown.add(note);}
    if (m.tags?.length) item.append(node("p",String(m.tags).split(";").join(" · "),"secondary"));
    section.append(item);
  }
  const memberLists=new Set(memberships.map(m=>m.list));
  for (const list of row.lists||[]) if (!memberLists.has(list)) section.append(node("p",list));
  for (const note of row.notes||[]) if (!shown.has(note)) section.append(node("p",note,"google-note"));
  el.append(section);
}
function updateDetailDistances() {
  if (!data.open) return;
  for (const el of $("detail").querySelectorAll("[data-distance-branch]")) {
    const pin=pinsFor(data.open).find(p=>p.branch===el.dataset.distanceBranch);
    el.hidden=!data.user || !pin;
    if (!el.hidden) el.textContent=distanceLabel(km(data.user,pin.xy))+" away";
  }
}
function selectPlace(key, branch=null, pan=true) {
  const p=data.places[key]; if (!p) return;
  const pins=pinsFor(key);
  const pin = branch===null ? closest.get(key)?.pin || pins[0] : pins.find(n=>n.branch===branch);
  const chosen = branch ?? pin?.branch ?? Object.keys(p.branches)[0] ?? "";
  data.open=key;data.branch=chosen;allowedKeys.add(key);
  $("browse").hidden=true; $("list").hidden=true;
  const el=$("detail");el.hidden=false;el.replaceChildren();el.scrollTop=0;
  const back=node("button","All places","back");back.onclick=closeDetail;el.append(back,node("h2",p.name));
  el.append(node("p",[p.chinese,cityOf(p),p.google?.country,p.style||p.category,visitLabel(key,p)].filter(Boolean).join(" · "),"secondary"));
  let branches=Object.entries(p.branches);
  if (!branches.length || pins.some(n=>!n.branch) || (p.google && !p.google.address)) branches=[["",{}],...branches.filter(([name])=>name)];
  branches.sort(([a],[b])=>Number(b===chosen)-Number(a===chosen));
  for (const [label,b] of branches) {
    const wrap=node("section","","branch");
    if (branches.length>1 && label===chosen) wrap.append(node("span","Selected branch","selected-branch"));
    if (label) wrap.append(node("h3",label));
    const branchInfo=[b.address===label?"":b.address,b.price,b.hours].filter(Boolean).join(" · ");
    if (branchInfo) wrap.append(node("p",branchInfo,"secondary"));
    if (label) appendTips(p.tips.filter(t=>t.branch===label),wrap);
    if (label===chosen) appendTips(p.tips.filter(t=>!t.branch),wrap);
    const actions=node("div","","actions"), match=pins.find(n=>n.branch===label);
    if (label!==chosen) {
      const choose=node("button","Select this branch"); choose.onclick=()=>selectPlace(key,label); actions.append(choose);
    }
    const url=mapLink(p,b,label);
    let navText=b.amap||b.poi?"Open Amap pin":cities[cityOf(p)]?"Search Amap":"Search Google Maps";
    if (p.google) {
      navText=label===(p.google.address||"") ?
        (p.google.identity.startsWith("pin:")?"Open coordinates in Google Maps":"Open original Google Maps save") : "Search Google Maps";
    }
    if (url) actions.append(link(navText,url,"primary"));
    if (match) {
      if (match.precision && !["venue","poi"].includes(match.precision)) wrap.append(node("p","Map pin · "+match.precision+(match.note?" · "+match.note:""),"secondary"));
      if (match.source) wrap.append(link("Pin source",match.source,"secondary"));
      if (mapReady) {
        const focus=node("button","Show pin");focus.onclick=()=>{map.setView(match.xy,16);markers.get(match)?.openTooltip();};actions.append(focus);
      }
      const dist=node("span","","secondary");dist.dataset.distanceBranch=label;actions.append(dist);
    } else actions.append(node("span","Pin unconfirmed","secondary"));
    wrap.append(actions);
    if (label===chosen) Library.showVisits(wrap,key,p,chosen);
    el.append(wrap);
  }
  if (p.google) appendGoogle(p.google,el);
  if (Object.hasOwn(basePlaces,key)) el.append(link("Full card on GitHub",repo+"/blob/main/places/"+encodeURIComponent(key)+".md"));
  updateDetailDistances();
  if (pin && mapReady && pan) map.setView(pin.xy,Math.max(map.getZoom(),15));
  scheduleMarkers();
}
function loadFallback(city){
  if(fallbackCities.has(city)||!cities[city])return;
  fallbackCities.add(city);
  fetch("geo-tiles/"+city.toLowerCase()+".json").then(r=>r.ok?r.json():null).then(geo=>{
      if(!geo)return;
      const palette={
        park:{stroke:false,fillColor:"#cedac9",fillOpacity:0.95},
        water:{stroke:false,fillColor:"#a5cccf",fillOpacity:1},
        waterway:{color:"#a3cacb",weight:2},
        road:{color:"#fbfaf4",weight:1.6},artery:{color:"#d5bd96",weight:2.4},rail:{color:"#b7b6aa",weight:1.4,dashArray:"4 5"}
      };
      L.geoJSON(geo,{pane:"fallback",interactive:false,renderer:L.canvas({pane:"fallback"}),
        style:f=>palette[f.properties.kind]||palette.road,
        pointToLayer:(f,latlng)=>L.marker(latlng,{pane:"fallback",interactive:false,icon:L.divIcon({className:"neighbourhood-label",html:node("span",f.properties.name),iconSize:[100,18],iconAnchor:[50,9]})})
      }).addTo(map);

    }).catch(()=>{});
}
function cityView() {
  if (!mapReady) return;
  if (data.city===nearby && data.user) {map.setView(data.user,14);return;}
  loadFallback(data.city);
  const pins=data.pins.filter(pin=>cityOf(data.places[pin.key])===data.city);
  if (pins.length>1) map.fitBounds(L.latLngBounds(pins.map(p=>p.xy)),{paddingTopLeft:[33,70],paddingBottomRight:[33,24],maxZoom:14});
  else if (pins.length || cities[data.city]) map.setView(pins[0]?.xy||cities[data.city].centre,13);
  else map.setView([20,0],2);
}
function setCity(value) {
  data.city=value; $("city").value=value; listLimit=pageSize; closeDetail(); cityView();
}
function setStatus(text) {
  $("location-status").textContent=text; $("location-status").hidden=!text;
}
function updateLocationView() {
  updateDistances();
  const opt=$("city").querySelector('option[value="@nearby"]');
  if (opt) opt.disabled=!data.user;
  if (data.open) {updateDetailDistances();scheduleMarkers();}
  else renderList();
}
function stopLocation(message) {
  if (data.watch!==null) navigator.geolocation.clearWatch(data.watch);
  data.watch=null;data.user=null;
  if (data.userLayer) {data.userLayer.remove();data.accuracy.remove();data.userLayer=null;data.accuracy=null;}
  $("locate").classList.remove("active");$("locate-label").textContent="Use my location";$("locate").setAttribute("aria-pressed","false");
  if (data.city===nearby) {
    data.city=data.open?cityOf(data.places[data.open]):$("city").dataset.previous||"Shanghai";
    $("city").value=data.city;
    cityView();
  }
  setStatus(message);updateLocationView();
}
function toggleLocation() {
  if (data.watch!==null) {stopLocation("Location sharing stopped.");return;}
  if (!window.isSecureContext || !navigator.geolocation) {setStatus("Open this HTTPS map in Safari or Chrome to use your location.");return;}
  let first=true;setStatus("Waiting for your location…");
  $("locate-label").textContent="Stop location";$("locate").classList.add("active");$("locate").setAttribute("aria-pressed","true");
  data.watch=navigator.geolocation.watchPosition(pos=>{
    const {latitude,longitude,accuracy}=pos.coords;
    data.user=[latitude,longitude];
    if (mapReady) {
      if (!data.userLayer) {
        data.accuracy=L.circle(data.user,{radius:accuracy,color:"#277cc0",fillOpacity:.10,weight:1,interactive:false}).addTo(map);
        data.userLayer=L.marker(data.user,{icon:L.divIcon({className:"geo-dot",iconSize:[14,14],iconAnchor:[7,7]}),title:"Your live location",zIndexOffset:1500}).addTo(map);
      } else {data.userLayer.setLatLng(data.user);data.accuracy.setLatLng(data.user).setRadius(accuracy);}
    }
    if (first) {
      if (!data.open) {
        $("city").dataset.previous=data.city;
        data.city=nearby; $("city").value=nearby; listLimit=pageSize;
      }
      if (mapReady) map.setView(data.user,14);
      first=false;
    }
    setStatus("Live location · accuracy "+distanceLabel(accuracy/1000));updateLocationView();
  },err=>{
    if (err.code===1) stopLocation("Location access was declined. Allow it in your browser settings to see nearby places.");
    else setStatus("No fresh location fix. Check Location Services or try outdoors.");
  },{enableHighAccuracy:true,maximumAge:10000,timeout:20000});
}
async function reloadLibrary() {
  const sequence=++loadSequence, pages={places:[],visits:[],captures:[],filed:[]};
  let cursor=null;
  try {
    do {
      const url="/api/library"+(cursor===null?"":"?cursor="+encodeURIComponent(cursor));
      const response=window.Munches ? await Munches.request(url) : await fetch(url,{cache:"no-store",credentials:"same-origin"});
      if (!response.ok) throw new Error("Could not load your library.");
      const page=await response.json();
      if (!Array.isArray(page.places)) throw new Error("The library is unavailable.");
      if (cursor===null) {
        pages.visits=page.visits||[];pages.captures=page.captures||[];pages.filed=page.filed||[];
      }
      pages.places.push(...page.places);
      const next=page.nextCursor;
      if (next!=null && (!Number.isSafeInteger(Number(next)) || Number(next)<=Number(cursor))) throw new Error("Could not read the next page.");
      cursor=next??null;
    } while (cursor!==null);
    if (sequence!==loadSequence) return;
    library=pages;
    const scroll=$("detail").scrollTop;
    updateCatalogue();renderList();
    if (data.open && data.places[data.open]) {selectPlace(data.open,data.branch,false);$("detail").scrollTop=scroll;}
    else if (data.open) closeDetail();
    $("library-status").hidden=true;
  } catch (error) {
    if (sequence===loadSequence) {
      $("library-status").hidden=false;
      $("library-status").textContent="Library sync unavailable. Reconnect or sign in to refresh imports and visits.";
    }
    throw error;
  }
}
async function applyUpdates(places,version){
  const storageKey="shanghai-map-updates-"+version;
  let patch;
  try{patch=JSON.parse(sessionStorage.getItem(storageKey));}catch{}
  if(location.hash.startsWith("#sync=")){
    try{
      let payload=location.hash.slice(6).replace(/-/g,"+").replace(/_/g,"/");
      const bytes=Uint8Array.from(atob(payload),c=>c.charCodeAt(0));
      const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      const incoming=JSON.parse(await new Response(stream).text());
      if(incoming.version!==version || !incoming.places || !Array.isArray(incoming.deleted))throw Error();
      for(const p of Object.values(incoming.places)){
        if(!p || typeof p.name!=="string" || !Array.isArray(p.tips) || !p.branches)throw Error();
      }
      patch=incoming;try{sessionStorage.setItem(storageKey,JSON.stringify(patch));}catch{}
      history.replaceState(null,"",location.pathname+location.search);
    }catch{setStatus("Open the current GitHub guide or load its places.json file to refresh.");}
  } else if(location.hash==="#import"){
    setStatus("Load the latest places.json from the GitHub guide using Load updated guide.");
  }
  if(patch?.version===version){Object.assign(places,patch.places);for(const key of patch.deleted)delete places[key];}
}
async function start() {
  if (window.Munches) await Munches.ready;
  const getJSON=async url=>{const r=window.Munches ? await Munches.request("/seed/"+url) : await fetch(url);if (!r.ok) throw new Error("Cannot load "+url);return r.json();};
  const [places,coords,release]=await Promise.all([getJSON("places.json"),getJSON("pins.json"),getJSON("release.json")]);
  await applyUpdates(places,release.version);
  basePlaces=places;
  basePins=coords.filter(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lng)).map(p=>({...p,xy:p.system==="gcj02"?fromGaode(p.lat,p.lng):[p.lat,p.lng]}));
  updateCatalogue();
  if(window.L){
    map=L.map("map",{zoomControl:false,attributionControl:true}).setView(cities.Shanghai.centre,13);
    mapReady=true;L.control.zoom({position:"bottomright"}).addTo(map);map.attributionControl.setPrefix(false);
    points=L.layerGroup().addTo(map);
    streetTiles=L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'}).addTo(map);
    let loadingError;
    streetTiles.on("tileerror",()=>{clearTimeout(loadingError);loadingError=setTimeout(()=>{$("basemap-status").hidden=false;},700);});
    streetTiles.on("tileload",()=>{clearTimeout(loadingError);$("basemap-status").hidden=true;});
    map.createPane("fallback");map.getPane("fallback").style.zIndex=190;
    map.attributionControl.addAttribution('<a href="https://openmaptiles.org/">OpenMapTiles</a>');
  } else setStatus("The map could not load. Your guide and Amap links are available below.");
  if (mapReady) map.on("moveend",scheduleMarkers);
  Library.init({reload:reloadLibrary,state:()=>library,placeName:key=>data.places[key]?.name,
    places:()=>data.places,city:()=>data.city===nearby||data.city===unknownCity?"":data.city});
  $("add").onclick=()=>Library.openCapture();$("inbox").onclick=()=>Library.openInbox();
  $("visits").onclick=()=>Library.openVisits();$("import").onclick=()=>Library.openImport();
  $("city").onchange=e=>setCity(e.target.value);
  $("search").oninput=()=>{listLimit=pageSize;renderList();};
  $("locate").onclick=toggleLocation;
  document.querySelectorAll("[data-filter]").forEach(button=>button.onclick=()=>{
    data.filter=button.dataset.filter;listLimit=pageSize;
    document.querySelectorAll("[data-filter]").forEach(x=>{x.classList.toggle("selected",x===button);x.setAttribute("aria-pressed",String(x===button));});renderList();
  });
  $("refresh").onclick=()=>$("file").click();
  $("file").onchange=async e=>{
    try {
      const f=e.target.files[0]; if (!f) return;const d=JSON.parse(await f.text());
      if (!Object.keys(d).length||!Object.values(d).every(p=>p&&typeof p.name==="string"&&Array.isArray(p.tips)&&p.branches&&typeof p.branches==="object")) throw Error();
      basePlaces=d;updateCatalogue();closeDetail();cityView();setStatus("Loaded your updated places.json for this visit.");
    } catch {setStatus("Choose places.json from your private guide.");} finally {e.target.value="";}
  };
  setCity("Shanghai");
  const params=new URLSearchParams(location.search), requested=params.get("place");
  const openRequested=()=>{
    const key=resolveKey(requested);
    if (key && data.places[key]) {setCity(cityOf(data.places[key]));selectPlace(key);return true;}
    return false;
  };
  const known=openRequested();
  const action=params.get("action");
  const trigger=new Map([["capture","add"],["import","import"],["visits","visits"],["inbox","inbox"]]).get(action);
  const opened=trigger ? $(trigger).onclick() : null;
  if (action==="inbox" || action==="visits") await opened;
  else await reloadLibrary().catch(()=>{});
  if (!known && !data.open) openRequested();
}
start().catch(()=>{setStatus("Could not load the guide. Reload the page to try again.");$("map-summary").textContent="Guide unavailable";});
window.addEventListener("pagehide",()=>{if(data.watch!==null)stopLocation("");});
