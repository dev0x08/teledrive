import { invoke } from "@tauri-apps/api/core";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { canonicalChannelId } from "./peerId";
import { useFolderPrivacy, withinFolder } from "@/lib/secure/folderPrivacy";
import { useFileStore } from "@/stores/fileStore";
import { useAuthStore } from "@/stores/authStore";
import type { TeleFile } from "@/lib/types";

export const MEDIA_BLOCK=512*1024;
export const GIB=1024**3;
const hash=(s:string)=>bytesToHex(sha256(new TextEncoder().encode(s)));
export const cacheAccount=(account:string)=>hash(account);
export const CACHE_BUDGETS=[2,8,16,32,64] as const;
export function mediaBudget(account:string){
 try{const saved=Number(localStorage.getItem("td-media-budget:"+cacheAccount(account)));if(CACHE_BUDGETS.some(v=>v===saved))return saved*GIB;return 16*GIB;}catch{return 16*GIB;}
}
export function setMediaBudget(account:string,gb:number){if(CACHE_BUDGETS.some(v=>v===gb))localStorage.setItem("td-media-budget:"+cacheAccount(account),String(gb));}
export function diskCacheAllowed(file:TeleFile){
 const privacy=useFolderPrivacy.getState();
 if(!isTauriRuntime()||privacy.account!==useAuthStore.getState().phoneNumber||privacy.error||file.enc||file.trashed||privacy.roots.some(r=>withinFolder(file.folderPath,r)))return false;
 return !useFileStore.getState().files.some(f=>canonicalChannelId(f.channelId)===canonicalChannelId(file.channelId)&&(f.messageId===file.messageId||f.segments?.some(s=>s.messageId===file.messageId))&&(f.enc||f.trashed||privacy.roots.some(r=>withinFolder(f.folderPath,r))));
}
export function mediaContentKey(file:TeleFile,segments:ReadonlyArray<{messageId:number;size:number;media:any}>):string|null{
 // Telegram document IDs identify the actual content, including edited messages.
 const docs=segments.map(s=>[s.messageId,s.size,s.media?.document?.id!=null?String(s.media.document.id):s.media?.photo?.id!=null?"photo:"+String(s.media.photo.id):""]);
 if(!docs.length||docs.some(d=>!d[2]))return null;
 return hash(JSON.stringify([canonicalChannelId(file.channelId),file.messageId,docs]));
}
export async function readMediaBlock(account:string,key:string,index:number,expected:number){
 const args={account:cacheAccount(account),key,index,expected};
 try{
  const raw=await invoke<ArrayBuffer|number[]>("read_media_cache",args);
  if(raw instanceof ArrayBuffer||Array.isArray(raw)||ArrayBuffer.isView(raw)){
   const data=raw instanceof ArrayBuffer?new Uint8Array(raw):Uint8Array.from(raw as number[]);
   if(data.length===expected)return data;
   if(data.length===0)return null;
  }
 }catch{/* Older mobile IPC may not deliver a binary response. */}
 try{const data=Uint8Array.from(await invoke<number[]>("read_media_cache_bytes",args));return data.length===expected?data:null;}catch{return null;}
}
export function mediaCacheKind(file:TeleFile):"image"|"audio"|"video"|"other"{
 const mime=(file.mime??"").toLowerCase(),ext=(file.name??"").split('.').pop()?.toLowerCase()??'';
 if(mime.startsWith('image/')||['jpg','jpeg','png','heic','heif','webp','gif','bmp','tiff','avif'].includes(ext))return 'image';
 if(mime.startsWith('video/')||['mp4','mov','mkv','webm','m4v'].includes(ext))return 'video';
 if(mime.startsWith('audio/')||['mp3','m4a','aac','wav','flac','ogg'].includes(ext))return 'audio';
 return 'other';
}
export function isPrefetchMedia(file:TeleFile){return mediaCacheKind(file)!=="other"&&file.size>0&&file.size<=16*GIB&&(mediaCacheKind(file)!=="image"||file.size<=32*1024**2)&&diskCacheAllowed(file);}
export function telegramMediaSize(message:any):number{
 const doc=Number(message?.media?.document?.size??0);
 if(doc>0&&Number.isSafeInteger(doc))return doc;
 const sizes=message?.media?.photo?.sizes;
 if(Array.isArray(sizes)){
  // GramJS selects the largest downloadable photo rendition by default.
  for(const s of [...sizes].reverse()){
   if(s?.className==="PhotoSizeProgressive"){const n=Math.max(0,...(s.sizes??[]).map(Number));if(Number.isSafeInteger(n)&&n>0)return n;}
   if(s?.className==="PhotoSize"){const n=Number(s.size);if(Number.isSafeInteger(n)&&n>0)return n;}
   if(s?.className==="PhotoCachedSize"&&s.bytes?.length)return Number(s.bytes.length);
  }
 }
 const size=Number(message?.file?.size??0);return Number.isSafeInteger(size)&&size>0?size:0;
}
export const mediaCacheSource=(file:TeleFile)=>file.channelId==='me'?'saved':'channel';
export async function writeMediaBlock(account:string,key:string,index:number,data:Uint8Array,file:TeleFile){
 const identity={account:cacheAccount(account),key,index,budget:mediaBudget(account),kind:mediaCacheKind(file),source:mediaCacheSource(file)};
 try{return await invoke<boolean>("write_media_cache",data,{headers:{"x-cache-account":identity.account,"x-cache-key":key,"x-cache-index":String(index),"x-cache-budget":String(identity.budget),"x-cache-kind":identity.kind,"x-cache-source":identity.source}});}
 catch{
  // Some mobile IPC implementations serialize binary bodies as JSON. Use
  // the same validated native writer rather than treating this as disk full.
  return await invoke<boolean>("write_media_cache_bytes",{...identity,data:Array.from(data)});
 }
}
