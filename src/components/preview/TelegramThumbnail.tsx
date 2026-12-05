import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { cacheAccount, diskCacheAllowed } from "@/lib/telegram/mediaDiskCache";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { Film, Image } from "lucide-react";
import { getClient } from "@/lib/telegram/client";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useFileStore } from "@/stores/fileStore";
import { assertMessageAllowed, useFolderPrivacy } from "@/lib/secure/folderPrivacy";

const cache=new Map<string,Blob>();
const pending=new Map<string,Promise<Blob|null>>();
let work=Promise.resolve();
let epoch=0;
export const THUMB_LIMITS=[100,250,500,1024] as const;
export function thumbnailLimit(account:string){try{const n=Number(localStorage.getItem("td-thumb-limit:"+cacheAccount(account)));return n===50?100:THUMB_LIMITS.some(v=>v===n)?n:250;}catch{return 250;}}
export async function setThumbnailLimit(account:string,n:number){if(!THUMB_LIMITS.some(v=>v===n))throw Error("Invalid thumbnail budget");clearTelegramThumbnails();await work.catch(()=>{});await invoke("trim_thumbnail_cache",{account:cacheAccount(account),budget:n*1024**2});localStorage.setItem("td-thumb-limit:"+cacheAccount(account),String(n));}
export async function clearThumbnailDisk(account:string){const session=useAuthStore.getState().sessionString;clearTelegramThumbnails();await work.catch(()=>{});if(useAuthStore.getState().phoneNumber!==account||useAuthStore.getState().sessionString!==session||useAppLockStore.getState().isLocked)throw Error("Session changed");await invoke("clear_thumbnail_cache",{account:cacheAccount(account)});clearTelegramThumbnails();}
export function clearTelegramThumbnails(){epoch++;cache.clear();pending.clear();}
async function thumbnail(account:string,channelId:string,messageId:number):Promise<Blob|null>{
 const key=JSON.stringify([account,channelId,messageId]);
 const session=useAuthStore.getState().sessionString;
 const currentEpoch=epoch;
 const check=()=>{
  if(currentEpoch!==epoch||useAuthStore.getState().phoneNumber!==account||useAuthStore.getState().sessionString!==session||useAppLockStore.getState().isLocked)throw Error("Thumbnail session ended");
  assertMessageAllowed(useFileStore.getState().files,channelId,messageId);
 };
 check();
 const existing=cache.get(key);if(existing){cache.delete(key);cache.set(key,existing);return existing;}
 const same=pending.get(key);if(same)return same;
 const task=work.catch(()=>{}).then(async()=>{
  check();const diskKey=bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([channelId,messageId]))));
  const allowDisk=()=>{const matched=useFileStore.getState().files.find(f=>canonicalChannelId(f.channelId)===canonicalChannelId(channelId)&&(f.messageId===messageId||f.segments?.some(s=>s.messageId===messageId)));return matched?diskCacheAllowed(matched):!useFolderPrivacy.getState().roots.length&&!useFolderPrivacy.getState().error;};
  if(isTauriRuntime()&&allowDisk()){const raw=await invoke<number[]>("read_thumbnail_cache",{account:cacheAccount(account),key:diskKey}).catch(()=>[]);check();if(raw.length>2&&raw.length<=512*1024&&raw[0]===255&&raw[1]===216)return new Blob([Uint8Array.from(raw)],{type:"image/jpeg"});}
  const client=getClient();if(!client.connected)await client.connect();
  const peer=await client.getInputEntity(channelId);const message=(await client.getMessages(peer,{ids:[messageId]}))[0];
  check();if(!message?.media)return null;
  // Only fetch a Telegram thumbnail, never the original full-size video/photo.
  const media=message.media as unknown as {document?:{thumbs?:{type?:string;className?:string;size?:number}[]};photo?:{sizes?:{type?:string;className?:string;size?:number}[]}};
  const sizes=media.document?.thumbs??media.photo?.sizes??[];
  const usable=sizes.filter(x=>x.type&&x.className!=="PhotoSizeEmpty"&&x.className!=="PhotoPathSize"&&x.className!=="PhotoStrippedSize"&&(Number(x.size)||0)<=512*1024);
  if(!usable.length)return null;
  const thumb=sizes.indexOf(usable[usable.length-1]);
  const raw=await client.downloadMedia(message,{thumb});
  check();if(!raw||typeof raw==="string"||!raw.byteLength||raw.byteLength>512*1024)return null;
  const bytes=new Uint8Array(raw);
  // Telegram photo thumbnails are JPEG; reject non-image responses.
  if(bytes[0]!==255||bytes[1]!==216)return null;
  const blob=new Blob([bytes],{type:"image/jpeg"});
  if(isTauriRuntime()&&allowDisk()){await invoke("write_thumbnail_cache",{account:cacheAccount(account),key:diskKey,data:Array.from(bytes),budget:thumbnailLimit(account)*1024**2}).catch(()=>{});check();}
  cache.set(key,blob);while(cache.size>80){const first=cache.keys().next().value;if(first===undefined)break;cache.delete(first);}
  return blob;
 }).catch(()=>null);
 work=task.then(()=>{});
 pending.set(key,task);
 try{return await task;}finally{if(pending.get(key)===task)pending.delete(key);}
}
export default function TelegramThumbnail({account,channelId,messageId,video,compact=false,audio=false}:{account:string;channelId:string;messageId:number;video:boolean;compact?:boolean;audio?:boolean}){
 const ref=useRef<HTMLDivElement>(null);
 const [src,setSrc]=useState<string|null>(null);
 const locked=useAppLockStore(s=>s.isLocked);
 const revision=useFolderPrivacy(s=>s.revision);
 useEffect(()=>{
  setSrc(null);
  if(locked)return;
  let alive=true,url:string|undefined;
  const load=()=>{void thumbnail(account,channelId,messageId).then(blob=>{if(alive&&blob){url=URL.createObjectURL(blob);setSrc(url);}}).catch(()=>{});};
  const observer=typeof IntersectionObserver!=="undefined"?new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){observer?.disconnect();load();}},{rootMargin:"100px"}):null;
  if(observer&&ref.current)observer.observe(ref.current);else load();
  return()=>{alive=false;observer?.disconnect();if(url)URL.revokeObjectURL(url);};
 },[account,channelId,messageId,locked,revision]);
 return <div ref={ref} className={compact?"relative size-full overflow-hidden flex items-center justify-center":"relative aspect-video overflow-hidden rounded-xl bg-muted flex items-center justify-center"}>
  {src&&!locked?<img src={src} alt="" className="w-full h-full object-cover opacity-75"/>:compact||audio?null:video?<Film className="size-9 text-muted-foreground"/>:<Image className="size-9 text-muted-foreground"/>}
 </div>;
}
