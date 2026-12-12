// Minimal local compatibility API for manually approved scripts.
// No native IPC, privileged network requests, tab control, or background service.
export function createBrowserRuntime(initial, metadata, requested, extensionManifest) {
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const data = Object.assign(Object.create(null), initial || {});
  const logs = [];
  let sealed = false;
  // Cooperative execution only: arbitrary synchronous JS cannot be suspended.
  let pauseRequested = false;
  const waiters = new Set();
  const checkpoint = async () => {
    if (sealed) throw new Error("Execution ended");
    while (pauseRequested && !sealed) await new Promise(resolve => waiters.add(resolve));
    if (sealed) throw new Error("Execution ended");
  };
  const release = () => { for (const resolve of waiters) resolve(); waiters.clear(); };
  const control = Object.freeze({
    setPaused(value) {
      if (sealed) return false;
      pauseRequested = Boolean(value);
      if (!pauseRequested) release();
      return true;
    },
    state() { return sealed ? "ended" : pauseRequested ? (waiters.size ? "paused" : "pending") : "running"; }
  });
  const TD = Object.freeze({checkpoint});
  const clone = v => {
    const json = JSON.stringify(v);
    if (json === undefined) throw new TypeError("JSON-compatible values required");
    return JSON.parse(json);
  };
  const keyOf = k => {
    if (typeof k !== "string" || !k.length || k.length > 128 ||
        ["__proto__", "prototype", "constructor"].includes(k)) throw new TypeError("Invalid storage key");
    return k;
  };
  const read = (k, fallback) => own(data, keyOf(k)) ? clone(data[k]) : fallback;
  // Local snapshot listeners only. No cross-tab/background event bridge.
  const listeners = new Map();
  let nextListener = 1;
  const addValueChangeListener = (key, fn) => {
    if (sealed) throw new Error("Execution ended");
    key = keyOf(key);
    if (typeof fn !== "function" || listeners.size >= 64) throw new TypeError("Invalid listener or listener quota exceeded");
    const id=nextListener++;listeners.set(id,{key,fn});return id;
  };
  const removeValueChangeListener = id => { if (sealed) throw new Error("Execution ended"); listeners.delete(id); };
  const changed = (key, oldValue, newValue) => {
    if (JSON.stringify(oldValue) === JSON.stringify(newValue)) return;
    for (const [id,listener] of [...listeners]) {
      if (sealed || !listeners.has(id) || listener.key !== key) continue;
      try { listener.fn(key,oldValue===undefined?undefined:clone(oldValue),newValue===undefined?undefined:clone(newValue),false); }
      catch (error) { log("Value listener:",String(error?.message||error)); }
    }
  };
  const write = (k, v, silent=false) => {
    if (sealed) throw new Error("Execution ended");
    k = keyOf(k);
    const next = clone(v);
    const candidate = Object.assign(Object.create(null), data, { [k]: next });
    if (Object.keys(candidate).length > 128 ||
        new TextEncoder().encode(JSON.stringify(candidate)).length > 32768) throw new Error("Script storage quota exceeded");
    const old=read(k);data[k] = next;
    if(!silent)changed(k,old,next);
  };
  const remove = (k,silent=false) => {
    if (sealed) throw new Error("Execution ended");
    k=keyOf(k);const old=read(k);delete data[k];if(!silent)changed(k,old,undefined);
  };
  const keys = () => Object.keys(data);
  const log = (...values) => {
    if (sealed || logs.length >= 20) return;
    logs.push(values.map(v => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch { return "[unserializable]"; } }).join(" ").slice(0, 240));
  };
  const grants = new Set(requested || []);
  const getValues = query => {
    const out = Object.create(null);
    if (query == null) for (const k of keys()) out[k] = read(k);
    else if (Array.isArray(query)) for (const k of query) { if (own(data,keyOf(k))) out[k] = read(k); }
    else if (typeof query === "object") for (const [k,v] of Object.entries(query)) out[keyOf(k)] = read(k,v);
    else throw new TypeError("Expected keys or defaults");
    return out;
  };
  const setValues = items => {
    if (sealed) throw new Error("Execution ended");
    if (!items || typeof items !== "object" || Array.isArray(items)) throw new TypeError("Object required");
    const before = clone(data);
    try { for (const [k,v] of Object.entries(items)) write(k,v,true); }
    catch (e) { for (const k of keys()) delete data[k]; Object.assign(data,before); throw e; }
    const events=Object.keys(items).map(k=>[k,own(before,k)?clone(before[k]):undefined,read(k)]);
    for(const event of events)changed(...event);
  };
  const deleteValues = list => {
    if (sealed) throw new Error("Execution ended");
    if (!Array.isArray(list)) throw new TypeError("Keys array required");
    list.forEach(keyOf); for(const key of list)remove(key);
  };
  const addStyle = css => {
    if (typeof css !== "string" || new TextEncoder().encode(css).length > 65536) throw new TypeError("CSS exceeds limit");
    if (typeof document === "undefined") throw new Error("No document available");
    const style = document.createElement("style");
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
    return style;
  };
  const aliases = Object.freeze({ getValue:read, setValue:write, deleteValue:remove, listValues:keys, log,
    getValues, setValues, deleteValues, addStyle, addValueChangeListener, removeValueChangeListener });
  const legacy = Object.create(null), GM = Object.create(null);
  for (const [name, fn] of Object.entries(aliases)) {
    if (grants.has("GM_" + name)) legacy["GM_" + name] = fn;
    if (grants.has("GM." + name)) GM[name] = async (...args) => fn(...args);
  }
  const info = Object.freeze({ scriptHandler:"TeleDrive", version:"1.1", script:clone(metadata || {}) });
  if (grants.has("GM_info")) legacy.GM_info = info;
  if (grants.has("GM.info")) GM.info = info;
  // Compatibility subset: browser fetch, never a privileged native request.
  // CORS, CSP, HTTPS and the browsing profile's routing remain in force.
  const pending = new Set(), controllers = new Set();
  let requestCount = 0, closing = false, unhandledLegacyFailure = false;
  const maxBytes = 1024 * 1024;
  const declaredHosts = new Set((Array.isArray(metadata?.connect) ? metadata.connect : [])
    .map(v => String(v).trim().toLowerCase()));
  const startRequest = details => {
    const controller = new AbortController();
    let timedOut = false, timer;
    const callback = (name, value) => {
      if (!sealed && typeof details?.[name] === "function") details[name](value);
    };
    const run = async () => {
      if (sealed || closing) throw new Error("Execution ended");
      if (++requestCount > 8) throw new Error("GM request quota exceeded");
      if (!details || typeof details !== "object" || typeof details.url !== "string" ||
          details.url.length > 4096 || details.synchronous || details.user || details.password ||
          details.cookie || details.cookiePartition) throw new Error("Unsupported GM request options");
      const page = new URL(globalThis.location.href);
      const url = new URL(details.url, page);
      if (url.protocol !== "https:" || url.username || url.password || url.hash)
        throw new Error("GM request requires HTTPS without credentials or fragment");
      const cross = url.origin !== page.origin;
      if (cross && (!declaredHosts.has(url.hostname.toLowerCase()) ||
          url.port || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(url.hostname) ||
          /\.(?:local|localhost|internal|test|invalid|onion|home|lan)$/i.test(url.hostname)))
        throw new Error("GM request host is not permitted by an exact @connect");
      const method = String(details.method || "GET").toUpperCase();
      if (!["GET","HEAD","POST"].includes(method)) throw new Error("Unsupported GM request method");
      const type = details.responseType || "text";
      if (!["text","json","arraybuffer"].includes(type)) throw new Error("Unsupported GM response type");
      const headers = new Headers();
      for (const [key,value] of Object.entries(details.headers || {})) {
        if (!["accept","content-type","accept-language"].includes(key.toLowerCase()) ||
            typeof value !== "string" || value.length > 1024) throw new Error("Unsupported GM request header");
        headers.set(key,value);
      }
      let body;
      if (details.data != null) {
        if (method !== "POST" || typeof details.data !== "string" ||
            new TextEncoder().encode(details.data).length > 65536) throw new Error("Unsupported GM request body");
        body=details.data;
      }
      const timeout = Number(details.timeout);
      timer=setTimeout(()=>{timedOut=true;controller.abort();},Number.isFinite(timeout)&&timeout>0?Math.min(15000,timeout):15000);
      controllers.add(controller);
      const response=await fetch(url.href,{method,headers,body,credentials:"omit",mode:cross?"cors":"same-origin",
        redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal:controller.signal});
      if (Number(response.headers.get("content-length")) > maxBytes) {controller.abort();throw new Error("GM response exceeds limit");}
      const chunks=[];let size=0;
      if(response.body){
        const reader=response.body.getReader();
        try {
          while(true){
            const {done,value}=await reader.read();if(done)break;
            size+=value.byteLength;
            if(size>maxBytes){controller.abort();throw new Error("GM response exceeds limit");}
            chunks.push(value);
          }
        } finally {reader.releaseLock();}
      }
      const bytes=new Uint8Array(size);let offset=0;
      for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
      const responseText=type==="arraybuffer"?"":new TextDecoder().decode(bytes);
      const value={readyState:4,status:response.status,statusText:response.statusText,
        finalUrl:response.url||url.href,responseHeaders:[...response.headers.entries()].map(([k,v])=>k+": "+v).join("\r\n"),
        responseText,response:type==="arraybuffer"?bytes.buffer:type==="json"?JSON.parse(responseText):responseText};
      return value;
    };
    const promise=Promise.resolve().then(run).then(value=>{
      callback("onload",value);return value;
    },error=>{
      const result={readyState:4,status:0,statusText:String(error?.message||"Request failed"),responseText:""};
      const event=timedOut?"ontimeout":controller.signal.aborted?"onabort":"onerror";
      if(!sealed && typeof details?.[event] !== "function" && details?.__tdLegacy === true) unhandledLegacyFailure=true;
      callback(event,result);
      throw error;
    }).finally(()=>{if(timer!==undefined)clearTimeout(timer);controllers.delete(controller);});
    pending.add(promise);
    promise.then(()=>pending.delete(promise),()=>pending.delete(promise));
    return {promise,abort:()=>controller.abort()};
  };
  if(grants.has("GM_xmlhttpRequest")) legacy.GM_xmlhttpRequest=details=>{
    const request=startRequest({...details,__tdLegacy:true});
    // Legacy callback API does not surface an unhandled rejected Promise.
    request.promise.catch(()=>{});
    return Object.freeze({abort:request.abort});
  };
  if(grants.has("GM.xmlHttpRequest")) GM.xmlHttpRequest=details=>{
    const request=startRequest(details);
    return Object.assign(request.promise,{abort:request.abort});
  };
  const drain = async () => {
    // Let callback-chained requests finish before the native storage snapshot is taken.
    while(pending.size)await Promise.allSettled([...pending]);
    closing=true;
    if(unhandledLegacyFailure)throw new Error("GM request failed without a callback");
  };
  const cancelRequests = () => {
    closing=true;for(const c of controllers)c.abort();
  };
  let chrome;
  if (extensionManifest) {
    const get = async query => {
      const result = Object.create(null);
      if (query == null) for (const k of keys()) result[k] = read(k);
      else if (typeof query === "string") { if (own(data,keyOf(query))) result[query]=read(query); }
      else if (Array.isArray(query)) { for (const k of query) if (own(data,keyOf(k))) result[k]=read(k); }
      else if (typeof query === "object") { for (const [k,v] of Object.entries(query)) result[keyOf(k)]=read(k,v); }
      else throw new TypeError("Unsupported storage query");
      return result;
    };
    const local = Object.freeze({
      getKeys(cb) {
        const p=Promise.resolve().then(keys);
        if(typeof cb==="function"){p.then(cb);return;} return p;
      },
      getBytesInUse(query, cb) {
        if(typeof query==="function"){cb=query;query=null;}
        const p=get(query).then(result => {
          // Defaults are not storage entries; count only requested existing keys.
          if(query && typeof query==="object" && !Array.isArray(query)) throw new TypeError("Expected keys, not defaults");
          return Object.entries(result).reduce((n,[k,v])=>n+new TextEncoder().encode(k).length+new TextEncoder().encode(JSON.stringify(v)).length,0);
        });
        if(typeof cb==="function"){p.then(cb);return;} return p;
      },
      get(query, cb) { const p=get(query); if(typeof cb==="function"){p.then(cb);return;} return p; },
      set(items, cb) {
        const p=Promise.resolve().then(()=> {
          if(!items||typeof items!=="object"||Array.isArray(items)) throw new TypeError("Object required");
          // Batch is atomic in the runtime snapshot.
          const before=clone(data);
          try { for(const [k,v] of Object.entries(items)) write(k,v); }
          catch(e){ for(const k of keys()) delete data[k]; Object.assign(data,before); throw e; }
        });
        if(typeof cb==="function"){p.then(()=>cb());return;} return p;
      },
      remove(query, cb) {
        const p=Promise.resolve().then(()=>{const list=Array.isArray(query)?query:[query];list.forEach(keyOf);for(const key of list)remove(key);});
        if(typeof cb==="function"){p.then(()=>cb());return;} return p;
      },
      clear(cb) {
        const p=Promise.resolve().then(()=>keys().forEach(key=>remove(key)));
        if(typeof cb==="function"){p.then(()=>cb());return;} return p;
      }
    });
    chrome=Object.freeze({storage:Object.freeze({local}),runtime:Object.freeze({getManifest:()=>clone(extensionManifest)})});
  }
  return Object.freeze({legacy:Object.freeze(legacy), GM:Object.freeze(GM), chrome,
    TD, control, drain, cancelRequests,
    finish() { sealed=true; listeners.clear(); cancelRequests(); release(); return JSON.stringify({values:data,logs}); }});
}
