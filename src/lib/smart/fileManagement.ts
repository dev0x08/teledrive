import type {TeleFile} from "@/lib/types";
import {isFolderEntry,withinFolder,fullFolderPath} from "@/lib/secure/folderPrivacy";
import {isBackupItem} from "@/lib/backup/visibility";
import {canonicalChannelId} from "@/lib/telegram/peerId";
import {getFileMessageIds} from "@/lib/files/segmentHelpers";
export const RETENTION=[0,7,15,30] as const;
export type RetentionDays=typeof RETENTION[number];
export const DAY=86400000;
export const TRASH_RETENTION_DAYS=30 as const;
export function fileKind(f:TeleFile):"image"|"audio"|"video"|"archive"|"document"|"other"{
 const mime=f.mime.toLowerCase(),ext=f.name.split(".").pop()?.toLowerCase()??"";
 if(mime.startsWith("image/")||/^(jpg|jpeg|png|heic|webp|gif|avif)$/.test(ext))return "image";
 if(mime.startsWith("audio/")||/^(mp3|m4a|aac|flac|wav|ogg)$/.test(ext))return "audio";
 if(mime.startsWith("video/")||/^(mp4|mov|mkv|webm|avi)$/.test(ext))return "video";
 if(/^(zip|rar|7z|tar|gz|tgz|bz2|xz)$/.test(ext)||/zip|compressed|archive/.test(mime))return "archive";
 if(mime.startsWith("text/")||/pdf|document|sheet|presentation|msword/.test(mime)||/^(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv|md|rtf|odt|epub)$/.test(ext))return "document";
 return "other";
}
export function manageable(f:TeleFile,roots:string[]){return !f.enc&&!f.versionOf&&!isBackupItem(f)&&!roots.some(r=>withinFolder(f.folderPath,r))&&!isFolderEntry(f)&&f.messageId>0;}
export function expiredTrash(files:TeleFile[],days:RetentionDays,now:number,roots:string[]){
 if(!days||!Number.isFinite(now))return [];
 const refs=new Map<string,number>(),versions=new Set(files.flatMap(f=>f.versionOf?[f.versionOf]:[]));
 for(const f of files)for(const id of new Set(getFileMessageIds(f))){const k=canonicalChannelId(f.channelId)+":"+id;refs.set(k,(refs.get(k)??0)+1);}
 return files.filter(f=>f.trashed&&manageable(f,roots)&&!f.starred&&!versions.has(f.id)&&typeof f.trashedAt==="number"&&Number.isSafeInteger(f.trashedAt)&&f.trashedAt>0&&f.trashedAt<=now-days*DAY&&getFileMessageIds(f).every(id=>refs.get(canonicalChannelId(f.channelId)+":"+id)===1));
}
// Preserve the existing conservative expiry rules. Empty folders may be
// removed only after every descendant has been removed, never recursively
// purging a newer or restored child as a side effect.
export function automaticTrashCandidates(files:TeleFile[],now:number,roots:string[]){
 if(!Number.isFinite(now))return [];
 const eligible=expiredTrash(files,TRASH_RETENTION_DAYS,now,roots);
 const folders=files.filter(f=>{
  if(!isFolderEntry(f)||!f.trashed||f.starred||f.enc||f.versionOf||isBackupItem(f)||
   !Number.isSafeInteger(f.trashedAt)||!f.trashedAt||f.trashedAt<=0||f.trashedAt>now-TRASH_RETENTION_DAYS*DAY||
   getFileMessageIds(f).length||files.some(x=>x.versionOf===f.id))return false;
  const path=fullFolderPath(f);
  return !roots.some(r=>withinFolder(path,r)||withinFolder(r,path))&&
   !files.some(x=>x.id!==f.id&&withinFolder(x.folderPath,path));
 });
 return [...eligible,...folders];
}
export type RenameMode="number"|"prefix"|"replace";
export type RenameSpec={mode:RenameMode;text:string;replacement:string;start:number};
export type RenameRow={id:string;oldName:string;name:string;folderPath:string;identity:string};
export const mutationIdentity=(f:TeleFile)=>JSON.stringify([f.id,f.channelId,f.messageId,f.name,f.folderPath,f.size,f.hash??null,f.segments??[],f.enc??null,!!f.trashed,f.trashedAt??null,!!f.starred,f.versionOf??null]);
const validName=(name:string)=>name.trim()===name&&name.length>0&&name.length<=200&&name!=="."&&name!==".."&&!/[/\\\x00-\x1f\x7f]/.test(name);
const nameKey=(folder:string,name:string)=>JSON.stringify([folder,name.normalize("NFC").toLocaleLowerCase("en-US")]);
export function planRename(all:TeleFile[],ids:string[],spec:RenameSpec,roots:string[]):RenameRow[]{
 if(!ids.length||ids.length>100||new Set(ids).size!==ids.length||!Number.isSafeInteger(spec.start)||spec.start<1||spec.start>999999)throw Error("Invalid selection");
 if(spec.mode==="replace"&&!spec.text)throw Error("Missing search");
 if(spec.mode!=="replace"&&!spec.text.trim())throw Error("Missing name");
 const selected=new Set(ids),occupied=new Set(all.filter(f=>!selected.has(f.id)).map(f=>nameKey(f.folderPath,f.name)));
 return ids.map((id,i)=>{const f=all.find(x=>x.id===id);if(!f||f.trashed||!manageable(f,roots))throw Error("File unavailable");
  const dot=f.name.lastIndexOf("."),stem=dot>0?f.name.slice(0,dot):f.name,ext=dot>0?f.name.slice(dot):"";
  const name=spec.mode==="number"?spec.text.trim()+"_"+String(spec.start+i).padStart(3,"0")+ext:spec.mode==="prefix"?spec.text+f.name:stem.split(spec.text).join(spec.replacement)+ext;
  if(!validName(name))throw Error("Invalid file name");
  const k=nameKey(f.folderPath,name);if(occupied.has(k))throw Error("Duplicate destination name");occupied.add(k);
  return {id,oldName:f.name,name,folderPath:f.folderPath,identity:mutationIdentity(f)};
 });
}
export function fileStats(files:TeleFile[],roots:string[]){
 const categories:Record<ReturnType<typeof fileKind>,{count:number;bytes:number}>={image:{count:0,bytes:0},audio:{count:0,bytes:0},video:{count:0,bytes:0},archive:{count:0,bytes:0},document:{count:0,bytes:0},other:{count:0,bytes:0}};
 const folders=new Map<string,number>();let active=0,trash=0,versions=0,backups=0,encrypted=0,count=0;
 for(const f of files){if(isFolderEntry(f)||roots.some(r=>withinFolder(f.folderPath,r)))continue;const size=Number.isFinite(f.size)?Math.max(0,f.size):0;
  if(f.trashed){trash+=size;continue;}active+=size;count++;if(f.versionOf)versions+=size;if(isBackupItem(f))backups+=size;if(f.enc)encrypted+=size;
  const c=categories[fileKind(f)];c.count++;c.bytes+=size;const folder=f.folderPath.split("/").filter(Boolean)[0]??"";folders.set(folder,(folders.get(folder)??0)+size);
 }
 return {active,trash,versions,backups,encrypted,count,categories,folders:[...folders.entries()].sort((a,b)=>b[1]-a[1]).slice(0,20)};
}
