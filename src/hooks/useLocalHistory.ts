import i18n from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import { useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import { captureTransferDetails, historyMetadataAllowed, type TransferFileDetails } from "@/lib/transfer/historyMetadata";
import { useAuthStore } from "@/stores/authStore";
import { readSecurityHistory,pruneSecurityHistory,type SecurityDetail } from "@/lib/secure/securityHistory";
import { useFileStore } from "@/stores/fileStore";
import { useTransferStore } from "@/stores/transferStore";
import { invoke } from "@tauri-apps/api/core";
export type LocalRecord = { id:string; kind:string; status:string; at:number; size?:number; detail?:SecurityDetail } & TransferFileDetails;
const eventName="td-local-history";
const key=(account:string,category:string)=>"td-history-v1:"+account+":"+category;
export function readHistory(account:string, category:string):LocalRecord[]{
 if(category==="security")return readSecurityHistory(account);
 try{const data=JSON.parse(localStorage.getItem(key(account,category))||"[]");return Array.isArray(data)?data:[];}catch{return [];}
}
function record(account:string,category:string,row:LocalRecord){
 try{const rows=readHistory(account,category);if(rows.some(r=>r.id===row.id&&r.status===row.status))return;
 localStorage.setItem(key(account,category),JSON.stringify([row,...rows].slice(0,500)));
 window.dispatchEvent(new Event(eventName));}catch{/* Never interrupt authentication or transfer. */}
}
export function clearHistory(account:string,category:string){localStorage.removeItem(key(account,category));window.dispatchEvent(new Event(eventName));}
export function useLocalHistory(category:string){
 const account=useAuthStore(s=>s.phoneNumber);const privacy=useFolderPrivacy();
 const [snapshot,setSnapshot]=useState<{account:string|null;category:string;rows:LocalRecord[]}>({account:null,category:"",rows:[]});
 useEffect(()=>{const refresh=()=>setSnapshot({account,category,rows:account?readHistory(account,category):[]});refresh();window.addEventListener(eventName,refresh);return()=>window.removeEventListener(eventName,refresh);},[account,category]);
 return useMemo(()=>{
  if(snapshot.account!==account||snapshot.category!==category)return [];
  if(category!=="transfer")return snapshot.rows;
  return snapshot.rows.map(row=>{
   if(!row.name&&!row.mime)return row;
   if(privacy.account===account&&historyMetadataAllowed(row.historyFolders,privacy))return row;
   const {name:_name,mime:_mime,historyFolders:_folders,...safe}=row;
   return {...safe,hiddenName:true};
  });
 },[snapshot,account,category,privacy]);
}
export function useHistoryRecorder(){
 useEffect(()=>{
 const account=()=>useAuthStore.getState().phoneNumber;
 const prune=()=>{const a=account();if(a)try{pruneSecurityHistory(a);}catch{/* Storage unavailable. */}};
 const resume=()=>{if(!document.hidden)prune();};
 prune();const timer=setInterval(resume,60000);document.addEventListener("visibilitychange",resume);window.addEventListener("focus",resume);
 const unsubAuth=useAuthStore.subscribe((next,prev)=>{
 if(next.isAuthenticated&&(!prev.isAuthenticated||next.phoneNumber!==prev.phoneNumber))prune();
 if(!next.isAuthenticated&&prev.isAuthenticated&&prev.phoneNumber){
 useFileStore.getState().clearQueue();
 for(const item of useTransferStore.getState().downloads){ if(["downloading","saving","paused"].includes(item.status)) void import("@/lib/telegram/downloader").then(m=>m.cancelDownload(item.id)).catch(()=>{}); }
 }
 });
 const owners=new Map<string,string>();
 const transfer=(kind:string,items:ReadonlyArray<{id:string;status:string;size:number;name?:string;mime?:string;file?:{type?:string};folderPath?:string;historyFolders?:string[]}>,previous:ReadonlyArray<{id:string;status:string}>)=>{
 const a=account();const old=new Map(previous.map(i=>[i.id,i.status]));
 const currentIds=new Set(items.map(i=>i.id));
 for(const p of previous)if(!currentIds.has(p.id))owners.delete(kind+":"+p.id);
 for(const item of items){
 const id=kind+":"+item.id;
 if(!owners.has(id)&&a&&!old.has(item.id))owners.set(id,a);
 if(!["done","error","cancelled"].includes(item.status)||old.get(item.id)===item.status)continue;
 const owner=owners.get(id);if(!owner)continue;
 const privacy=useFolderPrivacy.getState();
 const folders=kind==="upload"?[item.folderPath??"/"]:item.historyFolders;
 const details=owner===a&&privacy.account===owner?captureTransferDetails(item.name,item.mime||item.file?.type,folders,privacy):{hiddenName:true};
 record(owner,"transfer",{id,kind,status:item.status,at:Date.now(),size:item.size,...details});
 try { if(item.status==="done"&&owner===a)void invoke("notify_transfer_complete",{upload:kind==="upload",vietnamese:i18n.language.startsWith("vi")}).catch(()=>{}); } catch {/* Storage may be unavailable. */}
 }
 };
 const unsubUpload=useFileStore.subscribe((n,p)=>{if(n.uploadQueue!==p.uploadQueue)transfer("upload",n.uploadQueue,p.uploadQueue);});
 const unsubDownload=useTransferStore.subscribe((n,p)=>{if(n.downloads!==p.downloads)transfer("download",n.downloads,p.downloads);});
 return()=>{unsubAuth();unsubUpload();unsubDownload();clearInterval(timer);document.removeEventListener("visibilitychange",resume);window.removeEventListener("focus",resume);};
 },[]);
}
