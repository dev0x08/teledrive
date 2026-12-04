import { create } from "zustand";
import { useEffect } from "react";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { getClient } from "./client";
import { useFileStore } from "@/stores/fileStore";
import { useSyncStatus } from "@/lib/sync/remoteSync";

export type TelegramProfile={id:string;name:string;username:string;phone:string;premium:boolean;avatar:string|null};
export const useTelegramProfile=create<{account:string|null;profile:TelegramProfile|null;loading:boolean}>(()=>({account:null,profile:null,loading:false}));
let generation=0;
let active:Promise<void>|null=null;
let fetchedAt=0;
export function clearTelegramProfile(){
 generation++;active=null;fetchedAt=0;
 const url=useTelegramProfile.getState().profile?.avatar;if(url)URL.revokeObjectURL(url);
 useTelegramProfile.setState({account:null,profile:null,loading:false});
}
export async function refreshTelegramProfile(force=false):Promise<void>{
 const auth=useAuthStore.getState();
 if(!auth.isAuthenticated||!auth.phoneNumber||useAppLockStore.getState().isLocked||document.hidden)return;
 if(useTelegramProfile.getState().account!==auth.phoneNumber){clearTelegramProfile();useTelegramProfile.setState({account:auth.phoneNumber});}
 if(active)return active;
 if(!force&&Date.now()-fetchedAt<600000)return;
 const token=generation;
 const valid=()=>token===generation&&useAuthStore.getState().sessionString===auth.sessionString&&useAuthStore.getState().phoneNumber===auth.phoneNumber&&!useAppLockStore.getState().isLocked;
 const task=(async()=>{
  useTelegramProfile.setState({loading:true});
  try{
   const client=getClient();if(!client.connected)return;
   const self=await client.getMe() as unknown as {id?:{toString():string};firstName?:string;lastName?:string;username?:string;phone?:string;premium?:boolean;photo?:unknown};
   if(!valid()||!self.id)return;
   const previous=useTelegramProfile.getState().profile;
   const name=[self.firstName,self.lastName].filter(Boolean).join(" ").trim();
   const next:TelegramProfile={id:self.id.toString(),name,username:self.username??"",phone:self.phone?"+"+self.phone.replace(/^\+/,""):auth.phoneNumber!,premium:self.premium===true,avatar:previous?.avatar??null};
   useTelegramProfile.setState({profile:next});fetchedAt=Date.now();
   try{
    const photo=await client.downloadProfilePhoto("me",{isBig:false});
    if(!valid())return;
    if(photo instanceof Uint8Array&&photo.byteLength>0&&photo.byteLength<=1024*1024){
     const copy=new Uint8Array(photo);
     const url=URL.createObjectURL(new Blob([copy],{type:"image/jpeg"}));
     if(next.avatar)URL.revokeObjectURL(next.avatar);
     useTelegramProfile.setState({profile:{...next,avatar:url}});
    }else if(next.avatar){URL.revokeObjectURL(next.avatar);useTelegramProfile.setState({profile:{...next,avatar:null}});}
   }catch{/* Existing avatar remains available on transient errors. */}
  }catch{/* Profile lookup must not interrupt the drive. */}
  finally{if(valid())useTelegramProfile.setState({loading:false});}
 })();
 active=task;
 try{await task;}finally{if(active===task)active=null;}
}
export function useTelegramProfileLifecycle(){
 useEffect(()=>{
  const refresh=()=>{if(useFileStore.getState().bootstrapComplete)void refreshTelegramProfile();};
  const auth=useAuthStore.subscribe((n,p)=>{if(n.phoneNumber!==p.phoneNumber||n.sessionString!==p.sessionString||n.isAuthenticated!==p.isAuthenticated){clearTelegramProfile();}});
  const files=useFileStore.subscribe((n,p)=>{if(n.bootstrapComplete&&!p.bootstrapComplete)refresh();});
  const sync=useSyncStatus.subscribe((n,p)=>{if(n.lastSuccess!==p.lastSuccess&&n.account===useAuthStore.getState().phoneNumber)void refreshTelegramProfile(true);});
  const lock=useAppLockStore.subscribe((n,p)=>{if(n.isLocked&&!p.isLocked){generation++;active=null;useTelegramProfile.setState({loading:false});}else if(!n.isLocked&&p.isLocked)refresh();});
  document.addEventListener("visibilitychange",refresh);window.addEventListener("online",refresh);refresh();
  return()=>{auth();files();sync();lock();document.removeEventListener("visibilitychange",refresh);window.removeEventListener("online",refresh);clearTelegramProfile();};
 },[]);
}
