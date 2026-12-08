import {useEffect,useMemo,useState} from "react";
import {useTranslation} from "react-i18next";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFileStore} from "@/stores/fileStore";
import {useFolderPrivacy} from "@/lib/secure/folderPrivacy";
import {cacheAccount} from "@/lib/telegram/mediaDiskCache";
import {serverRecoveryTime} from "@/lib/secure/recoveryDelay";
import {useFileActions} from "@/hooks/useFileActions";
import {useConfirmAction} from "@/components/ui/use-confirm-action";
import {Button} from "@/components/ui/button";
import {expiredTrash,RETENTION,mutationIdentity,type RetentionDays} from "@/lib/smart/fileManagement";
import {toast} from "sonner";
const key=(a:string)=>"td-trash-retention:"+cacheAccount(a);
function read(a:string):RetentionDays{try{const n=Number(localStorage.getItem(key(a)));return RETENTION.find(v=>v===n)??0;}catch{return 0;}}
export default function TrashRetention(){const account=useAuthStore(s=>s.phoneNumber);return account?<Retention key={account} account={account}/>:null;}
function Retention({account}:{account:string}){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const session=useAuthStore(s=>s.sessionString),locked=useAppLockStore(s=>s.isLocked),files=useFileStore(s=>s.files),ready=useFileStore(s=>s.indexLoadState==="ready"),privacy=useFolderPrivacy();
 const [days,setDays]=useState(()=>read(account)),[now,setNow]=useState<number|null>(null),[checking,setChecking]=useState(false);
 const confirm=useConfirmAction(),{deleteMultiplePermanently}=useFileActions();
 const safe=()=>{const a=useAuthStore.getState(),p=useFolderPrivacy.getState(),s=useFileStore.getState();return a.isAuthenticated&&a.phoneNumber===account&&a.sessionString===session&&!document.hidden&&!useAppLockStore.getState().isLocked&&p.account===account&&!p.error&&s.indexLoadState==="ready"&&s.bootstrapComplete;};
 useEffect(()=>{let alive=true,busy=false;const tick=async()=>{if(!days||!safe()||busy)return;busy=true;setChecking(true);try{const t=await serverRecoveryTime(account);if(alive&&safe())setNow(t);}catch{if(alive)setNow(null);}finally{busy=false;if(alive)setChecking(false);}};setNow(null);void tick();const timer=setInterval(()=>void tick(),60000);const show=()=>{if(document.hidden)setNow(null);else void tick();};document.addEventListener("visibilitychange",show);return()=>{alive=false;clearInterval(timer);document.removeEventListener("visibilitychange",show);};},[account,session,days,locked,ready,privacy.revision]);
 const expired=useMemo(()=>now!==null&&ready&&!locked&&privacy.account===account&&!privacy.error?expiredTrash(files,days,now,privacy.roots):[],[now,ready,locked,privacy,account,files,days]);
 const review=expired.slice(0,100);
 const remove=()=>{const snapshot=review.map(f=>({id:f.id,identity:mutationIdentity(f)}));if(!snapshot.length||!safe())return;confirm.request({title:l("Xóa vĩnh viễn tệp quá hạn","Permanently delete expired files"),description:l("Không thể hoàn tác: ","Cannot be undone: ")+review.map(f=>f.name).join(", "),label:l("Xóa vĩnh viễn","Delete permanently"),run:async()=>{const time=await serverRecoveryTime(account);const guard=()=>{if(!safe()||read(account)!==days)return false;const candidates=expiredTrash(useFileStore.getState().files,days,time,useFolderPrivacy.getState().roots);return snapshot.every(x=>candidates.some(f=>f.id===x.id&&mutationIdentity(f)===x.identity));};if(!guard())throw Error("Trash selection changed");await deleteMultiplePermanently(snapshot.map(x=>x.id),guard);}});};
 if(locked)return null;
 return <div className="mx-3 mt-3 rounded-2xl border bg-card p-3 space-y-2"><div className="flex items-center gap-2 justify-between"><h2 className="text-sm font-semibold">{l("Thời hạn thùng rác","Trash retention")}</h2><select className="rounded-xl border bg-background p-2 text-sm" value={days} onChange={e=>{if(!safe())return;const n=RETENTION.find(v=>v===Number(e.target.value));if(n===undefined)return;try{localStorage.setItem(key(account),String(n));setDays(n);}catch{toast.error(l("Không lưu được","Could not save"));}}}>{RETENTION.map(n=><option key={n} value={n}>{n?n+" "+l("ngày","days"):l("Tắt","Off")}</option>)}</select></div><p className="text-xs text-muted-foreground">{l("Tự kiểm tra quá hạn theo giờ Telegram khi mở ứng dụng. Chỉ xóa vĩnh viễn sau xác nhận; tệp cũ không có ngày vào thùng rác được giữ nguyên.","Checks expiration using Telegram time while open. Permanent deletion requires confirmation. Legacy items without a trash date are retained.")}</p>{days>0&&<><p className="text-sm">{checking?l("Đang kiểm tra…","Checking…"):now===null?l("Chưa xác minh giờ Telegram","Telegram time unavailable"):expired.length+" "+l("tệp quá hạn","expired files")}</p>{review.length>0&&<><div className="max-h-32 overflow-auto text-xs">{review.map(f=><div key={f.id} className="py-1 break-all">{f.name}</div>)}</div><Button variant="destructive" size="sm" disabled={confirm.busy||checking} onClick={remove}>{l("Xem xét xóa","Review deletion")} ({review.length})</Button></>}</>}{confirm.dialog}</div>;
}
