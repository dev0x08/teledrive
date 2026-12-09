import {useEffect,useMemo,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {save as saveDialog} from "@tauri-apps/plugin-dialog";
import {saveBinaryFile} from "@/lib/storage/safeFileWriter";
import {isTauriRuntime} from "@/lib/runtime/bridge";
import {getPlatform} from "@/lib/platform";
import {bytesToBase64} from "@/lib/secure/appLock";
import {cacheAccount} from "@/lib/telegram/mediaDiskCache";
import {encryptSecurityPreferences,decryptSecurityPreferences,strongerPreferences,type SecurityPreferences} from "@/lib/smart/securityBackup";
import {securityAlertsEnabled,setSecurityAlerts} from "@/lib/smart/securityMonitor";
import {FilePreviewModal} from "@/components/preview/FilePreviewModal";
import {useTranslation} from "react-i18next";
import {useNavigate} from "react-router-dom";
import {Button} from "@/components/ui/button";
import {useAuthStore} from "@/stores/authStore";
import {useAppLockStore} from "@/stores/appLockStore";
import {useFileStore} from "@/stores/fileStore";
import {useEncryptionStore} from "@/lib/secure/e2ee";
import {useFolderPrivacy,withinFolder,isFolderEntry} from "@/lib/secure/folderPrivacy";
import {useConfirmAction} from "@/components/ui/use-confirm-action";
import {useFileActions} from "@/hooks/useFileActions";
import {readSmartPolicy,writeSmartPolicy} from "@/lib/smart/syncPolicy";
import {smartCandidates,restoreVersion,contentIdentity,isRegular,matchMetadata,validHash,SMART_MAX_BYTES} from "@/lib/smart/smartTools";
import {downloadFileToBuffer} from "@/lib/telegram/downloader";
import {ensureConnected} from "@/lib/telegram/client";
import {enqueueSave,IndexRetryExhaustedError} from "@/lib/storage/indexQueue";
import {sharedMessageFiles} from "@/lib/smart/smartTools";
import {safeExternalChannel,externalMedia} from "@/lib/smart/channelSmartSync";
import {loadPrivateVault} from "@/lib/secure/privateVaultStorage";
import {isEditableFile} from "@/lib/files/editableTypes";
import {extractDocumentPreview} from "@/lib/files/richPreviewExtractors";
import {loadBrowserCache} from "@/lib/telegram/channelBrowserCache";
import {canonicalChannelId} from "@/lib/telegram/peerId";
import {sha256} from "@noble/hashes/sha256";
import {bytesToHex} from "@noble/hashes/utils";
import {Api} from "telegram";
import {toast} from "sonner";
import type {TeleFile} from "@/lib/types";
const panel="td-panel p-4 space-y-3";
const field="td-search w-full min-h-11 px-3 text-sm";
const mb=(n:number)=>(n/1024**2).toFixed(1)+" MB";
type ToolScope="cleanup"|"versions"|"search"|"security";
export function ScopedSmartTools({scope,initialQuery=""}:{scope:ToolScope;initialQuery?:string}){
 const account=useAuthStore(s=>s.phoneNumber);
 return account?<SmartContent key={account+":"+scope+":"+initialQuery} account={account} scope={scope} initialQuery={initialQuery}/>:null;
}
function SmartContent({account,scope,initialQuery}:{account:string;scope:ToolScope;initialQuery:string}){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const files=useFileStore(s=>s.files),ready=useFileStore(s=>s.indexLoadState==="ready"),locked=useAppLockStore(s=>s.isLocked);
 const privacy=useFolderPrivacy(),encUnlocked=useEncryptionStore(s=>s.unlocked);
 const session=useAuthStore(s=>s.sessionString);
 const [mode,setMode]=useState<"duplicates"|"large"|"old">("duplicates"),[selected,setSelected]=useState<string[]>([]);
 const [query,setQuery]=useState(initialQuery),[mime,setMime]=useState(""),[min,setMin]=useState("0"),[days,setDays]=useState("0");
 const [results,setResults]=useState<TeleFile[]>([]),[channelResults,setChannelResults]=useState<string[]>([]),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[sessions,setSessions]=useState<string[]>([]);
 const [previewFile,setPreviewFile]=useState<TeleFile|null>(null),[alerts,setAlerts]=useState(()=>securityAlertsEnabled(account));
 const [backupPassword,setBackupPassword]=useState(""),[backupReview,setBackupReview]=useState<SecurityPreferences|null>(null);
 const backupInput=useRef<HTMLInputElement>(null);
 const ocr=isTauriRuntime()&&getPlatform()==="ios";
 const active=useRef<AbortController|null>(null),alive=useRef(true);
 const confirm=useConfirmAction(),{moveMultipleToTrash}=useFileActions();
 const safe=()=>alive.current&&useAuthStore.getState().isAuthenticated&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&!useAppLockStore.getState().isLocked&&!document.hidden&&useFolderPrivacy.getState().account===account&&!useFolderPrivacy.getState().error;
 const allowed=(f:TeleFile)=>!useFolderPrivacy.getState().roots.some(root=>withinFolder(f.folderPath,root));
 const rows=useMemo(()=>ready&&privacy.account===account&&!privacy.error&&!locked?files.filter(f=>isRegular(f)&&!privacy.roots.some(root=>withinFolder(f.folderPath,root))):[],[files,ready,privacy,account,locked]);
 const candidates=useMemo(()=>{if(scope!=="cleanup")return [];const shared=sharedMessageFiles(files);return smartCandidates(rows.filter(f=>!shared.has(f.id)),mode);},[rows,files,mode,scope]);
 const versions=scope==="versions"?rows.filter(f=>f.versionOf):[];
 useEffect(()=>{alive.current=true;const clear=()=>{active.current?.abort();setResults([]);setChannelResults([]);setSessions([]);setNotice("");setSelected([]);setPreviewFile(null);setBackupPassword("");setBackupReview(null);};const hide=()=>{if(document.hidden)clear();};const un=useAppLockStore.subscribe(s=>{if(s.isLocked)clear();});const auth=useAuthStore.subscribe(s=>{if(s.phoneNumber!==account||s.sessionString!==session)clear();});const pr=useFolderPrivacy.subscribe((n,p)=>{if(n.revision!==p.revision)clear();});document.addEventListener("visibilitychange",hide);return()=>{alive.current=false;active.current?.abort();un();auth();pr();document.removeEventListener("visibilitychange",hide);};},[account,session]);
 const operate=async(fn:(signal:AbortSignal)=>Promise<void>)=>{if(active.current||!safe())return;const controller=new AbortController();active.current=controller;setBusy(true);setNotice("");try{await fn(controller.signal);}catch{if(safe()&&!controller.signal.aborted)setNotice(l("Thao tác không hoàn tất","Operation incomplete"));}finally{if(active.current===controller){active.current=null;if(alive.current)setBusy(false);}}};
 const current=(f:TeleFile)=>safe()&&useFileStore.getState().indexLoadState==="ready"&&allowed(f)&&useFileStore.getState().files.some(x=>x.id===f.id&&!x.trashed&&contentIdentity(x)===contentIdentity(f)&&x.folderPath===f.folderPath);
 const clean=()=>{const snapshot=candidates.filter(f=>selected.includes(f.id));if(!snapshot.length)return;confirm.request({title:l("Chuyển vào thùng rác","Move to trash"),description:snapshot.map(f=>f.name).join(", "),label:l("Xác nhận","Confirm"),run:async()=>{if(!safe()||!snapshot.every(current))throw Error("Changed files");const all=useFileStore.getState().files,shared=sharedMessageFiles(all);const latest=smartCandidates(all.filter(f=>allowed(f)&&!shared.has(f.id)),mode);if(snapshot.some(f=>!latest.some(x=>x.id===f.id)))throw Error("Changed candidates");await moveMultipleToTrash(snapshot.map(f=>f.id));setSelected([]);}});};
 const restore=(f:TeleFile)=>{confirm.request({title:l("Khôi phục phiên bản","Restore version"),description:f.name,label:l("Khôi phục","Restore"),run:async()=>{if(!current(f))throw Error("Changed version");const store=useFileStore.getState(),before=store.files,original=before.find(x=>x.id===f.versionOf);if(!original||!current(original))throw Error("Changed original");const next=restoreVersion(before,f.id,crypto.randomUUID(),Date.now());store.setFiles(next);const applied=useFileStore.getState().files;try{await enqueueSave(original.channelId,next);}catch(e){if(!(e instanceof IndexRetryExhaustedError)&&safe()&&useFileStore.getState().files===applied)store.setFiles(before);throw e;}}});};
 const preview=(f:TeleFile)=>{if(current(f))setPreviewFile(f);};
 const search=(content:boolean)=>void operate(async signal=>{
  const after=Number(days)>0?Date.now()-Number(days)*86400000:0,minimum=Number(min)*1024**2;
  const filtered=rows.filter(f=>matchMetadata(f,content?"":query,mime,minimum,after));
  setResults([]);setChannelResults([]);
  if(!content){setResults(filtered.slice(0,100));const cache=await loadBrowserCache(account);if(!safe()||signal.aborted)return;
   // Only cached external channel metadata; exclude managed, vault and protected messages.
   const privateIds=new Set(cache.channels.filter(c=>c.title==="TeleDrive Private Vault").map(c=>c.id));
   const known=new Set(files.map(f=>canonicalChannelId(f.channelId)+":"+f.messageId));
   const map=new Map<string,string>();for(const scan of Object.values(cache.scans))for(const e of scan.entries){const k=e.channelId+":"+e.id;if(privacy.roots.length||e.managed||privateIds.has(e.channelId)||known.has(k)||!e.name.toLowerCase().includes(query.trim().toLowerCase())||(mime&&!e.kind.startsWith(mime))||e.size<minimum||e.date*1000<after)continue;map.set(k,e.name+" · "+(cache.channels.find(c=>c.id===e.channelId)?.title??e.channelId));}setChannelResults([...map.values()].slice(0,100));return;
  }
  if(!query.trim())return;
  const work=filtered.filter(f=>!f.enc&&f.size>0&&f.size<=SMART_MAX_BYTES&&(isEditableFile(f)||/\.(docx|odt|rtf|epub|pdf)$/i.test(f.name)||(ocr&&f.mime.startsWith("image/")))).slice(0,20);
  let skipped=0;const matches:TeleFile[]=[];
  for(const f of work){if(signal.aborted||!current(f))break;try{const bytes=await downloadFileToBuffer(f.channelId,f.messageId,undefined,signal,{segments:f.segments});if(!current(f)||signal.aborted)break;if(bytes.length>SMART_MAX_BYTES)continue;let txt="";
   if(ocr&&f.mime.startsWith("image/")){txt=await invoke<string>("recognize_image_text",{imageB64:bytesToBase64(bytes)});}
   else if(/\.pdf$/i.test(f.name)){const pdfjs=(window as any).pdfjsLib;if(!pdfjs){skipped++;continue;}if(!pdfjs.GlobalWorkerOptions.workerSrc)pdfjs.GlobalWorkerOptions.workerSrc="/pdfjs/pdf.worker.min.js";const task=pdfjs.getDocument({data:bytes,disableFontFace:true,isEvalSupported:false});let doc:any;try{doc=await task.promise;for(let n=1;n<=Math.min(doc.numPages,30)&&!signal.aborted&&current(f);n++){const page=await doc.getPage(n);const data=await page.getTextContent();txt+=data.items.map((x:any)=>x.str??"").join(" ")+"\n";}}finally{await task.destroy();}}
   else if(/\.(docx|odt|rtf|epub)$/i.test(f.name)){const html=extractDocumentPreview(bytes,f.name).content;txt=new DOMParser().parseFromString(html,"text/html").body.textContent??"";}
   else txt=new TextDecoder().decode(bytes);
   if(current(f)&&!signal.aborted&&txt.toLowerCase().includes(query.trim().toLowerCase())){matches.push(f);setResults([...matches]);}
  }catch{skipped++;}}
  if(safe()&&!signal.aborted)setNotice(l("Đã kiểm tra tối đa 20 tệp; lỗi/bỏ qua: ","Checked up to 20 files; skipped/failed: ")+skipped);
 });
 const liveSearch=()=>void operate(async signal=>{if(!query.trim())return;setChannelResults([]);const client=await ensureConnected(),vault=await loadPrivateVault(account);if(!safe()||signal.aborted)return;
  const storage=useEncryptionStore.getState().activeChannelId,peers=new Map<string,string>([["me",l("Tin nhắn đã lưu","Saved Messages")]]);
  for(const folder of [0,1]){for await(const dialog of client.iterDialogs({folder})){if(!safe()||signal.aborted)return;const entity=dialog.entity as any;if(entity?.className!=="Channel")continue;const id=canonicalChannelId(String(entity.id));if(safeExternalChannel(id,storage,vault?.cloudChannel,dialog.title))peers.set(id,dialog.title||id);if(peers.size>=30)break;}if(peers.size>=30)break;}
  const after=Number(days)>0?Date.now()-Number(days)*86400000:0,minimum=Number(min)*1024**2,out=new Map<string,string>();let checked=0,errors=0;
  for(const [peer,title] of peers){if(!safe()||signal.aborted)return;try{const page=await client.getMessages(peer,{search:query.trim(),limit:50});if(!safe()||signal.aborted)return;const known=new Set(useFileStore.getState().files.filter(f=>canonicalChannelId(f.channelId)===peer).flatMap(f=>[f.messageId,...(f.segments??[]).map(s=>s.messageId)]));for(const m of page){const f=externalMedia(m,peer);if(!f||known.has(f.messageId)||!matchMetadata(f,query,mime,minimum,after))continue;out.set(peer+":"+f.messageId,f.name+" · "+title);}checked++;setChannelResults([...out.values()].slice(0,300));}catch{errors++;break;}}
  if(safe()&&!signal.aborted)setNotice(l("Đã tìm trên Telegram: ","Telegram search: ")+checked+"/"+peers.size+l(" nguồn; lỗi/dừng: "," sources; errors/stopped: ")+errors+l(". Tối đa 30 nguồn, 50 kết quả/nguồn.",". Up to 30 sources, 50 results/source."));});
 const verify=()=>void operate(async signal=>{let pass=0,fail=0,skip=0;const work=rows.filter(f=>validHash(f.hash)&&f.size<=SMART_MAX_BYTES&&f.size>0).slice(0,20);for(const f of work){if(signal.aborted||!current(f))break;if(f.enc&&!encUnlocked){skip++;continue;}try{const bytes=await downloadFileToBuffer(f.channelId,f.messageId,undefined,signal,{segments:f.segments,enc:f.enc});if(!current(f)||signal.aborted)break;if(bytesToHex(sha256(bytes))===f.hash!.toLowerCase())pass++;else fail++;}catch{skip++;}}if(safe()&&!signal.aborted)setNotice(l("Khớp / Không khớp / Không kiểm tra được: ","Match / Mismatch / Unchecked: ")+pass+" / "+fail+" / "+skip);});
 const exportBackup=()=>void operate(async signal=>{const state=useAppLockStore.getState();const data=await encryptSecurityPreferences({account:cacheAccount(account),createdAt:Date.now(),appLock:state.enabled,autoLockMinutes:state.autoLockMinutes,lockOnMinimize:state.lockOnMinimize,privacyShield:state.privacyShield,encryptionConfigured:useEncryptionStore.getState().configured,alerts},backupPassword);if(!safe()||signal.aborted)return;const path=await saveDialog({defaultPath:"TeleDrive-security.tdsec",filters:[{name:"TeleDrive encrypted settings",extensions:["tdsec"]}]});if(!path||!safe()||signal.aborted)return;await saveBinaryFile(path,new TextEncoder().encode(data));if(safe()){setBackupPassword("");setNotice(l("Đã xuất cấu hình mã hóa","Encrypted settings exported"));}});
 const importBackup=(file:File)=>void operate(async signal=>{if(file.size>65536)throw Error("Backup too large");const data=await decryptSecurityPreferences(await file.text(),backupPassword);if(!safe()||signal.aborted||data.account!==cacheAccount(account))throw Error("Account changed");setBackupReview(data);setBackupPassword("");});
 const applyBackup=()=>{const backup=backupReview;if(!backup)return;confirm.request({title:l("Áp dụng cấu hình an toàn","Apply safe preferences"),description:l("Chỉ tăng mức bảo vệ của khóa hiện có; không thay đổi PIN, khóa mã hóa hoặc phiên Telegram.","Only strengthens the existing app lock. PIN, encryption keys and Telegram sessions remain unchanged."),label:l("Áp dụng","Apply"),destructive:false,run:async()=>{if(!safe()||backup.account!==cacheAccount(account))throw Error("Account changed");const state=useAppLockStore.getState();if(state.enabled&&state.storedConfig)await state.updateSettings(strongerPreferences(state,backup));if(safe()&&backup.alerts){setSecurityAlerts(account,true);setAlerts(true);}setBackupReview(null);}});};
 const listSessions=()=>void operate(async signal=>{const client=await ensureConnected();const res=await client.invoke(new Api.account.GetAuthorizations());if(safe()&&!signal.aborted)setSessions(res.authorizations.map(a=>(a.current?"● ":"")+a.deviceModel+" · "+a.appName+" · "+a.country));});
 if(locked)return null;
 return <div className="space-y-2">
 {scope==="cleanup"&&<details className="td-panel px-4 pb-1 [&[open]]:pb-4"><summary className="min-h-11 py-3 cursor-pointer font-semibold">{l("Dọn tệp Drive","Clean up Drive files")}</summary><div className="space-y-3"><p className="text-xs text-muted-foreground">{l("Chuyển tệp Drive vào thùng rác, không xóa bộ nhớ đệm trên iPhone.","Moves Drive files to trash, not local iPhone cache.")}</p><select className={field} value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setSelected([]);}}><option value="duplicates">{l("Trùng SHA-256","Duplicate SHA-256")}</option><option value="large">{l("Tệp ≥100 MB","Files ≥100 MB")}</option><option value="old">{l("Cũ hơn 180 ngày","Older than 180 days")}</option></select><p className="text-xs">{candidates.length} {l("ứng viên; không chọn sẵn","candidates; none preselected")}</p><div className="max-h-56 overflow-auto">{candidates.slice(0,100).map(f=><label key={f.id} className="flex items-center gap-2 py-2 text-sm border-b border-border"><input type="checkbox" checked={selected.includes(f.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,f.id]:old.filter(x=>x!==f.id))}/><span className="flex-1 break-all">{f.name}</span><span className="text-xs">{mb(f.size)}</span><button type="button" className="text-primary text-xs min-h-9 px-2" onClick={e=>{e.preventDefault();preview(f);}}>{l("Xem","View")}</button></label>)}</div><Button type="button" variant="destructive" disabled={!ready||!selected.length||busy||confirm.busy} onClick={clean}>{l("Chuyển vào thùng rác","Move to trash")} ({selected.length})</Button></div></details>}
 {scope==="versions"&&<details className="td-panel px-4 pb-1 [&[open]]:pb-4"><summary className="min-h-11 py-3 cursor-pointer font-semibold">{l("Phiên bản tệp","File versions")}</summary><div className="space-y-3"><p className="text-xs text-muted-foreground">{l("Bản cũ được giữ khi lưu chỉnh sửa văn bản. Khôi phục giữ lại cả bản hiện tại.","Old copies are retained on text edits. Restoring also retains the current copy.")}</p><div className="max-h-64 overflow-auto space-y-2">{versions.slice(0,100).map(f=><div key={f.id} className="border-b pb-2 text-sm"><p className="break-all">{f.name}</p><div className="flex gap-2 mt-1"><Button size="sm" variant="outline" onClick={()=>preview(f)}>{l("Xem","View")}</Button><Button size="sm" disabled={busy||!ready} onClick={()=>restore(f)}>{l("Khôi phục","Restore")}</Button></div></div>)}</div></div></details>}
 {scope==="search"&&<details className="td-panel px-4 pb-1 [&[open]]:pb-4"><summary className="min-h-11 py-3 cursor-pointer font-semibold">{l("Tìm kiếm nâng cao","Advanced search")}</summary><div className="space-y-3"><input className={field} value={query} onChange={e=>setQuery(e.target.value)} placeholder={l("Tên hoặc nội dung","Name or content")}/><div className="grid grid-cols-3 gap-2"><select className={field} value={mime} onChange={e=>setMime(e.target.value)}><option value="">{l("Tất cả","All")}</option>{["image/","video/","audio/","text/","application/"].map(m=><option key={m}>{m}</option>)}</select><select className={field} value={min} onChange={e=>setMin(e.target.value)}>{["0","1","100","1024"].map(n=><option key={n} value={n}>≥{n} MB</option>)}</select><select className={field} value={days} onChange={e=>setDays(e.target.value)}>{["0","7","30","365"].map(n=><option key={n} value={n}>{n==="0"?l("Mọi ngày","Any date"):n+"d"}</option>)}</select></div><div className="flex gap-2"><Button disabled={busy||!ready} onClick={()=>search(false)}>{l("Tìm tên","Find names")}</Button><Button variant="outline" disabled={busy||!ready||!query.trim()} onClick={()=>search(true)}>{l("Tìm nội dung","Find content")}</Button></div><Button variant="outline" className="w-full" disabled={busy||!ready||!query.trim()||privacy.roots.length>0} onClick={liveSearch}>{l("Tìm trực tiếp trên Telegram","Search Telegram directly")}</Button><p className="text-xs text-muted-foreground">{l("Tìm nội dung tối đa 20 tệp ≤8 MB; PDF văn bản tối đa 30 trang. OCR ảnh trên iPhone. Có thể tìm trực tiếp tối đa 30 nguồn Telegram; tắt khi có thư mục được bảo vệ.","Content: up to 20 files ≤8 MB; text PDF up to 30 pages. Image OCR on iPhone. Direct search covers up to 30 Telegram sources; disabled when folders are protected.")}</p><div className="max-h-64 overflow-auto">{results.map(f=><button type="button" key={f.id} className="block w-full text-left py-2 border-b text-sm break-all" onClick={()=>preview(f)}>{f.name}</button>)}{channelResults.map((s,i)=><p key={i} className="py-2 border-b text-sm break-all">{s}</p>)}</div></div></details>}
 {scope==="security"&&<details className="td-panel px-4 pb-1 [&[open]]:pb-4"><summary className="min-h-11 py-3 cursor-pointer font-semibold">{l("Kiểm tra bảo mật","Security checks")}</summary><div className="space-y-3"><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!ready} onClick={verify}>{l("Kiểm tra SHA-256","Verify SHA-256")}</Button><Button variant="outline" disabled={busy} onClick={listSessions}>{l("Phiên Telegram","Telegram sessions")}</Button></div><p className="text-xs text-muted-foreground">{l("Kiểm tra tối đa 20 tệp có hash, ≤8 MB; không tự xóa hoặc sửa dữ liệu.","Checks up to 20 hashed files ≤8 MB; never deletes or changes data.")}</p>{sessions.map((s,i)=><p key={i} className="text-xs break-all">{s}</p>)}</div></details>}
 {scope==="security"&&<details className="td-panel px-4 pb-1 [&[open]]:pb-4"><summary className="min-h-11 py-3 cursor-pointer font-semibold">{l("Cảnh báo bảo mật","Security alerts")}</summary><div className="space-y-3"><label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={alerts} onChange={e=>{if(!safe())return;try{setSecurityAlerts(account,e.target.checked);setAlerts(e.target.checked);}catch{toast.error(l("Không lưu được","Could not save"));}}}/>{l("Cảnh báo phiên mới và nhiều lần mở khóa thất bại","Alert on new sessions and repeated failed unlocks")}</label><p className="text-xs text-muted-foreground">{l("Kiểm tra khi ứng dụng mở và đã mở khóa; không gửi dữ liệu ra ngoài ngoài truy vấn Telegram.","Checks while the app is open and unlocked; no third-party reporting.")}</p></div></details>}
 {scope==="security"&&<details className="td-panel px-4 pb-1 [&[open]]:pb-4"><summary className="min-h-11 py-3 cursor-pointer font-semibold">{l("Sao lưu cấu hình bảo mật","Encrypted security settings backup")}</summary><div className="space-y-3"><p className="text-xs text-muted-foreground">{l("AES-256-GCM, PBKDF2-SHA256; không chứa PIN, khóa gốc hay phiên Telegram. Chỉ khôi phục thiết lập tăng bảo vệ.","AES-256-GCM, PBKDF2-SHA256; no PIN, master key or Telegram session. Restore only strengthens settings.")}</p><input className={field} type="password" autoComplete="off" value={backupPassword} onChange={e=>setBackupPassword(e.target.value)} placeholder={l("Mật khẩu sao lưu (≥12 ký tự)","Backup password (≥12 characters)")}/><input ref={backupInput} type="file" accept=".tdsec,application/json" className="hidden" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)importBackup(f);}}/><div className="flex flex-wrap gap-2"><Button disabled={busy||backupPassword.length<12||!isTauriRuntime()} onClick={exportBackup}>{l("Xuất tệp","Export")}</Button><Button variant="outline" disabled={busy||backupPassword.length<12} onClick={()=>backupInput.current?.click()}>{l("Đọc bản sao lưu","Open backup")}</Button></div>{backupReview&&<div className="border rounded-xl p-2 text-sm space-y-1"><p>{new Date(backupReview.createdAt).toLocaleString()}</p><p>{l("Tự khóa","Auto-lock")}: {backupReview.autoLockMinutes} min</p><p>{l("Khóa khi thu nhỏ","Lock on minimize")}: {backupReview.lockOnMinimize?"✓":"—"}</p><p>{l("Che màn hình","Privacy shield")}: {backupReview.privacyShield?"✓":"—"}</p><Button disabled={busy||confirm.busy} onClick={applyBackup}>{l("Áp dụng cấu hình an toàn","Apply safe preferences")}</Button></div>}</div></details>}
 {previewFile&&current(previewFile)&&<FilePreviewModal file={previewFile} readOnly onClose={()=>setPreviewFile(null)}/>}
 {busy&&<Button variant="outline" onClick={()=>active.current?.abort()}>{l("Hủy thao tác","Cancel operation")}</Button>}{notice&&<p role="status" className="text-sm rounded-xl border p-3">{notice}</p>}{confirm.dialog}</div>;
}


// FIX: Put offline sync alongside backup and keep cache diagnostics in the cache screen.
export function OfflineSyncSection() {
 const account=useAuthStore(s=>s.phoneNumber);
 const session=useAuthStore(s=>s.sessionString);
 return isTauriRuntime()&&account?<OfflineSyncContent key={account} account={account} session={session}/>:null;
}
function OfflineSyncContent({account,session}:{account:string;session:string|null}) {
 const navigate=useNavigate();
 const {i18n}=useTranslation(),l=(vi:string,en:string)=>i18n.language.startsWith("vi")?vi:en;
 const files=useFileStore(s=>s.files),ready=useFileStore(s=>s.indexLoadState==="ready");
 const locked=useAppLockStore(s=>s.isLocked),privacy=useFolderPrivacy();
 const [policy,setPolicy]=useState(()=>readSmartPolicy(account));
 const folders=useMemo(()=>!ready||locked||privacy.error||privacy.account!==account?[]:["/",...new Set(files.filter(f=>isFolderEntry(f)&&!f.trashed).map(f=>(f.folderPath==="/"?"":f.folderPath)+"/"+f.name).filter(p=>!privacy.roots.some(root=>withinFolder(p,root))))].slice(0,100),[files,privacy,ready,locked,account]);
 const persist=(next:typeof policy)=>{
  const auth=useAuthStore.getState(),currentPrivacy=useFolderPrivacy.getState();
  if(!auth.isAuthenticated||auth.phoneNumber!==account||auth.sessionString!==session||useAppLockStore.getState().isLocked||document.hidden||currentPrivacy.account!==account||currentPrivacy.error)return;
  try{writeSmartPolicy(account,next);setPolicy(next);}catch{toast.error(l("Không lưu được","Could not save"));}
 };
 if(locked)return null;
 return (
  <section className={panel}>
   <p className="text-sm text-muted-foreground">
    {l("Tải media về iPhone qua Wi-Fi để dùng ngoại tuyến. Chọn thư mục Drive hoặc bật nguồn ở tab Kênh.","Download media over Wi-Fi for offline use. Choose Drive folders or enable sources in Channels.")}
   </p>
   <Button size="sm" variant="outline" onClick={()=>navigate("/drive/offline")}>
    {l("Mở thư viện ngoại tuyến","Open offline library")}
   </Button>
   <div className="max-h-48 overflow-auto divide-y divide-border">
    {folders.map(path=>(
     <label key={path} className="flex items-center gap-2 min-h-11 text-sm">
      <input
       type="checkbox"
       checked={policy.folders.includes(path)}
       onChange={event=>persist({
        ...policy,
        folders:event.target.checked ? [...policy.folders,path] : policy.folders.filter(folder=>folder!==path),
       })}
      />
      <span className="break-all">{path==="/" ? l("Toàn bộ Drive","All of Drive") : path}</span>
     </label>
    ))}
   </div>
   <p className="text-xs">{policy.channels.length} {l("kênh đã bật","enabled channels")}</p>
  </section>
 );
}
