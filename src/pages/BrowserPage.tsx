import {useEffect,useState,useRef} from "react";
import {useOutletContext} from "react-router-dom";
import {useTranslation} from "react-i18next";
import {invoke} from "@tauri-apps/api/core";
import {Button} from "@/components/ui/button";
import {getPlatform} from "@/lib/platform";
import {isTauriRuntime} from "@/lib/runtime/bridge";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";

import {queueBrowserCommand} from "@/lib/browser/nativeSession";

export default function BrowserPage(){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const account=useAuthStore(s=>s.phoneNumber),session=useAuthStore(s=>s.sessionString),locked=useAppLockStore(s=>s.isLocked);
 const {browserCovered}=useOutletContext<{browserCovered:boolean}>();
 const [retry,setRetry]=useState(0);
 const [failed,setFailed]=useState(false);
 const slot=useRef<HTMLDivElement>(null);
 const supported=isTauriRuntime()&&getPlatform()==="ios";
 useEffect(()=>{
  if(!supported||!account||locked)return;
  let alive=true,raf=0,last="";
  const sync=()=>{
   if(!alive)return;
   const r=slot.current?.getBoundingClientRect(),w=window.innerWidth,h=window.innerHeight;
   const blocked=browserCovered||!!document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]');
   // Native lifecycle owns background privacy; do not detach the browser on document.hidden.
   if(document.hidden)return;
   const x=Math.max(0,r?.left??0),y=Math.max(0,r?.top??0);
   const right=Math.min(w,r?.right??0),bottom=Math.min(h,r?.bottom??0);
   const visible=!blocked&&w>0&&h>0&&right-x>=100&&bottom-y>=100;
   const region=visible?{x:x/w,y:y/h,width:(right-x)/w,height:(bottom-y)/h}:null;
   const key=JSON.stringify(region);
   if(key===last)return;last=key;
   void queueBrowserCommand(async()=>{
     if(!alive||key!==last)return;
     if(document.hidden){last="";return;}
     const auth=useAuthStore.getState();
     if(!auth.isAuthenticated||auth.phoneNumber!==account||auth.sessionString!==session||useAppLockStore.getState().isLocked)return;
     if(!region){
       await invoke("hide_private_browser");
       if(alive&&key===last)setFailed(false);
       return;
     }
     try{
       await invoke("open_private_browser",{url:"https://www.google.com/",steps:[],vietnamese:vi,account,region});
       if(!alive||useAppLockStore.getState().isLocked){await invoke("hide_private_browser");return;}
       setFailed(false);
     }catch{
       // FIX: Keep the retry action reachable if a previous native region is still attached.
       await invoke("hide_private_browser").catch(()=>{});
       if(alive&&key===last)setFailed(true);
     }
   }).catch(()=>{if(alive)setFailed(true);});
  };
  const schedule=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(sync);};
  const observer=new ResizeObserver(schedule);if(slot.current)observer.observe(slot.current);
  const modalObserver=new MutationObserver(schedule);
  modalObserver.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["data-state","aria-modal"]});
  window.addEventListener("resize",schedule);window.addEventListener("scroll",schedule,true);
  window.visualViewport?.addEventListener("resize",schedule);window.visualViewport?.addEventListener("scroll",schedule);
  document.addEventListener("visibilitychange",schedule);window.addEventListener("focus",schedule);
  schedule();
  return()=>{alive=false;cancelAnimationFrame(raf);observer.disconnect();modalObserver.disconnect();
    window.removeEventListener("resize",schedule);window.removeEventListener("scroll",schedule,true);
    window.visualViewport?.removeEventListener("resize",schedule);window.visualViewport?.removeEventListener("scroll",schedule);document.removeEventListener("visibilitychange",schedule);window.removeEventListener("focus",schedule);
    void queueBrowserCommand(()=>invoke("hide_private_browser")).catch(()=>{});
  };
 },[account,session,locked,supported,vi,browserCovered,retry]);
 if(locked)return null;
 if(!supported)return <section className="td-page text-sm">{l("Trình duyệt native hiện chỉ hỗ trợ iPhone/iPad.","The native browser currently supports iPhone/iPad only.")}</section>;
 return <section className="flex h-full min-h-0 min-w-0 w-full flex-col">
  <div ref={slot} className="relative min-h-0 min-w-0 w-full flex-1 overflow-hidden bg-background td-browser-slot">
   {failed&&<div className="p-3 text-sm text-muted-foreground td-browser-fallback">{l("Không mở được trình duyệt.","Browser unavailable.")}{" "}<Button size="sm" variant="outline" onClick={()=>setRetry(n=>n+1)}>{l("Thử lại","Retry")}</Button></div>}
  </div>
 </section>;
}
