import {useEffect} from "react";
import {Api} from "telegram";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {ensureConnected} from "@/lib/telegram/client";
import {cacheAccount} from "@/lib/telegram/mediaDiskCache";
import {readSecurityHistory} from "@/lib/secure/securityHistory";
import {sha256} from "@noble/hashes/sha256";
import {bytesToHex} from "@noble/hashes/utils";
import {toast} from "sonner";
import i18n from "@/i18n";
const key=(account:string)=>"td-security-monitor:"+cacheAccount(account);
export function securityAlertsEnabled(account:string){try{return localStorage.getItem(key(account))==="1";}catch{return false;}}
export function setSecurityAlerts(account:string,on:boolean){localStorage.setItem(key(account),on?"1":"0");}
export function newSessionIds(previous:string[],current:string[]){const known=new Set(previous);return current.filter(id=>!known.has(id));}
export function failedAttemptCluster(rows:{status:string;at:number;id:string}[],now=Date.now()){
 const failures=rows.filter(r=>["failed","bioFailed","recoveryFailed"].includes(r.status)&&r.at<=now&&r.at>=now-600000);
 return failures.length>=5?failures[0]?.id:undefined;
}
export function useSecurityMonitor(){
 useEffect(()=>{
 let alive=true,busy=false,last=0,lastAccount="";
 const tick=async()=>{
  const a=useAuthStore.getState(),account=a.phoneNumber,session=a.sessionString;
  if(!account||!a.isAuthenticated||document.hidden||useAppLockStore.getState().isLocked||!securityAlertsEnabled(account)||busy)return;
  const valid=()=>alive&&!document.hidden&&!useAppLockStore.getState().isLocked&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&securityAlertsEnabled(account);
  const vi=i18n.language.startsWith("vi"),storage=key(account);
  try{
   const cluster=failedAttemptCluster(readSecurityHistory(account));
   if(cluster&&localStorage.getItem(storage+":failure")!==cluster){localStorage.setItem(storage+":failure",cluster);toast.warning(vi?"Phát hiện nhiều lần mở khóa thất bại gần đây":"Multiple recent failed unlock attempts");}
  }catch{/* Logging must not block authentication. */}
  if(lastAccount===account&&performance.now()-last<300000)return;
  lastAccount=account;last=performance.now();busy=true;
  try{
   const client=await ensureConnected();if(!valid())return;
   const res=await client.invoke(new Api.account.GetAuthorizations());if(!valid())return;
   // Store hashed authorization identities only, never IP, auth token or device details.
   const ids=res.authorizations.map(a=>bytesToHex(sha256(new TextEncoder().encode(String(a.hash))))).sort();
   const raw=localStorage.getItem(storage+":sessions"),previous=raw===null?null:JSON.parse(raw);
   localStorage.setItem(storage+":sessions",JSON.stringify(ids));
   if(Array.isArray(previous)&&newSessionIds(previous,ids).length)toast.warning(vi?"Phát hiện phiên Telegram mới. Kiểm tra Trung tâm bảo mật.":"New Telegram session detected. Review the security center.");
  }catch{/* Offline or Telegram error: no false alert. */}finally{busy=false;}
 };
 const timer=setInterval(()=>void tick(),30000);const show=()=>{if(!document.hidden)void tick();};
 document.addEventListener("visibilitychange",show);void tick();
 return()=>{alive=false;clearInterval(timer);document.removeEventListener("visibilitychange",show);};
 },[]);
}
