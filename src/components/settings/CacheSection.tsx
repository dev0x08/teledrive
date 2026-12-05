import { useEffect,useRef,useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft,ArrowDownUp,Database,Image,Download,HardDrive,Trash2,ChevronRight,RefreshCw,Music,Film,Smartphone,Pause,Play,ShieldCheck,Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirmAction } from "@/components/ui/use-confirm-action";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import { cacheAccount,mediaBudget,setMediaBudget,CACHE_BUDGETS,GIB,diskCacheAllowed } from "@/lib/telegram/mediaDiskCache";
import { RETENTION_DAYS,offlineJobs,removeCachedMedia,removeChannelFileCache,readCacheRetention,saveCacheRetention,useMediaPrefetch,pauseMediaPrefetch,resumeMediaPrefetch } from "@/lib/telegram/mediaPrefetch";
import { closeMedia,playMedia,canStreamMedia } from "@/lib/telegram/mediaPlayback";
import { thumbnailLimit,setThumbnailLimit,THUMB_LIMITS,clearThumbnailDisk } from "@/components/preview/TelegramThumbnail";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { createPortal } from "react-dom";
import { FilePreviewModal } from "@/components/preview/FilePreviewModal";
import StreamingSection from "./StreamingSection";
import { cn } from "@/lib/utils";
type Group="thumb"|"temporary"|"offline";
type Totals=Record<Group,number>;
type Job=ReturnType<typeof offlineJobs>[number];
const groups=[{id:"thumb",color:"#f59e0b"},{id:"temporary",color:"#3b82f6"},{id:"offline",color:"#16a34a"}] as const;
const menus=[{id:"usage",icon:Database},{id:"offline",icon:Download},{id:"streaming",icon:ArrowDownUp},{id:"limits",icon:HardDrive}] as const;
type Page="home"|typeof menus[number]["id"];
const thumbQuotaLabel=(n:number)=>n===1024?"1 GB":n+" MB";
const fmt=(n:number)=>n>=GIB?(n/GIB).toFixed(2)+" GB":n>=1024**2?(n/1024**2).toFixed(1)+" MB":n>=1024?(n/1024).toFixed(1)+" KB":n+" B";
export default function CacheSection(){
 const account=useAuthStore(s=>s.phoneNumber);return isTauriRuntime()&&account?<CachePanel key={account} account={account}/>:null;
}
function CachePanel({account}:{account:string}){
 const {t}=useTranslation("settings");const label=(k:string)=>t("cacheV2."+k);
 const locked=useAppLockStore(s=>s.isLocked);const session=useAuthStore(s=>s.sessionString);const privacyRevision=useFolderPrivacy(s=>s.revision);
 const [page,setPage]=useState<Page>("home");const [totals,setTotals]=useState<Totals|null>(null);const [jobs,setJobs]=useState<Job[]>([]);const [error,setError]=useState(false);
 const [query,setQuery]=useState("");const [preview,setPreview]=useState<Job|null>(null);const [selected,setSelected]=useState<Group[]>(["thumb","temporary"]);
 const [budget,setBudget]=useState(()=>mediaBudget(account)/GIB);const [draftBudget,setDraftBudget]=useState(budget);const [thumbBudget,setThumbBudget]=useState(()=>thumbnailLimit(account));const [draftThumbBudget,setDraftThumbBudget]=useState(thumbBudget);const [retention,setRetention]=useState(()=>readCacheRetention(account));const [draftRetention,setDraftRetention]=useState(retention.saved===retention.channel?retention.saved:Math.max(retention.saved,retention.channel));
 const [refresh,setRefresh]=useState(0);const [busy,setBusy]=useState(false);const busyRef=useRef(false);const confirm=useConfirmAction();const progress=useMediaPrefetch();
 const safe=()=>!document.hidden&&!useAppLockStore.getState().isLocked&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session;
 useEffect(()=>{if(locked){setPage("home");setPreview(null);setJobs([]);setTotals(null);setQuery("");setSelected(["thumb","temporary"]);}},[locked,session]);
 useEffect(()=>{if(locked||busy)return;let alive=true,inFlight=false;
  const update=async()=>{if(!alive||inFlight||!safe())return;inFlight=true;try{
   const a=cacheAccount(account);
   const [g,thumb]=await Promise.all([invoke<{temporary:number;offline:number;offline_keys:string[]}>("media_cache_groups",{account:a}),invoke<number>("thumbnail_cache_size",{account:a})]);
   const candidates=page==="offline"?offlineJobs(account).filter(j=>j.key&&g.offline_keys.includes(j.key)):[];
   const complete:Job[]=[];
   for(let i=0;i<candidates.length;i+=100){const batch=candidates.slice(i,i+100);const verified=await invoke<Record<string,number>>("verify_media_cache",{account:a,checkpoints:batch.map(j=>({key:j.key!,total:j.file.size,limit:j.file.size}))});complete.push(...batch.filter(j=>verified[j.key!]===j.file.size&&diskCacheAllowed(j.file)));}
   if(alive&&safe()){setTotals({temporary:g.temporary,offline:g.offline,thumb});setJobs(complete);setError(false);}
  }catch{if(alive&&safe()){setError(true);setTotals(null);setJobs([]);}}finally{inFlight=false;}};
  void update();const timer=setInterval(()=>void update(),page==="offline"?10000:5000);return()=>{alive=false;clearInterval(timer);};
 },[account,session,locked,busy,refresh,privacyRevision,page]);
 const total=totals?groups.reduce((n,g)=>n+totals[g.id],0):0;const chosen=totals?selected.reduce((n,g)=>n+totals[g],0):0;
 const run=async(fn:()=>Promise<void>)=>{if(!safe()||busyRef.current)return;busyRef.current=true;setBusy(true);try{await fn();}catch{if(safe())toast.error(label("failed"));}finally{busyRef.current=false;setBusy(false);setRefresh(v=>v+1);}};
 const clear=(ids:Group[])=>{if(!safe()||busy||confirm.busy||!totals)return;const snapshot=ids.filter(g=>totals[g]>0);const n=snapshot.reduce((sum,g)=>sum+totals[g],0);if(!n)return;
  confirm.request({title:label("clear"),description:t("cacheV2.clearSummary",{groups:snapshot.map(g=>label(g)).join(", "),size:fmt(n)})+" "+label("confirmClear")+(snapshot.includes("offline")?" "+label("offlineClearWarning"):""),label:label("clearSelected"),run:()=>run(async()=>{if(snapshot.includes("temporary")||snapshot.includes("offline")){closeMedia();await removeCachedMedia(account,snapshot.filter(g=>g!=="thumb"));}if(snapshot.includes("thumb")&&safe())await clearThumbnailDisk(account);setSelected(["thumb","temporary"]);})});};
 const remove=(j:Job)=>{if(!j.key||!diskCacheAllowed(j.file))return;confirm.request({title:label("removeFile"),description:j.file.name,label:label("clear"),run:()=>run(async()=>{if(!safe()||!diskCacheAllowed(j.file))return;closeMedia();await removeChannelFileCache(account,j.file,j.key!);})});};
 const selectBudget=(n:number)=>{if(n===budget||!safe()||busy||confirm.busy)return;confirm.request({title:label("limits"),description:label("budgetConfirm")+" "+n+" GB. "+label("limitHint"),label:t("storage.cacheUsage.apply"),destructive:false,run:()=>run(async()=>{setMediaBudget(account,n);setBudget(n);})});};
 const changeThumb=(n:number)=>{if(!safe()||busy||confirm.busy||n===thumbBudget)return;void run(async()=>{await setThumbnailLimit(account,n);setThumbBudget(n);});};
 const changeRetention=(n:number)=>{if(!safe()||busy||confirm.busy)return;try{const value={saved:n,channel:n};saveCacheRetention(account,value);setRetention(value);}catch{toast.error(label("failed"));}};
 const thumbIndex=Math.max(0,THUMB_LIMITS.findIndex(n=>n===draftThumbBudget));
 const amount=(n:number)=>totals?fmt(n):"—";
 let cursor=0;const gradient=totals&&total?groups.map(g=>{const from=cursor;cursor+=100*totals[g.id]/total;return g.color+" "+from+"% "+cursor+"%";}).join(","):"";
 const totalBudget=budget*GIB+thumbBudget*1024**2;
 const bar=<div className="h-2 rounded-full bg-muted flex overflow-hidden">{groups.map(g=><div key={g.id} style={{background:g.color,width:Math.min(100,(totals?.[g.id]??0)/totalBudget*100)+"%"}}/>)}</div>;
 const toggleGroup=(id:Group,checked:boolean)=>setSelected(old=>checked?[...new Set([...old,id])]:old.filter(k=>k!==id));
 const mediaUsed=(totals?.temporary??0)+(totals?.offline??0);
 const mediaPercent=Math.min(100,mediaUsed/(budget*GIB)*100);
 const budgetIndex=Math.max(0,CACHE_BUDGETS.findIndex(n=>n===draftBudget));
 const retentionOptions=[...RETENTION_DAYS].sort((a,b)=>(a||Infinity)-(b||Infinity));
 const retentionIndex=Math.max(0,retentionOptions.findIndex(n=>n===draftRetention));
 const retentionLabel=(n:number)=>n===0?label("neverExpire"):t("storage.cacheUsage.days",{count:n});
 if(locked)return null;
 return <div className="max-w-2xl space-y-3 select-none">
 {page!=="home"&&<div className="flex items-center gap-2"><Button type="button" variant="ghost" size="icon" aria-label={t("page.backToDrive")} onClick={()=>{setPage("home");setQuery("");setDraftBudget(budget);setDraftThumbBudget(thumbBudget);setDraftRetention(retention.saved===retention.channel?retention.saved:Math.max(retention.saved,retention.channel));setSelected(["thumb","temporary"]);}}><ArrowLeft className="size-5"/></Button><h3 className="text-base font-semibold flex-1">{label(page)}</h3><Button type="button" size="icon" variant="ghost" aria-label={t("storage.recalculate")} onClick={()=>setRefresh(v=>v+1)}><RefreshCw className="size-4"/></Button></div>}
 {error&&<p role="alert" className="text-sm text-destructive">{label("readFailed")}</p>}
 {page==="home"&&<><section className="rounded-2xl border border-border bg-card p-4 space-y-2"><p className="text-xs text-muted-foreground">{label("used")}</p><p className="text-2xl font-semibold tabular-nums">{amount(total)}</p>{bar}<p className="text-xs text-muted-foreground">{label("mediaLimit")}: {budget} GB · {label("thumbLimit")}: {thumbQuotaLabel(thumbBudget)}</p></section><section className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">{menus.map(({id,icon:Icon})=><button key={id} type="button" onClick={()=>{setPage(id);if(id==="limits"){setDraftBudget(budget);setDraftRetention(retention.saved===retention.channel?retention.saved:Math.max(retention.saved,retention.channel));}if(id==="usage"){setSelected(["thumb","temporary"]);setDraftThumbBudget(thumbBudget);}}} className="flex items-center w-full min-h-[50px] gap-3 px-3 text-left text-foreground"><Icon className="size-5 shrink-0"/><span className="flex-1 text-sm">{label(id)}</span><ChevronRight className="size-4 text-muted-foreground"/></button>)}</section></>}
 {page==="usage"&&<>
 <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
  <div className="flex items-center gap-4">
   <div className="size-24 shrink-0 rounded-full flex items-center justify-center bg-muted" style={gradient?{background:"conic-gradient("+gradient+")"}:undefined}><div className="size-[76px] rounded-full bg-card flex items-center justify-center"><Database className="size-6 text-muted-foreground"/></div></div>
   <div className="flex-1 min-w-0"><p className="text-xs text-muted-foreground">{label("used")}</p><p className="text-2xl font-semibold tabular-nums break-words">{amount(total)}</p><p className="text-xs text-muted-foreground mt-1">{label("localOnly")}</p></div>
  </div>
  {bar}
  <div className="space-y-2">{groups.map(g=><div key={g.id} className="flex items-center gap-2 text-xs"><span className="size-2.5 rounded-full shrink-0" style={{background:g.color}}/><span className="flex-1 min-w-0">{label(g.id)}</span><span className="font-medium tabular-nums">{amount(totals?.[g.id]??0)}</span></div>)}</div>
 </section>
 <section className="rounded-2xl border border-border bg-card p-3 space-y-3">
  <div className="flex items-center gap-3"><span className="size-9 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center"><Image className="size-5"/></span><div className="flex-1 min-w-0"><h4 className="text-sm font-semibold">{label("thumb")}</h4><p className="text-xs text-muted-foreground">{amount(totals?.thumb??0)} / {thumbQuotaLabel(thumbBudget)}</p></div></div>
  <div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-full bg-amber-500 rounded-full" style={{width:Math.min(100,(totals?.thumb??0)/(thumbBudget*1024**2)*100)+"%"}}/></div>
  <p className="text-xs text-muted-foreground">{label("thumbLimit")}</p><p className="text-xs text-muted-foreground">{label("thumbTotalHint")}</p>
  <div className="space-y-1"><p className="text-right text-lg font-semibold text-blue-600 dark:text-blue-400 tabular-nums">{thumbQuotaLabel(draftThumbBudget)}</p><input type="range" min={0} max={THUMB_LIMITS.length-1} step={1} value={thumbIndex} disabled={busy||confirm.busy} aria-label={label("thumbLimit")} aria-valuetext={thumbQuotaLabel(draftThumbBudget)} onChange={e=>setDraftThumbBudget(THUMB_LIMITS[Number(e.target.value)]??thumbBudget)} className="w-full h-9 accent-blue-600"/><div className="grid grid-cols-4 gap-0">{THUMB_LIMITS.map(n=><button type="button" key={n} disabled={busy||confirm.busy} aria-pressed={draftThumbBudget===n} onClick={()=>setDraftThumbBudget(n)} className={cn("text-[11px] min-h-9 rounded-md tabular-nums px-0.5 leading-tight",draftThumbBudget===n?"text-blue-600 dark:text-blue-400 font-semibold bg-blue-500/10":"text-muted-foreground")}>{thumbQuotaLabel(n)}</button>)}</div></div>
  {draftThumbBudget!==thumbBudget&&<Button type="button" className="w-full min-h-11" disabled={busy||confirm.busy} onClick={()=>changeThumb(draftThumbBudget)}>{t("storage.cacheUsage.apply")}</Button>}
 </section>
 <section className="rounded-2xl border border-border bg-card overflow-hidden">
  <div className="p-3 flex items-center gap-2"><Trash2 className="size-5 text-destructive"/><h4 className="flex-1 text-sm font-semibold">{label("clear")}</h4><button type="button" disabled={busy||!totals} className="text-xs font-medium text-blue-600 dark:text-blue-400 min-h-9" onClick={()=>setSelected(["thumb","temporary"])}>{label("selectTemporary")}</button></div>
  <div className="divide-y divide-border border-y border-border">{groups.map(g=><label key={g.id} className={cn("min-h-[56px] px-3 py-2.5 flex items-center gap-3",!totals?.[g.id]&&"opacity-60")}><input type="checkbox" disabled={busy||!totals?.[g.id]} checked={!!totals?.[g.id]&&selected.includes(g.id)} onChange={e=>toggleGroup(g.id,e.target.checked)} className="size-5 shrink-0 accent-blue-600"/><span className="flex-1 min-w-0"><span className="block text-sm font-medium">{label(g.id)}</span><span className="block text-xs text-muted-foreground">{label(g.id==="offline"?"offlineClearHint":g.id==="thumb"?"thumbClearHint":"streamClearHint")}</span></span><span className="text-xs font-medium tabular-nums shrink-0">{amount(totals?.[g.id]??0)}</span></label>)}</div>
  <div className="p-3 space-y-2"><div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{label("free")}</span><span className="text-lg font-semibold tabular-nums">{amount(chosen)}</span></div><Button type="button" variant="destructive" className="w-full min-h-11 whitespace-normal break-words" disabled={!chosen||busy||confirm.busy} onClick={()=>clear(selected)}>{busy?label("clearing"):label("clearSelected")}</Button><p className="text-xs text-muted-foreground">{label("confirmClear")}</p></div>
 </section>
 </>}
 {page==="offline"&&<><section className="rounded-2xl border border-border bg-card p-3 space-y-1"><p className="text-xl font-semibold">{amount(totals?.offline??0)}</p><p className="text-xs text-muted-foreground">{label("fileCount")} {jobs.length}</p><p className="text-xs text-muted-foreground">{label("offlineHint")}</p></section>
 {progress.files>progress.finished&&<div className="flex items-center gap-2 rounded-xl border p-2"><span className="flex-1 text-xs">{progress.finished}/{progress.files} · {fmt(progress.cached)}</span><Button type="button" size="icon" variant="ghost" onClick={progress.paused?resumeMediaPrefetch:pauseMediaPrefetch} aria-label={t(progress.paused?"storage.compact.cacheResume":"drive:media.pause")}>{progress.paused?<Play/>:<Pause/>}</Button></div>}
 <input value={query} onChange={e=>setQuery(e.target.value)} placeholder={label("search")} className="w-full min-h-11 px-3 rounded-xl border border-border bg-card text-sm"/>
 <div className="rounded-2xl border border-border bg-card divide-y divide-border">{jobs.filter(j=>diskCacheAllowed(j.file)&&j.file.name.toLowerCase().includes(query.toLowerCase())).map(j=><div key={j.key} className="flex items-center gap-2 p-3"><button type="button" disabled={!canStreamMedia(j.file)&&!j.file.mime.startsWith("image/")} onClick={()=>{if(!safe()||!diskCacheAllowed(j.file))return;if(canStreamMedia(j.file))playMedia(j.file,j.key);else setPreview(j);}} className="flex flex-1 min-w-0 items-center gap-2 text-left">{j.file.mime.startsWith("audio/")?<Music className="size-5 shrink-0 text-primary"/>:j.file.mime.startsWith("video/")?<Film className="size-5 shrink-0 text-primary"/>:<Image className="size-5 shrink-0 text-primary"/>}<span className="flex-1 min-w-0"><span className="block text-sm truncate">{j.file.name}</span><span className="flex items-center gap-1 text-xs text-muted-foreground">{fmt(j.file.size)}<Smartphone className="size-3 text-blue-500"/></span></span></button><Button size="icon" variant="ghost" className="text-destructive" disabled={busy} aria-label={label("removeFile")} onClick={()=>remove(j)}><Trash2 className="size-4"/></Button></div>)}{!jobs.some(j=>diskCacheAllowed(j.file)&&j.file.name.toLowerCase().includes(query.toLowerCase()))&&<p className="p-4 text-center text-xs text-muted-foreground">{label("empty")}</p>}</div></>}
 {page==="streaming"&&<><StreamingSection/><div className="rounded-xl border border-border bg-card p-3 flex items-center justify-between"><span className="text-sm">{label("temporary")}</span><strong>{amount(totals?.temporary??0)}</strong></div></>}
 {page==="limits"&&<>
 <section className="rounded-2xl border border-border bg-card p-4 space-y-4">
  <div className="flex items-center gap-3"><span className="size-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center"><HardDrive className="size-5"/></span><div className="flex-1 min-w-0"><h4 className="text-sm font-semibold">{label("mediaLimit")}</h4><p className="text-xs text-muted-foreground">{label("mediaLimitHint")}</p></div><span className="text-xl font-semibold tabular-nums shrink-0">{draftBudget} GB</span></div>
  <div className="space-y-1"><input type="range" min={0} max={CACHE_BUDGETS.length-1} step={1} value={budgetIndex} disabled={busy} aria-label={label("mediaLimit")} aria-valuetext={draftBudget+" GB"} onChange={e=>setDraftBudget(CACHE_BUDGETS[Number(e.target.value)]??budget)} className="w-full h-9 accent-blue-600"/><div className="grid grid-cols-6 gap-0">{CACHE_BUDGETS.map(n=><button type="button" key={n} disabled={busy} aria-pressed={draftBudget===n} onClick={()=>setDraftBudget(n)} className={cn("text-[11px] min-h-9 rounded-md tabular-nums",draftBudget===n?"text-blue-600 dark:text-blue-400 font-semibold bg-blue-500/10":"text-muted-foreground")}>{n} GB</button>)}</div></div>
  {draftBudget!==budget&&<Button type="button" className="w-full min-h-11" disabled={busy||confirm.busy} onClick={()=>selectBudget(draftBudget)}>{t("storage.cacheUsage.apply")} · {draftBudget} GB</Button>}
  <div className="border-t border-border pt-3 space-y-2"><div className="flex items-center justify-between gap-2 text-xs"><span className="text-muted-foreground">{label("used")}</span><span className="font-medium tabular-nums">{amount(mediaUsed)} / {budget} GB</span></div><div className="h-2 rounded-full bg-muted overflow-hidden flex"><div className="h-full bg-blue-500" style={{width:Math.min(mediaPercent,(totals?.temporary??0)/(budget*GIB)*100)+"%"}}/><div className="h-full bg-green-600" style={{width:Math.min(mediaPercent,(totals?.offline??0)/(budget*GIB)*100)+"%"}}/></div>{mediaUsed>budget*GIB&&<p className="text-xs text-amber-600 dark:text-amber-400">{label("overBudget")}</p>}</div>
 </section>
 <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
  <div className="flex items-center gap-3"><span className="size-10 shrink-0 rounded-xl bg-muted flex items-center justify-center"><Clock className="size-5 text-muted-foreground"/></span><div className="flex-1 min-w-0"><h4 className="text-sm font-semibold">{label("retention")}</h4><p className="text-xs text-muted-foreground">{label("retentionHint")}</p></div></div>
  <div className="text-right text-lg font-semibold text-blue-600 dark:text-blue-400 tabular-nums">{retentionLabel(draftRetention)}</div>
  <div className="space-y-1"><input type="range" min={0} max={retentionOptions.length-1} step={1} value={retentionIndex} disabled={busy||confirm.busy} aria-label={label("retention")} aria-valuetext={retentionLabel(draftRetention)} onChange={e=>setDraftRetention(retentionOptions[Number(e.target.value)]??draftRetention)} className="w-full h-9 accent-blue-600"/><div className="grid grid-cols-5 gap-0">{retentionOptions.map(n=><button key={n} type="button" disabled={busy||confirm.busy} aria-pressed={draftRetention===n} aria-label={retentionLabel(n)} onClick={()=>setDraftRetention(n)} className={cn("text-[11px] min-h-9 rounded-md tabular-nums px-0.5 leading-tight",draftRetention===n?"text-blue-600 dark:text-blue-400 font-semibold bg-blue-500/10":"text-muted-foreground")}>{n===0?"∞":retentionLabel(n)}</button>)}</div></div>
  {(draftRetention!==retention.saved||draftRetention!==retention.channel)&&<Button type="button" className="w-full min-h-11" disabled={busy||confirm.busy} onClick={()=>changeRetention(draftRetention)}>{t("storage.cacheUsage.apply")}</Button>}
 </section>
 <div className="flex items-start gap-2 px-1"><ShieldCheck className="size-5 shrink-0 text-green-600"/><p className="text-xs text-muted-foreground">{label("limitHint")}</p></div>
 <button type="button" className="w-full flex items-center gap-3 px-3 min-h-[50px] rounded-xl border border-border bg-card text-sm text-left" onClick={()=>{setDraftThumbBudget(thumbBudget);setPage("usage");}}><Image className="size-5 text-amber-500"/><span className="flex-1">{label("thumbLimit")}</span><span className="text-muted-foreground">{thumbQuotaLabel(thumbBudget)}</span><ChevronRight className="size-4 text-muted-foreground"/></button>
 </>}
 {preview&&diskCacheAllowed(preview.file)&&createPortal(<FilePreviewModal file={preview.file} readOnly cacheOnlyActions cachedMediaKey={preview.key} onClose={()=>setPreview(null)}/>,document.body)}
 {confirm.dialog}
 </div>;
}
