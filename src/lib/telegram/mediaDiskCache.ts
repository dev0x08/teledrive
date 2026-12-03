import { invoke } from "@tauri-apps/api/core";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { canonicalChannelId } from "./peerId";
import { useFolderPrivacy, withinFolder } from "@/lib/secure/folderPrivacy";
import { useFileStore } from "@/stores/fileStore";
import type { TeleFile } from "@/lib/types";

export const MEDIA_BLOCK=512*1024;
export const GIB=1024**3;
const hash=(s:string)=>bytesToHex(sha256(new TextEncoder().encode(s)));
export const cacheAccount=(account:string)=>hash(account);
export const CACHE_BUDGETS=[2,8,16,32,64] as const;
export function mediaBudget(account:string){
 try{const saved=Number(localStorage.getItem("td-media-budget:"+cacheAccount(account)));if(CACHE_BUDGETS.some(v=>v===saved))return saved*GIB;return localStorage.getItem("td-media-full:"+cacheAccount(account))==="1"?64*GIB:16*GIB;}catch{return 16*GIB;}
}
export function setMediaBudget(account:string,gb:number){if(CACHE_BUDGETS.some(v=>v===gb))localStorage.setItem("td-media-budget:"+cacheAccount(account),String(gb));}
export function enableFullMediaCache(account:string){localStorage.setItem("td-media-full:"+cacheAccount(account),"1");}
export function diskCacheAllowed(file:TeleFile){
 const privacy=useFolderPrivacy.getState();
 if(!isTauriRuntime()||privacy.error||file.enc||file.trashed||privacy.roots.some(r=>withinFolder(file.folderPath,r)))return false;
 return !useFileStore.getState().files.some(f=>canonicalChannelId(f.channelId)===canonicalChannelId(file.channelId)&&(f.messageId===file.messageId||f.segments?.some(s=>s.messageId===file.messageId))&&(f.enc||f.trashed||privacy.roots.some(r=>withinFolder(f.folderPath,r))));
}
export function mediaContentKey(file:TeleFile,segments:ReadonlyArray<{messageId:number;size:number;media:any}>):string|null{
 // Telegram document IDs identify the actual content, including edited messages.
 const docs=segments.map(s=>[s.messageId,s.size,String(s.media?.document?.id??"")]);
 if(!docs.length||docs.some(d=>!d[2]))return null;
 return hash(JSON.stringify([canonicalChannelId(file.channelId),file.messageId,docs]));
}
export async function readMediaBlock(account:string,key:string,index:number,expected:number){
 try{const raw=await invoke<ArrayBuffer|number[]>("read_media_cache",{account:cacheAccount(account),key,index,expected});const data=raw instanceof ArrayBuffer?new Uint8Array(raw):Uint8Array.from(raw);return data.length===expected?data:null;}catch{return null;}
}
export function mediaCacheKind(file:TeleFile):"audio"|"video"|"other"{
 const mime=file.mime.toLowerCase(),ext=file.name.split('.').pop()?.toLowerCase()??'';
 if(mime.startsWith('video/')||['mp4','mov','mkv','webm','m4v'].includes(ext))return 'video';
 if(mime.startsWith('audio/')||['mp3','m4a','aac','wav','flac','ogg'].includes(ext))return 'audio';
 return 'other';
}
export const mediaCacheSource=(file:TeleFile)=>file.channelId==='me'?'saved':'channel';
export async function writeMediaBlock(account:string,key:string,index:number,data:Uint8Array,file:TeleFile){
 try{return await invoke<boolean>("write_media_cache",data,{headers:{"x-cache-account":cacheAccount(account),"x-cache-key":key,"x-cache-index":String(index),"x-cache-budget":String(mediaBudget(account)),"x-cache-kind":mediaCacheKind(file),"x-cache-source":mediaCacheSource(file)}});}catch{return false;}
}
