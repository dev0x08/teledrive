import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocalHistory, clearHistory } from "@/hooks/useLocalHistory";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";
import { useConfirmAction } from "@/components/ui/use-confirm-action";
import { readSecurityRetention,setSecurityRetention,SECURITY_RETENTION_DAYS,type SecurityRetention,type SecurityDetail } from "@/lib/secure/securityHistory";
import { ShieldCheck,History,Lock,LockOpen,KeyRound,ScanFace,LogIn,LogOut,AlertCircle,Clock,Trash2,Shield } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const eventIcons:Record<string,typeof Lock>={login:LogIn,sessionRestored:History,logout:LogOut,locked:Lock,unlocked:LockOpen,failed:AlertCircle,bioFailed:AlertCircle,enabled:ShieldCheck,disabled:Shield,passcodeCreated:KeyRound,passcodeChanged:KeyRound,bioEnabled:ScanFace,bioDisabled:ScanFace,timeoutChanged:Clock,privacyChanged:Shield,passcodeReset:KeyRound,recoveryFailed:AlertCircle,recoveryRequested:Clock,recoveryCancelled:Shield,recoveryClockFailed:AlertCircle};
const warning=(status:string)=>["failed","bioFailed","recoveryFailed","recoveryClockFailed","disabled","bioDisabled"].includes(status);

export function HistoryList({ category }: {category:"security"|"transfer"}) {
 const {t,i18n}=useTranslation("settings");
 const account=useAuthStore(s=>s.phoneNumber);
 const rows=useLocalHistory(category);
 const confirmation=useConfirmAction();
 const [filter,setFilter]=useState<"all"|"failed">("all");
 const retention=account?readSecurityRetention(account):0;
 const [visible,setVisible]=useState(50);
 const security=category==="security";
 const filtered=security&&filter==="failed"?rows.filter(r=>r.status==="failed"||r.status==="bioFailed"||r.status==="recoveryFailed"||r.status==="recoveryClockFailed"):rows;
 const h=(key:string,options?:Record<string,unknown>)=>t("security.historyDetail."+key,options??{});
 const retentionLabel=(n:SecurityRetention)=>n===0?h("off"):h("days",{count:n});
 const detail=(d?:SecurityDetail)=>{
  if(!d)return "";
  return [d.method?h("method."+d.method):"",d.reason?h("reason."+d.reason):"",typeof d.pinLength==="number"?h("pinLength",{count:d.pinLength}):"",typeof d.attempts==="number"?h("attempts",{count:d.attempts}):"",typeof d.cooldownSec==="number"?h("cooldown",{count:d.cooldownSec}):"",typeof d.minutes==="number"?d.minutes===0?h("immediate"):d.minutes<0?h("off"):h("minutes",{count:d.minutes}):"",typeof d.enabled==="boolean"?h(d.enabled?"on":"off"):""].filter(Boolean).join(" · ");
 };
 return <section className="space-y-3">
 {security&&<div className="rounded-2xl border border-border bg-card p-3 space-y-2">
  <div className="flex items-center gap-2"><Clock className="size-5 text-muted-foreground"/><span className="flex-1 text-sm font-medium">{h("retention")}</span><span className="text-sm font-semibold text-primary">{retentionLabel(retention)}</span></div>
  <div role="group" aria-label={h("retention")} className="grid grid-cols-4 gap-1 bg-muted rounded-xl p-1">
   {SECURITY_RETENTION_DAYS.map(n=><button key={n} type="button" aria-pressed={retention===n} disabled={!account||confirmation.busy} className={cn("min-h-10 rounded-lg text-xs font-medium",retention===n?"bg-background shadow-sm text-foreground":"text-muted-foreground")} onClick={()=>{if(!account||n===retention)return;const apply=()=>setSecurityRetention(account,n);if(n>0&&(retention===0||n<retention))confirmation.request({title:h("retention"),description:h("retentionConfirm",{count:n}),label:h("apply"),destructive:false,run:apply});else apply();}}>{retentionLabel(n)}</button>)}
  </div>
 </div>}
 <div className="flex items-center justify-between gap-2">
 {security?<div className="flex items-center gap-1 min-w-0"><Button type="button" size="sm" variant={filter==="all"?"default":"outline"} onClick={()=>{setFilter("all");setVisible(50);}}>{h("all")}</Button><Button type="button" size="sm" variant={filter==="failed"?"default":"outline"} onClick={()=>{setFilter("failed");setVisible(50);}}>{h("failedOnly")}</Button></div>:<span/>}
 <Button variant="outline" size="sm" disabled={!rows.length||confirmation.busy} type="button" aria-label={t("security.advanced.clearHistory")} title={t("security.advanced.clearHistory")} onClick={()=>{if(account)confirmation.request({title:t("security.advanced.clearHistory"),description:t("security.advanced.clearConfirm"),label:t("security.advanced.clearHistory"),run:()=>{try{clearHistory(account,category);}catch{toast.error(t("security.advanced.vaultError"));}}});}}>{security?<Trash2 className="size-4 text-destructive"/>:t("security.advanced.clearHistory")}</Button></div>
 {security&&<p className="px-1 text-xs text-muted-foreground">{h("count",{count:filtered.length})}</p>}
 {!filtered.length?<div className="rounded-2xl border border-border bg-card py-10 flex flex-col items-center gap-3"><div className="size-12 rounded-xl bg-muted flex items-center justify-center text-muted-foreground">{security?<ShieldCheck className="size-6"/>:<History className="size-6"/>}</div><p className="text-sm text-muted-foreground">{t("security.advanced.noHistory")}</p></div>:<div className="divide-y border rounded-2xl bg-card overflow-hidden">{(security?filtered.slice(0,visible):filtered).map(r=>{const Icon=eventIcons[r.status]??Shield;const summary=detail(r.detail);return <div key={r.id+":"+r.status} className="p-3 flex items-center gap-3 min-h-[60px]">{security&&<span className={cn("size-9 rounded-full shrink-0 flex items-center justify-center",warning(r.status)?"bg-red-500/10 text-red-600 dark:text-red-400":r.status==="unlocked"?"bg-emerald-500/10 text-emerald-600 dark:text-emerald-400":"bg-blue-500/10 text-blue-600 dark:text-blue-400")}><Icon className="size-4"/></span>}<div className="flex-1 min-w-0"><p className="text-sm font-medium">{!security?t("security.advanced."+r.kind)+" · ":""}{t("security.advanced.events."+r.status,{defaultValue:r.status})}</p>{security&&summary&&<p className="text-xs text-muted-foreground break-words mt-0.5">{summary}</p>}<p className="text-xs text-muted-foreground tabular-nums mt-0.5">{new Date(r.at).toLocaleString(i18n.language)}</p></div>{typeof r.size==="number"&&<span className="text-xs text-muted-foreground">{(r.size/1048576).toFixed(2)} MB</span>}</div>;})}</div>}
 {security&&visible<filtered.length&&<Button type="button" variant="outline" className="w-full" onClick={()=>setVisible(n=>n+50)}>{h("more")}</Button>}
 {confirmation.dialog}
 </section>;
}
export default function SecurityHistorySection(){return <HistoryList category="security"/>;}
