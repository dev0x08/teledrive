import {useEffect,useMemo,useRef,useState} from "react";
import {useTranslation} from "react-i18next";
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
import {enqueueSave} from "@/lib/storage/indexQueue";
import {isEditableFile} from "@/lib/files/editableTypes";
import {extractDocumentPreview} from "@/lib/files/richPreviewExtractors";
import {loadBrowserCache} from "@/lib/telegram/channelBrowserCache";
import {canonicalChannelId} from "@/lib/telegram/peerId";
import {sha256} from "@noble/hashes/sha256";
import {bytesToHex} from "@noble/hashes/utils";
import {Api} from "telegram";
import {toast} from "sonner";
import type {TeleFile} from "@/lib/types";
const panel="rounded-2xl border border-border bg-card p-3 space-y-3";
const field="w-full min-h-11 rounded-xl border border-border bg-background px-3 text-sm";
const mb=(n:number)=>(n/1024**2).toFixed(1)+" MB";
export default function SmartToolsSection(){
 const account=useAuthStore(s=>s.phoneNumber);return account?<SmartContent key={account} account={account}/>:null;
}
function SmartContent({account}:{account:string}){
 const {i18n}=useTranslation(),vi=i18n.language.startsWith("vi"),l=(a:string,b:string)=>vi?a:b;
 const files=useFileStore(s=>s.files),ready=useFileStore(s=>s.indexLoadState==="ready"),locked=useAppLockStore(s=>s.isLocked),lockEnabled=useAppLockStore(s=>s.enabled),shield=useAppLockStore(s=>s.privacyShield);
 const privacy=useFolderPrivacy(),encryption=useEncryptionStore(s=>s.configured),encUnlocked=useEncryptionStore(s=>s.unlocked);
 const session=useAuthStore(s=>s.sessionString),[policy,setPolicy]=useState(()=>readSmartPolicy(account));
 const [mode,setMode]=useState<"duplicates"|"large"|"old">("duplicates"),[selected,setSelected]=useState<string[]>([]);
 const [query,setQuery]=useState(""),[mime,setMime]=useState(""),[min,setMin]=useState("0"),[days,setDays]=useState("0");
 const [results,setResults]=useState<TeleFile[]>([]),[channelResults,setChannelResults]=useState<string[]>([]),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[sessions,setSessions]=useState<string[]>([]);
 const active=useRef<AbortController|null>(null),alive=useRef(true);
 const confirm=useConfirmAction(),{moveMultipleToTrash}=useFileActions();
 const safe=()=>alive.current&&useAuthStore.getState().isAuthenticated&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&!useAppLockStore.getState().isLocked&&!document.hidden&&useFolderPrivacy.getState().account===account&&!useFolderPrivacy.getState().error;
 const allowed=(f:TeleFile)=>!useFolderPrivacy.getState().roots.some(root=>withinFolder(f.folderPath,root));
 const rows=useMemo(()=>ready&&privacy.account===account&&!privacy.error&&!locked?files.filter(f=>isRegular(f)&&!privacy.roots.some(root=>withinFolder(f.folderPath,root))):[],[files,ready,privacy,account,locked]);
 const folders=useMemo(()=>["/",...new Set(files.filter(f=>isFolderEntry(f)&&!f.trashed).map(f=>(f.folderPath==="/"?"":f.folderPath)+"/"+f.name).filter(p=>!privacy.roots.some(root=>withinFolder(p,root))))].slice(0,100),[files,privacy]);
 const candidates=useMemo(()=>smartCandidates(rows,mode),[rows,mode]);
 const versions=rows.filter(f=>f.versionOf);
 useEffect(()=>{alive.current=true;const clear=()=>{active.current?.abort();setResults([]);setChannelResults([]);setSessions([]);setNotice("");setSelected([]);};const hide=()=>{if(document.hidden)clear();};const un=useAppLockStore.subscribe(s=>{if(s.isLocked)clear();});const auth=useAuthStore.subscribe(s=>{if(s.phoneNumber!==account||s.sessionString!==session)clear();});const pr=useFolderPrivacy.subscribe((n,p)=>{if(n.revision!==p.revision)clear();});document.addEventListener("visibilitychange",hide);return()=>{alive.current=false;active.current?.abort();un();auth();pr();document.removeEventListener("visibilitychange",hide);};},[account,session]);
 const persist=(p:typeof policy)=>{if(!safe())return;try{writeSmartPolicy(account,p);setPolicy(p);}catch{toast.error(l("Không lưu được","Could not save"));}};
 const operate=async(fn:(signal:AbortSignal)=>Promise<void>)=>{if(active.current||!safe())return;const controller=new AbortController();active.current=controller;setBusy(true);setNotice("");try{await fn(controller.signal);}catch{if(safe()&&!controller.signal.aborted)setNotice(l("Thao tác không hoàn tất","Operation incomplete"));}finally{if(active.current===controller){active.current=null;if(alive.current)setBusy(false);}}};
 const current=(f:TeleFile)=>safe()&&useFileStore.getState().indexLoadState==="ready"&&allowed(f)&&useFileStore.getState().files.some(x=>x.id===f.id&&!x.trashed&&contentIdentity(x)===contentIdentity(f)&&x.folderPath===f.folderPath);
 const clean=()=>{const snapshot=candidates.filter(f=>selected.includes(f.id));if(!snapshot.length)return;confirm.request({title:l("Chuyển vào thùng rác","Move to trash"),description:snapshot.map(f=>f.name).join(", "),label:l("Xác nhận","Confirm"),run:async()=>{if(!safe()||!snapshot.every(current))throw Error("Changed files");const latest=smartCandidates(useFileStore.getState().files.filter(allowed),mode);if(snapshot.some(f=>!latest.some(x=>x.id===f.id)))throw Error("Changed candidates");await moveMultipleToTrash(snapshot.map(f=>f.id));setSelected([]);}});};
 const restore=(f:TeleFile)=>{confirm.request({title:l("Khôi phục phiên bản","Restore version"),description:f.name,label:l("Khôi phục","Restore"),run:async()=>{if(!current(f))throw Error("Changed version");const store=useFileStore.getState(),before=store.files,original=before.find(x=>x.id===f.versionOf);if(!original||!current(original))throw Error("Changed original");const next=restoreVersion(before,f.id,crypto.randomUUID(),Date.now());store.setFiles(next);try{await enqueueSave(original.channelId,next);}catch(e){if(safe()&&useFileStore.getState().files===next)store.setFiles(before);throw e;}}});};
 const preview=(f:TeleFile)=>{if(current(f))window.dispatchEvent(new CustomEvent("teledrive-preview-file",{detail:f}));};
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
  const work=filtered.filter(f=>!f.enc&&f.size>0&&f.size<=SMART_MAX_BYTES&&(isEditableFile(f)||/\.(docx|odt|rtf|epub|pdf)$/i.test(f.name))).slice(0,20);
  let skipped=0;const matches:TeleFile[]=[];
  for(const f of work){if(signal.aborted||!current(f))break;try{const bytes=await downloadFileToBuffer(f.channelId,f.messageId,undefined,signal,{segments:f.segments});if(!current(f)||signal.aborted)break;if(bytes.length>SMART_MAX_BYTES)continue;let txt="";
   if(/\.pdf$/i.test(f.name)){const pdfjs=(window as any).pdfjsLib;if(!pdfjs){skipped++;continue;}const task=pdfjs.getDocument({data:bytes,disableFontFace:true,isEvalSupported:false});let doc:any;try{doc=await task.promise;for(let n=1;n<=Math.min(doc.numPages,30)&&!signal.aborted&&current(f);n++){const page=await doc.getPage(n);const data=await page.getTextContent();txt+=data.items.map((x:any)=>x.str??"").join(" ")+"\n";}}finally{await task.destroy();}}
   else if(/\.(docx|odt|rtf|epub)$/i.test(f.name)){const html=extractDocumentPreview(bytes,f.name).content;txt=new DOMParser().parseFromString(html,"text/html").body.textContent??"";}
   else txt=new TextDecoder().decode(bytes);
   if(current(f)&&!signal.aborted&&txt.toLowerCase().includes(query.trim().toLowerCase())){matches.push(f);setResults([...matches]);}
  }catch{skipped++;}}
  if(safe()&&!signal.aborted)setNotice(l("Đã kiểm tra tối đa 20 tệp; lỗi/bỏ qua: ","Checked up to 20 files; skipped/failed: ")+skipped);
 });
 const verify=()=>void operate(async signal=>{let pass=0,fail=0,skip=0;const work=rows.filter(f=>validHash(f.hash)&&f.size<=SMART_MAX_BYTES&&f.size>0).slice(0,20);for(const f of work){if(signal.aborted||!current(f))break;if(f.enc&&!encUnlocked){skip++;continue;}try{const bytes=await downloadFileToBuffer(f.channelId,f.messageId,undefined,signal,{segments:f.segments,enc:f.enc});if(!current(f)||signal.aborted)break;if(bytesToHex(sha256(bytes))===f.hash!.toLowerCase())pass++;else fail++;}catch{skip++;}}if(safe()&&!signal.aborted)setNotice(l("Khớp / Không khớp / Không kiểm tra được: ","Match / Mismatch / Unchecked: ")+pass+" / "+fail+" / "+skip);});
 const listSessions=()=>void operate(async signal=>{const client=await ensureConnected();const res=await client.invoke(new Api.account.GetAuthorizations());if(safe()&&!signal.aborted)setSessions(res.authorizations.map(a=>(a.current?"● ":"")+a.deviceModel+" · "+a.appName+" · "+a.country));});
 if(locked)return null;
 return <div className="space-y-4">
 <section className={panel}><h3 className="font-semibold">Smart Sync</h3><p className="text-xs text-muted-foreground">{l("Tự tải ảnh, âm thanh, video từ thư mục đã chọn qua Wi-Fi. Kênh được bật ở tab Kênh. Giới hạn dung lượng cache vẫn áp dụng.","Prefetch media from selected folders on Wi-Fi. Enable channels in Channels. Cache quota applies.")}</p><div className="max-h-48 overflow-auto divide-y divide-border">{folders.map(p=><label key={p} className="flex items-center gap-2 min-h-10 text-sm"><input type="checkbox" checked={policy.folders.includes(p)} disabled={!ready||busy} onChange={e=>persist({...policy,folders:e.target.checked?[...policy.folders,p]:policy.folders.filter(x=>x!==p)})}/><span className="break-all">{p}</span></label>)}</div><p className="text-xs">{policy.channels.length} {l("kênh đã bật","enabled channels")}</p></section>
 <section className={panel}><h3 className="font-semibold">{l("Dọn dẹp thông minh","Smart cleanup")}</h3><select className={field} value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setSelected([]);}}><option value="duplicates">{l("Trùng SHA-256","Duplicate SHA-256")}</option><option value="large">{l("Tệp ≥100 MB","Files ≥100 MB")}</option><option value="old">{l("Cũ hơn 180 ngày","Older than 180 days")}</option></select><p className="text-xs">{candidates.length} {l("ứng viên; không chọn sẵn","candidates; none preselected")}</p><div className="max-h-56 overflow-auto">{candidates.slice(0,100).map(f=><label key={f.id} className="flex items-center gap-2 py-2 text-sm border-b border-border"><input type="checkbox" checked={selected.includes(f.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,f.id]:old.filter(x=>x!==f.id))}/><span className="flex-1 break-all">{f.name}</span><span className="text-xs">{mb(f.size)}</span></label>)}</div><Button type="button" variant="destructive" disabled={!ready||!selected.length||busy||confirm.busy} onClick={clean}>{l("Chuyển vào thùng rác","Move to trash")} ({selected.length})</Button></section>
 <section className={panel}><h3 className="font-semibold">{l("Phiên bản tệp","File versions")}</h3><p className="text-xs text-muted-foreground">{l("Bản cũ được giữ khi lưu chỉnh sửa văn bản. Khôi phục giữ lại cả bản hiện tại.","Old copies are retained on text edits. Restoring also retains the current copy.")}</p><div className="max-h-64 overflow-auto space-y-2">{versions.slice(0,100).map(f=><div key={f.id} className="border-b pb-2 text-sm"><p className="break-all">{f.name}</p><div className="flex gap-2 mt-1"><Button size="sm" variant="outline" onClick={()=>preview(f)}>{l("Xem","View")}</Button><Button size="sm" disabled={busy||!ready} onClick={()=>restore(f)}>{l("Khôi phục","Restore")}</Button></div></div>)}</div></section>
 <section className={panel}><h3 className="font-semibold">{l("Tìm kiếm nâng cao","Advanced search")}</h3><input className={field} value={query} onChange={e=>setQuery(e.target.value)} placeholder={l("Tên hoặc nội dung","Name or content")}/><div className="grid grid-cols-3 gap-2"><select className={field} value={mime} onChange={e=>setMime(e.target.value)}><option value="">{l("Tất cả","All")}</option>{["image/","video/","audio/","text/","application/"].map(m=><option key={m}>{m}</option>)}</select><select className={field} value={min} onChange={e=>setMin(e.target.value)}>{["0","1","100","1024"].map(n=><option key={n} value={n}>≥{n} MB</option>)}</select><select className={field} value={days} onChange={e=>setDays(e.target.value)}>{["0","7","30","365"].map(n=><option key={n} value={n}>{n==="0"?l("Mọi ngày","Any date"):n+"d"}</option>)}</select></div><div className="flex gap-2"><Button disabled={busy||!ready} onClick={()=>search(false)}>{l("Tìm tên","Find names")}</Button><Button variant="outline" disabled={busy||!ready||!query.trim()} onClick={()=>search(true)}>{l("Tìm nội dung","Find content")}</Button></div><p className="text-xs text-muted-foreground">{l("Tìm nội dung tối đa 20 tệp ≤8 MB; PDF văn bản tối đa 30 trang. Chưa có OCR. Kênh chỉ tìm dữ liệu đã quét.","Content: up to 20 files ≤8 MB; text PDF up to 30 pages. OCR not included. Channel search uses scanned metadata.")}</p><div className="max-h-64 overflow-auto">{results.map(f=><button type="button" key={f.id} className="block w-full text-left py-2 border-b text-sm break-all" onClick={()=>preview(f)}>{f.name}</button>)}{channelResults.map((s,i)=><p key={i} className="py-2 border-b text-sm break-all">{s}</p>)}</div></section>
 <section className={panel}><h3 className="font-semibold">{l("Trung tâm bảo mật","Security center")}</h3><div className="text-sm space-y-1"><p>{l("Khóa ứng dụng","App lock")}: {lockEnabled?"✓":"—"}</p><p>{l("Che màn hình","Privacy shield")}: {shield?"✓":"—"}</p><p>{l("Mã hóa Drive","Drive encryption")}: {encryption?encUnlocked?l("Đã mở khóa","Unlocked"):l("Đã khóa","Locked"):l("Chưa cấu hình","Not configured")}</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!ready} onClick={verify}>{l("Kiểm tra SHA-256","Verify SHA-256")}</Button><Button variant="outline" disabled={busy} onClick={listSessions}>{l("Phiên Telegram","Telegram sessions")}</Button></div><p className="text-xs text-muted-foreground">{l("Kiểm tra tối đa 20 tệp có hash, ≤8 MB; không tự xóa hoặc sửa dữ liệu.","Checks up to 20 hashed files ≤8 MB; never deletes or changes data.")}</p>{sessions.map((s,i)=><p key={i} className="text-xs break-all">{s}</p>)}</section>
 {busy&&<Button variant="outline" onClick={()=>active.current?.abort()}>{l("Hủy thao tác","Cancel operation")}</Button>}{notice&&<p role="status" className="text-sm rounded-xl border p-3">{notice}</p>}{confirm.dialog}</div>;
}
