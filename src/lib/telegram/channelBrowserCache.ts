export type BrowserChannel={id:string;title:string};
export type BrowserEntry={managed:boolean;channelId:string;id:number;name:string;size:number;kind:string;date:number;cacheKey?:string};
export type BrowserScan={entries:BrowserEntry[];targets:string[];offset:number;cursor:number;scanned:number;done:boolean;scrollTop:number;pageIndex?:number;heads?:Record<string,number>;lastSync?:number};
export type BrowserCache={selected:string;channels:BrowserChannel[];scans:Record<string,BrowserScan>;filter:string;query:string;tagFilter:string;duplicates:boolean};
// Stable order-independent cache key for explicitly selected peers.
export function channelSource(ids:readonly string[]):string{
 const unique=[...new Set(ids.filter(id=>id==="me"||/^-100\d+$/.test(id)))].sort();
 return unique.length===0?"":unique.length===1?unique[0]:"multi:"+JSON.stringify(unique);
}
export function scanTargets(source:string,channels:BrowserChannel[]):string[]{
 if(!source)return [];
 const vault=new Set(channels.filter(c=>c.title==="TeleDrive Private Vault").map(c=>c.id));
 if(source==="*")return [...new Set(["me",...channels.map(c=>c.id)])].filter(id=>!vault.has(id));
 if(source.startsWith("multi:")){
  try{const ids:unknown=JSON.parse(source.slice(6));return Array.isArray(ids)?[...new Set(ids.filter((id):id is string=>typeof id==="string"&&(id==="me"||/^-100\d+$/.test(id))))].filter(id=>!vault.has(id)):[];}catch{return [];}
 }
 return vault.has(source)?[]:[source];
}
export const emptyScan=():BrowserScan=>({entries:[],targets:[],offset:0,cursor:0,scanned:0,done:false,scrollTop:0});
/** Reuse completed per-peer history when switching channel combinations. */
export function reuseChannelScan(source:string,cache:BrowserCache):BrowserScan{
 const targets=scanTargets(source,cache.channels);
 const completed=Object.values(cache.scans).filter(s=>s.done);
 const entries:BrowserEntry[]=[],heads:Record<string,number>={},reused:string[]=[],missing:string[]=[];
 for(const target of targets){
  const best=completed.filter(s=>s.targets.includes(target)).sort((a,b)=>(b.lastSync??0)-(a.lastSync??0))[0];
  if(!best){missing.push(target);continue;}
  const rows=best.entries.filter(e=>e.channelId===target);
  entries.push(...rows);heads[target]=best.heads?.[target]??rows.reduce((max,e)=>Math.max(max,e.id),0);reused.push(target);
 }
 return {...emptyScan(),entries:entries.sort((a,b)=>b.date-a.date||b.id-a.id),heads,targets:[...reused,...missing],offset:reused.length,done:missing.length===0&&targets.length>0};
}
export const emptyCache=():BrowserCache=>({selected:"",channels:[],scans:{},filter:"all",query:"",tagFilter:"",duplicates:false});
const memory=new Map<string,BrowserCache>();
const timers=new Map<string,ReturnType<typeof setTimeout>>();
const pending=new Map<string,Promise<void>>();
let database:Promise<IDBDatabase>|undefined;
function db(){
 if(!database)database=new Promise<IDBDatabase>((resolve,reject)=>{
  const r=indexedDB.open("teledrive-channel-browser",1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains("accounts"))r.result.createObjectStore("accounts");};
  r.onsuccess=()=>{const d=r.result;d.onversionchange=()=>{d.close();database=undefined;};resolve(d);};
  r.onerror=()=>reject(r.error);
 }).catch(e=>{database=undefined;throw e;});
 return database;
}
export function peekBrowserCache(account:string){return memory.get(account);}
export async function loadBrowserCache(account:string):Promise<BrowserCache>{
 const existing=memory.get(account);if(existing)return existing;
 try{
  const d=await db();
  const result=await new Promise<BrowserCache|undefined>((resolve,reject)=>{
   const r=d.transaction("accounts","readonly").objectStore("accounts").get(account);
   r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  const value=memory.get(account)??(result&&Array.isArray(result.channels)&&result.scans?result:emptyCache());
  memory.set(account,value);return value;
 }catch{return memory.get(account)??emptyCache();}
}
export function flushBrowserCache(account:string){
 const timer=timers.get(account);if(timer)clearTimeout(timer);timers.delete(account);
 const value=memory.get(account);if(!value)return;
 const job=(pending.get(account)??Promise.resolve()).catch(()=>{}).then(async()=>{
  const d=await db();
  await new Promise<void>((resolve,reject)=>{
   const tx=d.transaction("accounts","readwrite");
   tx.objectStore("accounts").put(value,account);
   tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
  });
 }).catch(()=>{/* In-memory cache remains available when disk storage fails. */});
 pending.set(account,job);
 void job.finally(()=>{if(pending.get(account)===job)pending.delete(account);});
}
export function saveBrowserCache(account:string,value:BrowserCache){
 if(!account)return;
 memory.set(account,value);
 const old=timers.get(account);if(old)clearTimeout(old);
 timers.set(account,setTimeout(()=>flushBrowserCache(account),400));
}
