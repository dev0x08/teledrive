import { invoke } from "@tauri-apps/api/core";
import { getPlatform } from "@/lib/platform";
import { allowedBytes, plannedBytes, readPolicy, refreshNetwork, useAutoDownload, type MediaKind, type NetworkKind, type Policy } from "./autoDownloadPolicy";
import { logger } from "@/lib/logger";
import { toast } from "sonner";
import i18n from "@/i18n";
import { reconcilePrefetchCheckpoint } from "./prefetchCheckpoint";
import { createPrefetchPauseStore } from "./prefetchPause";
import { create } from "zustand";
import { useEffect } from "react";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { useFileStore } from "@/stores/fileStore";
import { getClient } from "./client";
import { loadBrowserCache } from "./channelBrowserCache";
import { canonicalChannelId } from "./peerId";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { resolveDownloadSegments } from "./downloader";
import { iteratePipelinedDownloadParts } from "./pipelinedDownload";
import { useMediaPlayback } from "./mediaPlayback";
import { cacheAccount, mediaCacheKind, mediaCacheSource, isPrefetchMedia, diskCacheAllowed, mediaBudget, mediaContentKey, MEDIA_BLOCK, readMediaBlock, writeMediaBlock } from "./mediaDiskCache";
import { assertMessageAllowed, useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import type { TeleFile } from "@/lib/types";

const kind=(f:TeleFile):MediaKind=>{const k=mediaCacheKind(f);return k==='other'?'audio':k;};
type Job={file:TeleFile;limit:number;next:number;done:boolean;key?:string;manualFull?:boolean;evicted?:boolean;refill?:boolean;paused?:boolean};
type Queue={jobs:Record<string,Job>;fullSources:string[]};
const empty=():Queue=>({jobs:{},fullSources:[]});
const storage=(account:string)=>"td-prefetch-v1:"+cacheAccount(account);
// Keep a volatile copy if WebKit's localStorage quota is exhausted by a large
// channel. Native blocks remain authoritative and are reverified on restart.
let volatileQueue:{account:string;q:Queue}|null=null;
function read(account:string):Queue{
 if(volatileQueue?.account===account)return {jobs:{...volatileQueue.q.jobs},fullSources:[...volatileQueue.q.fullSources]};
 try{const raw=JSON.parse(localStorage.getItem(storage(account))||"null");return raw&&raw.jobs&&typeof raw.jobs==="object"&&Array.isArray(raw.fullSources)?raw:empty();}catch{return empty();}
}
function cacheableBytes(bytes:number,size:number){
 return bytes>=size?size:Math.floor(bytes/MEDIA_BLOCK)*MEDIA_BLOCK;
}
function reconcile(account:string,q:Queue){
 const policy=readPolicy(account),budget=mediaBudget(account);
 for(const j of Object.values(q.jobs)){j.manualFull=Boolean(j.manualFull||q.fullSources.includes("*")||q.fullSources.includes(j.file.channelId));j.limit=cacheableBytes(Math.min(budget,plannedBytes(policy,kind(j.file),j.file.size,j.manualFull)),j.file.size);j.done=j.next>=j.limit;}
 return q;
}
function save(account:string,q:Queue){
 try{localStorage.setItem(storage(account),JSON.stringify(q));if(volatileQueue?.account===account)volatileQueue=null;}
 catch(error){if(volatileQueue?.account!==account)logger.warn("[MediaPrefetch] Queue persistence unavailable; retaining active queue in memory",error);volatileQueue={account,q:{jobs:{...q.jobs},fullSources:[...q.fullSources]}};}
}
const id=(f:TeleFile)=>JSON.stringify([f.channelId,f.messageId,f.size,f.uploadedAt,f.hash??""]);
type Status={running:boolean;files:number;finished:number;cached:number;planned:number;blocked:boolean;paused:boolean;pauseSaved:boolean;networkEligible:boolean};
const initial:Status={running:false,files:0,finished:0,cached:0,planned:0,blocked:false,paused:false,pauseSaved:true,networkEligible:false};
export const useMediaPrefetch=create<Status>(()=>initial);
const pauseStore=createPrefetchPauseStore(()=>localStorage,account=>"td-prefetch-paused:"+cacheAccount(account));
let pauseAccount:string|null=null;
let paused=false;
function restorePause(account:string|null){
 if(pauseAccount===account)return;
 pauseAccount=account;
 paused=account?pauseStore.read(account):false;
 useMediaPrefetch.setState({paused,pauseSaved:true});
}
function setPaused(value:boolean){
 const account=useAuthStore.getState().phoneNumber;
 if(!account)return;
 restorePause(account);
 paused=value;
 const pauseSaved=pauseStore.write(account,value);
 if(!pauseSaved)logger.warn("[MediaPrefetch] Could not persist pause preference");
 useMediaPrefetch.setState({paused,pauseSaved});
}
const retryAt=new Map<string,number>();
const retryDelay=new Map<string,number>();
function deferJob(k:string){const delay=Math.min(300000,(retryDelay.get(k)??2500)*2);retryDelay.set(k,delay);retryAt.set(k,Date.now()+delay);}
function clearRetries(){retryAt.clear();retryDelay.clear();}
let maintaining=false;
let verifyRequested=true;
let lastVerified=0;
let nextVerification=0;
let activeJob:Promise<void>|null=null;
let running:AbortController|null=null;
let runningFile:string|null=null;
let backgroundPermit=false;
type LongBatch={account:string;session:string|null;targets:Map<string,number>;progress:Map<string,number>;total:number;granted:boolean;ready:Promise<boolean>};
let longBatch:LongBatch|null=null;
let longEnding:Promise<unknown>|null=null;
const backgroundAllowed=()=>document.hidden&&(backgroundPermit||Boolean(longBatch?.granted))&&getPlatform()==="ios";
function endLong(success=false){
 const batch=longBatch;if(!batch)return;
 longBatch=null;
 const end=batch.ready.then(()=>invoke("media_background_task",{action:success?"longComplete":"longEnd"})).catch(()=>{});
 longEnding=end;void end.finally(()=>{if(longEnding===end)longEnding=null;});
}
function beginLong(account:string,files:TeleFile[]){
 if(getPlatform()!=="ios"||document.hidden||longBatch||longEnding||useAppLockStore.getState().isLocked)return;
 const targets=new Map(files.map(f=>[id(f),f.size]));
 const total=[...targets.values()].reduce((n,v)=>n+v,0);
 if(!Number.isSafeInteger(total)||total<=0)return;
 const batch:LongBatch={account,session:useAuthStore.getState().sessionString,targets,progress:new Map(),total,granted:false,ready:Promise.resolve(false)};
 longBatch=batch;
 batch.ready=invoke<boolean>("media_background_task",{action:"longBegin",total}).catch(()=>false).then(ok=>{batch.granted=ok;if(!ok&&longBatch===batch)longBatch=null;return ok;});
}
async function checkLong(){
 const batch=longBatch;if(!batch)return true;
 if(!await batch.ready||longBatch!==batch)return !document.hidden;
 const allowed=await invoke<boolean>("media_background_task",{action:"longStatus"}).catch(()=>false);
 if(longBatch!==batch)return false;
 if(allowed)return true;
 // User cancellation or system expiration: persist blocks and require an explicit resume.
 endLong();setPaused(true);running?.abort();return false;
}
function reportLong(job:Job,next:number){
 const batch=longBatch;if(!batch?.granted||!batch.targets.has(id(job.file)))return;
 const k=id(job.file);batch.progress.set(k,Math.max(batch.progress.get(k)??0,Math.min(next,batch.targets.get(k)!)));
 const done=[...batch.progress.values()].reduce((n,v)=>n+v,0);
 if(done>=batch.total){endLong(true);return;}
 void invoke("media_background_task",{action:"longProgress",done,total:batch.total}).catch(()=>{});
}
function lockAllowsActive(){const lock=useAppLockStore.getState();return !lock.isLocked||(backgroundAllowed()&&lock.lockReason==="background");}
function update(account:string,q=read(account)){
 if(useAuthStore.getState().phoneNumber!==account)return;
 const jobs=Object.values(reconcile(account,q).jobs).filter(j=>j.limit>0&&!j.evicted&&isPrefetchMedia(j.file));
 const policy=readPolicy(account),network=useAutoDownload.getState().network;
 const networkEligible=jobs.some(j=>!j.paused&&j.next<networkCap(policy,network,j));
 useMediaPrefetch.setState({networkEligible,files:jobs.length,finished:jobs.filter(j=>j.done).length,cached:jobs.reduce((n,j)=>n+Math.min(j.next,j.limit),0),planned:jobs.reduce((n,j)=>n+j.limit,0)});
}
function networkCap(policy:Policy,network:NetworkKind,job:Job,limit=job.limit){
 return cacheableBytes(Math.min(limit,allowedBytes(policy,network,kind(job.file),job.file.size,job.manualFull)),job.file.size);
}
export function enqueueMedia(account:string,source:string,files:TeleFile[],full=false){
 if(maintaining||useAuthStore.getState().phoneNumber!==account||!source)return;
 restorePause(account);
 const q=read(account);
 if(full&&!q.fullSources.includes(source))q.fullSources.push(source);
 const all=q.fullSources.includes(source)||q.fullSources.includes("*");
 // Queue eligible scanned media; the cache budget controls disk usage.
 const eligible=files.filter(isPrefetchMedia).sort((a,b)=>b.uploadedAt-a.uploadedAt);
 const policy=readPolicy(account);
 for(const file of eligible){
  const k=id(file),old=q.jobs[k],manualFull=Boolean(old?.manualFull||all||q.fullSources.includes(file.channelId));
  const limit=plannedBytes(policy,kind(file),file.size,manualFull);
  q.jobs[k]={file,limit,next:old?.next??0,done:(old?.next??0)>=limit,key:old?.key,manualFull,evicted:full?false:old?.evicted,refill:full||old?.refill,paused:old?.paused};
 }
 // Preserve checkpoints and intentional eviction markers for small images too.
 // Removing them here would requeue already processed photos on every visit.
 save(account,q);update(account,q);verifyRequested=true;if(full&&policy.wifi.enabled){clearRetries();setPaused(false);useMediaPrefetch.setState({blocked:false});if(useAutoDownload.getState().network==="wifi")beginLong(account,eligible.filter(f=>f.size<=mediaBudget(account)&&allowedBytes(policy,"wifi",kind(f),f.size,true)>0));}void tick();
}
// Read queue identities once for the visible page; native verification, not job.done,
 // is the authority for actual on-disk completion.
export function channelCacheJobs(account:string){
 if(useAuthStore.getState().phoneNumber!==account)return new Map<string,{key?:string;paused:boolean;active:boolean}>();
 return new Map(Object.entries(read(account).jobs).map(([k,j])=>[k,{key:j.key,paused:Boolean(j.paused||j.evicted),active:runningFile===k}]));
}
export const channelCacheJobId=id;
export function setChannelCachePaused(account:string,file:TeleFile,value:boolean){
 if(useAuthStore.getState().phoneNumber!==account||!diskCacheAllowed(file))return;
 const q=read(account),k=id(file),j=q.jobs[k];if(!j)return;
 q.jobs[k]={...j,paused:value,...(!value?{evicted:false,refill:true}:{})};
 save(account,q);update(account,q);
 if(value&&runningFile===k){endLong();running?.abort();}
 if(!value){retryAt.delete(k);retryDelay.delete(k);void tick();}
}
export async function removeChannelFileCache(account:string,file:TeleFile,key:string){
 if(maintaining||useAuthStore.getState().phoneNumber!==account||!diskCacheAllowed(file))throw Error("Cache unavailable");
 maintaining=true;endLong();running?.abort();
 try{
  await activeJob?.catch(()=>{});
  if(useAuthStore.getState().phoneNumber!==account||useAppLockStore.getState().isLocked||!diskCacheAllowed(file))throw Error("Session changed");
  await invoke("remove_media_cache",{account:cacheAccount(account),kinds:[],savedDays:null,channelDays:null,keys:[key]});
  const q=read(account),k=id(file);
  for(const [jobId,j] of Object.entries(q.jobs))if(jobId===k||j.key===key)q.jobs[jobId]={...j,next:0,done:false,evicted:true,refill:false,paused:true};
  save(account,q);update(account,q);
 }finally{maintaining=false;verifyRequested=true;}
}
export function pauseMediaPrefetch(){setPaused(true);endLong();running?.abort();}
export function resumeMediaPrefetch(){setPaused(false);verifyRequested=true;nextVerification=0;clearRetries();useMediaPrefetch.setState({blocked:false});void tick();}
export async function resetMediaPrefetch(account:string){pauseMediaPrefetch();await activeJob?.catch(()=>{});localStorage.removeItem("td-media-full:"+cacheAccount(account));save(account,empty());update(account);useMediaPrefetch.setState({blocked:false});}
export const RETENTION_DAYS=[0,1,3,7,30,90] as const;
export type CacheRetention={saved:number;channel:number};
const retentionKey=(account:string)=>"td-cache-retention:"+cacheAccount(account);
export function readCacheRetention(account:string):CacheRetention{
 const d={saved:0,channel:0};try{const p=JSON.parse(localStorage.getItem(retentionKey(account))||"null");for(const k of ["saved","channel"] as const)if(RETENTION_DAYS.some(v=>v===p?.[k]))d[k]=p[k];}catch{}return d;
}
export function saveCacheRetention(account:string,value:CacheRetention){localStorage.setItem(retentionKey(account),JSON.stringify(value));lastPrune=0;}
export async function labelKnownCache(account:string){
 const labels=Object.values(read(account).jobs).flatMap(j=>j.key?[{key:j.key,kind:mediaCacheKind(j.file),source:mediaCacheSource(j.file)}]:[]);
 if(labels.length)await invoke("label_media_cache",{account:cacheAccount(account),labels:labels.slice(0,5000)});
}
export async function removeCachedMedia(account:string,kinds:string[],retention?:CacheRetention){
 const session=useAuthStore.getState().sessionString;
 const canRemove=()=>{
  const auth=useAuthStore.getState();
  return auth.phoneNumber===account&&auth.sessionString===session&&!useAppLockStore.getState().isLocked&&
   (typeof document==="undefined"||!document.hidden);
 };
 if(maintaining||!canRemove())throw Error("Cache unavailable");
 maintaining=true;endLong();
 running?.abort();
 try{
  await activeJob?.catch(()=>{});
  if(!canRemove())throw Error("Cache unavailable");
  await labelKnownCache(account);
  // FIX: Revalidate the session and lock after waiting for maintenance work.
  if(!canRemove())throw Error("Cache unavailable");
  const removed=await invoke<string[]>("remove_media_cache",{account:cacheAccount(account),kinds,savedDays:retention?.saved??null,channelDays:retention?.channel??null});
  const keys=new Set(removed),q=read(account);
  // Preserve the deletion across automatic queue restores. An explicit download can refill it.
  for(const j of Object.values(q.jobs)){
   if((j.key&&keys.has(j.key))||kinds.includes(mediaCacheKind(j.file))){
    Object.assign(j,{next:0,done:false,evicted:true,refill:false});
   }
  }
  save(account,q);
  if(canRemove())useMediaPrefetch.setState({blocked:false});
 }finally{maintaining=false;verifyRequested=true;if(canRemove())update(account); }
}
let lastPruneAccount="",lastPrune=0;
async function pruneIfDue(){
 const account=useAuthStore.getState().phoneNumber;
 if(!account||document.hidden||useAppLockStore.getState().isLocked||useMediaPlayback.getState().file||maintaining)return;
 if(lastPruneAccount===account&&Date.now()-lastPrune<3600000)return;
 const r=readCacheRetention(account);
 lastPruneAccount=account;lastPrune=Date.now();
 if(r.saved||r.channel)try{await removeCachedMedia(account,[],r);}catch{lastPrune=0;}
}
type Checkpoint={key:string;total:number;limit:number};
async function verifyCheckpoints(account:string,session:string|null){
 const q=read(account);
 const jobs=Object.entries(q.jobs).filter(([,j])=>j.key&&j.next>0&&!j.evicted&&isPrefetchMedia(j.file));
 for(let i=0;i<jobs.length;i+=100){
  const batch=jobs.slice(i,i+100);
  const checkpoints:Checkpoint[]=batch.map(([,j])=>({key:j.key!,total:j.file.size,limit:Math.min(j.next,j.file.size)}));
  const verified=await invoke<Record<string,number>>("verify_media_cache",{account:cacheAccount(account),checkpoints});
  if(maintaining||document.hidden||useAppLockStore.getState().isLocked||useAuthStore.getState().phoneNumber!==account||useAuthStore.getState().sessionString!==session)return false;
  const latest=read(account);let changed=false;
  for(const [id,j] of batch){
   const current=latest.jobs[id],n=verified[j.key!];
   if(current&&current.key===j.key&&current.next===j.next){const patch=reconcilePrefetchCheckpoint(current,n);if(patch){Object.assign(current,patch);changed=true;}}
  }
  if(changed){save(account,latest);update(account,latest);}
 }
 return true;
}
function tick(){
 if(activeJob)return activeJob;
 const task=runTick();activeJob=task;
 void task.finally(()=>{if(activeJob===task)activeJob=null;}).catch(()=>{});
 return task;
}
async function runTick(){
 const auth=useAuthStore.getState(),account=auth.phoneNumber,session=auth.sessionString;
 restorePause(account);
 if(maintaining||running||paused||!account||!auth.isAuthenticated||(document.hidden&&!backgroundAllowed())||!lockAllowsActive()||!useFileStore.getState().bootstrapComplete)return;
 if(!await checkLong())return;
 const player=useMediaPlayback.getState();if(player.file&&player.loading)return;
 const network=await refreshNetwork();
 if(maintaining||useAuthStore.getState().sessionString!==session||useAuthStore.getState().phoneNumber!==account||paused||(document.hidden&&!backgroundAllowed()))return;
 if(network!=="wifi"&&network!=="cellular"){update(account);return;}
 if(!readPolicy(account)[network].enabled){update(account);return;}
 if(!document.hidden&&!useAppLockStore.getState().isLocked&&Date.now()>=nextVerification&&(verifyRequested||Date.now()-lastVerified>300000)){
  verifyRequested=false;
  try{if(!await verifyCheckpoints(account,session)){verifyRequested=true;return;}lastVerified=Date.now();}
  catch(error){verifyRequested=true;nextVerification=Date.now()+30000;logger.warn("[MediaPrefetch] Checkpoint verification deferred",error);}
 }
 if(maintaining||paused||(document.hidden&&!backgroundAllowed())||!lockAllowsActive()||useAuthStore.getState().phoneNumber!==account||useAuthStore.getState().sessionString!==session||useMediaPlayback.getState().loading)return;
 const q=reconcile(account,read(account));
 update(account,q);
 const cap=(j:Job)=>networkCap(readPolicy(account),useAutoDownload.getState().network,j,Math.min(j.limit,mediaBudget(account)));
 const batch=longBatch;
 if(batch&&(batch.account!==account||batch.session!==session)){endLong();return;}
 if(batch){
  for(const [k,target] of batch.targets){const j=q.jobs[k];if(j&&!j.evicted&&j.next>=target)reportLong(j,target);}
 }
 const currentBatch=longBatch;
 if(document.hidden&&!currentBatch?.granted)return;
 const job=Object.values(q.jobs).find(j=>!j.evicted&&!j.paused&&(retryAt.get(id(j.file))??0)<=Date.now()&&j.next<cap(j)&&isPrefetchMedia(j.file)&&(!currentBatch||currentBatch.targets.has(id(j.file))));
 if(!job){if(currentBatch){endLong();}const waiting=Object.values(q.jobs).some(j=>!j.evicted&&!j.paused&&j.next<cap(j)&&(retryAt.get(id(j.file))??0)>Date.now());useMediaPrefetch.setState({blocked:waiting});return;}
 const controller=new AbortController();running=controller;runningFile=id(job.file);useMediaPrefetch.setState({running:true,blocked:false});
 let pinnedKey:string|null=null;
 let leaseStarted=false;
 const valid=()=>!paused&&!maintaining&&!controller.signal.aborted&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&useAuthStore.getState().isAuthenticated&&lockAllowsActive()&&(!document.hidden||backgroundAllowed())&&useAutoDownload.getState().network===network&&cap(job)>0&&diskCacheAllowed(job.file)&&!useMediaPlayback.getState().loading;
 try{
  if(getPlatform()==="ios"&&!document.hidden&&!longBatch?.granted){leaseStarted=await invoke<boolean>("media_background_task",{action:"begin"}).catch(()=>false);backgroundPermit=leaseStarted;}
  if(!valid())return;
  assertMessageAllowed(useFileStore.getState().files,job.file.channelId,job.file.messageId);
  const {peer,segments}=await resolveDownloadSegments(job.file.channelId,job.file.messageId,{segments:job.file.segments});
  const total=segments.reduce((n,s)=>n+s.size,0),key=mediaContentKey(job.file,segments);
  if(!valid())return;
  if(!key||total<=0||total!==job.file.size||segments.some(s=>s.size<=0))throw Error("Media identity changed");
  // Reuse already cached blocks (including blocks written just before interruption).
  const end=Math.min(cap(job),total);
  if(end>mediaBudget(account)){deferJob(id(job.file));endLong();useMediaPrefetch.setState({blocked:true});return;}
  await invoke("pin_media_prefetch",{account:cacheAccount(account),key,active:true});pinnedKey=key;
  if(!valid())return;
  const checked=await invoke<Record<string,number>>("verify_media_cache",{account:cacheAccount(account),checkpoints:[{key,total,limit:end}]});
  if(!valid())return;
  const prefix=checked[key];
  if(!Number.isSafeInteger(prefix)||prefix < -1||prefix>end)throw Error("Invalid cache checkpoint response");
  if(prefix===-1&&!job.refill){const latest=read(account);const current=latest.jobs[id(job.file)];if(current){latest.jobs[id(job.file)]={...current,key,next:0,done:false,evicted:true};save(account,latest);update(account,latest);}return;}
  let start=Math.max(0,prefix);
  const checkpoint=()=>{const latest=read(account),current=latest.jobs[id(job.file)];if(!current)return false;latest.jobs[id(job.file)]={...current,key,next:start,done:start>=current.limit,refill:start>=end?false:current.refill};save(account,latest);update(account,latest);reportLong(job,start);return true;};
  if(!checkpoint())return;
  const leaseValid=async()=>{if(longBatch&&!await checkLong())return false;return !document.hidden||Boolean(longBatch?.granted)||(backgroundAllowed()&&await invoke<boolean>("media_background_task",{action:"status"}).catch(()=>false));};
  while(start<end&&valid()){
   if(!await leaseValid()){controller.abort();return;}
   await refreshNetwork();if(!valid()||start>=cap(job))return;
   const index=Math.floor(start/MEDIA_BLOCK),offset=index*MEDIA_BLOCK,length=Math.min(MEDIA_BLOCK,total-offset);
   if(offset+length>cap(job))return;
   if(!await readMediaBlock(account,key,index,length)){
    if(!valid())return;
    const out=new Uint8Array(length);let base=0,written=0;
    for(const seg of segments){
     const a=Math.max(offset,base),b=Math.min(offset+length,base+seg.size);
     if(a<b)for await(const chunk of iteratePipelinedDownloadParts({client:getClient(),media:seg.media,peer,messageId:seg.messageId,fileSize:seg.size,startOffset:a-base,endOffset:b-base-1,concurrency:1,signal:controller.signal,requireChunkedPhoto:true})){
      if(!valid())return;out.set(chunk,written);written+=chunk.length;
     }
     base+=seg.size;if(base>=offset+length)break;
    }
    if(!valid()||!await leaseValid()||!valid())return;
    if(written!==length)throw Error("Incomplete media block");
    if(!await writeMediaBlock(account,key,index,out,job.file)){deferJob(id(job.file));endLong();useMediaPrefetch.setState({blocked:true});return;}
   }
   if(!valid())return;
   start=Math.min(end,offset+length);
   // Avoid rewriting the whole queue for every 512 KiB block.
   if((document.hidden||start% (4*1024*1024)===0||start===end)&&!checkpoint())return;
   if(start===end){retryAt.delete(id(job.file));retryDelay.delete(id(job.file));}
  }
 }catch(error){if(valid()){logger.warn("[MediaPrefetch] Job deferred",error);deferJob(id(job.file));endLong();useMediaPrefetch.setState({blocked:true});}}
 finally{backgroundPermit=false;if(leaseStarted)await invoke("media_background_task",{action:"end"}).catch(()=>{});if(pinnedKey)await invoke("pin_media_prefetch",{account:cacheAccount(account),key:pinnedKey,active:false}).catch(()=>{});if(running===controller){running=null;runningFile=null;}if(useAuthStore.getState().phoneNumber===account)useMediaPrefetch.setState({running:false});}
}
// Restore the last scanned source into the automatic queue on startup, even
// when the user opens Storage instead of returning to the channel browser.
async function seedCachedSource(account:string,session:string|null){
 const valid=()=>useAuthStore.getState().isAuthenticated&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&!useAppLockStore.getState().isLocked&&useFileStore.getState().bootstrapComplete;
 if(!valid())return false;
 const cache=await loadBrowserCache(account);
 if(!valid())return false;
 const privacy=useFolderPrivacy.getState();if(privacy.error)return false;
 const source=cache.selected;if(!source)return true;
 const scan=cache.scans[source];if(!scan?.entries.length)return true;
 const files=useFileStore.getState().files;
 const known=new Map(files.map(f=>[canonicalChannelId(f.channelId)+":"+f.messageId,f]));
 const storageChannel=useEncryptionStore.getState().activeChannelId;
 const indexReady=useFileStore.getState().indexLoadState==="ready";
 const candidates:TeleFile[]=[];
 const vaultIds=new Set(cache.channels.filter(c=>c.title==="TeleDrive Private Vault").map(c=>canonicalChannelId(c.id)));
 for(const e of scan.entries){
  if(vaultIds.has(canonicalChannelId(e.channelId)))continue;
  const f=known.get(canonicalChannelId(e.channelId)+":"+e.id);
  if(e.managed&&!f)continue;
  if(privacy.roots.length&&(!storageChannel||(canonicalChannelId(storageChannel)===canonicalChannelId(e.channelId)&&(!indexReady||!f))))continue;
  const candidate:TeleFile=f??{id:"cache-"+cacheAccount(account)+"-"+e.channelId+"-"+e.id,channelId:e.channelId,messageId:e.id,name:e.name,mime:e.kind,size:e.size,folderPath:"/",uploadedAt:e.date*1000};
  if(isPrefetchMedia(candidate))candidates.push(candidate);
 }
 if(!valid()||useFolderPrivacy.getState().revision!==privacy.revision||privacy.account!==account)return false;
 if(candidates.length)enqueueMedia(account,source,candidates);
 return true;
}
export function useMediaPrefetchWorker(){
 useEffect(()=>{
  let seeded=false,seeding=false,disposed=false;
  const seed=()=>{const auth=useAuthStore.getState();if(disposed||seeded||seeding||!auth.phoneNumber||!auth.isAuthenticated||!useFileStore.getState().bootstrapComplete||useAppLockStore.getState().isLocked)return;const account=auth.phoneNumber,session=auth.sessionString;seeding=true;void seedCachedSource(account,session).then(ok=>{if(!disposed&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session)seeded=ok;}).catch(error=>{logger.warn("[MediaPrefetch] Could not restore source",error);}).finally(()=>{seeding=false;});};
  const refresh=()=>{const account=useAuthStore.getState().phoneNumber;restorePause(account);if(account)update(account);seed();void tick();};
  const timer=setInterval(()=>{seed();void refreshNetwork();void tick().catch(error=>logger.warn("[MediaPrefetch] Worker retry",error));void pruneIfDue();},1500);
  const policyWatch=useAutoDownload.subscribe((n,p)=>{if(n.network!==p.network||n.revision!==p.revision){clearRetries();endLong();running?.abort();const account=useAuthStore.getState().phoneNumber;if(account){update(account);if(n.network==="cellular"&&readPolicy(account).cellular.enabled&&(p.network!=="cellular"||n.revision!==p.revision)&&useMediaPrefetch.getState().networkEligible&&!document.hidden)toast.warning(i18n.t("drive:channels.cellularWarning"),{id:"media-cellular-warning",duration:7000});}void tick();}});
  const a=useAuthStore.subscribe((n,p)=>{if(n.phoneNumber!==p.phoneNumber||n.sessionString!==p.sessionString){endLong();running?.abort();clearRetries();if(volatileQueue?.account!==n.phoneNumber)volatileQueue=null;seeded=false;pauseAccount=null;verifyRequested=true;lastVerified=0;nextVerification=0;useMediaPrefetch.setState(initial);restorePause(n.phoneNumber);refresh();}});
  const b=useAppLockStore.subscribe(n=>{if(n.isLocked&&!(n.lockReason==="background"&&(backgroundPermit||longBatch?.granted))){endLong();running?.abort();}else if(!n.isLocked){verifyRequested=true;void tick();}});
  const c=useFolderPrivacy.subscribe((n,p)=>{if(n.account!==p.account||n.error!==p.error||n.roots.join("\n")!==p.roots.join("\n")){seeded=false;endLong();running?.abort();}else if(n.revision!==p.revision&&!backgroundAllowed()){seeded=false;running?.abort();seed();}});
  const d=useMediaPlayback.subscribe((n,p)=>{if(n.loading&&!p.loading)running?.abort();else if(!n.loading&&p.loading)void tick();});
  const visibility=()=>{if(document.hidden){if(!backgroundPermit&&!longBatch?.granted)running?.abort();}else{if(useAppLockStore.getState().isLocked)running?.abort();verifyRequested=true;refresh();}};
  document.addEventListener("visibilitychange",visibility);window.addEventListener("online",refresh);refresh();
  return()=>{disposed=true;clearInterval(timer);endLong();running?.abort();policyWatch();a();b();c();d();document.removeEventListener("visibilitychange",visibility);window.removeEventListener("online",refresh);};
 },[]);
}
