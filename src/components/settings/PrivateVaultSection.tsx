import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { derivePasscodeKey, createCanary, verifyCanary, bytesToBase64, base64ToBytes } from "@/lib/secure/appLock";
import { loadPrivateVault, readPrivateBody, savePrivateVault, type PrivateVaultEntry, type PrivateVaultMeta } from "@/lib/secure/privateVaultStorage";
import { saveBinaryFile } from "@/lib/storage/safeFileWriter";
import { isWebRuntime, triggerBrowserBlobDownload } from "@/lib/runtime/bridge";
import { toast } from "sonner";

const strict=(bytes:Uint8Array):Uint8Array<ArrayBuffer>=>new Uint8Array(bytes);
const random=(n:number):Uint8Array<ArrayBuffer>=>crypto.getRandomValues(new Uint8Array(n));
const LIMIT=64*1024*1024;
const aad=(id:string,part:string)=>new TextEncoder().encode(id+":"+part);
function legacyParts(raw:ArrayBuffer){
 if(raw.byteLength<4)throw Error("Invalid vault file");
 const n=new DataView(raw).getUint32(0);if(n>raw.byteLength-4)throw Error("Invalid vault filename");
 return {name:new TextDecoder().decode(raw.slice(4,4+n)),body:raw.slice(4+n)};
}
async function decryptEntry(account:string,entry:PrivateVaultEntry,key:CryptoKey){
 const data=await readPrivateBody(account,entry.id);
 return crypto.subtle.decrypt(entry.legacy?{name:"AES-GCM",iv:strict(base64ToBytes(entry.bodyIv))}:{name:"AES-GCM",iv:strict(base64ToBytes(entry.bodyIv)),additionalData:aad(entry.id,"body")},key,data);
}
export default function PrivateVaultSection(){
 const {t}=useTranslation("settings");
 const account=useAuthStore(s=>s.phoneNumber);
 const locked=useAppLockStore(s=>s.isLocked);
 const [loadedAccount,setLoadedAccount]=useState<string|null>(null);
 const [vault,setVault]=useState<PrivateVaultMeta|null>(null);
 const [key,setKey]=useState<CryptoKey|null>(null);
 const [password,setPassword]=useState("");
 const [confirm,setConfirm]=useState("");
 const [busy,setBusy]=useState(false);
 const [broken,setBroken]=useState(false);
 const [names,setNames]=useState<Record<string,string>>({});
 const generation=useRef(0);
 const lock=()=>{generation.current++;setKey(null);setPassword("");setConfirm("");setNames({});};
 useEffect(()=>{
  lock();setLoadedAccount(null);setVault(null);setBroken(false);setBusy(false);
  let alive=true;
  if(account)void loadPrivateVault(account).then(v=>{if(alive){setVault(v);setLoadedAccount(account);}}).catch(()=>{if(alive){setBroken(true);setLoadedAccount(account);}});
  return()=>{alive=false;generation.current++;};
 },[account]);
 useEffect(()=>{if(locked)lock();},[locked]);
 useEffect(()=>{const hide=()=>{if(document.hidden)lock();};document.addEventListener("visibilitychange",hide);return()=>{generation.current++;document.removeEventListener("visibilitychange",hide);};},[]);
 const open=async()=>{
  if(!account||loadedAccount!==account||locked||busy||broken||password.length<12||(!vault&&password!==confirm))return;
  const token=++generation.current;setBusy(true);
  try{
   const salt=vault?base64ToBytes(vault.salt):random(32);
   const k=await derivePasscodeKey(password,salt,600000);
   if(vault){
    if(!await verifyCanary(k,vault.ivB64,vault.ciphertextB64))throw Error("Incorrect password");
    const next:Record<string,string>={};
    for(const f of vault.items){
     if(token!==generation.current)return;
     if(f.legacy)next[f.id]=legacyParts(await decryptEntry(account,f,k)).name;
     else{
      if(!f.nameIv||!f.nameCipher)throw Error("Missing encrypted filename");
      const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:strict(base64ToBytes(f.nameIv)),additionalData:aad(f.id,"name")},k,f.nameCipher);
      next[f.id]=new TextDecoder().decode(raw);
     }
    }
    if(token!==generation.current)return;
    setNames(next);
   }else{
    const canary=await createCanary(k);if(token!==generation.current)return;
    const v:PrivateVaultMeta={salt:bytesToBase64(salt),...canary,revision:0,items:[]};
    await savePrivateVault(account,v,null);
    if(token!==generation.current)return;setVault(v);
   }
   if(token===generation.current){setKey(k);setPassword("");setConfirm("");}
  }catch{toast.error(t("security.advanced.vaultError"));}finally{setBusy(false);}
 };
 const add=async(file:File)=>{
  if(!account||!key||!vault||busy||file.size>LIMIT)return;
  const token=generation.current;setBusy(true);
  try{
   const id=crypto.randomUUID(),bodyIv=random(12),nameIv=random(12);
   const nameCipher=await crypto.subtle.encrypt({name:"AES-GCM",iv:nameIv,additionalData:aad(id,"name")},key,new TextEncoder().encode(file.name));
   const data=await crypto.subtle.encrypt({name:"AES-GCM",iv:bodyIv,additionalData:aad(id,"body")},key,await file.arrayBuffer());
   if(token!==generation.current)return;
   const item:PrivateVaultEntry={id,bodyIv:bytesToBase64(bodyIv),nameIv:bytesToBase64(nameIv),nameCipher};
   const next={...vault,revision:vault.revision+1,items:[...vault.items,item]};
   await savePrivateVault(account,next,vault.revision,[{id,data}]);
   if(useAuthStore.getState().phoneNumber===account){setVault(next);if(token===generation.current)setNames(n=>({...n,[id]:file.name}));}
  }catch{toast.error(t("security.advanced.vaultError"));}finally{setBusy(false);}
 };
 const exportFile=async(f:PrivateVaultEntry)=>{
  if(!account||!key||busy)return;
  const token=generation.current;setBusy(true);
  try{
   const raw=await decryptEntry(account,f,key);
   const parts=f.legacy?legacyParts(raw):{name:names[f.id],body:raw};
   if(token!==generation.current||!parts.name)return;
   const name=parts.name.replace(/[/\\?%*:|"<>]/g,"_")||"file";
   if(isWebRuntime()){triggerBrowserBlobDownload(new Blob([parts.body]),name);return;}
   const {save}=await import("@tauri-apps/plugin-dialog");const path=await save({defaultPath:name});
   if(path&&token===generation.current)await saveBinaryFile(path,parts.body);
  }catch{toast.error(t("security.advanced.vaultError"));}finally{setBusy(false);}
 };
 const remove=async(f:PrivateVaultEntry)=>{
  if(!account||!key||!vault||busy||!window.confirm(t("security.advanced.vaultDeleteConfirm")))return;
  setBusy(true);
  try{const next={...vault,revision:vault.revision+1,items:vault.items.filter(x=>x.id!==f.id)};await savePrivateVault(account,next,vault.revision,[],[f.id]);if(useAuthStore.getState().phoneNumber===account)setVault(next);}
  catch{toast.error(t("security.advanced.vaultError"));}finally{setBusy(false);}
 };
 return <section className="space-y-4 max-w-lg">
  <p className="text-sm text-muted-foreground">{t("security.advanced.vaultHint")}</p>
  {loadedAccount!==account||!account?<p className="text-sm text-muted-foreground">{t("security.advanced.vaultLoading")}</p>:broken?<p role="alert">{t("security.advanced.vaultError")}</p>:!key||locked?<div className="space-y-3">
   <input type="password" autoComplete="off" className="w-full border rounded-xl p-3 bg-card" value={password} onChange={e=>setPassword(e.target.value)} placeholder={t("security.advanced.vaultPassword")}/>
   {!vault&&<input type="password" autoComplete="off" className="w-full border rounded-xl p-3 bg-card" value={confirm} onChange={e=>setConfirm(e.target.value)} placeholder={t("security.advanced.vaultConfirm")}/>}
   <Button disabled={locked||busy||password.length<12||(!vault&&password!==confirm)} onClick={()=>void open()}>{t(vault?"security.advanced.vaultUnlock":"security.advanced.vaultCreate")}</Button>
  </div>:<div className="space-y-3">
   <div className="flex gap-2 flex-wrap"><Button variant="outline" onClick={lock}>{t("security.advanced.vaultLock")}</Button><label className="inline-flex items-center justify-center min-h-10 rounded-full px-4 bg-primary text-primary-foreground cursor-pointer text-sm font-medium">{t("security.advanced.vaultAdd")}<input className="sr-only" type="file" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f){if(f.size>LIMIT)toast.error(t("security.advanced.vaultLimit"));else void add(f);}}}/></label></div>
   {vault?.items.map(f=><div key={f.id} className="border rounded-xl p-3 flex flex-wrap items-center gap-2"><span className="flex-1 min-w-0 break-all text-sm">{names[f.id]}</span><Button size="sm" disabled={busy} variant="outline" onClick={()=>void exportFile(f)}>{t("security.advanced.vaultExport")}</Button><Button size="sm" disabled={busy} variant="outline" onClick={()=>void remove(f)}>{t("security.advanced.vaultDelete")}</Button></div>)}
  </div>}
 </section>;
}
