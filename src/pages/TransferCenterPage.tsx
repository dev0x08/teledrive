import { useState } from "react";
import {useAppLockStore} from "@/stores/appLockStore";
import {useNavigate} from "react-router-dom";
import {isTauriRuntime} from "@/lib/runtime/bridge";
import {pauseMediaPrefetch,resumeMediaPrefetch,useMediaPrefetch} from "@/lib/telegram/mediaPrefetch";
import { ArrowDownToLine, ArrowUpFromLine, ArrowDownUp, History, CheckCircle2, XCircle, Pause, Play, X, RefreshCw, Clock, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useConfirmAction } from "@/components/ui/use-confirm-action";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { useFileStore } from "@/stores/fileStore";
import { useTransferStore } from "@/stores/transferStore";
import { useAuthStore } from "@/stores/authStore";
import { useLocalHistory, clearHistory } from "@/hooks/useLocalHistory";
import { transferFileType } from "@/lib/transfer/historyMetadata";
import { setUploadPaused, retryUploadItem } from "@/lib/upload/uploadManager";
import { pauseDownload, resumeDownload, cancelDownload, downloadFileFromTelegram } from "@/lib/telegram/downloader";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { toast } from "sonner";

function bytes(n:number){
 const v=Number.isFinite(n)?Math.max(0,n):0;
 if(v<1024)return v+" B";
 if(v<1048576)return (v/1024).toFixed(1)+" KB";
 if(v<1073741824)return (v/1048576).toFixed(1)+" MB";
 return (v/1073741824).toFixed(2)+" GB";
}
function time(s:number){const n=Math.max(0,Math.ceil(s));return n<60?n+"s":Math.floor(n/60)+"m "+(n%60)+"s";}
type Direction="all"|"upload"|"download";
type Action={label:string;icon:typeof Pause;run:()=>void};
type Row={id:string;name:string;mime?:string;kind:"upload"|"download";size:number;received:number;progress:number;status:string;speed?:number;eta?:number;error?:string;actions:Action[]};
export default function TransferCenterPage(){
 const {t,i18n}=useTranslation("drive");
 const vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const navigate=useNavigate();
 const prefetch=useMediaPrefetch();
 const session=useAuthStore(s=>s.sessionString),locked=useAppLockStore(s=>s.isLocked);
 const account=useAuthStore(s=>s.phoneNumber);
 const uploads=useFileStore(s=>s.uploadQueue);
 const downloads=useTransferStore(s=>s.downloads);
 const history=useLocalHistory("transfer");
 const confirmation=useConfirmAction();
 const [view,setView]=useState<"current"|"history">("current");
 const [direction,setDirection]=useState<Direction>("all");
 const rows:Row[]=[
 ...uploads.filter(x=>x.status!=="done").map(x=>({
  id:"upload:"+x.id,name:x.name,mime:x.mime||x.file?.type,kind:"upload" as const,size:x.size,received:x.uploadedBytes??0,progress:x.progress,status:x.paused?"paused":x.status,speed:x.paused?undefined:x.speed,eta:x.paused?undefined:x.eta,error:x.error,
  actions:[
   ...(x.status==="pending"||x.status==="uploading"?[{label:t(x.paused?"transfers.resume":"transfers.pause"),icon:x.paused?Play:Pause,run:()=>{setUploadPaused(x.id,!x.paused);}}]:[]),
   ...(x.status==="error"?[{label:t("upload.retry"),icon:RefreshCw,run:()=>{retryUploadItem(x.id);}}]:[]),
   ...(x.status!=="uploading"?[{label:t("transfers.remove"),icon:X,run:()=>useFileStore.getState().removeFromQueue(x.id)}]:[])
  ]
 })),
 ...downloads.filter(x=>x.status!=="done"&&x.status!=="cancelled").map(x=>({
  id:"download:"+x.id,name:x.name,mime:x.mime,kind:"download" as const,size:x.size,received:x.receivedBytes,progress:x.progress,status:x.status,speed:x.status==="paused"?undefined:x.speed,eta:x.status==="paused"?undefined:x.eta,error:x.error,
  actions:[
   ...(x.status==="downloading"||x.status==="paused"?[{label:t(x.status==="paused"?"transfers.resume":"transfers.pause"),icon:x.status==="paused"?Play:Pause,run:()=>{if(x.status==="paused")resumeDownload(x.id);else pauseDownload(x.id);}}]:[]),
   ...(x.status==="error"&&x.messageId>0?[{label:t("transfers.retry"),icon:RefreshCw,run:()=>{const file=useFileStore.getState().files.find(f=>canonicalChannelId(f.channelId)===canonicalChannelId(x.channelId)&&f.messageId===x.messageId);if(!file){toast.info(t("transferCenter.retrySource"));return;}void downloadFileFromTelegram(file.channelId,file.messageId,file.name,undefined,{segments:file.segments,enc:file.enc,plainSize:file.enc?.plainSize??file.size}).then(()=>useTransferStore.getState().removeDownload(x.id)).catch(()=>toast.error(t("transferCenter.retryFailed")));}}]:[]),
   {label:t(x.status==="error"?"transfers.remove":"transfers.cancel"),icon:X,run:()=>{if(x.status==="error")useTransferStore.getState().removeDownload(x.id);else cancelDownload(x.id);}}
  ]
 }))
 ];
 const active=rows.filter(r=>r.status!=="error");
 const safe=()=>!document.hidden&&!useAppLockStore.getState().isLocked&&useAuthStore.getState().isAuthenticated&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session;
 const bulk=(paused:boolean)=>{if(!safe())return;const a=useFileStore.getState().uploadQueue,b=useTransferStore.getState().downloads;if(direction!=="download")for(const x of a)if((x.status==="pending"||x.status==="uploading")&&Boolean(x.paused)!==paused)setUploadPaused(x.id,paused);if(direction!=="upload")for(const x of b){if(paused&&x.status==="downloading")pauseDownload(x.id);if(!paused&&x.status==="paused")resumeDownload(x.id);}};
 const canPause=active.some(r=>(direction==="all"||r.kind===direction)&&(r.status==="downloading"||r.status==="uploading"||r.status==="pending"));
 const canResume=active.some(r=>(direction==="all"||r.kind===direction)&&r.status==="paused");
 const total=active.reduce((n,r)=>n+Math.max(0,r.size),0),received=active.reduce((n,r)=>n+Math.max(0,Math.min(r.received,r.size)),0),speed=active.reduce((n,r)=>n+Math.max(0,r.speed??0),0);
 const completed=history.filter(r=>r.status==="done").length;
 const filtered=rows.filter(r=>direction==="all"||r.kind===direction);
 const records=history.filter(r=>direction==="all"||r.kind===direction);
 const status=(s:string)=>t("transferCenter.states."+s);
 const fileType=(name?:string,mime?:string)=>{
  const type=transferFileType(name,mime);
  if(!type)return t("transferCenter.unknownType");
  return t("transferCenter.fileTypes."+type.category)+(type.format?" ("+type.format+")":"");
 };
 const directionLabel=(kind:string)=>t(kind==="upload"?"transfers.uploads":"transfers.downloads");
 const empty=(isHistory:boolean)=><div className="rounded-2xl border border-border bg-card px-4 py-12 flex flex-col items-center gap-3 text-center"><div className="size-14 rounded-2xl bg-muted flex items-center justify-center text-muted-foreground">{isHistory?<History className="size-7"/>:<ArrowDownUp className="size-7"/>}</div><p className="text-sm font-medium">{t(isHistory?"transferCenter.emptyHistory":"transferCenter.emptyCurrent")}</p></div>;
 if(locked)return null;
 return <section className="p-4 sm:p-6 space-y-4 max-w-3xl mx-auto">
  <header className="flex items-center justify-between"><h1 className="text-xl font-semibold">{t("smart.transfers")}</h1>{view==="history"&&<Button size="icon" variant="ghost" disabled={!history.length} aria-label={t("settings:security.advanced.clearHistory")} type="button" onClick={()=>{if(account)confirmation.request({title:t("settings:security.advanced.clearHistory"),description:t("settings:security.advanced.clearConfirm"),label:t("settings:security.advanced.clearHistory"),run:()=>{try{clearHistory(account,"transfer");}catch{toast.error(t("transferCenter.clearFailed"));}}});}}><Trash2 className="size-5"/></Button>}</header>
  <div className="grid grid-cols-2 gap-3">
   <div className="rounded-2xl border border-border bg-card p-3 flex items-center gap-3"><div className="size-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-300 flex items-center justify-center"><ArrowDownUp className="size-5"/></div><div><p className="text-xs text-muted-foreground">{t("transferCenter.inProgress")}</p><p className="text-xl font-semibold tabular-nums">{active.length}</p></div></div>
   <div className="rounded-2xl border border-border bg-card p-3 flex items-center gap-3"><div className="size-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 flex items-center justify-center"><CheckCircle2 className="size-5"/></div><div><p className="text-xs text-muted-foreground">{t("transferCenter.completed")}</p><p className="text-xl font-semibold tabular-nums">{completed}</p></div></div>
  </div>
  <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="group" aria-label={t("smart.transfers")}>{(["current","history"] as const).map(v=><button key={v} type="button" aria-pressed={view===v} onClick={()=>setView(v)} className={cn("min-h-10 rounded-lg flex items-center justify-center gap-2 text-sm font-medium transition-colors",view===v?"bg-background shadow-sm text-foreground":"text-muted-foreground")}>{v==="current"?<Clock className="size-4"/>:<History className="size-4"/>}{t("transferCenter."+v)}</button>)}</div>
  <div className="flex gap-2 flex-wrap" role="group" aria-label={t("transferCenter.filter")}>{(["all","upload","download"] as const).map(d=><Button key={d} size="sm" variant={direction===d?"default":"outline"} className="rounded-full min-h-9" aria-pressed={direction===d} onClick={()=>setDirection(d)}>{t(d==="all"?"transferCenter.all":d==="upload"?"transfers.uploads":"transfers.downloads")}</Button>)}</div>
  {view==="current"&&<div className="rounded-2xl border bg-card p-3 space-y-2"><div className="flex justify-between gap-2 text-xs"><span>{l("Tổng tiến trình","Total progress")}</span><span>{bytes(received)} / {bytes(total)} · {bytes(speed)}/s</span></div><Progress value={total?100*received/total:0} className="h-1.5"/><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={!canPause} onClick={()=>bulk(true)}><Pause className="size-4"/>{l("Dừng tất cả theo bộ lọc","Pause filtered transfers")}</Button><Button size="sm" variant="outline" disabled={!canResume} onClick={()=>bulk(false)}><Play className="size-4"/>{l("Tiếp tục tất cả","Resume all")}</Button></div>{isTauriRuntime()&&<div className="border-t pt-2 flex flex-wrap items-center gap-2"><span className="text-xs flex-1">{l("Tải ngoại tuyến","Offline downloads")}: {prefetch.finished}/{prefetch.files}</span><Button size="sm" variant="outline" onClick={()=>{if(safe())prefetch.paused?resumeMediaPrefetch():pauseMediaPrefetch();}}>{prefetch.paused?l("Tiếp tục","Resume"):l("Tạm dừng","Pause")}</Button><Button size="sm" variant="outline" onClick={()=>navigate("/drive/offline")}>{l("Thư viện","Library")}</Button></div>}</div>}
  {view==="current"?(filtered.length?<div className="space-y-3">{filtered.map(r=><article key={r.id} className="rounded-2xl border border-border bg-card p-3 space-y-3">
   <div className="flex items-start gap-3"><div className="size-10 shrink-0 rounded-xl bg-muted flex items-center justify-center">{r.kind==="upload"?<ArrowUpFromLine className="size-5"/>:<ArrowDownToLine className="size-5"/>}</div><div className="min-w-0 flex-1"><p className="text-sm font-semibold [overflow-wrap:anywhere]">{r.name}</p><p className="text-xs mt-1 text-muted-foreground [overflow-wrap:anywhere]">{directionLabel(r.kind)} · {fileType(r.name,r.mime)}</p><p className={cn("text-xs mt-1",r.status==="error"?"text-red-600 dark:text-red-400":"text-muted-foreground")}>{status(r.status)}</p></div><span className="text-sm font-semibold tabular-nums">{Math.round(r.progress)}%</span></div>
   <Progress value={r.progress} className="h-1.5"/>
   <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{bytes(r.received)} / {bytes(r.size)}</span><span>{r.speed!==undefined&&bytes(r.speed)+"/s"}{r.eta!==undefined&&" · "+t("smart.remaining",{time:time(r.eta)})}</span></div>
   {r.error&&r.status==="error"&&<p className="text-xs text-red-600 dark:text-red-400 break-words">{r.error}</p>}
   <div className="flex flex-wrap justify-end gap-2">{r.actions.map((a,i)=><Button key={i} variant="outline" size="sm" className="rounded-lg h-auto min-h-10 min-w-0 max-w-full whitespace-normal break-words px-3 py-2 text-center gap-1.5" onClick={()=>{if(safe())a.run();}}><a.icon className="size-4"/>{a.label}</Button>)}</div>
  </article>)}</div>:empty(false)):(records.length?<div className="divide-y divide-border rounded-2xl border border-border bg-card">{records.map(r=><article key={r.id+":"+r.status} className="p-3 flex items-start gap-3 min-w-0">
    <div className={cn("size-10 rounded-xl flex items-center justify-center shrink-0",r.kind==="upload"?"bg-blue-500/10 text-blue-600 dark:text-blue-300":"bg-violet-500/10 text-violet-600 dark:text-violet-300")}>{r.kind==="upload"?<ArrowUpFromLine className="size-5"/>:<ArrowDownToLine className="size-5"/>}</div>
    <div className="flex-1 min-w-0 space-y-1">
      <p className="text-sm font-semibold leading-snug [overflow-wrap:anywhere]">{r.name??t(r.hiddenName?"transferCenter.privateName":"transferCenter.unknownName")}</p>
      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{directionLabel(r.kind)} · {fileType(r.name,r.mime)}{typeof r.size==="number"?" · "+bytes(r.size):""}</p>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <time dateTime={Number.isFinite(new Date(r.at).getTime())?new Date(r.at).toISOString():undefined} className="text-xs text-muted-foreground">{new Date(r.at).toLocaleString(i18n.language)}</time>
        <span className={cn("inline-flex items-center gap-1 text-xs font-medium",r.status==="done"?"text-emerald-600 dark:text-emerald-400":r.status==="error"?"text-red-600 dark:text-red-400":"text-muted-foreground")}>{r.status==="done"?<CheckCircle2 className="size-3.5 shrink-0"/>:<XCircle className="size-3.5 shrink-0"/>}{status(r.status)}</span>
      </div>
    </div>
   </article>)} </div>:empty(true))}
 {confirmation.dialog}
 </section>;
}
