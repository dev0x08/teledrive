import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Pause, Play, RefreshCw, Check, Bookmark, Radio } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useRef } from "react";
import { OptionMenu } from "@/components/ui/option-menu";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useFileStore } from "@/stores/fileStore";
import { useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { loadBrowserCache, type BrowserCache } from "@/lib/telegram/channelBrowserCache";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { cacheAccount, isPrefetchMedia, diskCacheAllowed, mediaBudget, setMediaBudget, CACHE_BUDGETS, GIB } from "@/lib/telegram/mediaDiskCache";
import { closeMedia } from "@/lib/telegram/mediaPlayback";
import { readPolicy, useAutoDownload } from "@/lib/telegram/autoDownloadPolicy";
import { enqueueMedia, pauseMediaPrefetch, resumeMediaPrefetch, removeCachedMedia, labelKnownCache, readCacheRetention, saveCacheRetention, RETENTION_DAYS, type CacheRetention, useMediaPrefetch } from "@/lib/telegram/mediaPrefetch";
import type { TeleFile } from "@/lib/types";

const categories=[{id:'image',color:'#22a06b'},{id:'audio',color:'#ed4564'},{id:'video',color:'#4275ee'},{id:'other',color:'#f3a13b'}] as const;
type Kind=typeof categories[number]['id'];
type Breakdown=Record<Kind,number>;
function format(n:number){return n>=GIB?(n/GIB).toFixed(2)+" GB":n>=1024**2?(n/1024**2).toFixed(1)+" MB":n>=1024?(n/1024).toFixed(1)+" KB":n+" B";}
export default function MediaCacheSection(){
 const {t}=useTranslation("settings");
 const account=useAuthStore(s=>s.phoneNumber);
 return account?<CachePanel key={account} account={account}/>:<p className="text-xs text-muted-foreground">{t("storage.compact.cacheNoSource")}</p>;
}
function CachePanel({account}:{account:string}){
 const {t}=useTranslation("settings");
 const progress=useMediaPrefetch();
 const network=useAutoDownload(s=>s.network);
 useAutoDownload(s=>s.revision);
 const policy=readPolicy(account);
 const files=useFileStore(s=>s.files);
 const indexReady=useFileStore(s=>s.indexLoadState==="ready");
 const storageChannel=useEncryptionStore(s=>s.activeChannelId);
 const privacy=useFolderPrivacy();
 const [cache,setCache]=useState<BrowserCache|null>(null);
 const [source,setSource]=useState("*");
 const [breakdown,setBreakdown]=useState<Breakdown|null>(null);
 const [breakdownFailed,setBreakdownFailed]=useState(false);
 const [selected,setSelected]=useState<Kind[]>(categories.map(c=>c.id));
 const [retention,setRetention]=useState<CacheRetention>(()=>readCacheRetention(account));
 const bytes=breakdown?categories.reduce((n,c)=>n+breakdown[c.id],0):null;
 const selectedBytes=selected.reduce((n,k)=>n+(breakdown?.[k]??0),0);
 let cursor=0;
 const gradient=bytes?categories.filter(c=>Boolean(breakdown?.[c.id])).map(c=>{const from=cursor;cursor+=100*(breakdown?.[c.id]??0)/bytes;return c.color+' '+from+'% '+cursor+'%';}).join(', '):'';
 const changeRetention=(k:keyof CacheRetention,v:string)=>{const days=Number(v);if(!RETENTION_DAYS.some(n=>n===days))return;const next={...retention,[k]:days};try{saveCacheRetention(account,next);setRetention(next);}catch{toast.error(t('storage.autoDownload.saveFailed'));}};
 const [clearing,setClearing]=useState(false);
 const locked=useAppLockStore(s=>s.isLocked);
 const session=useAuthStore(s=>s.sessionString);
 const [clearRequest,setClearRequest]=useState<{kinds:Kind[];bytes:number;session:string|null}|null>(null);
 const pendingClear=useRef<{kinds:Kind[];bytes:number;session:string|null}|null>(null);
 const clearBusy=useRef(false);
 const cancelClear=()=>{pendingClear.current=null;setClearRequest(null);};
 useEffect(()=>{const hide=()=>{if(document.hidden){pendingClear.current=null;setClearRequest(null);}};document.addEventListener('visibilitychange',hide);return()=>{pendingClear.current=null;document.removeEventListener('visibilitychange',hide);};},[]);
 const [starting,setStarting]=useState(false);
 const [budgetRequest,setBudgetRequest]=useState<number|null>(null);
 const [downloadRequest,setDownloadRequest]=useState<{source:string;files:TeleFile[];total:number;session:string|null}|null>(null);
 useEffect(()=>{pendingClear.current=null;setClearRequest(null);setBudgetRequest(null);setDownloadRequest(null);},[locked,session]);
 useEffect(()=>{const hide=()=>{if(document.hidden){setBudgetRequest(null);setDownloadRequest(null);}};document.addEventListener('visibilitychange',hide);return()=>document.removeEventListener('visibilitychange',hide);},[]);
 const safe=()=>!document.hidden&&!useAppLockStore.getState().isLocked&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session;
 const [refresh,setRefresh]=useState(0);
 const [budget,setBudget]=useState(()=>mediaBudget(account)/GIB);
 const changeBudget=(value:string)=>{const gb=Number(value);if(safe()&&CACHE_BUDGETS.some(v=>v===gb)&&gb!==budget)setBudgetRequest(gb);};
 const confirmBudget=()=>{const gb=budgetRequest;setBudgetRequest(null);if(gb===null||!safe())return;try{setMediaBudget(account,gb);setBudget(gb);if(!useMediaPrefetch.getState().paused)resumeMediaPrefetch();}catch{toast.error(t("storage.autoDownload.saveFailed"));}};
 useEffect(()=>{let alive=true;void loadBrowserCache(account).then(c=>{if(alive){setCache(c);setSource(c.selected&&Object.values(c.scans).some(scan=>scan.entries.some(e=>e.channelId===c.selected))?c.selected:"*");}});return()=>{alive=false;};},[account]);
 useEffect(()=>{if(clearing)return;let alive=true;let pending=false;
 const update=async()=>{if(!alive||pending)return;pending=true;try{
  const n=await invoke<Breakdown>("media_cache_breakdown",{account:cacheAccount(account)});
  if(alive){setBreakdown(n);setBreakdownFailed(false);}
 }catch{if(alive){setBreakdown(null);setBreakdownFailed(true);}}finally{pending=false;}};
 void labelKnownCache(account).catch(()=>{}).then(update);
 const timer=setInterval(()=>void update(),5000);return()=>{alive=false;clearInterval(timer);};
 },[account,refresh,clearing]);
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
   if(isPrefetchMedia(candidate))map.set(k,candidate);
  }
  return [...map.values()];
 },[cache,source,files,privacy,storageChannel,indexReady,account]);
 const total=eligible.reduce((n,f)=>n+f.size,0);
 const start=()=>{if(!safe()||!policy.wifi.enabled||!eligible.length||starting||clearing)return;setDownloadRequest({source,files:[...eligible],total,session});};
 const confirmStart=()=>{const request=downloadRequest;setDownloadRequest(null);if(!request||!safe()||!readPolicy(account).wifi.enabled||request.session!==session||starting||clearing)return;
 // Recheck the current privacy-filtered candidates instead of trusting an old dialog.
 const allowed=new Set(eligible.map(f=>JSON.stringify([f.channelId,f.messageId,f.size,f.uploadedAt,f.hash??""])));
 const candidates=request.files.filter(f=>allowed.has(JSON.stringify([f.channelId,f.messageId,f.size,f.uploadedAt,f.hash??""]))&&diskCacheAllowed(f));
 if(source!==request.source||!candidates.length)return;
 if(candidates.some(f=>f.size>mediaBudget(account))){toast.error(t("storage.cacheUsage.fileExceedsBudget"));return;}
 setStarting(true);try{enqueueMedia(account,request.source,candidates,true);setBudget(mediaBudget(account)/GIB);setRefresh(v=>v+1);}catch{toast.error(t("drive:media.prefetchBlocked"));}finally{setStarting(false);}
 };
 const requestClear=()=>{
 if(!safe()||clearing||clearBusy.current||!selectedBytes)return;
 const request={kinds:[...selected],bytes:selectedBytes,session};pendingClear.current=request;setClearRequest(request);
 };
 const clear=async()=>{
 const request=pendingClear.current;cancelClear();
 if(!request||!safe()||request.session!==session||clearBusy.current)return;
 clearBusy.current=true;setClearing(true);
 try{
  closeMedia();await removeCachedMedia(account,request.kinds);
 }catch{if(safe())toast.error(t("storage.compact.clearMediaFailed"));}
 finally{
  // FIX: Refresh from one reader after removal so an earlier poll cannot overwrite the result.
  setBreakdown(null);clearBusy.current=false;setClearing(false);setRefresh(v=>v+1);
 }
 };
 const hasPending=progress.finished<progress.files;
 const stopped=progress.paused;
 const disabledByPolicy=(!policy.wifi.enabled&&!policy.cellular.enabled)||((network==="wifi"||network==="cellular")&&!policy[network].enabled);
 const progressText=progress.paused?(progress.running?"storage.cacheUsage.stopping":"storage.cacheUsage.paused"):disabledByPolicy?"storage.cacheUsage.autoOff":progress.running?"drive:media.prefetchRunning":hasPending&&!progress.networkEligible?"storage.cacheUsage.waitNetwork":progress.blocked&&hasPending?"storage.cacheUsage.retrying":progress.files>0&&!hasPending?"storage.cacheUsage.completed":progress.files===0?"storage.cacheUsage.noPending":"drive:media.prefetchProgress";
 return <section className="rounded-2xl border border-border bg-card p-3 space-y-3">
  <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">{t("storage.cacheUsage.title")}</h3><Button variant="ghost" size="icon" aria-label={t("storage.recalculate")} onClick={()=>setRefresh(v=>v+1)} disabled={clearing}><RefreshCw className="size-4"/></Button></div>
  {breakdownFailed&&<p role="status" className="text-xs text-destructive">{t("storage.cacheUsage.readFailed")}</p>}
  <div className="flex flex-col items-center py-3 gap-3">
   <div role="img" aria-label={t("storage.cacheUsage.chart",{size:bytes===null?"—":format(bytes)})} className="relative size-[180px] rounded-full bg-muted flex items-center justify-center" style={{background:gradient?"conic-gradient("+gradient+")":"transparent"}}>
    <div className="size-[108px] rounded-full bg-card flex flex-col items-center justify-center"><span className="text-xl font-semibold tabular-nums">{bytes===null?"—":format(bytes)}</span><span className="text-[10px] text-muted-foreground">{t("storage.cacheUsage.cached")}</span></div>
   </div>
   <div className="w-full max-w-xs text-center"><div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full bg-blue-500 rounded-full" style={{width:Math.min(100,(bytes??0)/(budget*GIB)*100)+"%"}}/></div><p className="text-xs text-muted-foreground mt-2">{t("storage.cacheUsage.budgetUsed",{used:bytes===null?"—":format(bytes),max:format(budget*GIB)})}</p></div>
  </div>
  <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
   {categories.map(c=>{const n=breakdown?.[c.id]??0;const checked=selected.includes(c.id);return <button key={c.id} type="button" role="checkbox" aria-checked={checked} disabled={!n||clearing} onClick={()=>setSelected(v=>checked?v.filter(k=>k!==c.id):[...v,c.id])} className="w-full flex items-center gap-3 px-3 py-3 text-left disabled:opacity-50">
    <span className="size-6 shrink-0 rounded-full flex items-center justify-center border-2" style={{borderColor:c.color,background:checked?c.color:"transparent"}}>{checked&&<Check className="size-4 text-white"/>}</span>
    <span className="flex-1 min-w-0 text-sm font-medium">{t("storage.cacheUsage."+c.id)} <span className="font-normal text-xs text-muted-foreground">{bytes?((n/bytes)*100).toFixed(1):"0"}%</span></span><span className="text-sm tabular-nums text-muted-foreground">{breakdown?format(n):"—"}</span>
   </button>;})}
  </div>
  <Button disabled={!selectedBytes||clearing} type="button" onClick={requestClear} className="w-full min-h-11 rounded-xl bg-blue-600 text-white hover:bg-blue-700">{t(selectedBytes===bytes?"storage.cacheUsage.clearAll":"storage.cacheUsage.clearSelected",{size:format(selectedBytes)})}</Button>
  <p className="text-xs text-muted-foreground">{t("storage.cacheUsage.hint")}</p>
  <div className="border-t border-border pt-3 space-y-2"><h4 className="text-xs font-semibold text-muted-foreground uppercase">{t("storage.cacheUsage.retention")}</h4>
   {(["saved","channel"] as const).map(k=><div key={k} className="flex items-center gap-2 py-1"><span className={"size-8 rounded-lg flex items-center justify-center text-white "+(k==="saved"?"bg-blue-500":"bg-amber-500")}>{k==="saved"?<Bookmark className="size-4"/>:<Radio className="size-4"/>}</span><span className="flex-1 min-w-0 text-sm">{t("storage.cacheUsage."+k)}</span><OptionMenu label={t("storage.cacheUsage."+k)} value={String(retention[k])} options={RETENTION_DAYS.map(d=>({value:String(d),label:t(d===0?"storage.cacheUsage.never":"storage.cacheUsage.days",{count:d})}))} onChange={v=>changeRetention(k,v)} disabled={clearing}/></div>)}
   <p className="text-xs text-muted-foreground">{t("storage.cacheUsage.retentionHint")}</p>
  </div>
  <div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{t("storage.autoDownload.cacheBudget")}</span><OptionMenu label={t("storage.autoDownload.cacheBudget")} value={String(budget)} options={CACHE_BUDGETS.map(v=>({value:String(v),label:v+" GB"}))} onChange={changeBudget} disabled={clearing}/></div>
  {<div className="space-y-2"><div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full bg-blue-500" style={{width:Math.min(100,progress.planned?progress.cached/progress.planned*100:0)+"%"}}/></div><div className="flex items-center gap-2"><p className="flex-1 text-xs text-muted-foreground">{t(progressText,{done:progress.finished,total:progress.files,size:(progress.cached/GIB).toFixed(2),network:t("storage.autoDownload."+network)})}</p>{(hasPending||stopped||progress.running)&&<Button type="button" variant="outline" size="sm" disabled={clearing||(stopped&&progress.running)} onClick={stopped?resumeMediaPrefetch:pauseMediaPrefetch}>{stopped?<Play className="size-4"/>:<Pause className="size-4"/>}{t(stopped?"storage.compact.cacheResume":"drive:media.pause")}</Button>}</div>{!progress.pauseSaved&&<p role="alert" className="text-xs text-amber-600">{t("storage.cacheUsage.pauseSaveFailed")}</p>}</div>}
  <div className="border-t border-border pt-3 space-y-2"><div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{t("storage.compact.cacheSource")}</span><OptionMenu label={t("storage.compact.cacheSource")} value={options.some(o=>o.value===source)?source:"*"} options={options} onChange={setSource} disabled={clearing||starting} className="max-w-[65%]"/></div><Button variant="outline" className="w-full rounded-xl min-h-10 gap-2" disabled={!policy.wifi.enabled||!eligible.length||clearing||starting} onClick={start}><Download className="size-4"/>{t("drive:media.prefetchAll")}</Button><p className="text-xs text-muted-foreground">{eligible.length?t("storage.compact.cacheEstimate",{count:eligible.length,size:format(total)}):t("storage.compact.cacheNoSource")}</p></div>
  <Dialog open={Boolean(clearRequest)&&!locked} onOpenChange={open=>{if(!open)cancelClear();}}>
   <DialogContent className="max-w-[340px] rounded-2xl" showCloseButton={false}>
    <DialogHeader><DialogTitle>{t("storage.cacheUsage.clearTitle")}</DialogTitle><DialogDescription>{t("storage.cacheUsage.confirm",{size:format(clearRequest?.bytes??0)})}</DialogDescription></DialogHeader>
    <DialogFooter className="!grid grid-cols-2 gap-2">
     <Button type="button" variant="outline" autoFocus onClick={cancelClear}>{t("storage.cacheUsage.cancel")}</Button>
     <Button type="button" variant="destructive" disabled={clearing||!clearRequest} onClick={()=>void clear()}>{t("storage.cacheUsage.confirmAction")}</Button>
    </DialogFooter>
   </DialogContent>
  </Dialog>
  <Dialog open={budgetRequest!==null&&!locked} onOpenChange={open=>{if(!open)setBudgetRequest(null);}}>
   <DialogContent className="max-w-[340px] rounded-2xl" showCloseButton={false}>
    <DialogHeader><DialogTitle>{t("storage.autoDownload.cacheBudget")}</DialogTitle><DialogDescription>{t("storage.autoDownload.budgetConfirm",{size:budgetRequest??budget})}</DialogDescription></DialogHeader>
    <DialogFooter className="!grid grid-cols-2 gap-2"><Button type="button" variant="outline" onClick={()=>setBudgetRequest(null)}>{t("storage.cacheUsage.cancel")}</Button><Button type="button" onClick={confirmBudget}>{t("storage.cacheUsage.apply")}</Button></DialogFooter>
   </DialogContent>
  </Dialog>
  <Dialog open={Boolean(downloadRequest)&&!locked} onOpenChange={open=>{if(!open)setDownloadRequest(null);}}>
   <DialogContent className="max-w-[340px] rounded-2xl" showCloseButton={false}>
    <DialogHeader><DialogTitle>{t("drive:media.prefetchAll")}</DialogTitle><DialogDescription>{t("drive:media.prefetchConfirm",{size:((downloadRequest?.total??0)/GIB).toFixed(2)})}</DialogDescription></DialogHeader>
    {(downloadRequest?.total??0)>budget*GIB&&<p className="text-xs text-amber-600 dark:text-amber-400">{t("storage.cacheUsage.largeDownload",{size:format(budget*GIB)})}</p>}
    <DialogFooter className="!grid grid-cols-2 gap-2"><Button type="button" variant="outline" onClick={()=>setDownloadRequest(null)}>{t("storage.cacheUsage.cancel")}</Button><Button type="button" onClick={confirmStart}>{t("storage.cacheUsage.download")}</Button></DialogFooter>
   </DialogContent>
  </Dialog>
 </section>
}
