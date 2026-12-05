import { useState } from "react";
import { logger } from "@/lib/logger";
import { useTranslation } from "react-i18next";
import { Smartphone, RefreshCw, Copy, ChevronRight, LogOut, Star, UserRound, Fingerprint } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { useUIStore } from "@/stores/uiStore";
import { useTelegramProfile, refreshTelegramProfile } from "@/lib/telegram/accountProfile";
import { useSyncStatus, readLastSync, runSyncTickOnce } from "@/lib/sync/remoteSync";
import { getStorageChannelId } from "@/lib/telegram/channelManager";
import { deleteSecret, VAULT_KEY_SESSION } from "@/lib/secure/vault";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";

const cycles=[300000,600000,1800000] as const;
export default function TelegramAccountSection(){
 const {t,i18n}=useTranslation("settings");
 const navigate=useNavigate();
 const isAuthenticated=useAuthStore(s=>s.isAuthenticated);
 const phoneNumber=useAuthStore(s=>s.phoneNumber);
 const logout=useAuthStore(s=>s.logout);
 const profile=useTelegramProfile(s=>s.account===phoneNumber?s.profile:null);
 const loading=useTelegramProfile(s=>s.loading&&s.account===phoneNumber);
 const interval=useUIStore(s=>s.syncIntervalMs);
 const lastAuto=useUIStore(s=>s.lastAutoSyncMs);
 const setInterval=useUIStore(s=>s.setSyncIntervalMs);
 const status=useSyncStatus();
 const ready=useFileStore(s=>s.bootstrapComplete&&s.indexLoadState==="ready");
 const [logoutOpen,setLogoutOpen]=useState(false);
 const [isLoggingOut,setIsLoggingOut]=useState(false);
 const [manual,setManual]=useState(false);
 const busy=manual||(status.busy&&status.account===phoneNumber);
 const last=status.account===phoneNumber?status.lastSuccess:readLastSync(phoneNumber);
 const handleSyncNow=async()=>{
  if(!phoneNumber||busy||!ready||interval!==0)return;
  const session=useAuthStore.getState().sessionString;
  setManual(true);
  try{
   const channel=await getStorageChannelId(phoneNumber);
   if(!channel||useAuthStore.getState().sessionString!==session||useAuthStore.getState().phoneNumber!==phoneNumber)throw Error("Storage unavailable");
   const changed=await runSyncTickOnce(channel);
   if(useAuthStore.getState().phoneNumber!==phoneNumber||useAuthStore.getState().sessionString!==session)return;
   if(changed)toast.success(t("account.toasts.syncSuccess"));
   else if(useSyncStatus.getState().lastSuccess>last)toast.info(t("account.toasts.alreadyUpToDate"));
   else toast.info(t("account.profile.syncDeferred"));
  }catch{toast.error(t("account.toasts.syncFailed"));}finally{setManual(false);}
 };
 const copyId=async()=>{if(!profile?.id)return;try{await navigator.clipboard.writeText(profile.id);toast.success(t("account.profile.idCopied"));}catch{toast.error(t("account.profile.copyFailed"));}};
  const handleDisconnect = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      // Push any queued index state before the client is destroyed.
      const { flushAllQueues } = await import("@/lib/storage/indexQueue");
      const flushResults = await flushAllQueues();
      const flushFailed = flushResults.filter((r) => r.status === "failed");
      if (flushFailed.length > 0) {
        logger.error("Index flush failed on logout:", flushFailed);
      }

      const { logoutTelegram } = await import("@/lib/telegram/logout");
      await logoutTelegram();

      await invoke("clear_session_only").catch((e: any) =>
        logger.warn("clear_session_only failed:", e)
      );

      await deleteSecret(VAULT_KEY_SESSION).catch(() => {});

      logout({ preserveCache: flushFailed.length > 0 });
      const { stopIndexRetries } = await import("@/lib/telegram/bootstrap");
      stopIndexRetries();
      const { useFileStore } = await import("@/stores/fileStore");
      useFileStore.setState({
        files: [],
        selectedIds: [],
        selectedIdsSet: new Set(),
        currentFolder: "/",
        bootstrapComplete: false,
        indexLoadState: "loading",
        indexLoadError: null,
      });

      toast.success(t("account.toasts.disconnected"));
      setLogoutOpen(false);
      navigate("/auth", { replace: true });
    } catch (err) {
      logger.error("Failed to disconnect:", err);
      toast.error(t("account.toasts.disconnectFailed"));
    } finally {
      setIsLoggingOut(false);
    }
  };

 return <div className="space-y-4 select-none max-w-xl mx-auto">
 {!isAuthenticated?<section className="rounded-2xl border border-border bg-card p-5 text-center space-y-3"><UserRound className="size-8 mx-auto text-primary"/><h3>{t("account.notConnected.title")}</h3><Button type="button" className="w-full min-h-11" onClick={()=>navigate("/auth")}>{t("account.notConnected.connect")}</Button></section>:<>
  <section className="rounded-2xl border border-border bg-card overflow-hidden">
   <div className="flex flex-col items-center text-center gap-2 p-5">
    <div className="size-20 rounded-full bg-gradient-to-br from-sky-400 to-blue-600 text-white flex items-center justify-center overflow-hidden text-2xl font-semibold">
     {profile?.avatar?<img src={profile.avatar} alt="" className="size-full object-cover"/>:profile?.name?<span>{Array.from(profile.name)[0]?.toUpperCase()}</span>:<UserRound className="size-8"/>}
    </div>
    <div className="flex items-center justify-center gap-1.5 min-w-0 max-w-full"><h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{profile?.name||t("account.title")}</h2>{profile?.premium&&<Star aria-label="Telegram Premium" className="size-5 shrink-0 fill-violet-500 text-violet-500"/>}</div>
    {profile?.username&&<p className="text-sm text-muted-foreground break-all">@{profile.username}</p>}
    <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400"><span className="size-1.5 rounded-full bg-emerald-500"/>{t("account.compact.connected")}</p>
    {!profile&&<Button type="button" variant="ghost" size="sm" disabled={loading} onClick={()=>void refreshTelegramProfile(true)}><RefreshCw className={cn("size-4",loading&&"animate-spin")}/>{t("account.profile.refresh")}</Button>}
   </div>
   <div className="border-t border-border/60 flex items-center gap-3 p-3.5"><Smartphone className="size-4 text-muted-foreground shrink-0"/><span className="text-sm">{t("account.profile.phone")}</span><span className="ml-auto text-sm font-medium break-all text-right">{profile?.phone||phoneNumber}</span></div>
   {profile?.id&&<div className="border-t border-border/60 flex items-center gap-3 px-3.5 py-1.5"><Fingerprint className="size-4 shrink-0 text-muted-foreground"/><span className="text-sm">{t("account.profile.userId")}</span><span className="ml-auto text-sm font-mono break-all text-right">{profile.id}</span><Button type="button" variant="ghost" size="icon" className="size-10 shrink-0" aria-label={t("account.profile.copyId")} onClick={()=>void copyId()}><Copy className="size-4"/></Button></div>}
  </section>
  <section className="rounded-2xl border border-border bg-card p-3.5 space-y-3">
   <div className="flex items-center gap-3"><RefreshCw className={cn("size-5 text-blue-600 dark:text-sky-300 shrink-0",busy&&"motion-safe:animate-spin")}/><span className="flex-1 text-sm font-semibold">{t("account.profile.autoSync")}</span><button type="button" role="switch" aria-label={t("account.profile.autoSync")} aria-checked={interval!==0} disabled={manual||isLoggingOut} onClick={()=>setInterval(interval===0?lastAuto:0)} className={cn("w-12 h-7 rounded-full p-0.5 transition-colors shrink-0",interval!==0?"bg-emerald-500":"bg-muted-foreground/40")}><span className={cn("block size-6 bg-white rounded-full shadow-sm transition-transform",interval!==0&&"translate-x-5")}/></button></div>
   {interval!==0?<div className="border-t border-border pt-3 space-y-2"><p className="text-xs text-muted-foreground">{t("account.profile.cycle")}</p><div role="group" aria-label={t("account.profile.cycle")} className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">{cycles.map(ms=><button key={ms} type="button" aria-pressed={interval===ms} onClick={()=>setInterval(ms)} className={cn("min-w-0 min-h-10 px-1 rounded-lg text-xs font-medium",interval===ms?"bg-background shadow-sm text-foreground":"text-muted-foreground")}>{t("account.profile.minutes",{count:ms/60000})}</button>)}</div></div>:<Button type="button" variant="outline" disabled={busy||!ready||isLoggingOut} onClick={()=>void handleSyncNow()} className="w-full min-h-11 rounded-xl"><RefreshCw className={cn("size-4",busy&&"animate-spin")}/>{t(busy?"account.syncing":"account.syncNow")}</Button>}
   <div className="border-t border-border pt-3 flex flex-wrap justify-between items-center gap-2 text-xs"><span className="text-muted-foreground">{t("account.profile.lastSync")}</span><span className="font-medium">{last?new Date(last).toLocaleString(i18n.language):t("account.profile.neverSynced")}</span></div>
   {busy&&<p className="text-xs text-blue-600 dark:text-sky-300">{t("account.syncing")}</p>}
   {!busy&&status.account===phoneNumber&&status.error&&<p className="text-xs text-destructive">{t("account.toasts.syncFailed")}</p>}
  </section>
  <section className="rounded-2xl border border-border bg-card"><button type="button" disabled={isLoggingOut||busy} onClick={()=>setLogoutOpen(true)} className="w-full min-h-12 p-3.5 flex items-center gap-3 text-rose-600 dark:text-rose-400 text-sm font-medium"><LogOut className="size-5"/><span className="flex-1 text-left">{t("account.compact.logout")}</span><ChevronRight className="size-4"/></button></section>
 </>}
      <Dialog open={logoutOpen} onOpenChange={(open) => { if (!isLoggingOut) setLogoutOpen(open); }}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-sm rounded-2xl p-4" showCloseButton={!isLoggingOut} onEscapeKeyDown={(event) => { if (isLoggingOut) event.preventDefault(); }} onPointerDownOutside={(event) => { if (isLoggingOut) event.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle>{t("account.compact.logout")}</DialogTitle>
            <DialogDescription>{t("logout.description")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="!grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" className="min-h-11 rounded-xl" autoFocus disabled={isLoggingOut} onClick={() => setLogoutOpen(false)}>{t("logout.cancel")}</Button>
            <Button type="button" variant="destructive" className="min-h-11 rounded-xl" disabled={isLoggingOut} onClick={handleDisconnect}>{t(isLoggingOut ? "logout.loggingOut" : "account.compact.logout")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


 </div>;
}
