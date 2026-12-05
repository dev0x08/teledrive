import { useTranslation } from "react-i18next";
import { Wifi, Radio, ShieldAlert } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { readStreamingPolicy,saveStreamingPolicy,useStreamingPolicy,type StreamingPolicy } from "@/lib/telegram/streamingPolicy";
import { toast } from "sonner";
export default function StreamingSection(){
 const {t}=useTranslation("settings");const account=useAuthStore(s=>s.phoneNumber);useStreamingPolicy(s=>s.revision);
 if(!account)return null;
 const p=readStreamingPolicy(account);
 const rows=[{key:"wifi",icon:Wifi},{key:"cellular",icon:Radio},{key:"warn",icon:ShieldAlert}] as const;
 const change=(key:keyof StreamingPolicy)=>{try{saveStreamingPolicy(account,{...p,[key]:!p[key]});}catch{toast.error(t("storage.autoDownload.saveFailed"));}};
 return <section className="rounded-2xl border border-border bg-card p-3 space-y-2">
  <h3 className="text-sm font-semibold">{t("storage.streaming.title")}</h3>
  <div className="divide-y divide-border">{rows.map(({key,icon:Icon})=><div key={key} className="flex items-center gap-3 min-h-[50px] py-2"><Icon className="size-5 shrink-0 text-muted-foreground"/><span className="flex-1 min-w-0 text-sm">{t("storage.streaming."+key)}</span><button type="button" role="switch" aria-label={t("storage.streaming."+key)} aria-checked={p[key]} disabled={key==="warn"&&!p.cellular} onClick={()=>change(key)} className={"relative w-12 h-7 rounded-full shrink-0 disabled:opacity-40 "+(p[key]?"bg-emerald-500":"bg-muted-foreground/40")}><span className={"absolute top-1 left-1 size-5 bg-white rounded-full shadow-sm transition-transform "+(p[key]?"translate-x-5":"")}/></button></div>)}</div>
  <p className="text-xs text-muted-foreground">{t("storage.streaming.hint")}</p>
 </section>;
}
