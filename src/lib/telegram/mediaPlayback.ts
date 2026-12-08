import { cacheAccount, diskCacheAllowed, mediaContentKey, readMediaBlock, writeMediaBlock } from "./mediaDiskCache";
import { getPlatform } from "@/lib/platform";
import { Channel, invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { getClient } from "./client";
import { resolveDownloadSegments } from "./downloader";
import { iteratePipelinedDownloadParts } from "./pipelinedDownload";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { assertMessageAllowed, fileBlocked, useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { createStreamingGate } from "./streamingPolicy";
import { useAutoDownload } from "./autoDownloadPolicy";
import { readAheadWindow } from "./playbackBuffer";
import { canonicalChannelId } from "./peerId";
import type { TeleFile } from "@/lib/types";

const BLOCK=512*1024;
type Request={requestId:string;offset:number;length:number};
type State={file:TeleFile|null;kind:"audio"|"video";url:string|null;loading:boolean;error:boolean;errorMessage?:string;expanded:boolean;playing:boolean;time:number;duration:number;rate:number;volume:number;buffered:number;localComplete:boolean;toggleRequest:number;nativeToken:string|null;ended:boolean;offlineOnly:boolean;offlineKey?:string};
const initial:State={file:null,kind:"audio",url:null,loading:false,error:false,errorMessage:undefined,expanded:false,playing:false,time:0,duration:0,rate:1,volume:1,buffered:0,localComplete:false,toggleRequest:0,nativeToken:null,ended:false,offlineOnly:false};
export const useMediaPlayback=create<State>(()=>initial);
let generation=0;
let active:{token:string;abort:AbortController;account:string;session:string|null;file:TeleFile;native:boolean;diskEnabled:boolean}|null=null;
let queue:Promise<void>=Promise.resolve();
export function streamMime(file:TeleFile):string|null{
 const ext=file.name.split(".").pop()?.toLowerCase();
 const types:Record<string,string>={mp3:"audio/mpeg",m4a:"audio/mp4",aac:"audio/aac",wav:"audio/wav",mp4:"video/mp4",mov:"video/quicktime",m4v:"video/mp4",webm:"video/webm",ogg:"audio/ogg",flac:"audio/flac"};
 return file.mime.startsWith("audio/")||file.mime.startsWith("video/")?file.mime.split(";")[0]:types[ext??""]??null;
}
export function canStreamMedia(file:TeleFile){return isTauriRuntime()&&!file.enc&&Boolean(streamMime(file));}
function allowed(s:NonNullable<typeof active>){
 const auth=useAuthStore.getState();
 if(!auth.isAuthenticated||auth.phoneNumber!==s.account||auth.sessionString!==s.session||fileBlocked(s.file))return false;
 const lock=useAppLockStore.getState();
 if(s.diskEnabled&&!diskCacheAllowed(s.file))return false;
 if(lock.isLocked&&!(s.native&&lock.lockReason==="background"&&useMediaPlayback.getState().nativeToken===s.token))return false;
 try{const files=useFileStore.getState().files;assertMessageAllowed(files,s.file.channelId,s.file.messageId);const current=files.find(f=>f.id===s.file.id);if(current?.enc||current?.trashed)return false;return true;}catch{return false;}
}
function dispose(){const s=active;active=null;if(s){s.abort.abort();if(s.native)void invoke("native_audio_action",{token:s.token,action:"stop"}).catch(()=>{});void invoke("stop_media_stream",{token:s.token}).catch(()=>{});}}
export function closeMedia(){generation++;dispose();useMediaPlayback.setState(initial);}
// Persist content keys only for the same account and file identity; native
// verification remains the authority for whether the bytes actually exist.
function playbackKeyStorage(account:string,file:TeleFile){return "td-play-key:"+cacheAccount(account)+":"+JSON.stringify([canonicalChannelId(file.channelId),file.messageId,file.size,file.uploadedAt,file.hash??""]);}
function lookupPlaybackKey(account:string,file:TeleFile):string|undefined{
 try{
  const saved=localStorage.getItem(playbackKeyStorage(account,file));
  if(saved&&/^[a-f0-9]{64}$/i.test(saved))return saved;
  const queue=JSON.parse(localStorage.getItem("td-prefetch-v1:"+cacheAccount(account))||"null");
  const identity=JSON.stringify([file.channelId,file.messageId,file.size,file.uploadedAt,file.hash??""]);
  const key=queue?.jobs?.[identity]?.key;
  return typeof key==="string"&&/^[a-f0-9]{64}$/i.test(key)?key:undefined;
 }catch{return undefined;}
}
export function playMedia(file:TeleFile,verifiedCacheKey?:string,offlineOnly=false,forceRestart=false){
 const mime=streamMime(file);
 if(!mime||!canStreamMedia(file)||useAppLockStore.getState().isLocked)return false;
 const previous=useMediaPlayback.getState();
 if(!forceRestart&&!offlineOnly&&active&&allowed(active)&&previous.file?.channelId===file.channelId&&previous.file.messageId===file.messageId&&!previous.error){useMediaPlayback.setState({toggleRequest:previous.toggleRequest+1});return true;}
 closeMedia();
 const auth=useAuthStore.getState();
 if(!auth.phoneNumber||!auth.isAuthenticated)return false;
 const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
 const state={token,abort:new AbortController(),account:auth.phoneNumber,session:auth.sessionString,file,native:getPlatform()==="ios"&&mime.startsWith("audio/"),diskEnabled:diskCacheAllowed(file)};
 if(!allowed(state))return false;
 active=state;const version=++generation;
 useMediaPlayback.setState({...initial,file,offlineOnly,offlineKey:verifiedCacheKey,kind:mime.startsWith("video/")?"video":"audio",loading:true,expanded:mime.startsWith("video/")});
 queue=queue.catch(()=>{}).then(async()=>{
  const valid=()=>active===state&&version===generation&&!state.abort.signal.aborted&&allowed(state);
  if(!valid())return;
  try{
   // A fully verified channel cache can start the player without Telegram RPC.
   const networkGate=createStreamingGate(state.account,file.name,file.size,state.abort.signal);
   const candidate=verifiedCacheKey??lookupPlaybackKey(state.account,file);
   let localKey:string|null=null;
   if(candidate&&state.diskEnabled&&file.size>0&&file.size<=16*1024**3){
    const verified=await invoke<Record<string,number>>("verify_media_cache",{account:cacheAccount(state.account),checkpoints:[{key:candidate,total:file.size,limit:file.size}]}).catch(()=>({} as Record<string,number>));
    if(verified[candidate]===file.size){localKey=candidate;try{localStorage.setItem(playbackKeyStorage(state.account,file),candidate);}catch{}}
   }
   if(!valid())return;
   if(!localKey&&offlineOnly)throw Error("Offline cache is incomplete");
   if(!localKey){await networkGate();if(!valid())return;}
   const resolved=localKey?null:await resolveDownloadSegments(file.channelId,file.messageId,{segments:file.segments,beforeMediaRequest:networkGate});
   const total=resolved?resolved.segments.reduce((n,s)=>n+s.size,0):file.size;
   if(!valid())return;
   if(!Number.isSafeInteger(total)||total<=0||resolved?.segments.some(s=>s.size<=0))throw Error("Invalid media length");
   const diskKey=localKey??(resolved?mediaContentKey(file,resolved.segments):null);
   if(diskKey&&state.diskEnabled){try{localStorage.setItem(playbackKeyStorage(state.account,file),diskKey);}catch{}}
   const blocks=new Map<number,Uint8Array>();
   const persisted=new Set<number>();let cacheFull=false;
   const inflight=new Map<number,Promise<Uint8Array>>();
   async function loadBlock(index:number):Promise<Uint8Array>{
    if(!valid())throw Error("Playback closed");
    const cached=blocks.get(index);
    if(cached){blocks.delete(index);blocks.set(index,cached);return cached;}
    const existing=inflight.get(index);if(existing)return existing;
    const task=(async()=>{
     const start=index*BLOCK,end=Math.min(start+BLOCK,total);
     if(diskKey&&diskCacheAllowed(file)){
      const saved=await readMediaBlock(state.account,diskKey,index,end-start);
      if(!valid())throw Error("Playback closed");
      if(saved){persisted.add(index);return saved;}
     }
     if(!resolved)throw Error("Offline cache block missing");
     await networkGate();if(!valid())throw Error("Playback closed");
     const out=new Uint8Array(end-start);let base=0,written=0;
     for(const seg of resolved.segments){
      const a=Math.max(start,base),b=Math.min(end,base+seg.size);
      if(a<b){
       for await(const chunk of iteratePipelinedDownloadParts({client:getClient(),media:seg.media,peer:resolved.peer,messageId:seg.messageId,fileSize:seg.size,startOffset:a-base,endOffset:b-base-1,concurrency:1,signal:state.abort.signal,waitWhilePaused:async()=>{await networkGate();return valid();}})){
        if(!valid())throw Error("Playback closed");
        out.set(chunk,written);written+=chunk.length;
       }
      }
      base+=seg.size;if(base>=end)break;
     }
     if(written!==out.length||!valid())throw Error("Incomplete media block");
     if(diskKey&&diskCacheAllowed(file)){const stored=await writeMediaBlock(state.account,diskKey,index,out,file).catch(()=>false);if(stored)persisted.add(index);else cacheFull=true;}
     if(!valid())throw Error("Playback closed");
     blocks.set(index,out);while(blocks.size>16){const first=blocks.keys().next().value;if(first===undefined)break;blocks.delete(first);}
     return out;
    })();
    inflight.set(index,task);
    try{return await task;}finally{inflight.delete(index);}
   }
   const channel=new Channel<Request>();
   channel.onmessage=async({requestId,offset,length})=>{
    let result=new Uint8Array(0);
    let failure:string|undefined;
    try{
     if(!valid()||!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<1||length>BLOCK||offset+length>total)throw Error("Invalid media range");
     result=new Uint8Array(length);
     let at=0;
     while(at<length){
      const absolute=offset+at,index=Math.floor(absolute/BLOCK),within=absolute%BLOCK;
      const block=await loadBlock(index);const n=Math.min(block.length-within,length-at);if(n<=0)throw Error("Invalid block");
      result.set(block.subarray(within,within+n),at);at+=n;
     }
     if(!valid())result=new Uint8Array(0);
    }catch(err){result=new Uint8Array(0);if(valid())failure=err instanceof Error?err.message:String(err);}
    try{await invoke("respond_media_part",result,{headers:{"x-media-token":token,"x-media-request":requestId}});}catch{/* Session closed */}
    if(failure&&valid()){dispose();useMediaPlayback.setState({error:true,errorMessage:failure,loading:false,playing:false,url:null,nativeToken:null});}
   };
   const useDisk=state.diskEnabled&&diskKey;
   const url=await invoke<string>("start_media_stream",{token,size:total,mime,onPart:channel,cacheAccount:useDisk?cacheAccount(state.account):null,cacheKey:useDisk?diskKey:null});
   if(!valid()){void invoke("stop_media_stream",{token}).catch(()=>{});return;}
   if(state.native){
    const status=await invoke<NativeAudioStatus>("native_audio_action",{token,action:"start",url,title:file.name,value:localKey?1:0});
    if(!valid()){void invoke("native_audio_action",{token,action:"stop"}).catch(()=>{});void invoke("stop_media_stream",{token}).catch(()=>{});return;}
    useMediaPlayback.setState({...status,nativeToken:token,url,localComplete:Boolean(localKey)});
   }else useMediaPlayback.setState({url,loading:true,localComplete:Boolean(localKey)});
   // Only warm the active file, and only on Wi-Fi. A single speculative block
   // at a time yields to decoder requests and stops on pause/close/seek changes.
   if(resolved&&useDisk){
    let warming=false;
    const warm=async()=>{
     const p=useMediaPlayback.getState();
     if(!valid()||document.hidden||warming||cacheFull||inflight.size||(!p.playing&&!p.loading)||useAutoDownload.getState().network!=="wifi"||!diskCacheAllowed(file))return;
     const window=readAheadWindow(total,p.duration,p.time,p.rate,p.kind,BLOCK);if(!window)return;
     let index=window.start;while(index<window.end&&persisted.has(index))index++;
     if(index>=window.end)return;
     warming=true;
     try{await loadBlock(index);}catch{/* Speculative failure must never terminate playback. */}finally{warming=false;}
    };
    const timer=setInterval(()=>void warm(),200);
    state.abort.signal.addEventListener("abort",()=>clearInterval(timer),{once:true});
   }
  }catch(err){if(valid()){dispose();useMediaPlayback.setState({loading:false,error:true,errorMessage:err instanceof Error?err.message:undefined,playing:false});}}
 });
 return true;
}
type NativeAudioStatus=Pick<State,"time"|"duration"|"rate"|"volume"|"buffered"|"playing"|"loading"|"error"|"ended">;
export async function nativeAudioAction(token:string,action:"toggle"|"seek"|"rate"|"volume"|"status",value?:number){
 if(active?.token!==token||!allowed(active))return;
 try{
  const status=await invoke<NativeAudioStatus>("native_audio_action",{token,action,value});
  if(active?.token===token&&useMediaPlayback.getState().nativeToken===token)useMediaPlayback.setState(status);
 }catch{
  if(active?.token===token&&action!=="status")useMediaPlayback.setState({error:true,loading:false});
 }
}
export function watchMediaPrivacy(){
 const check=()=>{if(active&&!allowed(active))closeMedia();};
 const a=useAuthStore.subscribe(check),b=useAppLockStore.subscribe(check),c=useFolderPrivacy.subscribe(check),d=useFileStore.subscribe((n,p)=>{if(n.files!==p.files)check();});
 return()=>{a();b();c();d();closeMedia();};
}
