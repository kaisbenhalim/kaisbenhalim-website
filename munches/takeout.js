/* Read Google Takeout lists on-device, without sending the archive to a service. */
(() => {
  "use strict";
  const utf8 = new TextDecoder("utf-8", {fatal:true});
  const maxMember = 64 * 1024 * 1024;
  const maxDirectory = 32 * 1024 * 1024;
  const text = value => typeof value === "string" ? value.trim() : "";
  const unique = values => [...new Set(values.filter(Boolean))];
  const unsupported = reason => Object.assign(new Error(reason), {kind:"unsupported"});

  async function readAt(file, offset, length) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > file.size) {
      throw new Error("ZIP data extends beyond the selected file.");
    }
    return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  }
  const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function uint64(v, at) {
    const value = Number(v.getBigUint64(at, true));
    if (!Number.isSafeInteger(value)) throw unsupported("ZIP offset is too large for this browser.");
    return value;
  }
  async function zipEntries(file) {
    const tailStart = Math.max(0, file.size - 65557);
    const tail = await readAt(file, tailStart, file.size - tailStart);
    const t = view(tail);
    let end = tail.length - 22;
    while (end >= 0 && (t.getUint32(end, true) !== 0x06054b50 || end+22+t.getUint16(end+20,true) !== tail.length)) end--;
    if (end < 0) throw new Error("Could not read the ZIP directory. Check that the download finished.");
    if (t.getUint16(end+4,true) || t.getUint16(end+6,true) || t.getUint16(end+8,true)!==t.getUint16(end+10,true)) {
      throw unsupported("This is a spanned ZIP. Select the complete, individually downloadable Takeout ZIP files.");
    }
    let entries = t.getUint16(end+10,true), length = t.getUint32(end+12,true), start = t.getUint32(end+16,true);
    if (entries===65535 || length===0xffffffff || start===0xffffffff) {
      const locator = view(await readAt(file,tailStart+end-20,20));
      if (locator.getUint32(0,true)!==0x07064b50 || locator.getUint32(16,true)!==1) throw unsupported("Unsupported ZIP64 directory layout.");
      const z = view(await readAt(file,uint64(locator,8),56));
      if (z.getUint32(0,true)!==0x06064b50 || z.getUint32(16,true) || z.getUint32(20,true)) throw unsupported("Unsupported ZIP64 directory.");
      entries=uint64(z,32); length=uint64(z,40); start=uint64(z,48);
    }
    if (length>maxDirectory) throw unsupported("ZIP directory is too large. Export only Saved and Maps (your places).");
    const bytes = await readAt(file,start,length), d = view(bytes), members = [];
    let at=0;
    for (let i=0;i<entries;i++) {
      if (at+46>length || d.getUint32(at,true)!==0x02014b50) throw new Error("Invalid ZIP directory entry.");
      const nameLen=d.getUint16(at+28,true), extraLen=d.getUint16(at+30,true), commentLen=d.getUint16(at+32,true);
      const next=at+46+nameLen+extraLen+commentLen;
      if (next>length) throw new Error("Truncated ZIP filename or metadata.");
      // Unrelated archive filenames can use legacy encodings. Takeout product names are ASCII.
      const name=new TextDecoder().decode(bytes.subarray(at+46,at+46+nameLen)).replaceAll("\\","/");
      const member={name, flags:d.getUint16(at+8,true), method:d.getUint16(at+10,true),
        crc:d.getUint32(at+16,true), compressed:d.getUint32(at+20,true), size:d.getUint32(at+24,true), offset:d.getUint32(at+42,true)};
      if ([member.size,member.compressed,member.offset].includes(0xffffffff)) {
        let pos=at+46+nameLen, stop=pos+extraLen, found=false;
        while (pos+4<=stop) {
          const id=d.getUint16(pos,true), size=d.getUint16(pos+2,true); pos+=4;
          if(pos+size>stop)throw new Error("Invalid ZIP entry extension.");
          if(id===1){
            let ext=pos;
            for(const key of ["size","compressed","offset"])if(member[key]===0xffffffff){
              if(ext+8>pos+size)throw new Error("Incomplete ZIP64 entry.");
              member[key]=uint64(d,ext); ext+=8;
            }
            found=true;break;
          }
          pos+=size;
        }
        if(!found)throw new Error("Missing ZIP64 entry extension.");
      }
      members.push(member);at=next;
    }
    return members;
  }
  const crcTable = Uint32Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);
    return i;
  });
  async function memberText(file, m) {
    if(m.flags&1)throw unsupported("Encrypted ZIP members cannot be read.");
    if(m.size>maxMember || m.compressed>maxMember)throw unsupported("This list exceeds the browser import limit of 64 MiB per file.");
    const h=view(await readAt(file,m.offset,30));
    if(h.getUint32(0,true)!==0x04034b50 || h.getUint16(8,true)!==m.method)throw new Error("Invalid ZIP member header.");
    const offset=m.offset+30+h.getUint16(26,true)+h.getUint16(28,true);
    if(offset+m.compressed>file.size)throw new Error("ZIP member is incomplete.");
    const blob=file.slice(offset,offset+m.compressed);
    let output;
    if(m.method===0)output=new Uint8Array(await blob.arrayBuffer());
    else if(m.method===8){
      let codec;
      try{codec=new DecompressionStream("deflate-raw");}
      catch{throw unsupported("This browser cannot decompress ZIP files. Use a current browser or select the extracted CSV and JSON files together.");}
      const reader=blob.stream().pipeThrough(codec).getReader();
      output=new Uint8Array(m.size);
      let filled=0;
      try{
        while(true){
          const {done,value}=await reader.read();if(done)break;
          if(filled+value.length>m.size)throw new Error("ZIP member has an invalid expanded length.");
          output.set(value,filled);filled+=value.length;
        }
        if(filled!==m.size)throw new Error("ZIP member ended early.");
      }catch(error){await reader.cancel().catch(()=>{});throw error;}
    }else throw unsupported("Unsupported ZIP compression method "+m.method+".");
    if(output.length!==m.size)throw new Error("ZIP length check failed.");
    let crc=0xffffffff;
    for(const b of output)crc=(crc>>>8)^crcTable[(crc^b)&255];
    if(((crc^0xffffffff)>>>0)!==m.crc)throw new Error("ZIP checksum failed.");
    return utf8.decode(output);
  }
  function readCsv(input) {
    const data=input.replace(/^\uFEFF/,"");
    const rows=[];
    let row=[], cell="", quoted=false, closed=false;
    for(let i=0;i<data.length;i++){
      const c=data[i];
      if(quoted){
        if(c==='"' && data[i+1]==='"'){cell+='"';i++;}
        else if(c==='"'){quoted=false;closed=true;}
        else cell+=c;
        continue;
      }
      if(c==='"' && !cell && !closed){quoted=true;continue;}
      if(c===","){row.push(cell);cell="";closed=false;continue;}
      if(c==="\r" || c==="\n"){
        if(c==="\r" && data[i+1]==="\n")i++;
        row.push(cell);rows.push(row);row=[];cell="";closed=false;continue;
      }
      if(closed && !/\s/.test(c))throw new Error("Unexpected text after a quoted CSV field.");
      cell+=c;
    }
    if(quoted)throw new Error("A quoted CSV field is incomplete.");
    if(row.length || cell || closed){row.push(cell);rows.push(row);}
    return rows;
  }
  function coordinates(lat,lng){
    if((typeof lat!=="number"&&!text(lat)) || (typeof lng!=="number"&&!text(lng)))return {};
    lat=Number(lat);lng=Number(lng);
    return Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&(lat!==0||lng!==0)?{lat,lng}:{};
  }
  function parseLink(raw) {
    let url;
    try{url=new URL(raw);}catch{return null;}
    if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.port)return null;
    const host=url.hostname.toLowerCase(), params=url.searchParams;
    const google=/^(?:(?:www|maps)\.)?google\.(?:com|cat|[a-z]{2}|(?:co|com)\.[a-z]{2})$/.test(host);
    const short=((host==="maps.app.goo.gl" || host==="g.page") && url.pathname.length>1) || (host==="goo.gl" && /^\/maps\/.+/.test(url.pathname));
    let path;
    try{path=decodeURIComponent(url.pathname);}catch{return null;}
    const mapsPath=/^\/maps(?:\/|$)/i.test(path);
    const legacySearch=path==="/search" && /^\d+$/.test(params.get("ludocid")||"");
    if(!short && (!google || (!(host.startsWith("maps.") && path==="/") && !mapsPath && !legacySearch)))return null;
    if(/^\/maps\/(?:dir|d|placelists|lists|contrib|preview)(?:\/|$)/i.test(path))return null;
    const ids=[];
    const data=path+" "+(params.get("data")||"");
    const feature=(params.get("ftid")||data).match(/0x[\da-f]+:0x([\da-f]{1,16})(?![\da-f])/i);
    const cid=params.get("cid")||params.get("ludocid");
    if(feature)ids.push("cid:"+BigInt("0x"+feature[1]).toString());
    if(cid && /^\d{1,20}$/.test(cid) && BigInt(cid)>0n && BigInt(cid)<=0xffffffffffffffffn)ids.push("cid:"+BigInt(cid).toString());
    const placeId=params.get("query_place_id")||params.get("place_id")||
      (params.get("q")||"").match(/^place_id:([\w-]+)$/i)?.[1]||data.match(/!1s(ChI[\w-]+)/)?.[1];
    if(placeId && /^[\w-]{8,256}$/.test(placeId))ids.push("place:"+placeId);
    const explicit=[...data.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)];
    const queryPin=(params.get("query")||params.get("q")||"").match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    const pair=explicit.length===1?explicit[0]:queryPin;
    if(!short && !ids.length && !pair && !/^\/maps\/place\/[^/@]+/i.test(path))return null;
    url.protocol="https:";
    for(const key of [...url.searchParams.keys()])if(/^(?:utm_.+|authuser|hl|entry|g_ep|g_st|g_mp|gclsrc|gclid|ved|sa)$/i.test(key))url.searchParams.delete(key);
    url.searchParams.sort();
    ids.push("url:"+url.href);
    let label=path.match(/\/maps\/place\/([^/]+)/)?.[1]?.replaceAll("+"," ")||"";
    if(label.startsWith("data=")||label.startsWith("@"))label="";
    return {ids:unique(ids),url:url.href,label,...(pair?coordinates(pair[1],pair[2]):{})};
  }
  function record(name,link,list,note="",comment="",tags="",extra={}){
    name=text(name)||link.label;
    if(!name && Number.isFinite(extra.lat))name="Saved pin "+extra.lat+", "+extra.lng;
    return {identity:link.ids[0],ids:link.ids,name:name||"Untitled Google Maps place",url:link.url,
      lists:[list],notes:unique([note,comment].map(text)),tags:unique(tags.split(";").map(text)),
      memberships:[{list,note:text(note),comment:text(comment),tags:text(tags)}],
      ...coordinates(link.lat,link.lng),...extra};
  }
  function csvRecords(input,list){
    const all=readCsv(input);
    const index=all.findIndex(row=>row.some(v=>["url","item_content_url"].includes(text(v).toLowerCase()))&&row.some(v=>text(v).toLowerCase()==="title"));
    if(index<0)throw unsupported("CSV does not contain the Google Saved Title and URL columns.");
    const headers=all[index].map(v=>text(v).toLowerCase());
    const records=[];let ignored=0;
    for(const cells of all.slice(index+1)){
      if(!cells.some(v=>text(v)))continue;
      const field=name=>cells[headers.indexOf(name)]||"";
      const link=parseLink(field("url")||field("item_content_url"));
      if(!link){ignored++;continue;}
      records.push(record(field("title"),link,list,field("note"),field("comment"),field("tags")));
    }
    return {records,ignored};
  }
  function starRecords(input){
    const geo=JSON.parse(input.replace(/^\uFEFF/,""));
    if(geo?.type!=="FeatureCollection"||!Array.isArray(geo.features))throw unsupported("JSON does not contain a Google Maps saved-place FeatureCollection.");
    const records=[];let ignored=0;
    for(const feature of geo.features){
      const props=feature?.properties||{}, loc=props.Location||{}, pt=loc["Geo Coordinates"]||{};
      let xy=feature?.geometry?.type==="Point" && Array.isArray(feature.geometry.coordinates)?coordinates(feature.geometry.coordinates[1],feature.geometry.coordinates[0]):{};
      if(xy.lat===undefined)xy=coordinates(pt.Latitude,pt.Longitude);
      const name=text(props.Title)||text(loc["Business Name"]);
      let link=parseLink(text(props["Google Maps URL"]));
      if(!link && xy.lat!==undefined){
        const url="https://www.google.com/maps/search/?api=1&query="+xy.lat+","+xy.lng;
        link={ids:["pin:"+xy.lat+","+xy.lng+":"+name],url,label:""};
      }
      if(!link){ignored++;continue;}
      const extra={...xy};
      for(const [key,value] of Object.entries({address:loc.Address,city:loc.City,country:loc["Country Code"]||loc.Country}))if(text(value))extra[key]=text(value);
      records.push(record(name,link,"Starred places",text(props.Note),text(props.Comment),"",extra));
    }
    return {records,ignored};
  }
  function mergeRows(records){
    // A single record can bridge a CID and a Place ID first encountered in separate files.
    const aliases=new Map(), groups=new Set();
    for(const r of records){
      const prior=unique(r.ids.map(id=>aliases.get(id)));
      const target=prior.shift() || {...r,ids:[],lists:[],notes:[],tags:[],memberships:[]};
      groups.add(target);
      for(const item of [...prior,r]){
        for(const field of ["ids","lists","notes","tags"])target[field]=unique([...target[field],...item[field]]);
        const seen=new Set(target.memberships.map(m=>JSON.stringify(m)));
        for(const m of item.memberships){const signature=JSON.stringify(m);if(!seen.has(signature)){target.memberships.push(m);seen.add(signature);}}
        if(target.name==="Untitled Google Maps place" && item.name)target.name=item.name;
        if(target.lat===undefined && item.lat!==undefined)Object.assign(target,coordinates(item.lat,item.lng));
        for(const key of ["address","city","country"])if(!target[key]&&item[key])target[key]=item[key];
        if(item!==target)groups.delete(item);
      }
      target.identity=target.ids.find(id=>id.startsWith("cid:"))||target.ids.find(id=>id.startsWith("place:"))||target.ids[0];
      for(const id of target.ids)aliases.set(id,target);
    }
    return Array.from(groups,({ids,...row})=>({...row,aliases:ids}));
  }
  function product(path,standalone=false){
    if(/(?:^|\/)(?:__MACOSX|\.\.?)(?:\/|$)/.test(path))return null;
    const name=path.split("/").pop();
    if( ((standalone && !path.includes("/")) || /(?:^|\/)Saved\//i.test(path)) && /\.csv$/i.test(name)){
      return {type:"list",list:name.slice(0,-4)};
    }
    if( ((standalone && !path.includes("/")) || /(?:^|\/)Maps \(your places\)\//i.test(path)) && /^Saved Places\.(?:json|geojson)$/i.test(name)){
      return {type:"stars",list:"Starred places"};
    }
    return null;
  }
  async function parse(files){
    const counts={archives:0,files:0,records:0,unique:0,duplicates:0,ignored:0,unsupported:0,corrupt:0,unlocated:0,unrelatedFiles:0};
    const report={files:[],warnings:[],counts};
    const records=[];
    function failure(name,error){
      const status=error.kind==="unsupported"?"unsupported":"corrupt";
      counts[status]++;
      report.warnings.push(name+" — "+error.message);
      report.files.push({name,status,reason:error.message});
    }
    async function consume(name,kind,read){
      try{
        const input=await read();
        const result=kind.type==="list"?csvRecords(input,kind.list):starRecords(input);
        for(const r of result.records)records.push(r);
        counts.files++;counts.ignored+=result.ignored;counts.records+=result.records.length+result.ignored;
        report.files.push({name,list:kind.list,status:"parsed",records:result.records.length,ignored:result.ignored});
      }catch(error){failure(name,error);}
    }
    for(const file of Array.from(files||[])){
      const name=file.name||"archive.zip";
      try{
        if(/\.zip$/i.test(name)){
          counts.archives++;
          const members=await zipEntries(file);let matched=0;
          for(const m of members){
            const kind=product(m.name);
            if(!kind){counts.unrelatedFiles++;continue;}
            matched++;
            await consume(name+" / "+m.name,kind,()=>memberText(file,m));
          }
          if(!matched)report.warnings.push(name+" contains no recognised Saved list CSVs or Maps (your places)/Saved Places.json.");
        }else{
          const kind=product(name,true);
          if(!kind)throw unsupported("Select Takeout ZIP files or extracted Saved list CSVs and Saved Places.json.");
          if(file.size>maxMember)throw unsupported("This file exceeds the import limit of 64 MiB per list.");
          await consume(name,kind,async()=>utf8.decode(new Uint8Array(await file.arrayBuffer())));
        }
      }catch(error){failure(name,error);}
    }
    const rows=mergeRows(records);
    counts.unique=rows.length;counts.duplicates=records.length-rows.length;
    counts.unlocated=rows.filter(r=>r.lat===undefined).length;
    return {rows,report};
  }
  globalThis.Takeout=Object.freeze({parse});
})();
