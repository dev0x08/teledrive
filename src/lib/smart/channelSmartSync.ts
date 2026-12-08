import {useEffect} from "react";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFileStore} from "@/stores/fileStore";
import {useFolderPrivacy} from "@/lib/secure/folderPrivacy";
import {useEncryptionStore} from "@/lib/secure/e2ee";
import {loadPrivateVault} from "@/lib/secure/privateVaultStorage";
import {loadBrowserCache} from "@/lib/telegram/channelBrowserCache";
import {canonicalChannelId} from "@/lib/telegram/peerId";
import {ensureConnected} from "@/lib/telegram/client";
import {refreshNetwork} from "@/lib/telegram/autoDownloadPolicy";
import {telegramMediaSize,isPrefetchMedia} from "@/lib/telegram/mediaDiskCache";
import {enqueueSmartMedia,useMediaPrefetch} from "@/lib/telegram/mediaPrefetch";
import {readSmartPolicy} from "./syncPolicy";
import type {TeleFile} from "@/lib/types";
import {isTauriRuntime} from "@/lib/runtime/bridge";

export function safeExternalChannel(peer:string,storage:string|null,vault:string|undefined,title:string|undefined){
 if(peer==="me")return true;
 return /^-100\d+$/.test(peer)&&!!title&&!/^teledrive(?:$|[\s_-])/i.test(title.trim())&&(!storage||canonicalChannelId(storage)!==peer)&&(!vault||canonicalChannelId(vault)!==peer);
}
export function externalMedia(m:any,peer:string):TeleFile|null{
 const caption=typeof m.message==="string"?m.message:"";
 if(/^(?:tdv1:|teledrive[_:-]|\{\s*"teledrive_)/i.test(caption))return null;
 const doc=m.media?.document,photo=m.media?.photo,id=Number(m.id),size=telegramMediaSize(m);
 if((!doc&&!photo)||!Number.isSafeInteger(id)||id<=0||size<=0)return null;
 const name=doc?.attributes?.find((a:any)=>typeof a.fileName==="string")?.fileName??(photo?"photo-"+id+".jpg":"file-"+id);
 if(/\.tde$/i.test(name))return null;
 return {id:"smart-"+peer+"-"+id,channelId:peer,messageId:id,name,mime:doc?.mimeType??(photo?"image/jpeg":"application/octet-stream"),size,folderPath:"/",uploadedAt:Number(m.date||0)*1000};
}
export function useChannelSmartSync(){
 useEffect(()=>{
 let alive=true,busy=false,lastAccount="",position=0;
 const tick=async()=>{
  const a=useAuthStore.getState(),account=a.phoneNumber,session=a.sessionString;
  const safe=()=>alive&&!!account&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&useAuthStore.getState().isAuthenticated&&!document.hidden&&!useAppLockStore.getState().isLocked&&useFileStore.getState().indexLoadState==="ready"&&useFolderPrivacy.getState().account===account&&!useFolderPrivacy.getState().error&&!useMediaPrefetch.getState().paused;
  if(!isTauriRuntime()||!account||!safe()||busy)return;
  const policy=readSmartPolicy(account);if(!policy.channels.length)return;
  busy=true;
  try{
   if(await refreshNetwork()!=="wifi"||!safe())return;
   const [cache,vault]=await Promise.all([loadBrowserCache(account),loadPrivateVault(account)]);if(!safe())return;
   if(lastAccount!==account){lastAccount=account;position=0;}
   const storage=useEncryptionStore.getState().activeChannelId;
   const sources=policy.channels.filter(id=>safeExternalChannel(id,storage,vault?.cloudChannel,cache.channels.find(c=>c.id===id)?.title));
   if(!sources.length)return;
   const peer=sources[position++%sources.length];
   const client=await ensureConnected();if(!safe())return;
   // Re-check live title, not merely cached metadata. Never poll the internal vault.
   if(peer!=="me"){const entity=await client.getEntity(peer);if(!safe()||!safeExternalChannel(peer,storage,vault?.cloudChannel,"title" in entity?String(entity.title):undefined))return;}
   const messages=await client.getMessages(peer,{limit:100});
   if(!safe()||!readSmartPolicy(account).channels.includes(peer)||await refreshNetwork()!=="wifi"||!safe())return;
   const indexed=useFileStore.getState().files;
   const known=new Set(indexed.filter(f=>canonicalChannelId(f.channelId)===peer).flatMap(f=>[f.messageId,...(f.segments??[]).map(s=>s.messageId)]));
   const media=messages.map(m=>externalMedia(m,peer)).filter((f):f is TeleFile=>!!f&&!known.has(f.messageId)&&isPrefetchMedia(f));
   enqueueSmartMedia(account,peer,media);
  }catch{/* No retry storm; the next foreground interval will retry. */}finally{busy=false;}
 };
 const timer=setInterval(()=>void tick(),60000);const show=()=>{if(!document.hidden)void tick();};
 document.addEventListener("visibilitychange",show);window.addEventListener("online",show);window.addEventListener("td-smart-policy",show);void tick();
 return()=>{alive=false;clearInterval(timer);document.removeEventListener("visibilitychange",show);window.removeEventListener("online",show);window.removeEventListener("td-smart-policy",show);};
 },[]);
}
