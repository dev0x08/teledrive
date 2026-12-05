import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { Button } from "./button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./dialog";
import { createActionConfirmation } from "@/lib/secure/actionConfirmation";
import { toast } from "sonner";

type Request = {title:string; description:string; label:string; destructive?:boolean; run:()=>void|Promise<void>};
type Ticket = Request & {account:string; session:string|null; route:string};
export function useConfirmAction(){
 const {t}=useTranslation("settings");
 const location=useLocation();
 const route=location.key+":"+location.pathname+location.search;
 const latestRoute=useRef(route);latestRoute.current=route;
 const gate=useRef(createActionConfirmation<Ticket>());
 const executing=useRef(false);
 const cancelRef=useRef<HTMLButtonElement>(null);
 const [pending,setPending]=useState<Ticket|null>(null);
 const [busy,setBusy]=useState(false);
 const cancel=()=>{gate.current.cancel();setPending(null);};
 useEffect(()=>{
  const hide=()=>{if(document.hidden)cancel();};
  const auth=useAuthStore.subscribe((n,p)=>{if(n.phoneNumber!==p.phoneNumber||n.sessionString!==p.sessionString||!n.isAuthenticated)cancel();});
  const lock=useAppLockStore.subscribe(n=>{if(n.isLocked)cancel();});
  document.addEventListener("visibilitychange",hide);
  window.addEventListener("pagehide",cancel);
  return()=>{gate.current.cancel();auth();lock();document.removeEventListener("visibilitychange",hide);window.removeEventListener("pagehide",cancel);};
 },[]);
 useEffect(()=>{cancel();},[route]);
 const request=(action:Request)=>{
  const auth=useAuthStore.getState();
  if(!auth.isAuthenticated||!auth.phoneNumber||document.hidden||useAppLockStore.getState().isLocked||executing.current)return;
  const next={...action,account:auth.phoneNumber,session:auth.sessionString,route};
  if(gate.current.request(next))setPending(next);
 };
 const confirm=async()=>{
  const auth=useAuthStore.getState();
  const next=gate.current.consume({account:auth.phoneNumber,session:auth.sessionString,route:latestRoute.current,allowed:auth.isAuthenticated&&!executing.current&&!document.hidden&&!useAppLockStore.getState().isLocked});
  setPending(null);
  if(!next)return;
  executing.current=true;setBusy(true);
  try{await next.run();}catch{toast.error(t("security.advanced.vaultError"));}finally{executing.current=false;setBusy(false);}
 };
 const dialog=<Dialog open={Boolean(pending)} onOpenChange={open=>{if(!open)cancel();}}>
  <DialogContent className="max-w-[340px] rounded-2xl" showCloseButton={false} onOpenAutoFocus={event=>{event.preventDefault();cancelRef.current?.focus();}}>
   <DialogHeader><DialogTitle>{pending?.title}</DialogTitle><DialogDescription>{pending?.description}</DialogDescription></DialogHeader>
   <DialogFooter className="!grid grid-cols-2 gap-2 items-stretch">
    <Button ref={cancelRef} type="button" variant="outline" className="h-auto min-h-11 min-w-0 w-full whitespace-normal break-words px-3 py-2.5 leading-tight text-center rounded-xl" onClick={cancel}><span className="min-w-0 [overflow-wrap:anywhere]">{t("logout.cancel")}</span></Button>
    <Button type="button" variant={pending?.destructive===false?"default":"destructive"} className="h-auto min-h-11 min-w-0 w-full whitespace-normal break-words px-3 py-2.5 leading-tight text-center rounded-xl" disabled={!pending||busy} onClick={()=>void confirm()}><span className="min-w-0 [overflow-wrap:anywhere]">{pending?.label}</span></Button>
   </DialogFooter>
  </DialogContent>
 </Dialog>;
 return {request,dialog,busy};
}
