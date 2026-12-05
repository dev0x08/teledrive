import { useEffect,useRef,useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft,ArrowDownUp,Database,Image,Download,HardDrive,Trash2,ChevronRight,RefreshCw,Music,Film,Smartphone,Pause,Play } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirmAction } from "@/components/ui/use-confirm-action";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import { cacheAccount,mediaBudget,setMediaBudget,CACHE_BUDGETS,GIB,diskCacheAllowed } from "@/lib/telegram/mediaDiskCache";
import { offlineJobs,removeCachedMedia,removeChannelFileCache,readCacheRetention,saveCacheRetention,useMediaPrefetch,pauseMediaPrefetch,resumeMediaPrefetch } from "@/lib/telegram/mediaPrefetch";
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
const menus=[{id:"usage",icon:Database},{id:"thumb",icon:Image},{id:"offline",icon:Download},{id:"streaming",icon:ArrowDownUp},{id:"limits",icon:HardDrive},{id:"clear",icon:Trash2}] as const;
type Page="home"|typeof menus[number]["id"];
const fmt=(n:number)=>n>=GIB?(n/GIB).toFixed(2)+" GB":n>=1024**2?(n/1024**2).toFixed(1)+" MB":n>=1024?(n/1024).toFixed(1)+" KB":n+" B";
export default function CacheSection(){
 const account=useAuthStore(s=>s.phoneNumber);return isTauriRuntime()&&account?<CachePanel key={account} account={account}/>:null;
}
function CachePanel({account}:{account:string}){
 const {t}=useTranslation("settings");const label=(k:string)=>t("cacheV2."+k);
 const locked=useAppLockStore(s=>s.isLocked);const session=useAuthStore(s=>s.sessionString);const privacyRevision=useFolderPrivacy(s=>s.revision);
 const [page,setPage]=useState<Page>("home");const [totals,setTotals]=useState<Totals|null>(null);const [jobs,setJobs]=useState<Job[]>([]);const [error,setError]=useState(false);
 const [query,setQuery]=useState("");const [preview,setPreview]=useState<Job|null>(null);const [selected,setSelected]=useState<Group[]>(["thumb","temporary"]);
 const [budget,setBudget]=useState(()=>mediaBudget(account)/GIB);const [thumbBudget,setThumbBudget]=useState(()=>thumbnailLimit(account));const [retention,setRetention]=useState(()=>readCacheRetention(account));
 const [refresh,setRefresh]=useState(0);const [busy,setBusy]=useState(false);const busyRef=useRef(false);const confirm=useConfirmAction();const progress=useMediaPrefetch();
 const safe=()=>!document.hidden&&!useAppLockStore.getState().isLocked&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session;
 useEffect(()=>{if(locked){setPage("home");setPreview(null);setJobs([]);setTotals(null);setQuery("");}},[locked,session]);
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
 const clear=(ids:Group[])=>{if(!safe()||busy||!totals)return;const snapshot=[...ids];const n=snapshot.reduce((sum,g)=>sum+totals[g],0);if(!n)return;
  confirm.request({title:label("clear"),description:label("confirmClear")+" "+fmt(n),label:label("clear"),run:()=>run(async()=>{if(snapshot.includes("temporary")||snapshot.includes("offline")){closeMedia();await removeCachedMedia(account,snapshot.filter(g=>g!=="thumb"));}if(snapshot.includes("thumb")&&safe())await clearThumbnailDisk(account);})});};
 const remove=(j:Job)=>{if(!j.key||!diskCacheAllowed(j.file))return;confirm.request({title:label("removeFile"),description:j.file.name,label:label("clear"),run:()=>run(async()=>{if(!safe()||!diskCacheAllowed(j.file))return;closeMedia();await removeChannelFileCache(account,j.file,j.key!);})});};
 const selectBudget=(n:number)=>{if(n===budget||!safe())return;confirm.request({title:label("limits"),description:label("budgetConfirm")+" "+n+" GB",label:t("storage.cacheUsage.apply"),destructive:false,run:()=>run(async()=>{setMediaBudget(account,n);setBudget(n);})});};
 const changeThumb=(n:number)=>{if(!safe()||busy)return;void run(async()=>{await setThumbnailLimit(account,n);setThumbBudget(n);});};
 const changeRetention=(n:number)=>{if(!safe())return;try{const value={saved:n,channel:n};saveCacheRetention(account,value);setRetention(value);}catch{toast.error(label("failed"));}};
 const choice=(active:boolean)=>cn("h-[50px] min-w-0 rounded-xl border text-sm font-medium text-center",active?"border-primary text-primary bg-primary/10":"border-border bg-muted/40 text-muted-foreground");
 const amount=(n:number)=>totals?fmt(n):"—";
 let cursor=0;const gradient=totals&&total?groups.map(g=>{const from=cursor;cursor+=100*totals[g.id]/total;return g.color+" "+from+"% "+cursor+"%";}).join(","):"";
 const totalBudget=budget*GIB+thumbBudget*1024**2;
 const bar=<div className="h-2 rounded-full bg-muted flex overflow-hidden">{groups.map(g=><div key={g.id} style={{background:g.color,width:Math.min(100,(totals?.[g.id]??0)/totalBudget*100)+"%"}}/>)}</div>;
 const legend=<div className="rounded-2xl border border-border bg-card divide-y divide-border">{groups.map(g=><div key={g.id} className="flex items-center gap-3 min-h-[50px] px-3"><span className="size-3 rounded-full shrink-0" style={{background:g.color}}/><span className="flex-1 text-sm">{label(g.id)}</span><span className="text-sm font-medium tabular-nums">{amount(totals?.[g.id]??0)}</span></div>)}</div>;
 if(locked)return null;
 return <div className="max-w-2xl space-y-3 select-none">
 {page!=="home"&&<div className="flex items-center gap-2"><Button type="button" variant="ghost" size="icon" aria-label={t("page.backToDrive")} onClick={()=>{setPage("home");setQuery("");}}><ArrowLeft className="size-5"/></Button><h3 className="text-base font-semibold flex-1">{label(page)}</h3><Button type="button" size="icon" variant="ghost" aria-label={t("storage.recalculate")} onClick={()=>setRefresh(v=>v+1)}><RefreshCw className="size-4"/></Button></div>}
 {error&&<p role="alert" className="text-sm text-destructive">{label("readFailed")}</p>}
 {page==="home"&&<><section className="rounded-2xl border border-border bg-card p-4 space-y-2"><p className="text-xs text-muted-foreground">{label("used")}</p><p className="text-2xl font-semibold tabular-nums">{amount(total)}</p>{bar}<p className="text-xs text-muted-foreground text-right">{budget} GB + {thumbBudget} MB</p></section><section className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">{menus.map(({id,icon:Icon})=><button key={id} type="button" onClick={()=>setPage(id)} className={cn("flex items-center w-full min-h-[50px] gap-3 px-3 text-left",id==="clear"?"text-destructive":"text-foreground")}><Icon className="size-5 shrink-0"/><span className="flex-1 text-sm">{label(id)}</span><ChevronRight className="size-4 text-muted-foreground"/></button>)}</section></>}
 {page==="usage"&&<><div className="flex justify-center py-4"><div className="size-48 rounded-full flex items-center justify-center bg-muted" style={gradient?{background:"conic-gradient("+gradient+")"}:undefined}><div className="size-32 rounded-full bg-card flex flex-col items-center justify-center"><span className="text-xl font-semibold">{amount(total)}</span><span className="text-xs text-muted-foreground">{label("used")}</span></div></div></div>{legend}<Button type="button" variant="outline" className="w-full min-h-11" onClick={()=>setPage("clear")}>{label("clear")}</Button></>}
 {page==="thumb"&&<><section className="rounded-2xl border border-border bg-card p-4 text-center space-y-2"><Image className="size-8 mx-auto text-amber-500"/><p className="text-2xl font-semibold">{amount(totals?.thumb??0)}</p><p className="text-xs text-muted-foreground">{label("thumbHint")}</p></section><div className="grid grid-cols-3 gap-2">{THUMB_LIMITS.map(n=><button type="button" key={n} aria-pressed={thumbBudget===n} className={choice(thumbBudget===n)} onClick={()=>changeThumb(n)}>{n} MB</button>)}</div><Button type="button" variant="outline" className="w-full min-h-11 text-destructive" disabled={busy||!totals?.thumb} onClick={()=>clear(["thumb"])}>{label("clearThumb")}</Button></>}
 {page==="offline"&&<><section className="rounded-2xl border border-border bg-card p-3 space-y-1"><p className="text-xl font-semibold">{amount(totals?.offline??0)}</p><p className="text-xs text-muted-foreground">{label("fileCount")} {jobs.length}</p><p className="text-xs text-muted-foreground">{label("offlineHint")}</p></section>
 {progress.files>progress.finished&&<div className="flex items-center gap-2 rounded-xl border p-2"><span className="flex-1 text-xs">{progress.finished}/{progress.files} · {fmt(progress.cached)}</span><Button type="button" size="icon" variant="ghost" onClick={progress.paused?resumeMediaPrefetch:pauseMediaPrefetch} aria-label={t(progress.paused?"storage.compact.cacheResume":"drive:media.pause")}>{progress.paused?<Play/>:<Pause/>}</Button></div>}
 <input value={query} onChange={e=>setQuery(e.target.value)} placeholder={label("search")} className="w-full min-h-11 px-3 rounded-xl border border-border bg-card text-sm"/>
 <div className="rounded-2xl border border-border bg-card divide-y divide-border">{jobs.filter(j=>diskCacheAllowed(j.file)&&j.file.name.toLowerCase().includes(query.toLowerCase())).map(j=><div key={j.key} className="flex items-center gap-2 p-3"><button type="button" disabled={!canStreamMedia(j.file)&&!j.file.mime.startsWith("image/")} onClick={()=>{if(!safe()||!diskCacheAllowed(j.file))return;if(canStreamMedia(j.file))playMedia(j.file,j.key);else setPreview(j);}} className="flex flex-1 min-w-0 items-center gap-2 text-left">{j.file.mime.startsWith("audio/")?<Music className="size-5 shrink-0 text-primary"/>:j.file.mime.startsWith("video/")?<Film className="size-5 shrink-0 text-primary"/>:<Image className="size-5 shrink-0 text-primary"/>}<span className="flex-1 min-w-0"><span className="block text-sm truncate">{j.file.name}</span><span className="flex items-center gap-1 text-xs text-muted-foreground">{fmt(j.file.size)}<Smartphone className="size-3 text-blue-500"/></span></span></button><Button size="icon" variant="ghost" className="text-destructive" disabled={busy} aria-label={label("removeFile")} onClick={()=>remove(j)}><Trash2 className="size-4"/></Button></div>)}{!jobs.some(j=>diskCacheAllowed(j.file)&&j.file.name.toLowerCase().includes(query.toLowerCase()))&&<p className="p-4 text-center text-xs text-muted-foreground">{label("empty")}</p>}</div></>}
 {page==="streaming"&&<><StreamingSection/><div className="rounded-xl border border-border bg-card p-3 flex items-center justify-between"><span className="text-sm">{label("temporary")}</span><strong>{amount(totals?.temporary??0)}</strong></div></>}
 {page==="limits"&&<><section className="rounded-2xl border border-border bg-card p-3 space-y-3"><p className="text-xs text-muted-foreground">{label("max")}</p><div className="grid grid-cols-3 gap-2">{CACHE_BUDGETS.map(n=><button type="button" key={n} className={choice(budget===n)} aria-pressed={budget===n} onClick={()=>selectBudget(n)}>{n} GB</button>)}</div>{bar}<p className="text-xs text-muted-foreground">{amount(total)} / {budget} GB + {thumbBudget} MB</p></section><p className="text-xs text-muted-foreground">{label("retention")}</p><div className="grid grid-cols-2 gap-2">{[1,7,30,0].map(n=><button key={n} type="button" aria-pressed={retention.saved===n&&retention.channel===n} className={choice(retention.saved===n&&retention.channel===n)} onClick={()=>changeRetention(n)}>{t(n===0?"storage.cacheUsage.never":"storage.cacheUsage.days",{count:n})}</button>)}</div><p className="text-xs text-muted-foreground">{label("limitHint")}</p></>}
 {page==="clear"&&<><section className="rounded-2xl border border-border bg-card p-4 text-center space-y-2"><Trash2 className="size-8 mx-auto text-destructive"/><p className="text-2xl font-semibold">{amount(chosen)}</p><p className="text-xs text-muted-foreground">{label("free")}</p></section><section className="rounded-2xl border border-border bg-card divide-y divide-border">{groups.map(g=><label key={g.id} className="min-h-[50px] p-3 flex items-center gap-3"><input type="checkbox" checked={selected.includes(g.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,g.id]:old.filter(k=>k!==g.id))} className="size-5 accent-primary"/><span className="flex-1 text-sm">{label(g.id)}</span><span className="text-sm">{amount(totals?.[g.id]??0)}</span></label>)}</section><Button type="button" variant="destructive" className="w-full min-h-11" disabled={!chosen||busy} onClick={()=>clear(selected)}>{label("clear")} {fmt(chosen)}</Button><p className="text-xs text-muted-foreground">{label("confirmClear")}</p></>}
 {preview&&diskCacheAllowed(preview.file)&&createPortal(<FilePreviewModal file={preview.file} readOnly cacheOnlyActions cachedMediaKey={preview.key} onClose={()=>setPreview(null)}/>,document.body)}
 {confirm.dialog}
 </div>;
}
