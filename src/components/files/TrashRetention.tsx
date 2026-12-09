import {useEffect} from "react";
import {useTranslation} from "react-i18next";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFileStore} from "@/stores/fileStore";
import {useFolderPrivacy} from "@/lib/secure/folderPrivacy";
import {serverRecoveryTime} from "@/lib/secure/recoveryDelay";
import {useFileActions} from "@/hooks/useFileActions";
import {automaticTrashCandidates,mutationIdentity,TRASH_RETENTION_DAYS} from "@/lib/smart/fileManagement";
import {getStorageChannelId} from "@/lib/telegram/channelManager";
import {runSyncTickOnce,useSyncStatus} from "@/lib/sync/remoteSync";
import {logger} from "@/lib/logger";

// One app-level worker, independent of whether the Trash page is visible.
export function useAutomaticTrashRetention(){
 const account=useAuthStore(s=>s.phoneNumber),session=useAuthStore(s=>s.sessionString);
 const authenticated=useAuthStore(s=>s.isAuthenticated),locked=useAppLockStore(s=>s.isLocked);
 const ready=useFileStore(s=>s.indexLoadState==="ready"&&s.bootstrapComplete);
 const privacyRevision=useFolderPrivacy(s=>s.revision);
 const {deleteMultiplePermanently}=useFileActions();
 useEffect(()=>{
  if(!account||!authenticated||locked||!ready)return;
  let disposed=false;
  const safe=()=>{
   const a=useAuthStore.getState(),p=useFolderPrivacy.getState(),s=useFileStore.getState();
   return !disposed&&a.isAuthenticated&&a.phoneNumber===account&&a.sessionString===session&&!document.hidden&&
    navigator.onLine!==false&&!useAppLockStore.getState().isLocked&&p.account===account&&!p.error&&p.revision===privacyRevision&&
    s.bootstrapComplete&&s.indexLoadState==="ready"&&!s.isSyncing&&!s.isOperating&&s.indexQueueState==="idle"&&!useSyncStatus.getState().busy;
  };
  const tick=async()=>{
   if(!safe()||runningAccounts.has(account))return;
   if(!useFileStore.getState().files.some(f=>f.trashed&&typeof f.trashedAt==="number"))return;
   runningAccounts.add(account);
   try{
    const now=await serverRecoveryTime(account);
    if(!safe()||!automaticTrashCandidates(useFileStore.getState().files,now,useFolderPrivacy.getState().roots).length)return;
    const channel=await getStorageChannelId(account);
    if(!channel||!safe())return;
    // Reconcile remote restores/changes before irreversible deletion.
    const before=useSyncStatus.getState().lastSuccess;
    await runSyncTickOnce(channel);
    const sync=useSyncStatus.getState();
    if(!safe()||sync.account!==account||sync.error||sync.lastSuccess<=before)return;
    const eligible=()=>automaticTrashCandidates(useFileStore.getState().files,now,useFolderPrivacy.getState().roots);
    const snapshot=eligible().slice(0,100).map(f=>({id:f.id,identity:mutationIdentity(f)}));
    if(!snapshot.length)return;
    const guard=()=>{
     if(!safe())return false;
     const current=new Map(eligible().map(f=>[f.id,mutationIdentity(f)]));
     return snapshot.every(f=>current.get(f.id)===f.identity);
    };
    if(guard())await deleteMultiplePermanently(snapshot.map(f=>f.id),guard);
   }catch(err){logger.warn("[TrashRetention] automatic cleanup deferred",err);}
   finally{runningAccounts.delete(account);}
  };
  void tick();
  const timer=setInterval(()=>void tick(),60000);
  const resume=()=>{if(!document.hidden)void tick();};
  document.addEventListener("visibilitychange",resume);
  window.addEventListener("online",resume);
  return()=>{disposed=true;clearInterval(timer);document.removeEventListener("visibilitychange",resume);window.removeEventListener("online",resume);};
 },[account,session,authenticated,locked,ready,privacyRevision,deleteMultiplePermanently]);
}
const runningAccounts=new Set<string>();

export default function TrashRetention(){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi");
 return <div className="mx-3 mt-3 rounded-xl border border-border bg-card px-3 py-2">
  <p className="text-sm font-semibold">{vi?"Tự dọn sau ":"Auto-delete after "}{TRASH_RETENTION_DAYS}{vi?" ngày":" days"}</p>
  <p className="text-xs text-muted-foreground">{vi?"Tệp đủ điều kiện được xóa vĩnh viễn khi ứng dụng hoạt động và có kết nối. Mục chưa xác minh ngày xóa hoặc cần bảo vệ được giữ lại.":"Eligible files are permanently deleted while the app is active and online. Items with an unknown trash date or requiring protection are retained."}</p>
 </div>;
}
