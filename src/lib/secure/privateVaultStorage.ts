import { base64ToBytes } from "./appLock";

export interface PrivateVaultEntry {
  id: string;
  bodyIv: string;
  nameIv?: string;
  nameCipher?: ArrayBuffer;
  legacy?: boolean;
}
export interface PrivateVaultMeta {
  salt: string;
  ivB64: string;
  ciphertextB64: string;
  wrappedKey?: string;
  wrapIv?: string;
  revision: number;
  items: PrivateVaultEntry[];
  tombstones?: Record<string,string>;
  cloudChannel?: string;
  cloudVerified?: Record<string,string>;
}
const STORE = "encrypted";
let opening: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!opening) opening = new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open("teledrive-private-vault",1);
    request.onupgradeneeded=()=>request.result.createObjectStore(STORE);
    request.onsuccess=()=>{const d=request.result;d.onversionchange=()=>{d.close();opening=null;};resolve(d);};
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>reject(new Error("Vault database blocked"));
  }).catch(e=>{opening=null;throw e;});
  return opening;
}
const metaKey=(account:string)=>JSON.stringify([account,"meta"]);
const bodyKey=(account:string,id:string)=>JSON.stringify([account,"body",id]);
async function read<T>(key:string):Promise<T|undefined>{
 const d=await db();
 return new Promise((resolve,reject)=>{
  const r=d.transaction(STORE,"readonly").objectStore(STORE).get(key);
  r.onsuccess=()=>resolve(r.result as T|undefined);r.onerror=()=>reject(r.error);
 });
}
export async function readPrivateBody(account:string,id:string):Promise<ArrayBuffer>{
 const data=await read<ArrayBuffer>(bodyKey(account,id));
 if(!(data instanceof ArrayBuffer))throw Error("Missing encrypted vault file");
 return data;
}
/** Atomic metadata + body update; rejects competing writes. */
export async function savePrivateVault(account:string,next:PrivateVaultMeta,expectedRevision:number|null,bodies:{id:string;data:ArrayBuffer}[]=[],removeIds:string[]=[]):Promise<void>{
 const d=await db();
 await new Promise<void>((resolve,reject)=>{
  const tx=d.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);
  tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error("Vault update conflict"));
  const r=store.get(metaKey(account));
  r.onsuccess=()=>{
   const current=r.result as PrivateVaultMeta|undefined;
   if((current?.revision??null)!==expectedRevision){tx.abort();return;}
   try {
    for(const body of bodies)store.put(body.data,bodyKey(account,body.id));
    for(const id of removeIds)store.delete(bodyKey(account,id));
    store.put(next,metaKey(account));
   } catch {tx.abort();}
  };
 });
}
export async function loadPrivateVault(account:string):Promise<PrivateVaultMeta|null>{
 const current=await read<PrivateVaultMeta>(metaKey(account));
 if(current)return current;
 // Migrate original encrypted localStorage record without decrypting or losing data.
 const legacyKey="td-private-vault-v1:"+account;
 const raw=localStorage.getItem(legacyKey);
 if(!raw)return null;
 const old=JSON.parse(raw) as {salt:string;ivB64:string;ciphertextB64:string;items:{id:string;iv:string;data:string}[]};
 if(!old.salt||!old.ivB64||!old.ciphertextB64||!Array.isArray(old.items))throw Error("Invalid legacy vault");
 const next:PrivateVaultMeta={salt:old.salt,ivB64:old.ivB64,ciphertextB64:old.ciphertextB64,revision:0,items:old.items.map(f=>({id:f.id,bodyIv:f.iv,legacy:true}))};
 const bodies=old.items.map(f=>({id:f.id,data:new Uint8Array(base64ToBytes(f.data)).buffer}));
 try{await savePrivateVault(account,next,null,bodies);}
 catch(e){const existing=await read<PrivateVaultMeta>(metaKey(account));if(existing)return existing;throw e;}
 try{localStorage.removeItem(legacyKey);}catch{/* Committed data already exists. */}
 return next;
}
