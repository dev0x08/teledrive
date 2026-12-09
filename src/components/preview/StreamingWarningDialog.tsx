import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useStreamingPrompt,answerStreamingPrompt,cancelStreamingPrompt } from "@/lib/telegram/streamingPolicy";
export default function StreamingWarningDialog(){
 const {t}=useTranslation("drive");const prompt=useStreamingPrompt(s=>s.prompt);
 useEffect(()=>{
  const hide=()=>{if(document.hidden)cancelStreamingPrompt();};
  const a=useAuthStore.subscribe((n,p)=>{if(n.phoneNumber!==p.phoneNumber||n.sessionString!==p.sessionString||!n.isAuthenticated)cancelStreamingPrompt();});
  const b=useAppLockStore.subscribe(n=>{if(n.isLocked)cancelStreamingPrompt();});
  document.addEventListener("visibilitychange",hide);
  return()=>{a();b();document.removeEventListener("visibilitychange",hide);cancelStreamingPrompt();};
 },[]);
 const answer=(ok:boolean)=>{if(prompt)answerStreamingPrompt(prompt.id,ok);};
 return <Dialog open={!!prompt} onOpenChange={open=>{if(!open)answer(false);}}><DialogContent className="max-w-[340px] rounded-2xl" showCloseButton={false}>
  <DialogHeader><DialogTitle>{t(prompt?.kind==="download"?"media.downloadWarningTitle":"media.streamWarningTitle")}</DialogTitle><DialogDescription>{t(prompt?.kind==="download"?"media.downloadWarning":"media.streamWarning")}</DialogDescription></DialogHeader>
  <p className="text-sm [overflow-wrap:anywhere]">{prompt?.name}</p>
  <DialogFooter className="!grid grid-cols-2 gap-2"><Button type="button" variant="outline" autoFocus onClick={()=>answer(false)}>{t("media.streamCancel")}</Button><Button type="button" onClick={()=>answer(true)}>{t("media.streamContinue")}</Button></DialogFooter>
 </DialogContent></Dialog>;
}
