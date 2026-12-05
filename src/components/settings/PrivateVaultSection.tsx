import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { createVaultDeleteConfirmation, type VaultDeleteTicket } from "@/lib/secure/vaultDeleteConfirmation";
import { ShieldCheck, LockKeyhole, UnlockKeyhole, Eye, EyeOff, Plus, File, Image, Film, Music, Download, Trash2, Loader2, Info, FolderLock, RefreshCw, Settings2 } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { derivePasscodeKey, createCanary, bytesToBase64, base64ToBytes } from "@/lib/secure/appLock";
import { loadPrivateVault, readPrivateBody, savePrivateVault, type PrivateVaultEntry, type PrivateVaultMeta } from "@/lib/secure/privateVaultStorage";
import { discoverCloudVault, syncCloudVault, makeVaultTombstone, readCloudVaultConfig, updateCloudVaultPassword } from "@/lib/secure/cloudPrivateVault";
import { saveBinaryFile } from "@/lib/storage/safeFileWriter";
import { isWebRuntime, triggerBrowserBlobDownload } from "@/lib/runtime/bridge";
import { toast } from "sonner";
import { changeVaultPassword,unlockVaultPassword,sameVaultContentKey,sameVaultPasswordConfig } from "@/lib/secure/privateVaultPassword";
import { recordSecurityEvent } from "@/lib/secure/securityHistory";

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
 const [showPassword,setShowPassword]=useState(false);
 const [showInfo,setShowInfo]=useState(false);
 const [changing,setChanging]=useState(false),[oldPassword,setOldPassword]=useState(""),[newPassword,setNewPassword]=useState(""),[newConfirm,setNewConfirm]=useState("");
 const [changeError,setChangeError]=useState("");
 const changePending=useRef(false);
 const closeChange=()=>{setChanging(false);setOldPassword("");setNewPassword("");setNewConfirm("");setChangeError("");};
 const picker=useRef<HTMLInputElement>(null);
 const [busy,setBusy]=useState(false);
 const [broken,setBroken]=useState(false);
 const [names,setNames]=useState<Record<string,string>>({});
 const [remoteSeed,setRemoteSeed]=useState(false);
 const [cloudState,setCloudState]=useState<"idle"|"syncing"|"synced"|"error">("idle");
 const [cloudProgress,setCloudProgress]=useState({done:0,total:0});
 const generation=useRef(0);
 const confirmation=useRef(createVaultDeleteConfirmation());
 const [pendingDelete,setPendingDelete]=useState<VaultDeleteTicket|null>(null);
 const deleting=useRef(false);
 const cancelButton=useRef<HTMLButtonElement>(null);
 const cancelDelete=()=>{confirmation.current.cancel();setPendingDelete(null);};
 const lock=()=>{closeChange();cancelDelete();generation.current++;setKey(null);setPassword("");setConfirm("");setShowPassword(false);setShowInfo(false);setNames({});};
 useEffect(()=>{
  lock();setLoadedAccount(null);setVault(null);setBroken(false);setBusy(false);setRemoteSeed(false);setCloudState("idle");
  let alive=true;
  if(account)void loadPrivateVault(account).then(async v=>{
   if(!alive)return;
   if(!v){
    const check=()=>{if(!alive||useAuthStore.getState().phoneNumber!==account)throw Error("Account changed");};
    const remote=await discoverCloudVault(check);
    if(remote){v={...remote,revision:0,items:[]};if(alive)setRemoteSeed(true);}
   }
   if(alive){setVault(v);setLoadedAccount(account);}
  }).catch(()=>{if(alive){setBroken(true);setLoadedAccount(account);}});
  return()=>{alive=false;confirmation.current.cancel();generation.current++;};
 },[account]);
 useEffect(()=>{if(locked)lock();},[locked]);
 useEffect(()=>{const hide=()=>{if(document.hidden)lock();};document.addEventListener("visibilitychange",hide);return()=>{confirmation.current.cancel();generation.current++;document.removeEventListener("visibilitychange",hide);};},[]);
 const syncWith=async(a:string,v:PrivateVaultMeta,k:CryptoKey,token:number)=>{
  const session=useAuthStore.getState().sessionString;
  const check=()=>{if(token!==generation.current||document.hidden||useAppLockStore.getState().isLocked||useAuthStore.getState().phoneNumber!==a||useAuthStore.getState().sessionString!==session)throw Error("Vault locked or account changed");};
  setCloudState("syncing");setCloudProgress({done:0,total:0});
  try{
   await syncCloudVault(a,v,k,check,(done,total)=>{if(token===generation.current)setCloudProgress({done,total});},async(next,revision,restored,removed)=>{
    check();
    await savePrivateVault(a,next,revision,restored.map(r=>({id:r.entry.id,data:r.body})),removed);
    if(useAuthStore.getState().phoneNumber===a&&useAuthStore.getState().sessionString===session){setVault(next);if(token===generation.current){
     setNames(prev=>{const names={...prev};for(const id of removed)delete names[id];for(const r of restored)names[r.entry.id]=r.name;return names;});
    }}
   });
   check();setCloudState("synced");
  }catch{if(token===generation.current){setCloudState("error");toast.error(t("security.advanced.cloudVaultSyncFailed"));}}
 };
 const syncNow=async()=>{if(!account||!key||!vault||busy||locked||document.hidden)return;const token=generation.current;setBusy(true);try{await syncWith(account,vault,key,token);}finally{setBusy(false);}};
 const open=async()=>{
  if(!account||loadedAccount!==account||locked||busy||broken||password.length<12||(!vault&&password!==confirm))return;
  const token=++generation.current;setBusy(true);
  try{
   let current=vault;
   const check=()=>{if(token!==generation.current||useAuthStore.getState().phoneNumber!==account||useAppLockStore.getState().isLocked||document.hidden)throw Error("Vault locked");};
   if(current&&!remoteSeed){
    let remote=null;
    try{remote=current.cloudChannel?await readCloudVaultConfig(current.cloudChannel,check):await discoverCloudVault(check);}catch{/* Offline unlock uses last locally known configuration. */}
    check();
    if(remote&&!sameVaultPasswordConfig(remote,current)){
     if(!sameVaultContentKey(remote,current)&&(current.items.length||current.cloudChannel||Object.keys(current.tombstones??{}).length))throw Error("Cloud vault differs from local vault");
     await unlockVaultPassword(password,remote);check();
     const updated={...current,...remote,wrappedKey:remote.wrappedKey,wrapIv:remote.wrapIv,revision:current.revision+1};
     await savePrivateVault(account,updated,current.revision);check();setVault(updated);current=updated;
    }
   }
   const salt=current?base64ToBytes(current.salt):random(32);
   const k=current?await unlockVaultPassword(password,current):await derivePasscodeKey(password,salt,600000);
   if(current){
    const next:Record<string,string>={};
    for(const f of current.items){
     if(token!==generation.current)return;
     if(f.legacy)next[f.id]=legacyParts(await decryptEntry(account,f,k)).name;
     else{
      if(!f.nameIv||!f.nameCipher)throw Error("Missing encrypted filename");
      const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:strict(base64ToBytes(f.nameIv)),additionalData:aad(f.id,"name")},k,f.nameCipher);
      next[f.id]=new TextDecoder().decode(raw);
     }
    }
    if(token!==generation.current)return;
    if(remoteSeed){await savePrivateVault(account,current,null);if(token!==generation.current)return;setRemoteSeed(false);}
    setNames(next);
   }else{
    const canary=await createCanary(k);if(token!==generation.current)return;
    const v:PrivateVaultMeta={salt:bytesToBase64(salt),...canary,revision:0,items:[]};
    await savePrivateVault(account,v,null);
    if(token!==generation.current)return;setVault(v);current=v;
   }
   if(token===generation.current){setKey(k);setPassword("");setConfirm("");if(current)await syncWith(account,current,k,token);}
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
   if(useAuthStore.getState().phoneNumber===account){setVault(next);if(token===generation.current){setNames(n=>({...n,[id]:file.name}));await syncWith(account,next,key,token);}}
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
 const requestDelete=(f:PrivateVaultEntry)=>{
  if(!account||loadedAccount!==account||!key||!vault||busy||deleting.current||locked||document.hidden||useAppLockStore.getState().isLocked||useAuthStore.getState().phoneNumber!==account)return;
  if(!vault.items.some(x=>x.id===f.id))return;
  setPendingDelete(confirmation.current.request({account,id:f.id,revision:vault.revision,generation:generation.current}));
 };
 const confirmDelete=async()=>{
  // Consume exactly once, only from the destructive button. Opening or closing
  // the dialog cannot mutate IndexedDB, even on WKWebView.
  const ticket=confirmation.current.consume({
   account:useAuthStore.getState().phoneNumber,
   revision:vault?.revision??null,generation:generation.current,
   unlocked:Boolean(account&&loadedAccount===account&&key&&vault&&!locked&&!document.hidden&&!useAppLockStore.getState().isLocked),
   busy:busy||deleting.current,
   exists:Boolean(pendingDelete&&vault?.items.some(f=>f.id===pendingDelete.id))
  });
  setPendingDelete(null);
  if(!ticket||!vault||!key||ticket.account!==account||ticket.id!==pendingDelete?.id)return;
  deleting.current=true;setBusy(true);
  try{
   const record=await makeVaultTombstone(ticket.id,key);
   if(ticket.generation!==generation.current||useAuthStore.getState().phoneNumber!==ticket.account||document.hidden||useAppLockStore.getState().isLocked)return;
   const next={...vault,revision:vault.revision+1,items:vault.items.filter(x=>x.id!==ticket.id),tombstones:{...vault.tombstones,[ticket.id]:record}};
   await savePrivateVault(ticket.account,next,ticket.revision,[],[ticket.id]);
   // Reflect the deletion only after the atomic transaction commits.
   if(useAuthStore.getState().phoneNumber===ticket.account){
    setVault(next);
    if(ticket.generation===generation.current)setNames(previous=>{const copy={...previous};delete copy[ticket.id];return copy;});
    toast.success(t("security.advanced.vaultDeleted"));
    if(ticket.generation===generation.current)await syncWith(ticket.account,next,key,ticket.generation);
   }
  }catch{toast.error(t("security.advanced.vaultError"));}
  finally{deleting.current=false;setBusy(false);}
 };
 const changePassword=async()=>{
  if(changePending.current||busy||!account||!vault?.cloudChannel||!key||locked||document.hidden||newPassword.length<12||newPassword!==newConfirm||oldPassword===newPassword)return;
  const token=generation.current,session=useAuthStore.getState().sessionString;
  const check=()=>{if(token!==generation.current||document.hidden||useAppLockStore.getState().isLocked||useAuthStore.getState().phoneNumber!==account||useAuthStore.getState().sessionString!==session)throw Error("Vault locked");};
  changePending.current=true;setBusy(true);setChangeError("");
  let updatingCloud=false;
  try{
   check();const cfg=await changeVaultPassword(oldPassword,newPassword,vault);check();
   updatingCloud=true;
   await updateCloudVaultPassword(vault,cfg,key,check);check();
   const next={...vault,...cfg,revision:vault.revision+1};
   await savePrivateVault(account,next,vault.revision);check();
   setVault(next);setCloudState("synced");recordSecurityEvent(account,"vaultPasswordChanged");lock();toast.success(t("security.advanced.vaultPasswordChanged"));
  }catch{
   if(updatingCloud){lock();toast.error(t("security.advanced.vaultPasswordRefresh"));}
   else if(token===generation.current)setChangeError(t("security.advanced.vaultPasswordChangeFailed"));
  }finally{changePending.current=false;setBusy(false);}
 };
 const tr=(key:string)=>t("security.advanced."+key);
 const ready=loadedAccount===account&&Boolean(account)&&!broken;
 const unlocked=ready&&Boolean(key)&&!locked;
 const canSubmit=ready&&!locked&&!busy&&password.length>=12&&(Boolean(vault)||password===confirm);
 const info=<div className="flex items-start gap-2 rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground"><Info className="size-4 shrink-0 mt-0.5"/><span>{tr("vaultHint")}</span></div>;
 const fileIcon=(name:string)=>{
  const ext=name.split(".").pop()?.toLowerCase()??"";
  if(["png","jpg","jpeg","webp","heic","heif","gif","avif","bmp"].includes(ext))return Image;
  if(["mp4","mov","mkv","webm","m4v"].includes(ext))return Film;
  if(["mp3","m4a","aac","wav","flac","ogg"].includes(ext))return Music;
  return File;
 };
 return <section className="mx-auto max-w-lg space-y-3">
  {loadedAccount!==account||!account?<div role="status" className="rounded-2xl border border-border bg-card p-6 flex items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin"/>{tr("vaultLoading")}</div>
  :broken?<div role="alert" className="rounded-2xl border border-border bg-card p-4 text-sm text-destructive">{tr("vaultError")}</div>
  :!unlocked?<div className="rounded-2xl border border-border bg-card p-4 sm:p-6 space-y-5">
   <div className="flex flex-col items-center gap-2 text-center pt-2">
    <div className="size-16 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center"><LockKeyhole className="size-8"/></div>
    <h2 className="text-lg font-semibold">{tr(vault?"vaultLockedTitle":"vaultCreate")}</h2>
    <p className="text-xs text-muted-foreground">{tr(vault?"vaultUnlockSubtitle":"vaultCreateSubtitle")}</p>
   </div>
   <form className="space-y-3" onSubmit={e=>{e.preventDefault();if(canSubmit)void open();}}>
    <div className="space-y-1.5">
     <label htmlFor="vault-password" className="text-sm font-medium">{tr("vaultPasswordLabel")}</label>
     <div className="relative">
      <input id="vault-password" type={showPassword?"text":"password"} autoComplete={vault?"current-password":"new-password"} spellCheck={false} autoCapitalize="none" className="w-full min-h-12 border border-border rounded-xl px-3 pr-12 bg-background text-base focus:outline-none focus:ring-2 focus:ring-primary/30" value={password} onChange={e=>setPassword(e.target.value)} placeholder={tr("vaultPasswordPlaceholder")} disabled={busy||locked}/>
      <Button type="button" variant="ghost" size="icon" aria-label={tr(showPassword?"vaultHidePassword":"vaultShowPassword")} aria-pressed={showPassword} className="absolute right-1 top-1/2 -translate-y-1/2" onClick={()=>setShowPassword(v=>!v)}>{showPassword?<EyeOff className="size-5"/>:<Eye className="size-5"/>}</Button>
     </div>
    </div>
    {!vault&&<div className="space-y-1.5"><label htmlFor="vault-confirm" className="text-sm font-medium">{tr("vaultConfirm")}</label><input id="vault-confirm" type={showPassword?"text":"password"} autoComplete="new-password" spellCheck={false} autoCapitalize="none" className="w-full min-h-12 border border-border rounded-xl px-3 bg-background text-base focus:outline-none focus:ring-2 focus:ring-primary/30" value={confirm} onChange={e=>setConfirm(e.target.value)} placeholder={tr("vaultConfirm")} disabled={busy||locked}/>{confirm&&password!==confirm&&<p role="status" className="text-xs text-destructive">{tr("vaultMismatch")}</p>}</div>}
    <Button type="submit" disabled={!canSubmit} className="w-full min-h-12 rounded-xl gap-2">{busy?<Loader2 className="size-4 animate-spin"/>:<UnlockKeyhole className="size-4"/>}{tr(vault?"vaultUnlock":"vaultCreate")}</Button>
   </form>
   <div className="flex justify-center items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="size-4 text-emerald-600 dark:text-emerald-400"/>{tr("vaultEncrypted")}</div>
   {!vault&&<p className="text-xs text-muted-foreground text-center">{tr("vaultWarningShort")}</p>}
  </div>:<>
   <div className="rounded-2xl border border-border bg-card p-3 space-y-3">
    <div className="flex items-center gap-3">
     <div className="size-11 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0"><ShieldCheck className="size-6"/></div>
     <div className="min-w-0 flex-1"><p className="font-semibold text-sm">{tr("vaultUnlockedTitle")}</p><p className="text-xs text-muted-foreground">{t("security.advanced.vaultFileCount",{count:vault?.items.length??0})} · AES-256-GCM</p></div>
     <Button type="button" variant="ghost" size="icon" disabled={busy} className="rounded-xl size-10 shrink-0" aria-label={tr("vaultChangePassword")} title={tr("vaultChangePassword")} onClick={()=>setChanging(true)}><Settings2 className="size-5"/></Button>
    </div>
    <input ref={picker} className="sr-only" tabIndex={-1} type="file" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f){if(f.size>LIMIT)toast.error(tr("vaultLimit"));else void add(f);}}}/>
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2">
     <Button type="button" className="min-w-0 min-h-11 rounded-xl gap-1.5 px-2" disabled={busy} onClick={()=>picker.current?.click()}><Plus className="size-5 shrink-0"/><span className="truncate">{tr("vaultAdd")}</span></Button>
     <Button type="button" variant="outline" disabled={busy} onClick={()=>void syncNow()} className="min-h-11 rounded-xl gap-1.5 px-2.5" aria-label={tr("cloudVaultSync")}><RefreshCw className={cloudState==="syncing"?"size-4 animate-spin":"size-4"}/><span className="text-xs">{tr("vaultSyncShort")}</span></Button>
     <Button type="button" variant="outline" className="min-h-11 rounded-xl px-3 gap-1.5" aria-label={tr("vaultLock")} onClick={lock}><LockKeyhole className="size-4"/><span className="text-xs">{tr("vaultLockShort")}</span></Button>
    </div>
    <p role="status" className="text-center text-xs text-muted-foreground">{cloudState==="syncing"?t("security.advanced.cloudVaultProgress",cloudProgress):tr(cloudState==="synced"?"cloudVaultSynced":cloudState==="error"?"cloudVaultSyncFailed":"cloudVaultIdle")}</p>
   </div>
   <div className="flex items-center justify-between px-1"><h3 className="text-sm font-semibold">{tr("vaultFiles")}</h3><span className="text-xs text-muted-foreground">{tr("vaultLimitShort")}</span></div>
   {vault?.items.length?<div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">{vault.items.map(f=>{
    const name=names[f.id]??"";
    const Icon=fileIcon(name);
    return <div key={f.id} className="flex items-center gap-2.5 p-3">
     <div className="size-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0"><Icon className="size-5"/></div>
     <div className="min-w-0 flex-1"><p className="text-sm font-medium break-words [overflow-wrap:anywhere]">{name}</p><p className="text-xs text-muted-foreground">{tr("vaultEncryptedFile")}</p></div>
     <Button size="icon" disabled={busy} variant="ghost" className="size-10 shrink-0" aria-label={tr("vaultExport")} title={tr("vaultExport")} onClick={()=>void exportFile(f)}><Download className="size-5"/></Button>
     <Button size="icon" disabled={busy} variant="ghost" className="size-10 shrink-0 text-destructive hover:text-destructive" aria-label={tr("vaultDelete")} title={tr("vaultDelete")} type="button" onClick={()=>requestDelete(f)}><Trash2 className="size-5"/></Button>
    </div>;
   })}</div>:<div className="rounded-2xl border border-dashed border-border p-8 flex flex-col items-center gap-2 text-center"><FolderLock className="size-9 text-muted-foreground"/><p className="text-sm font-medium">{tr("vaultEmpty")}</p></div>}
  </>}
  <Button type="button" variant="ghost" size="sm" className="w-full gap-1.5 text-muted-foreground" aria-expanded={showInfo} onClick={()=>setShowInfo(v=>!v)}><Info className="size-4"/>{tr("vaultDetails")}</Button>
  {showInfo&&info}
  <Dialog open={changing&&unlocked} onOpenChange={open=>{if(!open&&!changePending.current)closeChange();}}>
   <DialogContent className="max-w-sm rounded-2xl p-4" showCloseButton={!busy} onPointerDownOutside={e=>{if(busy)e.preventDefault();}} onEscapeKeyDown={e=>{if(busy)e.preventDefault();}}>
    <DialogHeader><DialogTitle>{tr("vaultChangePassword")}</DialogTitle><DialogDescription>{tr(vault?.cloudChannel?"vaultPasswordChangeHint":"vaultPasswordNeedsSync")}</DialogDescription></DialogHeader>
    <form className="space-y-3" onSubmit={e=>{e.preventDefault();void changePassword();}}>
     {([{value:oldPassword,set:setOldPassword,label:"vaultOldPassword",auto:"current-password"},{value:newPassword,set:setNewPassword,label:"vaultNewPassword",auto:"new-password"},{value:newConfirm,set:setNewConfirm,label:"vaultConfirm",auto:"new-password"}]).map(field=><input key={field.label} type="password" autoComplete={field.auto} autoCapitalize="none" spellCheck={false} aria-label={tr(field.label)} placeholder={tr(field.label)} value={field.value} onChange={e=>field.set(e.target.value)} disabled={busy||!vault?.cloudChannel} className="w-full min-h-11 rounded-xl border border-border bg-background px-3 text-base"/>)}
     {changeError&&<p role="alert" className="text-xs text-destructive">{changeError}</p>}
     <DialogFooter className="!grid grid-cols-2 gap-2"><Button type="button" variant="outline" disabled={busy} onClick={closeChange}>{tr("vaultDeleteCancel")}</Button><Button type="submit" disabled={busy||!vault?.cloudChannel||oldPassword.length<12||newPassword.length<12||newPassword!==newConfirm||oldPassword===newPassword}>{busy?<Loader2 className="size-4 animate-spin"/>:tr("vaultSavePassword")}</Button></DialogFooter>
    </form>
   </DialogContent>
  </Dialog>
  <Dialog open={Boolean(pendingDelete&&unlocked&&pendingDelete.account===account)} onOpenChange={open=>{if(!open)cancelDelete();}}>
   <DialogContent className="max-w-[340px] rounded-2xl p-5 gap-4" showCloseButton={false} onOpenAutoFocus={event=>{event.preventDefault();cancelButton.current?.focus();}}>
    <DialogHeader className="items-center text-center gap-3">
     <div className="size-12 rounded-2xl bg-red-500/10 text-destructive flex items-center justify-center"><Trash2 className="size-6"/></div>
     <DialogTitle>{tr("vaultDeleteTitle")}</DialogTitle>
     <DialogDescription>{tr("vaultDeleteConfirm")}</DialogDescription>
    </DialogHeader>
    {pendingDelete&&unlocked&&<p className="text-sm font-medium text-center break-words [overflow-wrap:anywhere] rounded-lg bg-muted px-3 py-2">{names[pendingDelete.id]}</p>}
    <DialogFooter className="!grid grid-cols-2 gap-2">
     <Button ref={cancelButton} type="button" variant="outline" className="min-h-11 rounded-xl" onClick={cancelDelete}>{tr("vaultDeleteCancel")}</Button>
     <Button type="button" variant="destructive" className="min-h-11 rounded-xl" disabled={busy||!pendingDelete} onClick={()=>void confirmDelete()}>{tr("vaultDeletePermanent")}</Button>
    </DialogFooter>
   </DialogContent>
  </Dialog>
 </section>;
}
