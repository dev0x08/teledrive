import {useEffect,useState,useRef} from "react";
import {useTranslation} from "react-i18next";
import {invoke} from "@tauri-apps/api/core";
import {Globe,Plus,Trash2,Play,Shield,ArrowUpDown,Clock,MousePointerClick,Puzzle} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from "@/components/ui/dialog";
import {getPlatform} from "@/lib/platform";
import {isTauriRuntime} from "@/lib/runtime/bridge";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {toast} from "sonner";

type Step={kind:"wait";seconds:number}|{kind:"scroll";pixels:number}|{kind:"click";selector:string};
export default function BrowserPage(){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const account=useAuthStore(s=>s.phoneNumber),session=useAuthStore(s=>s.sessionString),locked=useAppLockStore(s=>s.isLocked);
 const [url,setUrl]=useState(""),[steps,setSteps]=useState<Step[]>([]),[busy,setBusy]=useState(false);
 const [toolsOpen,setToolsOpen]=useState(false);
 const mounted=useRef(false);
 const supported=isTauriRuntime()&&getPlatform()==="ios";
 useEffect(()=>{
  mounted.current=true;
  const close=()=>{if(supported)void invoke("close_private_browser").catch(()=>{});};
  const auth=useAuthStore.subscribe(s=>{if(!s.isAuthenticated||s.phoneNumber!==account||s.sessionString!==session)close();});
  const lock=useAppLockStore.subscribe(s=>{if(s.isLocked)close();});
  return()=>{mounted.current=false;auth();lock();close();};
 },[account,session,supported]);
 const add=(step:Step)=>setSteps(old=>old.length<20?[...old,step]:old);
 const update=(index:number,step:Step)=>setSteps(old=>old.map((s,i)=>i===index?step:s));
 const open=async(recipe:Step[])=>{
  if(busy||locked||!supported||!account)return;
  const raw=url.trim();
  let target:URL;
  try{
    if(/^https:\/\//i.test(raw))target=new URL(raw);
    else if(raw.includes("://")||/^(javascript|data|file):/i.test(raw))throw Error();
    else if(!/\s/.test(raw)&&/^[^/?#]+\.[^/?#]+/.test(raw))target=new URL("https://"+raw);
    else {target=new URL("https://www.google.com/search");target.searchParams.set("q",raw);}
    if(target.protocol!=="https:"||target.username||target.password)throw Error();
   }
  catch{toast.error(l("Nhập địa chỉ HTTPS hợp lệ","Enter a valid HTTPS address"));return;}
  if(recipe.some(s=>s.kind==="click"&&!s.selector.trim())||recipe.reduce((n,s)=>n+(s.kind==="wait"?s.seconds:0),0)>600){toast.error(l("Kiểm tra kịch bản (tối đa 10 phút chờ)","Check recipe (maximum 10 minutes waiting)"));return;}
  setBusy(true);
  try{
   await invoke("open_private_browser",{url:target.href,steps:recipe,vietnamese:vi,account});
   const a=useAuthStore.getState();
   if(!mounted.current||a.phoneNumber!==account||a.sessionString!==session||!a.isAuthenticated||useAppLockStore.getState().isLocked)await invoke("close_private_browser");
  }catch{if(mounted.current)toast.error(l("Không mở được trình duyệt","Could not open browser"));}
  finally{if(mounted.current)setBusy(false);}
 };
 if(locked)return null;
 if(!supported)return <section className="td-page text-sm">{l("Trình duyệt native hiện chỉ hỗ trợ iPhone/iPad.","The native browser currently supports iPhone/iPad only.")}</section>;
 return <section className="td-page space-y-3">
  <div className="td-panel p-3 space-y-2">
   <label htmlFor="browser-address" className="flex items-center gap-2 text-sm font-semibold"><Globe className="size-4 text-primary"/>{l("Tìm kiếm hoặc nhập địa chỉ","Search or enter address")}</label>
   <input id="browser-address" className="td-search w-full min-h-11 px-3 text-sm" placeholder={l("Tìm kiếm hoặc nhập URL","Search or enter URL")} inputMode="search" autoCapitalize="none" autoCorrect="off" value={url} onChange={e=>setUrl(e.target.value)}/>
   <Button className="w-full" variant="outline" disabled={!url.trim()||busy} onClick={()=>void open([])}>{l("Mở trình duyệt","Open browser")}</Button>
  </div>
  <Button variant="outline" className="w-full justify-start gap-2" onClick={()=>setToolsOpen(true)}><Puzzle className="size-4 text-primary"/>{l("Tiện ích mở rộng","Extensions")}<span className="ml-auto text-xs text-muted-foreground">{steps.length}/20</span></Button>
  <Dialog open={toolsOpen} onOpenChange={setToolsOpen}>
   <DialogContent className="w-[calc(100%-24px)] max-w-sm max-h-[85dvh] overflow-y-auto p-4">
    <DialogHeader><DialogTitle>{l("Tiện ích mở rộng","Extensions")}</DialogTitle><DialogDescription>{l("Công cụ tích hợp · Automation","Built-in tools · Automation")}</DialogDescription></DialogHeader>
   <div className="space-y-3">
   <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">Automation</h2><span className="text-xs text-muted-foreground">{steps.length}/20</span></div>
   {steps.map((s,i)=><div key={i} className="flex items-center gap-2 border-b border-border pb-2">
    <span className="text-xs text-muted-foreground tabular-nums">{i+1}</span>
    {s.kind==="wait"?<Clock className="size-4 shrink-0 text-primary"/>:s.kind==="scroll"?<ArrowUpDown className="size-4 shrink-0 text-primary"/>:<MousePointerClick className="size-4 shrink-0 text-primary"/>}
    <div className="min-w-0 flex-1">
     <label className="text-xs text-muted-foreground">{s.kind==="wait"?l("Chờ (giây)","Wait (seconds)"):s.kind==="scroll"?l("Cuộn (px; âm = lên)","Scroll (px; negative = up)"):l("CSS selector (xác nhận khi chạy)","CSS selector (confirm when running)")}</label>
     {s.kind==="wait"?<input type="number" aria-label={l("Thời gian chờ","Wait time")} min={1} max={120} value={s.seconds} className="td-search w-full h-10 px-2" onChange={e=>update(i,{kind:"wait",seconds:Math.max(1,Math.min(120,Math.round(Number(e.target.value)||1)))})}/>:s.kind==="scroll"?<input type="number" aria-label={l("Khoảng cuộn","Scroll distance")} min={-4000} max={4000} value={s.pixels} className="td-search w-full h-10 px-2" onChange={e=>update(i,{kind:"scroll",pixels:Math.max(-4000,Math.min(4000,Math.round(Number(e.target.value)||0)))})}/>:<input aria-label="CSS selector" className="td-search w-full h-10 px-2" value={s.selector} maxLength={250} onChange={e=>update(i,{kind:"click",selector:e.target.value})} placeholder="#example-button"/>}
    </div>
    <Button variant="ghost" size="icon" aria-label={l("Bỏ bước","Remove step")} onClick={()=>setSteps(old=>old.filter((_,j)=>j!==i))}><Trash2 className="size-4 text-destructive"/></Button>
   </div>)}
   <div className="grid grid-cols-3 gap-1">
    <Button variant="outline" size="sm" className="h-11 px-1" disabled={steps.length>=20} onClick={()=>add({kind:"wait",seconds:90})}><Plus className="size-3"/>{l("Chờ","Wait")}</Button>
    <Button variant="outline" size="sm" className="h-11 px-1" disabled={steps.length>=20} onClick={()=>add({kind:"scroll",pixels:400})}><Plus className="size-3"/>{l("Cuộn","Scroll")}</Button>
    <Button variant="outline" size="sm" className="h-11 px-1" disabled={steps.length>=20} onClick={()=>add({kind:"click",selector:""})}><Plus className="size-3"/>Click</Button>
   </div>
   <Button className="w-full" disabled={!url.trim()||!steps.length||busy} onClick={()=>{setToolsOpen(false);void open(steps);}}><Play className="size-4"/>{l("Mở kịch bản Auto","Open Auto recipe")}</Button>
   <p className="text-xs text-muted-foreground">{l("Chạy trong trang đã chọn; xác nhận từng click. Có thể tạm dừng khi chờ. Chỉ dùng trên trang bạn được phép tự động hóa.","Runs on the selected page; confirm each click. Waiting can be paused. Use only on sites where automation is permitted.")}</p>
   </div>
   </DialogContent>
  </Dialog>
  <div className="flex items-start gap-2 px-1 text-xs text-muted-foreground"><Shield className="size-4 shrink-0 text-primary"/>{l("Tối đa 8 tab riêng tư, dùng chung phiên trong trình duyệt.","Up to 8 private tabs sharing one browser session.")}</div>
 </section>;
}
