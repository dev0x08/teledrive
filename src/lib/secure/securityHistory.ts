export const SECURITY_HISTORY_EVENT="td-local-history";
export const SECURITY_RETENTION_DAYS=[0,1,3,7] as const;
export type SecurityRetention=typeof SECURITY_RETENTION_DAYS[number];
export type SecurityDetail={
 method?:"pin"|"passphrase"|"face_id"|"touch_id"|"biometric"|"device_auth"|"device_passcode"|"telegram";
 reason?:"startup"|"background"|"manual"|"idle"|"session_restore"|"new_session";
 attempts?:number;cooldownSec?:number;pinLength?:number;minutes?:number;enabled?:boolean;
};
export type SecurityRecord={id:string;kind:"security";status:string;at:number;detail?:SecurityDetail};
const historyKey=(account:string)=>"td-history-v1:"+account+":security";
const retentionKey=(account:string)=>"td-security-retention-v1:"+account;
const notify=()=>{if(typeof window!=="undefined")window.dispatchEvent(new Event(SECURITY_HISTORY_EVENT));};
export function readSecurityRetention(account:string):SecurityRetention{
 try{const value=Number(localStorage.getItem(retentionKey(account))??"0");return SECURITY_RETENTION_DAYS.find(n=>n===value)??0;}catch{return 0;}
}
export function retainSecurityRecords<T extends {at:number}>(rows:T[],days:SecurityRetention,now=Date.now()):T[]{
 return rows.filter(row=>row&&Number.isFinite(row.at)&&(days===0||row.at>now-days*86400000));
}
export function readSecurityHistory(account:string,now=Date.now()):SecurityRecord[]{
 try{
  const data=JSON.parse(localStorage.getItem(historyKey(account))??"[]");
  if(!Array.isArray(data))return [];
  const kept=retainSecurityRecords<SecurityRecord>(data,readSecurityRetention(account),now);
  if(kept.length!==data.length){try{localStorage.setItem(historyKey(account),JSON.stringify(kept));}catch{/* Hide expired records even if storage is unavailable. */}}
  return kept;
 }catch{return [];}
}
export function setSecurityRetention(account:string,days:SecurityRetention){
 if(!SECURITY_RETENTION_DAYS.includes(days))throw Error("Invalid security retention");
 // Commit only after the user's explicit selection is confirmed.
 localStorage.setItem(retentionKey(account),String(days));
 readSecurityHistory(account);notify();
}
export function pruneSecurityHistory(account:string){
 if(readSecurityRetention(account)===0)return;
 const before=localStorage.getItem(historyKey(account));
 readSecurityHistory(account);
 if(before!==localStorage.getItem(historyKey(account)))notify();
}
export function recordSecurityEvent(account:string|null|undefined,status:string,detail?:SecurityDetail){
 if(!account)return;
 try{
  const row:SecurityRecord={id:crypto.randomUUID(),kind:"security",status,at:Date.now(),...(detail?{detail}:{})};
  localStorage.setItem(historyKey(account),JSON.stringify([row,...readSecurityHistory(account)].slice(0,500)));
  notify();
 }catch{/* Logging never blocks authentication. */}
}
