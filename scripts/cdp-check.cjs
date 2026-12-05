const http=require('http');
http.get('http://127.0.0.1:9222/json',res=>{let b='';res.on('data',d=>b+=d);res.on('end',()=>{
  const page=JSON.parse(b).find(p=>p.type==='page');
  const ws=new WebSocket(page.webSocketDebuggerUrl);
  let id=0; const pending=new Map();
  const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}));});
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}};
  ws.onopen=async()=>{
    await send('Runtime.enable');
    const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});return r.result&&r.result.value;};
    try{
      console.log('SPACES:', await evalJs("(async()=>{const s=await window.__TAURI_INTERNALS__.invoke('spaces_list'); return JSON.stringify(s.map(x=>({id:x.id,name:x.name,bannerHash:x.bannerHash,iconHash:x.iconHash})))})()"));
      console.log('BANNER DOM:', await evalJs("(()=>{const c=document.querySelector('.veil-channel-banner-container'); const w=document.querySelector('.veil-channel-banner'); const img=c&&c.querySelector('img'); return JSON.stringify({container:!!c, containerH:c?getComputedStyle(c).height:null, wrapper:!!w, html:c?c.innerHTML.slice(0,300):null, img: img?{src:img.src.slice(0,120),complete:img.complete,nw:img.naturalWidth,nh:img.naturalHeight,display:getComputedStyle(img).display,opacity:getComputedStyle(img).opacity}:null})})()"));
      console.log('IPC AVATAR:', await evalJs("(async()=>{try{const h=document.querySelector('.veil-channel-banner-container img'); if(!h) return 'no-img'; const u=await window.__TAURI_INTERNALS__.invoke('get_avatar',{hash:'local-073a6103-c66f-4047-b512-1c07ba254f17.png'}); return u.slice(0,80)+' len='+u.length;}catch(e){return 'ERR '+e}})()"));
    }catch(e){console.error('EVAL ERR',e);}
    ws.close();process.exit(0);
  };
});});
