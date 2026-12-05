import { invoke } from "@tauri-apps/api/core";
import { getPlatform } from "@/lib/platform";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { cacheAccount } from "@/lib/telegram/mediaDiskCache";
import { refreshNetwork } from "@/lib/telegram/autoDownloadPolicy";
import type { WalkedFile } from "./walker";
export const PHOTO_ROOT="/__td_ios_photos__/Photos";
export const VIDEO_ROOT="/__td_ios_photos__/Videos";
export const isPhotoRoot=(p:string)=>p===PHOTO_ROOT||p===VIDEO_ROOT;
export const isPhotoResource=(p:string)=>p.startsWith(PHOTO_ROOT+"/")||p.startsWith(VIDEO_ROOT+"/");
export const isIOSBackup=()=>isTauriRuntime()&&getPlatform()==="ios";
export type PhotoPermission="authorized"|"limited"|"notDetermined"|"denied";
export function iosBackupSession(){
 const state=useAuthStore.getState();
 if(!state.isAuthenticated||!state.phoneNumber||!state.sessionString||useAppLockStore.getState().isLocked)throw Error("Backup requires an unlocked signed-in account");
 const account=cacheAccount(state.phoneNumber),session=state.sessionString;
 const valid=()=>{const now=useAuthStore.getState();return now.isAuthenticated&&now.phoneNumber===state.phoneNumber&&now.sessionString===session&&!useAppLockStore.getState().isLocked;};
 const call=<T>(op:string,extra:Record<string,unknown>={})=>invoke<T>("ios_backup_action",{request:{account,op,...extra}});
 return {account,valid,call};
}
export async function requireBackupWifi(){
 if(await refreshNetwork()!=="wifi")throw Error("Backup requires Wi-Fi");
}
export async function pickIOSBackupFolder(){
 const s=iosBackupSession();const result=await s.call<{path?:string;cancelled?:boolean}>("pick");
 if(!s.valid())throw Error("Backup account changed");
 return result.path??null;
}
export async function photoPermission(request=false){
 const s=iosBackupSession(),result=await s.call<{permission:PhotoPermission}>("permission",{request});
 if(!s.valid())throw Error("Backup account changed");return result.permission;
}
export async function forgetIOSBackupFolder(path:string){const s=iosBackupSession();await s.call("forget",{path});}
export type IOSBackupLease=Awaited<ReturnType<typeof openIOSBackupLease>>;
export async function openIOSBackupLease(paths:string[]){
 const s=iosBackupSession();await requireBackupWifi();if(!s.valid())throw Error("Backup account changed");
 await s.call("begin",{paths});
 try{
  if(!s.valid())throw Error("Backup account changed");
  const inventory=paths.some(isPhotoRoot)?await s.call<{files:WalkedFile[];permission:PhotoPermission}>("inventory"):{files:[] as WalkedFile[],permission:"authorized" as PhotoPermission};
  if(!s.valid())throw Error("Backup account changed");
  return {...s,...inventory,
   async materialize(file:WalkedFile){await requireBackupWifi();if(!s.valid())throw Error("Backup account changed");const f=await s.call<{path:string;size:number}>(isPhotoResource(file.absPath)?"export":"exportFolder",{path:file.absPath,size:file.size,mtimeMs:Math.trunc(file.mtimeMs)});if(!s.valid()){await s.call("release",{path:f.path});throw Error("Backup account changed");}return f;},
   async release(path:string){await s.call("release",{path});},
   async close(){await s.call("end");}
  };
 }catch(e){await s.call("end").catch(()=>{});throw e;}
}

type SourceConfig={paths:string[];excludes:string[]};
function pendingKey(phone:string){return "td-ios-backup-pending:"+cacheAccount(phone);}
function sourceSignature(config:SourceConfig){return JSON.stringify([[...config.paths].sort(),[...config.excludes].sort()]);}
export function setPendingIOSBackup(phone:string,config:SourceConfig){
 localStorage.setItem(pendingKey(phone),JSON.stringify({signature:sourceSignature(config),at:Date.now()}));
}
export function clearPendingIOSBackup(phone:string){localStorage.removeItem(pendingKey(phone));}
export function hasPendingIOSBackup(phone:string,config:SourceConfig,now=Date.now()){
 try{const raw=JSON.parse(localStorage.getItem(pendingKey(phone))??"null");return raw?.signature===sourceSignature(config)&&Number.isFinite(raw.at)&&now-raw.at>=30000;}catch{return false;}
}
export function shouldRetryIOSBackup(error:string|null|undefined){
 return !!error&&/backup requires wi-fi|backup paused|backup verification interrupted|backup session changed|backup interrupted|client.*(timed out|unreachable)|network|connection|timeout/i.test(error);
}

export function iosBackupDeviceName(){
 const key="td-ios-backup-device-v1";
 let id=localStorage.getItem(key);
 if(!id||!/^[a-f0-9]{24}$/.test(id)){
  id=Array.from(crypto.getRandomValues(new Uint8Array(12)),x=>x.toString(16).padStart(2,"0")).join("");
  localStorage.setItem(key,id);
 }
 return "iPhone-"+id;
}
