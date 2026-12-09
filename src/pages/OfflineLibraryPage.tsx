import {useEffect,useMemo,useRef,useState} from "react";
import {useTranslation} from "react-i18next";
import {invoke} from "@tauri-apps/api/core";
import {save as saveDialog} from "@tauri-apps/plugin-dialog";
import {Button} from "@/components/ui/button";
import {OptionMenu} from "@/components/ui/option-menu";
import {Progress} from "@/components/ui/progress";
import {Dialog,DialogContent,DialogTitle,DialogDescription} from "@/components/ui/dialog";
import {useConfirmAction} from "@/components/ui/use-confirm-action";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFileStore} from "@/stores/fileStore";
import {useFolderPrivacy,assertMessageAllowed} from "@/lib/secure/folderPrivacy";
import {useMediaPrefetch,offlineJobs,pauseMediaPrefetch,resumeMediaPrefetch,setChannelCachePaused,removeChannelFileCache} from "@/lib/telegram/mediaPrefetch";
import {cacheAccount,diskCacheAllowed,MEDIA_BLOCK,readMediaBlock} from "@/lib/telegram/mediaDiskCache";
import {playMedia,canStreamMedia,useMediaPlayback,closeMedia} from "@/lib/telegram/mediaPlayback";
import {isTauriRuntime} from "@/lib/runtime/bridge";
import {createDownloadWriteId} from "@/lib/storage/downloadDestination";
import {writeDownloadChunk,finalizeDownloadFile,discardDownloadFile} from "@/lib/storage/downloadStreamWriter";
import {diskStatus,filterOfflineJobs,offlineIdentity,uniqueOfflineJobs,safeExportName,type OfflineJob} from "@/lib/smart/offlineLibrary";
import {toast} from "sonner";
import {recordMediaVisit} from "@/lib/smart/collections";
import {clearPlaylist} from "@/lib/smart/playlist";
import {Download,RefreshCw,Play,Pause,FileImage,FileAudio,FileVideo,File as GenericFileIcon,Trash2,Share2} from "lucide-react";
const mb=(n:number)=>(Math.max(0,n)/1024**2).toFixed(1)+" MB";
const PAGE=30;
export default function OfflineLibraryPage(){
 const account=useAuthStore(s=>s.phoneNumber);
 return account?<Library key={account} account={account}/>:null;
}
function Library({account}:{account:string}){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const session=useAuthStore(s=>s.sessionString),locked=useAppLockStore(s=>s.isLocked),privacy=useFolderPrivacy(),catalog=useFileStore(s=>s.files),ready=useFileStore(s=>s.indexLoadState==="ready");
 const queue=useMediaPrefetch(),confirm=useConfirmAction();
 const [query,setQuery]=useState(""),[kind,setKind]=useState(""),[page,setPage]=useState(0),[revision,setRevision]=useState(0);
 const [verified,setVerified]=useState<Record<string,number>>({}),[pinned,setPinned]=useState<Set<string>>(new Set()),[checking,setChecking]=useState(false);
 const [operation,setOperation]=useState<{id:string;progress:number}|null>(null),[image,setImage]=useState<{url:string;name:string}|null>(null);
 const alive=useRef(true),active=useRef<AbortController|null>(null),imageUrl=useRef<string|null>(null);
 const clearImage=()=>{if(imageUrl.current)URL.revokeObjectURL(imageUrl.current);imageUrl.current=null;setImage(null);};
 const safe=()=>alive.current&&useAuthStore.getState().isAuthenticated&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&!useAppLockStore.getState().isLocked&&!document.hidden&&useFolderPrivacy.getState().account===account&&!useFolderPrivacy.getState().error&&(useFileStore.getState().indexLoadState==="ready"||!useFolderPrivacy.getState().roots.length);
 const current=(job:OfflineJob)=>safe()&&diskCacheAllowed(job.file)&&offlineJobs(account).some(j=>offlineIdentity(j.file)===offlineIdentity(job.file)&&j.key===job.key);
 // On a cold offline start, allow known local jobs only if folder privacy has loaded;
 // if a protected root exists but the remote catalog is not ready, fail closed.
 const rows=useMemo(()=>!locked&&privacy.account===account&&!privacy.error&&(ready||!privacy.roots.length)?uniqueOfflineJobs(offlineJobs(account)) :[],[account,locked,privacy,ready,catalog,queue,revision]);
 const filtered=useMemo(()=>filterOfflineJobs(rows,query,kind),[rows,query,kind]),pages=Math.max(1,Math.ceil(filtered.length/PAGE)),currentPage=Math.min(page,pages-1),visible=filtered.slice(currentPage*PAGE,(currentPage+1)*PAGE);
 const signature=JSON.stringify(visible.map(j=>[offlineIdentity(j.file),j.key,j.file.size,j.next,j.done]));
 useEffect(()=>{alive.current=true;const stop=()=>{active.current?.abort();clearImage();setVerified({});setPinned(new Set());};const hide=()=>{if(document.hidden)stop();};const show=()=>{if(!document.hidden)setRevision(n=>n+1);};const un=useAppLockStore.subscribe(s=>{if(s.isLocked)stop();});const au=useAuthStore.subscribe(s=>{if(s.phoneNumber!==account||s.sessionString!==session||!s.isAuthenticated)stop();});const pr=useFolderPrivacy.subscribe((n,p)=>{if(n.revision!==p.revision)stop();});document.addEventListener("visibilitychange",hide);document.addEventListener("visibilitychange",show);return()=>{alive.current=false;active.current?.abort();if(imageUrl.current)URL.revokeObjectURL(imageUrl.current);imageUrl.current=null;un();au();pr();document.removeEventListener("visibilitychange",hide);document.removeEventListener("visibilitychange",show);};},[account,session]);
 useEffect(()=>{let cancelled=false;setVerified({});setPinned(new Set());if(!isTauriRuntime()||!safe()){setChecking(false);return;}
  const checks=visible.flatMap(j=>j.key?[{key:j.key,total:j.file.size,limit:j.file.size}]:[]);
  if(!checks.length){setChecking(false);return;}setChecking(true);
  void Promise.all([invoke<Record<string,number>>("verify_media_cache",{account:cacheAccount(account),checkpoints:checks}),invoke<string[]>("offline_media_keys",{account:cacheAccount(account),keys:[...new Set(checks.map(c=>c.key))]})]).then(([v,k])=>{if(!cancelled&&safe()){setVerified(v);setPinned(new Set(k));}}).catch(()=>{}).finally(()=>{if(!cancelled&&alive.current)setChecking(false);});
  return()=>{cancelled=true;};
 },[account,session,locked,privacy.revision,signature,revision]);
 const assert=(job:OfflineJob,signal?:AbortSignal)=>{if(signal?.aborted||!current(job))throw Error("Offline access changed");assertMessageAllowed(useFileStore.getState().files,job.file.channelId,job.file.messageId);};
 const check=async(job:OfflineJob,signal?:AbortSignal)=>{assert(job,signal);if(!job.key)throw Error("Missing key");const key=job.key;const [v,p]=await Promise.all([invoke<Record<string,number>>("verify_media_cache",{account:cacheAccount(account),checkpoints:[{key,total:job.file.size,limit:job.file.size}]}),invoke<string[]>("offline_media_keys",{account:cacheAccount(account),keys:[key]})]);assert(job,signal);if(diskStatus(job,v,new Set(p))!=="ready")throw Error("Cache incomplete");return key;};
 const run=async(job:OfflineJob,work:(signal:AbortSignal)=>Promise<void>)=>{if(active.current||!safe())return;const c=new AbortController();active.current=c;setOperation({id:offlineIdentity(job.file),progress:0});try{await work(c.signal);}catch(e){if(safe()&&!c.signal.aborted&&(e as Error)?.name!=="AbortError")toast.error(l("Không thể hoàn tất. Kiểm tra lại bộ nhớ ngoại tuyến.","Could not complete. Check offline storage."));}finally{if(active.current===c){active.current=null;if(alive.current){setOperation(null);setRevision(n=>n+1);}}}};
 const read=async(job:OfflineJob,key:string,signal:AbortSignal,consume:(block:Uint8Array,offset:number)=>Promise<void>)=>{for(let offset=0;offset<job.file.size;offset+=MEDIA_BLOCK){assert(job,signal);const block=await readMediaBlock(account,key,offset/MEDIA_BLOCK,Math.min(MEDIA_BLOCK,job.file.size-offset));assert(job,signal);if(!block)throw Error("Missing block");await consume(block,offset);assert(job,signal);setOperation({id:offlineIdentity(job.file),progress:Math.round((offset+block.length)/job.file.size*100)});}};
 const open=async(job:OfflineJob)=>run(job,async signal=>{const key=await check(job,signal);clearPlaylist();if(canStreamMedia(job.file)){if(!playMedia(job.file,key,true))throw Error("Playback unavailable");return;}if(!/^image\/(jpeg|png|webp|gif|bmp|avif)$/i.test(job.file.mime)||job.file.size>32*1024**2)throw Error("Preview unsupported");const blocks:Uint8Array<ArrayBuffer>[]=[];await read(job,key,signal,async b=>{blocks.push(new Uint8Array(b));});assert(job,signal);clearImage();const url=URL.createObjectURL(new Blob(blocks,{type:job.file.mime}));imageUrl.current=url;setImage({url,name:job.file.name});recordMediaVisit(job.file.id);});
 const share=async(job:OfflineJob)=>run(job,async signal=>{if(!navigator.share||job.file.size>32*1024**2)throw Error("Share unavailable");const key=await check(job,signal),blocks:Uint8Array<ArrayBuffer>[]=[];await read(job,key,signal,async b=>{blocks.push(new Uint8Array(b));});assert(job,signal);const file=new File(blocks,safeExportName(job.file.name),{type:job.file.mime});if(navigator.canShare&&!navigator.canShare({files:[file]}))throw Error("Share unsupported");await navigator.share({files:[file]});});
 const exportFile=async(job:OfflineJob)=>run(job,async signal=>{const key=await check(job,signal);const path=await saveDialog({defaultPath:safeExportName(job.file.name)});if(!path)return;assert(job,signal);const writeId=createDownloadWriteId();try{await read(job,key,signal,async (block,offset)=>writeDownloadChunk(path,block,offset>0,writeId));assert(job,signal);await finalizeDownloadFile(path,writeId);if(safe())toast.success(l("Đã xuất tệp","File exported"));}catch(e){await discardDownloadFile(path,writeId);throw e;}});
 const remove=(job:OfflineJob)=>{if(!job.key)return;const key=job.key;confirm.request({title:l("Xóa bản ngoại tuyến","Remove offline copy"),description:job.file.name+" — "+l("Không xóa tệp trên Telegram.","Does not delete Telegram content."),label:l("Xóa bản tải về","Remove download"),run:async()=>{assert(job);const player=useMediaPlayback.getState().file;if(player&&offlineIdentity(player)===offlineIdentity(job.file))closeMedia();await removeChannelFileCache(account,job.file,key);setRevision(n=>n+1);}});};
 if(locked)return null;
 if(!isTauriRuntime())return <section className="p-4">{l("Thư viện ngoại tuyến chỉ có trong ứng dụng native.","Offline library is available in the native app.")}</section>;
 return <section className="td-page space-y-2.5">
 <header className="flex items-center justify-between gap-2"><h1 className="td-page-title">{l("Thư viện ngoại tuyến","Offline library")}</h1><Button variant="outline" size="icon" disabled={!!operation} onClick={()=>setRevision(n=>n+1)} aria-label={l("Kiểm tra lại","Recheck")}><RefreshCw className={"size-4 "+(checking?"animate-spin":"")}/></Button></header>
 <div className="td-panel flex items-center gap-2.5 px-3 py-2">
  <div className="min-w-0 flex-1">
   <p className="text-sm font-semibold tabular-nums">{l("Hàng đợi","Queue")}: {rows.length}</p>
   <p className="text-xs text-muted-foreground tabular-nums">{l("Đã tải (ước tính)","Downloaded (estimate)")}: {mb(rows.reduce((n,j)=>n+Math.min(j.next,j.file.size),0))}</p>
  </div>
  <Button variant="outline" size="sm" className="h-11 shrink-0 gap-1.5 px-2.5" aria-label={queue.paused?l("Tiếp tục tải","Resume downloads"):l("Tạm dừng tải","Pause downloads")} onClick={()=>{if(safe())queue.paused?resumeMediaPrefetch():pauseMediaPrefetch();}}>
   {queue.paused?<Play className="size-4"/>:<Pause className="size-4"/>}
   {queue.paused?l("Tiếp tục","Resume"):l("Tạm dừng","Pause")}
  </Button>
 </div>
 <div className="flex gap-2"><input className="td-search flex-1 min-w-0 h-11 px-3" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}} placeholder={l("Tìm tệp đã tải","Find downloads")}/><OptionMenu label={l("Loại tệp","File type")} value={kind} options={[{value:"",label:l("Tất cả","All")},{value:"image/",label:l("Ảnh","Images")},{value:"audio/",label:l("Nhạc","Audio")},{value:"video/",label:l("Video","Video")}]} onChange={value=>{setKind(value);setPage(0);}} className="max-w-[40%]"/></div>
 {!visible.length&&<p className="text-center text-sm text-muted-foreground py-8">{l("Chưa có tệp ngoại tuyến khả dụng.","No available offline files.")}</p>}
 {visible.map(j=>{const id=offlineIdentity(j.file),status=diskStatus(j,verified,pinned),complete=status==="ready",busy=!!operation,previewable=canStreamMedia(j.file)||(/^image\/(jpeg|png|webp|gif|bmp|avif)$/i.test(j.file.mime)&&j.file.size<=32*1024**2);const FileIcon=j.file.mime.startsWith("audio/")?FileAudio:j.file.mime.startsWith("video/")?FileVideo:j.file.mime.startsWith("image/")?FileImage:GenericFileIcon;
 const statusLabel=complete?l("Sẵn sàng","Ready"):status==="missing"?l("Thiếu dữ liệu","Missing"):status==="partial"?l("Chưa đủ","Partial"):l("Chưa kiểm tra","Unchecked");
 const pauseLabel=j.paused?l("Tiếp tục","Resume"):l("Dừng","Pause");
 const actionClass="min-w-0 flex-1 h-11 px-0 gap-1 rounded-lg";
 return <article key={id} className="td-panel p-2.5 space-y-2">
  <div className="flex items-start gap-2">
   <FileIcon className="size-5 mt-0.5 shrink-0 text-primary"/>
   <div className="min-w-0 flex-1">
    <p className="font-medium text-sm line-clamp-2 break-all" title={j.file.name}>{j.file.name}</p>
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
     <span className="tabular-nums shrink-0">{mb(j.file.size)}</span>
     <span className="truncate" title={statusLabel}>{statusLabel}</span>
    </div>
   </div>
  </div>
  <Progress value={operation?.id===id?operation.progress:complete?100:Math.min(99,100*(j.key&&verified[j.key]>=0?verified[j.key]:j.next)/Math.max(1,j.file.size))} className="h-1.5"/>
  <div className="flex flex-nowrap gap-1.5">
   <Button size="sm" variant="outline" className={actionClass} title={l("Mở","Open")} aria-label={l("Mở","Open")} disabled={busy||!complete||!previewable} onClick={()=>void open(j)}><Play className="size-4"/><span className="hidden lg:inline">{l("Mở","Open")}</span></Button>
   <Button size="sm" variant="outline" className={actionClass} title={l("Lưu vào Tệp","Save to Files")} aria-label={l("Lưu vào Tệp","Save to Files")} disabled={busy||!complete} onClick={()=>void exportFile(j)}><Download className="size-4"/><span className="hidden lg:inline">{l("Lưu","Save")}</span></Button>
   <Button size="sm" variant="outline" className={actionClass} title={l("Chia sẻ","Share")} aria-label={l("Chia sẻ","Share")} disabled={busy||!complete||j.file.size>32*1024**2||!navigator.share} onClick={()=>void share(j)}><Share2 className="size-4"/><span className="hidden lg:inline">{l("Chia sẻ","Share")}</span></Button>
   {!complete&&<Button size="sm" variant="outline" className={actionClass} title={pauseLabel} aria-label={pauseLabel} disabled={busy} onClick={()=>{if(current(j)){setChannelCachePaused(account,j.file,!j.paused);setRevision(n=>n+1);}}}>{j.paused?<Play className="size-4"/>:<Pause className="size-4"/>}<span className="hidden lg:inline">{pauseLabel}</span></Button>}
   <Button size="sm" variant="outline" className={actionClass+" text-destructive"} title={l("Xóa bản ngoại tuyến","Remove offline copy")} aria-label={l("Xóa bản ngoại tuyến","Remove offline copy")} disabled={busy||!j.key||confirm.busy} onClick={()=>remove(j)}><Trash2 className="size-4"/><span className="hidden lg:inline">{l("Xóa","Remove")}</span></Button>
  </div>
 </article>;})}
 {pages>1&&<div className="flex justify-between items-center"><Button variant="outline" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>{l("Trước","Previous")}</Button><span className="text-xs">{currentPage+1}/{pages}</span><Button variant="outline" disabled={currentPage+1===pages} onClick={()=>setPage(currentPage+1)}>{l("Sau","Next")}</Button></div>}
 {operation&&<Button variant="outline" onClick={()=>active.current?.abort()}>{l("Hủy xuất/chia sẻ","Cancel export/share")}</Button>}
 <Dialog open={!!image} onOpenChange={open=>{if(!open)clearImage();}}><DialogContent className="max-w-xl rounded-2xl"><DialogTitle className="break-all">{image?.name}</DialogTitle><DialogDescription>{l("Ảnh ngoại tuyến","Offline image")}</DialogDescription>{image&&<img src={image.url} alt={image.name} className="max-h-[65dvh] w-full object-contain"/>}</DialogContent></Dialog>{confirm.dialog}
 </section>;
}
