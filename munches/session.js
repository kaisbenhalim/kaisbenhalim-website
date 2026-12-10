"use strict";

window.Munches = (() => {
  const origins = ["https://munches-api.kaisbenhalim.com","https://kais-munches.vercel.app"];
  let activeEndpoint;
  async function connect() {
    if (!activeEndpoint) {
      activeEndpoint=Promise.any(origins.map(async origin=>{
        const endpoint=origin+"/api/service";
        const response=await fetch(endpoint+"?path=/session",{cache:"no-store",credentials:"omit",redirect:"error",
          referrerPolicy:"no-referrer",signal:AbortSignal.timeout(9000)});
        if(response.status!==401 || (await response.json()).error!=="Enter your Munches password.")throw Error("Unexpected service");
        return endpoint;
      })).catch(error=>{activeEndpoint=null;throw error;});
    }
    return activeEndpoint;
  }
  const key = "munches.session.v1";
  const form = document.querySelector("#munches-login form");
  const status = document.querySelector("#munches-login [role=status]");
  const input = form.elements.password;
  let token = "";
  try { token=localStorage.getItem(key) || ""; } catch {}
  function forget() {
    token="";
    try {localStorage.removeItem(key);} catch {}
    document.body.classList.add("munches-locked");
  }
  async function endpointFor(path) {
    const target=new URL(path,"https://munches.invalid");
    const api=new URL(await connect());
    api.searchParams.set("path",target.pathname);
    for(const [k,v] of target.searchParams) if(k!=="path") api.searchParams.set(k,v);
    return api;
  }
  async function request(path,init={}) {
    const headers=new Headers(init.headers);
    if(token)headers.set("Authorization","Bearer "+token);
    const res=await fetch(await endpointFor(path),{...init,headers,credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer"});
    if(res.status===401 && path!=="/login"){forget(); status.textContent="Your sign-in has expired. Enter your password to continue.";}
    return res;
  }
  let unlock;
  const ready = new Promise(resolve=>{unlock=resolve;});
  const photoId=new URLSearchParams(location.search).get("photo");
  async function showGuide() {
    status.textContent="";
    if(photoId && /^[a-f0-9-]{36}$/.test(photoId)){
      status.textContent="Opening screenshot…";
      const result=await request("/api/captures/"+photoId+"/image");
      if(!result.ok) {status.textContent="This screenshot is unavailable.";return;}
      const image=document.createElement("img");image.alt="Saved recommendation screenshot";
      image.src=URL.createObjectURL(await result.blob());image.style.maxWidth="100%";
      document.body.replaceChildren(image);return;
    }
    document.body.classList.remove("munches-locked");unlock();
  }
  form.addEventListener("submit",async event=>{
    event.preventDefault();const button=form.querySelector("button");button.disabled=true;
    try {
      const res=await request("/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:input.value})});
      if(!res.ok){status.textContent=res.status===401?"Incorrect password. Try again.":"Sign-in is unavailable. Try again shortly.";return;}
      token=(await res.json()).token;
      try{localStorage.setItem(key,token);}catch{}
      input.value="";await showGuide();
    }catch{status.textContent="Could not reach Munches. Check your connection and try again.";}
    finally{button.disabled=false;}
  });
  document.querySelector("#munches-logout").addEventListener("click",()=>{forget();location.reload();});
  if(token) request("/session").then(r=>{if(r.ok)return showGuide();if(r.status!==401)status.textContent="Could not restore your sign-in. Reload to retry.";})
    .catch(()=>{status.textContent="Could not reach Munches. Reload to retry.";});
  function photoUrl(path){
    const match=String(path).match(/^\/api\/captures\/([a-f0-9-]{36})\/image$/);
    if(!match)return null;
    const url=new URL(location.pathname,location.origin);url.searchParams.set("photo",match[1]);return url.href;
  }
  async function uploadCapture(formData){
    const photo=formData.get("image");
    if(!photo || photo.size<=3*1024*1024)return request("/api/captures",{method:"POST",body:formData});
    const id=formData.get("id"), parts=[], size=2*1024*1024;
    for(let pos=0;pos<photo.size;pos+=size){
      const part=photo.slice(pos,pos+size);
      const hash=await crypto.subtle.digest("SHA-256",await part.arrayBuffer());
      const hex=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
      const res=await request("/upload/"+id+"/"+parts.length+"/"+hex,{method:"POST",body:part});
      if(!res.ok)return res;parts.push(hex);
    }
    return request("/api/captures",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({id,parts,sender:formData.get("sender"),text:formData.get("text")})});
  }
  return {ready,request,photoUrl,uploadCapture};
})();
