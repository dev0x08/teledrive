import { useEffect, useState } from "react";
import { Wifi, Radio, Music, Film, Image, ChevronRight, ChevronLeft, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { OptionMenu } from "@/components/ui/option-menu";
import { useAuthStore } from "@/stores/authStore";
import { defaults, readPolicy, savePolicy, LIMITS, useAutoDownload, refreshNetwork, type Policy, type Profile } from "@/lib/telegram/autoDownloadPolicy";
import { toast } from "sonner";
type Mode="wifi"|"cellular";
const presets:Record<Mode,number[][]>={wifi:[[2,2,2],[8,32,8],[5120,5120,32]],cellular:[[2,2,2],[8,8,8],[32,128,16]]};
const fmt=(n:number)=>n===0?"0 MB":n>=1024?(n/1024)+" GB":n+" MB";
export default function AutoDownloadSection(){
 const account=useAuthStore(s=>s.phoneNumber);
 return account?<Panel key={account} account={account}/>:null;
}
function Panel({account}:{account:string}){
 const {t}=useTranslation("settings");
 const [policy,setPolicy]=useState<Policy>(()=>readPolicy(account));
 const [mode,setMode]=useState<Mode|null>(null);
 const network=useAutoDownload(s=>s.network);
 const tr=(k:string)=>t("storage.autoDownload."+k);
 useEffect(()=>{void refreshNetwork();},[]);
 function update(n:Mode,p:Profile){const next={...policy,[n]:p};try{savePolicy(account,next);setPolicy(next);}catch{toast.error(tr("saveFailed"));}}
 const description=(n:Mode)=>policy[n].enabled?t("storage.autoDownload.summary",{image:fmt(policy[n].image),audio:fmt(policy[n].audio),video:fmt(policy[n].video)}):tr("off");
 if(mode){
  const p=policy[mode];const levels=presets[mode];
  const selected=levels.findIndex(([a,v,i])=>p.audio===a&&p.video===v&&p.image===i);
  return <section className="rounded-2xl border border-border bg-card p-3 space-y-3">
   <div className="flex items-center gap-2"><Button variant="ghost" size="icon" onClick={()=>setMode(null)} aria-label={tr("back")}><ChevronLeft className="size-5"/></Button><h3 className="text-sm font-semibold">{tr(mode)}</h3></div>
   <div className="flex items-center justify-between gap-3 py-2 border-t border-border"><span className="text-sm font-medium">{tr("enabled")}</span><button type="button" role="switch" aria-label={tr("enabled")} aria-checked={p.enabled} onClick={()=>update(mode,{...p,enabled:!p.enabled})} className={"relative w-12 h-7 rounded-full transition-colors "+(p.enabled?"bg-green-500":"bg-muted-foreground/30")}><span className={"absolute top-1 size-5 bg-white rounded-full shadow-sm transition-transform "+(p.enabled?"translate-x-[22px]":"translate-x-1")+" left-0"}/></button></div>
   <div className="space-y-2"><p className="text-xs text-muted-foreground">{tr("level")}</p><div className="grid grid-cols-3 rounded-xl bg-muted p-1 gap-1">{["low","medium","high"].map((v,i)=><button key={v} type="button" disabled={!p.enabled} aria-pressed={selected===i} className={"rounded-lg min-h-9 text-xs font-medium disabled:opacity-40 "+(selected===i?"bg-background shadow-sm":"text-muted-foreground")} onClick={()=>update(mode,{...p,audio:levels[i][0],video:levels[i][1],image:levels[i][2]})}>{tr(v)}</button>)}</div></div>
   <div className="divide-y divide-border rounded-xl border border-border">{(["image","audio","video"] as const).map(k=><div key={k} className="flex items-center gap-3 p-3"><div className={"size-9 rounded-xl flex items-center justify-center text-white "+(k==="image"?"bg-emerald-500":k==="audio"?"bg-blue-500":"bg-rose-500")}>{k==="image"?<Image className="size-5"/>:k==="audio"?<Music className="size-5"/>:<Film className="size-5"/>}</div><span className="flex-1 text-sm">{tr(k)}</span><OptionMenu label={tr(k)} value={String(p[k])} disabled={!p.enabled} options={LIMITS.filter(v=>k!=="image"||v<=32).map(v=>({value:String(v),label:v===0?tr("off"):fmt(v)}))} onChange={v=>{const n=Number(v);if(LIMITS.some(x=>x===n))update(mode,{...p,[k]:n});}}/></div>)}</div>
   <p className="text-xs text-muted-foreground">{tr("limitHint")}</p>
  </section>;
 }
 return <section className="rounded-2xl border border-border bg-card p-3 space-y-2">
  <div className="flex justify-between items-center gap-2"><h3 className="text-sm font-semibold">{tr("title")}</h3><span className="text-xs text-muted-foreground">{tr(network)}</span></div>
  <div className="divide-y divide-border">{(["cellular","wifi"] as const).map(n=><button key={n} type="button" onClick={()=>setMode(n)} className="flex items-center gap-3 w-full text-left py-3"><span className={"size-10 rounded-xl flex items-center justify-center text-white "+(n==="wifi"?"bg-blue-500":"bg-green-500")}>{n==="wifi"?<Wifi className="size-5"/>:<Radio className="size-5"/>}</span><span className="flex-1 min-w-0"><span className="block text-sm font-medium">{tr(n)}</span><span className="block text-xs text-muted-foreground">{description(n)}</span></span><ChevronRight className="size-5 text-muted-foreground"/></button>)}</div>
  <Button variant="ghost" size="sm" className="w-full text-muted-foreground" onClick={()=>{try{const d=defaults();savePolicy(account,d);setPolicy(d);}catch{toast.error(tr("saveFailed"));}}}><RotateCcw className="size-4"/>{tr("reset")}</Button>
 </section>;
}
