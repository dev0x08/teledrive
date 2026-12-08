import type {TeleFile} from "@/lib/types";
export const SMART_MAX_BYTES=8*1024*1024;
export const contentIdentity=(f:TeleFile)=>JSON.stringify([f.channelId,f.messageId,f.size,f.hash??"",f.enc?.s??"",f.segments??[]]);
export const validHash=(h?:string)=>typeof h==="string"&&/^[a-f0-9]{64}$/i.test(h);
export const isRegular=(f:TeleFile)=>!f.trashed&&f.messageId>0&&f.mime!=="inode/directory"&&f.mime!=="application/x-directory";
export function duplicateGroups(files:TeleFile[]){
 const groups=new Map<string,TeleFile[]>();
 for(const f of files){if(!isRegular(f)||!validHash(f.hash)||f.versionOf)continue;const key=f.hash!.toLowerCase()+":"+f.size;const rows=groups.get(key)??[];rows.push(f);groups.set(key,rows);}
 return [...groups.values()].filter(g=>g.length>1);
}
export function smartCandidates(files:TeleFile[],mode:"duplicates"|"large"|"old",now=Date.now()){
 const rows=files.filter(f=>isRegular(f)&&!f.versionOf);
 if(mode==="duplicates")return duplicateGroups(rows).flatMap(g=>g.slice().sort((a,b)=>Number(!!b.starred)-Number(!!a.starred)||a.uploadedAt-b.uploadedAt||a.id.localeCompare(b.id)).slice(1)).filter(f=>!f.starred);
 return rows.filter(f=>!f.starred&&(mode==="large"?f.size>=100*1024**2:Math.max(f.uploadedAt,f.lastOpenedAt??0)<now-180*86400000)).sort((a,b)=>b.size-a.size);
}
export function archiveVersion(file:TeleFile,id:string,now:number):TeleFile{
 const dot=file.name.lastIndexOf("."),suffix=" [v-"+new Date(now).toISOString().replace(/[:.]/g,"-")+"-"+id.slice(0,8)+"]";
 const name=dot>0?file.name.slice(0,dot)+suffix+file.name.slice(dot):file.name+suffix;
 return {...file,id,name,versionOf:file.versionOf??file.id,versionCreatedAt:now,starred:false,offline:false,thumbnailUrl:undefined};
}
export function restoreVersion(files:TeleFile[],versionId:string,id:string,now:number):TeleFile[]{
 const version=files.find(f=>f.id===versionId),current=files.find(f=>f.id===version?.versionOf&&!f.versionOf);
 if(!version||!current||!isRegular(version)||!isRegular(current)||version.channelId!==current.channelId||version.folderPath!==current.folderPath)throw Error("Version unavailable");
 const old=archiveVersion(current,id,now);
 const next:TeleFile={...current,messageId:version.messageId,size:version.size,hash:version.hash,segments:version.segments,enc:version.enc,uploadedAt:now,offline:false,thumbnailUrl:undefined};
 return files.filter(f=>f.id!==versionId).map(f=>f.id===current.id?next:f).concat(old);
}
export function matchMetadata(f:TeleFile,q:string,mime:string,min:number,after:number){
 const needle=q.trim().toLowerCase();
 return isRegular(f)&&(!needle||(f.name+" "+f.folderPath).toLowerCase().includes(needle))&&(!mime||f.mime.startsWith(mime))&&f.size>=min&&f.uploadedAt>=after;
}
