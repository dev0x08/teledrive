import {useEffect,useState,useRef} from "react";
import {useTranslation} from "react-i18next";
import {invoke} from "@tauri-apps/api/core";
import {Plus,Trash2,Check,ArrowUpDown,ArrowUp,ArrowDown,Clock,MousePointerClick,Puzzle} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from "@/components/ui/dialog";
import {getPlatform} from "@/lib/platform";
import {isTauriRuntime} from "@/lib/runtime/bridge";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {toast} from "sonner";

import {queueBrowserCommand} from "@/lib/browser/nativeSession";

type Step={kind:"wait";seconds:number}|{kind:"scroll";pixels:number}|{kind:"click";selector:string};
type DraftStep=Step&{id:number};
export default function BrowserPage(){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const account=useAuthStore(s=>s.phoneNumber),session=useAuthStore(s=>s.sessionString),locked=useAppLockStore(s=>s.isLocked);
 const [steps,setSteps]=useState<DraftStep[]>([]),[applied,setApplied]=useState<Step[]>([]);
 const nextStepId=useRef(0);
 const [toolsOpen,setToolsOpen]=useState(false),[failed,setFailed]=useState(false);
 const slot=useRef<HTMLDivElement>(null);
 const supported=isTauriRuntime()&&getPlatform()==="ios";
 useEffect(()=>{
  if(!supported||!account||locked)return;
  let alive=true,raf=0,last="";
  const sync=()=>{
   if(!alive)return;
   const r=slot.current?.getBoundingClientRect(),w=window.innerWidth,h=window.innerHeight;
   const blocked=toolsOpen||!!document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]');
   // Native lifecycle owns background privacy; do not detach the browser on document.hidden.
   if(document.hidden)return;
   const x=Math.max(0,r?.left??0),y=Math.max(0,r?.top??0);
   const right=Math.min(w,r?.right??0),bottom=Math.min(h,r?.bottom??0);
   const visible=!blocked&&w>0&&h>0&&right-x>=100&&bottom-y>=100;
   const region=visible?{x:x/w,y:y/h,width:(right-x)/w,height:(bottom-y)/h}:null;
   const key=JSON.stringify(region);
   if(key===last)return;last=key;
   void queueBrowserCommand(async()=>{
     if(!alive)return;
     const auth=useAuthStore.getState();
     if(!auth.isAuthenticated||auth.phoneNumber!==account||auth.sessionString!==session||useAppLockStore.getState().isLocked)return;
     if(!region){await invoke("hide_private_browser");return;}
     try{
       await invoke("open_private_browser",{url:"https://www.google.com/",steps:applied,vietnamese:vi,account,region});
       if(!alive||useAppLockStore.getState().isLocked){await invoke("hide_private_browser");return;}
       setFailed(false);
     }catch{last="";if(alive)setFailed(true);}
   }).catch(()=>{if(alive)setFailed(true);});
  };
  const schedule=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(sync);};
  const observer=new ResizeObserver(schedule);if(slot.current)observer.observe(slot.current);
  const modalObserver=new MutationObserver(schedule);
  modalObserver.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["data-state","aria-modal"]});
  window.addEventListener("resize",schedule);window.addEventListener("scroll",schedule,true);
  window.visualViewport?.addEventListener("resize",schedule);
  document.addEventListener("visibilitychange",schedule);window.addEventListener("focus",schedule);
  schedule();
  return()=>{alive=false;cancelAnimationFrame(raf);observer.disconnect();modalObserver.disconnect();
    window.removeEventListener("resize",schedule);window.removeEventListener("scroll",schedule,true);
    window.visualViewport?.removeEventListener("resize",schedule);document.removeEventListener("visibilitychange",schedule);window.removeEventListener("focus",schedule);
    void queueBrowserCommand(()=>invoke("hide_private_browser")).catch(()=>{});
  };
 },[account,session,locked,supported,vi,toolsOpen,applied]);
 const add=(step:Step)=>{
  const draft:DraftStep={...step,id:nextStepId.current++};
  setSteps(old=>old.length<20?[...old,draft]:old);
 };
 const update=(id:number,step:Step)=>setSteps(old=>old.map(s=>s.id===id?{...step,id}:s));
 const move=(id:number,direction:-1|1)=>setSteps(old=>{
  const from=old.findIndex(s=>s.id===id),to=from+direction;
  if(from<0||to<0||to>=old.length)return old;
  const next=[...old];[next[from],next[to]]=[next[to],next[from]];return next;
 });
 const apply=()=>{
  if(steps.some(s=>s.kind==="click"&&!s.selector.trim()||s.kind==="scroll"&&s.pixels===0)||steps.reduce((n,s)=>n+(s.kind==="wait"?s.seconds:0),0)>600){
    toast.error(l("Kiểm tra kịch bản","Check recipe"));return;
  }
  setApplied(steps.map(({id: _id,...step})=>step));setToolsOpen(false);
 };
 if(locked)return null;
 if(!supported)return <section className="td-page text-sm">{l("Trình duyệt native hiện chỉ hỗ trợ iPhone/iPad.","The native browser currently supports iPhone/iPad only.")}</section>;
 return <section className="flex h-full min-h-0 w-full flex-col px-2 pb-1">
  <div className="flex shrink-0 items-center justify-end py-1">
   <Button variant="ghost" size="sm" onClick={()=>setToolsOpen(true)}><Puzzle className="size-4"/>{l("Kịch bản Auto","Auto recipe")}</Button>
  </div>
  <div ref={slot} className="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-background">
   {failed&&<div className="p-3 text-sm text-muted-foreground">{l("Không mở được trình duyệt. Chuyển tab rồi quay lại để thử lại.","Browser unavailable. Switch tabs and return to retry.")}</div>}
  </div>
  <Dialog open={toolsOpen} onOpenChange={setToolsOpen}>
   <DialogContent className="w-[calc(100%-24px)] max-w-sm max-h-[85dvh] overflow-y-auto p-4">
    <DialogHeader><DialogTitle>{l("Tiện ích mở rộng","Extensions")}</DialogTitle><DialogDescription>{l("Công cụ tích hợp · Automation","Built-in tools · Automation")}</DialogDescription></DialogHeader>
   <div className="space-y-3">
   <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">Automation</h2><span className="text-xs text-muted-foreground">{steps.length}/20</span></div>
   {steps.map((s,i)=><div key={s.id} className="flex items-center gap-1 border-b border-border pb-1.5">
    <span className="text-xs text-muted-foreground tabular-nums">{i+1}</span>
    {s.kind==="wait"?<Clock className="size-4 shrink-0 text-primary"/>:s.kind==="scroll"?<ArrowUpDown className="size-4 shrink-0 text-primary"/>:<MousePointerClick className="size-4 shrink-0 text-primary"/>}
    <div className="min-w-0 flex-1">
     <label className="text-xs text-muted-foreground">{s.kind==="wait"?l("Chờ (giây)","Wait (seconds)"):s.kind==="scroll"?l("Cuộn (px; âm = lên)","Scroll (px; negative = up)"):l("CSS selector (xác nhận khi chạy)","CSS selector (confirm when running)")}</label>
     {s.kind==="wait"?<input type="number" aria-label={l("Thời gian chờ","Wait time")} min={1} max={120} value={s.seconds} className="td-search w-full h-9 px-2 text-sm" onChange={e=>update(s.id,{kind:"wait",seconds:Math.max(1,Math.min(120,Math.round(Number(e.target.value)||1)))})}/>:s.kind==="scroll"?<input type="number" aria-label={l("Khoảng cuộn","Scroll distance")} min={-4000} max={4000} value={s.pixels} className="td-search w-full h-9 px-2 text-sm" onChange={e=>update(s.id,{kind:"scroll",pixels:Math.max(-4000,Math.min(4000,Math.round(Number(e.target.value)||0)))})}/>:<input aria-label="CSS selector" className="td-search w-full h-9 px-2 text-sm" value={s.selector} maxLength={250} onChange={e=>update(s.id,{kind:"click",selector:e.target.value})} placeholder="#example-button"/>}
    </div>
    <div className="flex shrink-0 items-center gap-0">
     <Button type="button" variant="ghost" size="icon" className="size-8" disabled={i===0} aria-label={l("Di chuyển bước lên","Move step up")} onClick={()=>move(s.id,-1)}><ArrowUp className="size-4"/></Button>
     <Button type="button" variant="ghost" size="icon" className="size-8" disabled={i===steps.length-1} aria-label={l("Di chuyển bước xuống","Move step down")} onClick={()=>move(s.id,1)}><ArrowDown className="size-4"/></Button>
     <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={l("Bỏ bước","Remove step")} onClick={()=>setSteps(old=>old.filter(item=>item.id!==s.id))}><Trash2 className="size-4 text-destructive"/></Button>
    </div>
   </div>)}
   <div className="grid grid-cols-3 gap-1">
    <Button variant="outline" size="sm" className="h-11 px-1" disabled={steps.length>=20} onClick={()=>add({kind:"wait",seconds:90})}><Plus className="size-3"/>{l("Chờ","Wait")}</Button>
    <Button variant="outline" size="sm" className="h-11 px-1" disabled={steps.length>=20} onClick={()=>add({kind:"scroll",pixels:400})}><Plus className="size-3"/>{l("Cuộn","Scroll")}</Button>
    <Button variant="outline" size="sm" className="h-11 px-1" disabled={steps.length>=20} onClick={()=>add({kind:"click",selector:""})}><Plus className="size-3"/>Click</Button>
   </div>
   <Button className="w-full" onClick={apply}><Check className="size-4"/>{l("Lưu kịch bản","Save recipe")}</Button>
   <p className="text-xs text-muted-foreground">{l("Chạy trong trang đã chọn; xác nhận từng click. Có thể tạm dừng khi chờ. Chỉ dùng trên trang bạn được phép tự động hóa.","Runs on the selected page; confirm each click. Waiting can be paused. Use only on sites where automation is permitted.")}</p>
   </div>
   </DialogContent>
  </Dialog>
 </section>;
}
