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
  const write = (k, v) => {
    if (sealed) throw new Error("Execution ended");
    k = keyOf(k);
    const next = clone(v);
    const candidate = Object.assign(Object.create(null), data, { [k]: next });
    if (Object.keys(candidate).length > 128 ||
        new TextEncoder().encode(JSON.stringify(candidate)).length > 32768) throw new Error("Script storage quota exceeded");
    data[k] = next;
  };
  const remove = k => { if (sealed) throw new Error("Execution ended"); delete data[keyOf(k)]; };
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
    try { for (const [k,v] of Object.entries(items)) write(k,v); }
    catch (e) { for (const k of keys()) delete data[k]; Object.assign(data,before); throw e; }
  };
  const deleteValues = list => {
    if (sealed) throw new Error("Execution ended");
    if (!Array.isArray(list)) throw new TypeError("Keys array required");
    list.forEach(keyOf); list.forEach(remove);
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
    getValues, setValues, deleteValues, addStyle });
  const legacy = Object.create(null), GM = Object.create(null);
  for (const [name, fn] of Object.entries(aliases)) {
    if (grants.has("GM_" + name)) legacy["GM_" + name] = fn;
    if (grants.has("GM." + name)) GM[name] = async (...args) => fn(...args);
  }
  const info = Object.freeze({ scriptHandler:"TeleDrive", version:"1.1", script:clone(metadata || {}) });
  if (grants.has("GM_info")) legacy.GM_info = info;
  if (grants.has("GM.info")) GM.info = info;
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
        const p=Promise.resolve().then(()=>{const list=Array.isArray(query)?query:[query];list.forEach(keyOf);list.forEach(remove);});
        if(typeof cb==="function"){p.then(()=>cb());return;} return p;
      },
      clear(cb) {
        const p=Promise.resolve().then(()=>keys().forEach(remove));
        if(typeof cb==="function"){p.then(()=>cb());return;} return p;
      }
    });
    chrome=Object.freeze({storage:Object.freeze({local}),runtime:Object.freeze({getManifest:()=>clone(extensionManifest)})});
  }
  return Object.freeze({legacy:Object.freeze(legacy), GM:Object.freeze(GM), chrome,
    TD, control,
    finish() { sealed=true; release(); return JSON.stringify({values:data,logs}); }});
}
