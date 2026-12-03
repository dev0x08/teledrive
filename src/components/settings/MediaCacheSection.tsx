import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Database, Download, Pause, Play, Trash2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { OptionMenu } from "@/components/ui/option-menu";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { loadBrowserCache, type BrowserCache } from "@/lib/telegram/channelBrowserCache";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { cacheAccount, diskCacheAllowed, mediaBudget, setMediaBudget, CACHE_BUDGETS, GIB } from "@/lib/telegram/mediaDiskCache";
import { canStreamMedia, closeMedia } from "@/lib/telegram/mediaPlayback";
import { enqueueMedia, pauseMediaPrefetch, resumeMediaPrefetch, resetMediaPrefetch, useMediaPrefetch } from "@/lib/telegram/mediaPrefetch";
import type { TeleFile } from "@/lib/types";

function format(n:number){return n>=GIB?(n/GIB).toFixed(2)+" GB":n>=1024**2?(n/1024**2).toFixed(1)+" MB":n>=1024?(n/1024).toFixed(1)+" KB":n+" B";}
export default function MediaCacheSection(){
 const {t}=useTranslation("settings");
 const account=useAuthStore(s=>s.phoneNumber);
 return account?<CachePanel key={account} account={account}/>:<p className="text-xs text-muted-foreground">{t("storage.compact.cacheNoSource")}</p>;
}
function CachePanel({account}:{account:string}){
 const {t}=useTranslation("settings");
 const progress=useMediaPrefetch();
 const files=useFileStore(s=>s.files);
 const indexReady=useFileStore(s=>s.indexLoadState==="ready");
 const storageChannel=useEncryptionStore(s=>s.activeChannelId);
 const privacy=useFolderPrivacy();
 const [cache,setCache]=useState<BrowserCache|null>(null);
 const [source,setSource]=useState("*");
 const [bytes,setBytes]=useState<number|null>(null);
 const [clearing,setClearing]=useState(false);
 const [starting,setStarting]=useState(false);
 const [refresh,setRefresh]=useState(0);
 const [budget,setBudget]=useState(()=>mediaBudget(account)/GIB);
 const changeBudget=(value:string)=>{const gb=Number(value);if(!CACHE_BUDGETS.some(v=>v===gb)||!window.confirm(t("storage.autoDownload.budgetConfirm",{size:gb})))return;try{setMediaBudget(account,gb);setBudget(gb);}catch{toast.error(t("storage.autoDownload.saveFailed"));}};
 useEffect(()=>{let alive=true;void loadBrowserCache(account).then(c=>{if(alive){setCache(c);setSource(c.selected&&Object.values(c.scans).some(scan=>scan.entries.some(e=>e.channelId===c.selected))?c.selected:"*");}});return()=>{alive=false;};},[account]);
 useEffect(()=>{let alive=true;let pending=false;const update=async()=>{if(pending)return;pending=true;try{const n=await invoke<number>("media_cache_size",{account:cacheAccount(account)});if(alive)setBytes(n);}catch{}finally{pending=false;}};void update();const timer=setInterval(()=>void update(),5000);return()=>{alive=false;clearInterval(timer);};},[account,refresh]);
 const options=useMemo(()=>{
  const ids=new Set(Object.values(cache?.scans??{}).flatMap(s=>s.entries.map(e=>e.channelId)));
  return [{value:"*",label:t("storage.compact.cacheAllSources")},...[...ids].map(id=>({value:id,label:id==="me"?t("drive:channels.savedMessages"):cache?.channels.find(c=>c.id===id)?.title??id}))];
 },[cache,t]);
 const eligible=useMemo(()=>{
  if(!cache||privacy.error)return [];
  const map=new Map<string,TeleFile>();
  const known=new Map(files.map(f=>[canonicalChannelId(f.channelId)+":"+f.messageId,f]));
  for(const scan of Object.values(cache.scans))for(const e of scan.entries){
   if(source!=="*"&&e.channelId!==source)continue;
   const k=e.channelId+":"+e.id;
   const f=known.get(k);
   if(e.managed&&!f)continue;
   if(privacy.roots.length&&(!storageChannel||(canonicalChannelId(storageChannel)===e.channelId&&(!indexReady||!f))))continue;
   const candidate:TeleFile=f??{id:"cache-"+cacheAccount(account)+"-"+e.channelId+"-"+e.id,channelId:e.channelId,messageId:e.id,name:e.name,mime:e.kind,size:e.size,folderPath:"/",uploadedAt:e.date*1000};
   if(candidate.size>0&&candidate.size<=16*GIB&&canStreamMedia(candidate)&&diskCacheAllowed(candidate))map.set(k,candidate);
  }
  return [...map.values()];
 },[cache,source,files,privacy,storageChannel,indexReady,account]);
 const total=eligible.reduce((n,f)=>n+f.size,0);
 const start=()=>{if(useAuthStore.getState().phoneNumber!==account||!eligible.length||starting||clearing||!window.confirm(t("drive:media.prefetchConfirm",{size:(total/GIB).toFixed(2)})))return;setStarting(true);try{enqueueMedia(account,source,eligible,true);setBudget(mediaBudget(account)/GIB);setRefresh(v=>v+1);}catch{toast.error(t("drive:media.prefetchBlocked"));}finally{setStarting(false);}};
 const clear=async()=>{if(useAuthStore.getState().phoneNumber!==account||clearing||!window.confirm(t("storage.compact.clearMediaConfirm")))return;setClearing(true);try{closeMedia();await resetMediaPrefetch(account);await invoke("clear_media_cache",{account:cacheAccount(account)});setBytes(0);setBudget(mediaBudget(account)/GIB);setRefresh(v=>v+1);}catch{toast.error(t("storage.compact.clearMediaFailed"));}finally{setClearing(false);}};
 const hasPending=progress.finished<progress.files;
 const stopped=progress.paused||progress.blocked;
 return <section className="rounded-2xl border border-border bg-card p-3 space-y-3">
  <div className="flex items-center gap-3"><div className="size-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0"><Database className="size-5"/></div><div className="flex-1 min-w-0"><h3 className="text-sm font-semibold">{t("storage.compact.mediaCache")}</h3><p className="text-lg font-semibold tabular-nums">{bytes===null?"—":format(bytes)} <span className="text-xs font-normal text-muted-foreground">/ {format(budget*GIB)}</span></p></div><Button variant="ghost" size="icon" aria-label={t("storage.compact.clearMedia")} disabled={clearing} onClick={()=>void clear()}><Trash2 className="size-5"/></Button><Button variant="ghost" size="icon" aria-label={t("storage.recalculate")} onClick={()=>setRefresh(v=>v+1)} disabled={clearing}><RefreshCw className="size-4"/></Button></div>
  <div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{t("storage.autoDownload.cacheBudget")}</span><OptionMenu label={t("storage.autoDownload.cacheBudget")} value={String(budget)} options={CACHE_BUDGETS.map(v=>({value:String(v),label:v+" GB"}))} onChange={changeBudget} disabled={clearing}/></div>
  {progress.files>0&&<div className="space-y-2"><div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full bg-blue-500" style={{width:Math.min(100,progress.planned?progress.cached/progress.planned*100:0)+"%"}}/></div><div className="flex items-center gap-2"><p className="flex-1 text-xs text-muted-foreground">{t(progress.blocked?"drive:media.prefetchBlocked":progress.running?"drive:media.prefetchRunning":"drive:media.prefetchProgress",{done:progress.finished,total:progress.files,size:(progress.cached/GIB).toFixed(2)})}</p>{hasPending&&<Button variant="outline" size="sm" disabled={clearing} onClick={stopped?resumeMediaPrefetch:pauseMediaPrefetch}>{stopped?<Play className="size-4"/>:<Pause className="size-4"/>}{t(stopped?"storage.compact.cacheResume":"drive:media.pause")}</Button>}</div></div>}
  <div className="border-t border-border pt-3 space-y-2"><div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{t("storage.compact.cacheSource")}</span><OptionMenu label={t("storage.compact.cacheSource")} value={options.some(o=>o.value===source)?source:"*"} options={options} onChange={setSource} disabled={clearing||starting} className="max-w-[65%]"/></div><Button variant="outline" className="w-full rounded-xl min-h-10 gap-2" disabled={!eligible.length||clearing||starting} onClick={start}><Download className="size-4"/>{t("drive:media.prefetchAll")}</Button><p className="text-xs text-muted-foreground">{eligible.length?t("storage.compact.cacheEstimate",{count:eligible.length,size:format(total)}):t("storage.compact.cacheNoSource")}</p></div>
 </section>;
}
