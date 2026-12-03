import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { derivePasscodeKey, createCanary, verifyCanary, bytesToBase64, base64ToBytes } from "@/lib/secure/appLock";
import { toast } from "sonner";

type Item = { id: string; iv: string; data: string };
type Vault = { salt: string; ivB64: string; ciphertextB64: string; items: Item[] };
const strict = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);
const random = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));
const LIMIT = 2 * 1024 * 1024;
export default function PrivateVaultSection() {
  const { t } = useTranslation("settings");
  const account = useAuthStore(s=>s.phoneNumber);
  const locked = useAppLockStore(s=>s.isLocked);
  const storage = "td-private-vault-v1:" + (account ?? "");
  const [vault,setVault] = useState<Vault|null>(null);
  const [key,setKey] = useState<CryptoKey|null>(null);
  const [pin,setPin] = useState("");
  const [confirm,setConfirm] = useState("");
  const [busy,setBusy] = useState(false);
  const [broken,setBroken] = useState(false);
  const [names,setNames] = useState<Record<string,string>>({});
  const generation = useRef(0);
  const lock = () => { generation.current++; setKey(null); setPin(""); setConfirm(""); setNames({}); };
  useEffect(()=>{ lock(); setVault(null); setBroken(false); try { const raw=localStorage.getItem(storage); if(raw){const v=JSON.parse(raw);if(!v.salt||!v.ivB64||!v.ciphertextB64||!Array.isArray(v.items))throw Error();setVault(v);} }catch{setBroken(true);} },[storage]);
  useEffect(()=>{if(locked)lock();},[locked]);
  useEffect(()=>{const hide=()=>{if(document.hidden)lock();};document.addEventListener("visibilitychange",hide);return()=>{generation.current++;document.removeEventListener("visibilitychange",hide);};},[]);
  const persist = (v:Vault) => {localStorage.setItem(storage,JSON.stringify(v));setVault(v);};
  const open = async () => {
    if(!account||busy||broken||pin.length<12||(!vault&&pin!==confirm))return;
    const token=++generation.current;setBusy(true);
    try{
      const salt=vault?base64ToBytes(vault.salt):random(32);
      const k=await derivePasscodeKey(pin,salt,600000);
      if(vault){
        if(!await verifyCanary(k,vault.ivB64,vault.ciphertextB64))throw Error();
        const next:Record<string,string>={};
        for(const f of vault.items){
          const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:strict(base64ToBytes(f.iv))},k,strict(base64ToBytes(f.data)));
          const header=new DataView(raw).getUint32(0);if(header>raw.byteLength-4)throw Error();
          next[f.id]=new TextDecoder().decode(raw.slice(4,4+header));
        }
        if(token!==generation.current)return;setNames(next);
      }else{
        const canary=await createCanary(k);if(token!==generation.current)return;
        persist({salt:bytesToBase64(salt),...canary,items:[]});
      }
      if(token===generation.current){setKey(k);setPin("");setConfirm("");}
    }catch{toast.error(t("security.advanced.vaultError"));}
    finally{setBusy(false);}
  };
  const add = async (file:File) => {
    if(!key||!vault||busy||file.size>LIMIT)return;
    const token=generation.current;setBusy(true);
    try{
      const name=new TextEncoder().encode(file.name);
      const bytes=new Uint8Array(4+name.length+file.size);
      new DataView(bytes.buffer).setUint32(0,name.length);bytes.set(name,4);bytes.set(new Uint8Array(await file.arrayBuffer()),4+name.length);
      const iv=random(12);const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,bytes);
      if(token!==generation.current)return;
      const id=crypto.randomUUID();persist({...vault,items:[...vault.items,{id,iv:bytesToBase64(iv),data:bytesToBase64(new Uint8Array(cipher))}]});setNames(n=>({...n,[id]:file.name}));
    }catch{toast.error(t("security.advanced.vaultError"));}finally{setBusy(false);}
  };
  const exportFile=async(f:Item)=>{
    if(!key||busy)return;const token=generation.current;setBusy(true);
    try{
      const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:strict(base64ToBytes(f.iv))},key,strict(base64ToBytes(f.data)));
      const n=new DataView(raw).getUint32(0);if(n>raw.byteLength-4||token!==generation.current)return;
      const name=new TextDecoder().decode(raw.slice(4,4+n));
      const {save}=await import("@tauri-apps/plugin-dialog");const path=await save({defaultPath:name.replace(/[\\/]/g,"_")});
      if(!path||token!==generation.current)return;
      const {writeFile}=await import("@tauri-apps/plugin-fs");await writeFile(path,new Uint8Array(raw.slice(4+n)));
    }catch{toast.error(t("security.advanced.vaultError"));}finally{setBusy(false);}
  };
  return <section className="space-y-4 max-w-lg">
    <p className="text-sm text-muted-foreground">{t("security.advanced.vaultHint")}</p>
    {broken?<p role="alert">{t("security.advanced.vaultError")}</p>:!key?<div className="space-y-3">
      <input type="password" autoComplete="off" className="w-full border rounded-xl p-3 bg-card" value={pin} onChange={e=>setPin(e.target.value)} placeholder={t("security.advanced.vaultPassword")}/>
      {!vault&&<input type="password" autoComplete="off" className="w-full border rounded-xl p-3 bg-card" value={confirm} onChange={e=>setConfirm(e.target.value)} placeholder={t("security.advanced.vaultConfirm")}/>}
      <Button disabled={busy||!account||pin.length<12||(!vault&&pin!==confirm)} onClick={()=>void open()}>{t(vault?"security.advanced.vaultUnlock":"security.advanced.vaultCreate")}</Button>
    </div>:<div className="space-y-3"><Button variant="outline" onClick={lock}>{t("security.advanced.vaultLock")}</Button>
      <input type="file" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f){if(f.size>LIMIT)toast.error(t("security.advanced.vaultLimit"));else void add(f);}}}/>
      {vault?.items.map(f=><div key={f.id} className="border rounded-xl p-3 flex items-center gap-2"><span className="flex-1 break-all">{names[f.id]}</span><Button disabled={busy} variant="outline" onClick={()=>void exportFile(f)}>{t("security.advanced.vaultExport")}</Button><Button disabled={busy} variant="outline" onClick={()=>{if(window.confirm(t("security.advanced.vaultDeleteConfirm")))try{persist({...vault,items:vault.items.filter(x=>x.id!==f.id)});}catch{toast.error(t("security.advanced.vaultError"));}}}>{t("security.advanced.vaultDelete")}</Button></div>)}
    </div>}
  </section>;
}
