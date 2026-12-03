import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { Button } from "./button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./dialog";

type Request = {title:string; description:string; label:string; destructive?:boolean; run:()=>void|Promise<void>};
type Ticket = Request & {account:string; session:string|null; route:string};
export function useConfirmAction(){
 const {t}=useTranslation("settings");
 const location=useLocation();
 const route=location.key+":"+location.pathname+location.search;
 const latestRoute=useRef(route);latestRoute.current=route;
 const ticket=useRef<Ticket|null>(null);
 const executing=useRef(false);
 const cancelRef=useRef<HTMLButtonElement>(null);
 const [pending,setPending]=useState<Ticket|null>(null);
 const [busy,setBusy]=useState(false);
 const cancel=()=>{ticket.current=null;setPending(null);};
 useEffect(()=>{
  const hide=()=>{if(document.hidden)cancel();};
  const auth=useAuthStore.subscribe((n,p)=>{if(n.phoneNumber!==p.phoneNumber||n.sessionString!==p.sessionString||!n.isAuthenticated)cancel();});
  const lock=useAppLockStore.subscribe(n=>{if(n.isLocked)cancel();});
  document.addEventListener("visibilitychange",hide);
  window.addEventListener("pagehide",cancel);
  return()=>{ticket.current=null;auth();lock();document.removeEventListener("visibilitychange",hide);window.removeEventListener("pagehide",cancel);};
 },[]);
 useEffect(()=>{cancel();},[route]);
 const request=(action:Request)=>{
  const auth=useAuthStore.getState();
  if(!auth.isAuthenticated||!auth.phoneNumber||document.hidden||useAppLockStore.getState().isLocked||ticket.current||executing.current)return;
  const next={...action,account:auth.phoneNumber,session:auth.sessionString,route};
  ticket.current=next;setPending(next);
 };
 const confirm=async()=>{
  const next=ticket.current;
  // Consume the exact ticket before any asynchronous work. No dismissal or
  // render path can call the operation; repeat taps are ignored.
  cancel();
  const auth=useAuthStore.getState();
  if(!next||executing.current||document.hidden||useAppLockStore.getState().isLocked||!auth.isAuthenticated||auth.phoneNumber!==next.account||auth.sessionString!==next.session||latestRoute.current!==next.route)return;
  executing.current=true;setBusy(true);
  try{await next.run();}finally{executing.current=false;setBusy(false);}
 };
 const dialog=<Dialog open={Boolean(pending)} onOpenChange={open=>{if(!open)cancel();}}>
  <DialogContent className="max-w-[340px] rounded-2xl" showCloseButton={false} onOpenAutoFocus={event=>{event.preventDefault();cancelRef.current?.focus();}}>
   <DialogHeader><DialogTitle>{pending?.title}</DialogTitle><DialogDescription>{pending?.description}</DialogDescription></DialogHeader>
   <DialogFooter className="!grid grid-cols-2 gap-2">
    <Button ref={cancelRef} type="button" variant="outline" className="min-h-11 rounded-xl" onClick={cancel}>{t("logout.cancel")}</Button>
    <Button type="button" variant={pending?.destructive===false?"default":"destructive"} className="min-h-11 rounded-xl" disabled={!pending||busy} onClick={()=>void confirm()}>{pending?.label}</Button>
   </DialogFooter>
  </DialogContent>
 </Dialog>;
 return {request,dialog,busy};
}
