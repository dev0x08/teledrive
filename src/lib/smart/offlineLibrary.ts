import type {TeleFile} from "@/lib/types";
import {canonicalChannelId} from "@/lib/telegram/peerId";
export type OfflineJob={file:TeleFile;key?:string;done:boolean;paused:boolean;next:number};
export type DiskStatus="ready"|"partial"|"missing"|"unchecked";
export const offlineIdentity=(f:TeleFile)=>JSON.stringify([canonicalChannelId(f.channelId),f.messageId,f.size,f.uploadedAt,f.hash??"",f.segments??[]]);
export function diskStatus(job:OfflineJob,verified:Record<string,number>,pinned:ReadonlySet<string>):DiskStatus{
 if(!job.key||!(job.key in verified))return "unchecked";
 const n=verified[job.key];if(!Number.isSafeInteger(n)||n<0)return "missing";
 if(n===job.file.size&&pinned.has(job.key))return "ready";
 return n>0?"partial":"missing";
}
export function uniqueOfflineJobs(rows:OfflineJob[]){
 const map=new Map<string,OfflineJob>();
 for(const row of rows){const id=offlineIdentity(row.file),old=map.get(id);if(!old||(!old.key&&row.key)||row.next>old.next)map.set(id,row);}
 return [...map.values()];
}
export function filterOfflineJobs(rows:OfflineJob[],query:string,kind:string){
 const q=query.trim().toLowerCase();
 return rows.filter(({file})=>(!q||file.name.toLowerCase().includes(q))&&(!kind||file.mime.toLowerCase().startsWith(kind)));
}
export function safeExportName(name:string){
 const result=name.replace(/[/\\?%*:|"<>\x00-\x1f\x7f]/g,"_").trim().replace(/^\.+/,"").slice(0,180);
 return result||"TeleDrive-file";
}
