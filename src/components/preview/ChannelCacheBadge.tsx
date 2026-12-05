import { Smartphone, Check, Pause } from "lucide-react";
import { useTranslation } from "react-i18next";

export type CacheStatus={key?:string;bytes:number;percent:number;complete:boolean;active:boolean;paused:boolean;requested?:boolean;offline?:boolean};
export function cacheStatus(size:number,verified:unknown,key?:string,active=false,paused=false,requested=false,offline=false):CacheStatus{
 const valid=Boolean(key)&&Number.isSafeInteger(size)&&size>0&&typeof verified==="number"&&Number.isSafeInteger(verified)&&verified>=0&&verified<=size;
 const bytes=valid?Number(verified):0;
 const complete=valid&&bytes===size;
 return {key,bytes,percent:complete?100:size>0?Math.max(0,Math.min(99,Math.floor(bytes/size*100))):0,complete,active:active&&!complete&&!paused,paused,requested,offline:complete&&offline};
}
export function ChannelCacheBadge({status,eligible}:{status?:CacheStatus;eligible:boolean}){
 const {t}=useTranslation("drive");
 if(status?.complete&&(!status.requested||status.offline))return <span role="img" aria-label={t("channels.cachedOnDevice")} title={t("channels.cachedOnDevice")} className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-[8px] bg-gradient-to-br from-cyan-400 via-sky-500 to-blue-600 text-white shadow-sm shadow-blue-500/25"><Smartphone className="size-4" strokeWidth={2}/><Check className="absolute right-0 bottom-0 size-2 rounded-full bg-blue-700" strokeWidth={3}/></span>;
 if(!eligible)return <span className="text-[10px] shrink-0 text-muted-foreground" title={t("channels.cacheUnsupported")}>—</span>;
 if(!status?.requested)return null;
 const p=Math.min(99,status?.percent??0);
 return <span role="progressbar" aria-label={t("channels.cacheProgress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p} title={t(status?.paused?"channels.pauseCache":"channels.cacheProgress")} className="relative inline-flex shrink-0 items-center gap-1 rounded-full bg-blue-500/10 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-blue-600 dark:text-blue-300">
  <svg viewBox="0 0 24 24" className="size-4 shrink-0 -rotate-90" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity=".16" strokeWidth="3"/><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray={p*56.5487/100+" 56.5487"} className="transition-[stroke-dasharray] duration-700 motion-reduce:transition-none"/>{status?.active&&<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeOpacity=".65" strokeDasharray="8 48.55" className="origin-center motion-safe:animate-spin"/>}</svg>
  {status?.paused&&<Pause className="size-2.5"/>}{p}%
 </span>;
}
