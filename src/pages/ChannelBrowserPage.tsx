import { enqueueMedia, useMediaPrefetch, pauseMediaPrefetch, resumeMediaPrefetch } from "@/lib/telegram/mediaPrefetch";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import TelegramThumbnail, { clearTelegramThumbnails } from "@/components/preview/TelegramThumbnail";
import { useMediaPlayback } from "@/lib/telegram/mediaPlayback";
import { canStreamMedia, playMedia } from "@/lib/telegram/mediaPlayback";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useAppLockStore } from "@/stores/appLockStore";
import { FilePreviewModal } from "@/components/preview/FilePreviewModal";
import { emptyCache, emptyScan, scanTargets, peekBrowserCache, loadBrowserCache, saveBrowserCache, flushBrowserCache, type BrowserCache, type BrowserScan } from "@/lib/telegram/channelBrowserCache";
import type { TeleFile } from "@/lib/types";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { changeChannelTag, getChannelTags, syncChannelTags } from "@/lib/telegram/channelTagSync";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { OptionMenu } from "@/components/ui/option-menu";
import { useFolderPrivacy, fileBlocked, assertMessageAllowed } from "@/lib/secure/folderPrivacy";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Download, Radio, File, Loader2, Check, Play, Pause, Image as ImageIcon, Film } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getClient } from "@/lib/telegram/client";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { downloadFileFromTelegram } from "@/lib/telegram/downloader";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Channel = { id: string; title: string };
type Entry = { managed: boolean; channelId: string; id: number; name: string; size: number; kind: string; date: number };
const filters = ["all", "documents", "images", "video", "audio", "archives", "apps", "other"] as const;
type Filter = typeof filters[number];
function category(e: Entry): Exclude<Filter, "all"> {
  const ext = e.name.split(".").pop()?.toLowerCase() || "";
  const mime = e.kind.toLowerCase();
  if (["ipa", "apk", "exe", "msi", "dmg", "deb", "appimage"].includes(ext)) return "apps";
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz"].includes(ext) || /zip|compressed|x-tar|x-rar/.test(mime)) return "archives";
  if (mime.startsWith("image/") || ["jpg","jpeg","png","heic","webp","gif","svg"].includes(ext)) return "images";
  if (mime.startsWith("video/") || ["mp4","mov","mkv","avi","webm"].includes(ext)) return "video";
  if (mime.startsWith("audio/") || ["mp3","m4a","wav","flac","ogg","aac"].includes(ext)) return "audio";
  if (mime.startsWith("text/") || /pdf|msword|officedocument|opendocument|ms-excel|ms-powerpoint/.test(mime) || ["pdf","doc","docx","xls","xlsx","ppt","pptx","txt","csv","md","rtf","epub"].includes(ext)) return "documents";
  return "other";
}
function toEntry(m: any, channelId: string): Entry | null {
  const caption = typeof m.message === "string" ? m.message : "";
  const managed = caption.startsWith("teledrive_file:");
  if (!managed && /^(?:teledrive[_:-]|\{\s*"teledrive_)/i.test(caption)) return null;
  const doc = m.media?.document;
  const photo = m.media?.photo;
  if (!doc && !photo) return null;
  const id = Number(m.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const mime = doc?.mimeType || (photo ? "image/jpeg" : "application/octet-stream");
  const name = doc?.attributes?.find((a: any) => typeof a.fileName === "string")?.fileName
    || (photo ? `photo-${id}.jpg` : `file-${id}`);
  return { managed, channelId, id, name, size: Number(doc?.size || m.file?.size || 0), kind: mime, date: Number(m.date || 0) };
}

export default function ChannelBrowserPage() {
  const account = useAuthStore(s => s.phoneNumber);
  return account ? <ChannelBrowserContent key={account} account={account}/> : null;
}
function ChannelBrowserContent({account}:{account:string}) {
  const { t } = useTranslation("drive");
  const navigate=useNavigate();
  const location=useLocation();
  const appLocked=useAppLockStore(s=>s.isLocked);
  const nowPlaying=useMediaPlayback(s=>s.file);
  const playing=useMediaPlayback(s=>s.playing);
  useEffect(()=>{if(appLocked)clearTelegramThumbnails();return()=>clearTelegramThumbnails();},[account,appLocked]);
  const accountHash=useMemo(()=>bytesToHex(sha256(new TextEncoder().encode(account))).slice(0,32),[account]);
  const cache=useRef<BrowserCache>(peekBrowserCache(account)??emptyCache());
  const initial=cache.current;
  const initialScan=initial.scans[initial.selected]??emptyScan();
  const [hydrated,setHydrated]=useState(Boolean(peekBrowserCache(account)));
  const [preview,setPreview]=useState<TeleFile|null>(null);
  const sectionRef=useRef<HTMLElement|null>(null);
  const restoreScroll=useRef(true);
  const updateCache=(patch:Partial<BrowserCache>)=>{cache.current={...cache.current,...patch};saveBrowserCache(account,cache.current);};
  const storeScan=(id:string,next:BrowserScan)=>updateCache({scans:{...cache.current.scans,[id]:next}});
  const driveFiles = useFileStore(s => s.files);
  const privacy=useFolderPrivacy();
  const blockedMessages=useMemo(()=>new Set(driveFiles.filter(f=>fileBlocked(f,privacy)).flatMap(f=>[f.messageId,...(f.segments??[]).map(s=>s.messageId)].map(id=>canonicalChannelId(f.channelId)+":"+id))),[driveFiles,privacy]);
  const storageChannel=useEncryptionStore(s=>s.activeChannelId);
  const indexReady=useFileStore(s=>s.indexLoadState==="ready");
  const knownMessages=useMemo(()=>new Set(driveFiles.flatMap(f=>[f.messageId,...(f.segments??[]).map(s=>s.messageId)].map(id=>canonicalChannelId(f.channelId)+":"+id))),[driveFiles]);
  const managedFiles = useMemo(()=>new Map(driveFiles.map(f=>[canonicalChannelId(f.channelId)+":"+f.messageId,f])),[driveFiles]);
  const [syncingTags,setSyncingTags]=useState(false);
  const [tags, setTags] = useState<Record<string, string>>({});
  const [tagFilter, setTagFilter] = useState(initial.tagFilter);
  const [duplicates, setDuplicates] = useState(initial.duplicates);
  const [copyEntry, setCopyEntry] = useState<Entry | null>(null);
  const [destination, setDestination] = useState("");
  const [copying, setCopying] = useState(false);
  const entryKey = (e: Entry) => e.channelId + ":" + e.id;
  useEffect(() => {
    try { setTags(account ? getChannelTags(account) : {}); }
    catch { setTags({}); }
  }, [account]);
  const changeTag=(e:Entry,tag:string)=>{
    if(!account||syncingTags)return;
    try{setTags(changeChannelTag(account,entryKey(e),tag));}catch{toast.error(t("smart.saveFailed"));}
  };
  const syncTags=async()=>{
    if(!account||syncingTags||!window.confirm(t("smart.syncTagsConfirm")))return;
    setSyncingTags(true);
    try{const next=await syncChannelTags(account);if(useAuthStore.getState().phoneNumber===account){setTags(next);toast.success(t("smart.tagsSynced"));}}
    catch{toast.error(t("smart.tagsSyncFailed"));}
    finally{setSyncingTags(false);}
  };
  const downloadEntry = async (e: Entry) => {
    const latest=useFileStore.getState().files;
    assertMessageAllowed(latest,e.channelId,e.id);
    const f=latest.find(f=>canonicalChannelId(f.channelId)===e.channelId && f.messageId===e.id);
    if(e.managed && !f) { toast.error(t("smart.managedUnavailable")); return; }
    await downloadFileFromTelegram(e.channelId,e.id,f?.name??e.name,undefined,f?{segments:f.segments,enc:f.enc,plainSize:f.enc?.plainSize??f.size}:undefined);
  };
  const copyFile = async () => {
    if (!copyEntry || !destination || copying || destination === copyEntry.channelId) return;
    setCopying(true);
    try {
      const latest=useFileStore.getState().files;
      assertMessageAllowed(latest,copyEntry.channelId,copyEntry.id);
      const f=latest.find(f=>canonicalChannelId(f.channelId)===copyEntry.channelId&&f.messageId===copyEntry.id);
      if(copyEntry.managed || f?.enc || (f?.segments?.length??0)>1) { toast.error(t("smart.managedCopy")); return; }
      const client = getClient();
      const fromPeer = await client.getInputEntity(copyEntry.channelId);
      const toPeer = await client.getInputEntity(destination);
      if(useAuthStore.getState().phoneNumber!==account)throw Error("Account changed");
      assertMessageAllowed(useFileStore.getState().files,copyEntry.channelId,copyEntry.id);
      await client.forwardMessages(toPeer, { messages: [copyEntry.id], fromPeer });
      toast.success(t("smart.copied")); setCopyEntry(null);
    } catch (e) { toast.error(t("smart.copyFailed")); }
    finally { setCopying(false); }
  };
  const [channels, setChannels] = useState<Channel[]>(initial.channels);
  const [channel, setChannel] = useState(initial.selected);
  const [entries, setEntries] = useState<Entry[]>(initialScan.entries);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(initialScan.done);
  const [scanned, setScanned] = useState(initialScan.scanned);
  const [query, setQuery] = useState(initial.query);
  const [filter, setFilter] = useState<Filter>(filters.includes(initial.filter as Filter)?initial.filter as Filter:"all");
  const [loadingChannels, setLoadingChannels] = useState(false);
  const generation=useRef(0);
  const alive=useRef(false);
  const running=useRef(false);
  const scrollHost=()=>sectionRef.current?.closest("main") ?? sectionRef.current?.parentElement;
  const rememberScroll=()=>{const host=scrollHost();const id=cache.current.selected;const scan=cache.current.scans[id];if(host&&scan)storeScan(id,{...scan,scrollTop:host.scrollTop});};
  const showScan=(scan:BrowserScan)=>{setEntries(scan.entries);setScanned(scan.scanned);setDone(scan.done);};
  const loadChannels=async()=>{
    setLoadingChannels(true);setError("");
    try{
      const client=getClient();if(!client.connected)await client.connect();
      const result:Channel[]=[];
      for await(const dialog of client.iterDialogs({})){
        if(!alive.current||useAuthStore.getState().phoneNumber!==account)return;
        const entity=dialog.entity as any;
        if(entity?.className!=="Channel")continue;
        result.push({id:canonicalChannelId(String(entity.id)),title:dialog.title||String(entity.id)});
      }
      if(alive.current){setChannels(result);updateCache({channels:result});}
    }catch(e){if(alive.current)setError(String(e));}
    finally{if(alive.current)setLoadingChannels(false);}
  };
  useEffect(()=>{
    alive.current=true;
    let cancelled=false;
    void loadBrowserCache(account).then(value=>{
      if(cancelled)return;
      cache.current=value;
      setChannels(value.channels);setChannel(value.selected);showScan(value.scans[value.selected]??emptyScan());
      setQuery(value.query);setFilter(filters.includes(value.filter as Filter)?value.filter as Filter:"all");
      setTagFilter(value.tagFilter);setDuplicates(value.duplicates);restoreScroll.current=true;setHydrated(true);
      if(!value.channels.length)void loadChannels();
    });
    return()=>{cancelled=true;alive.current=false;generation.current++;running.current=false;flushBrowserCache(account);};
  },[account]);
  useEffect(()=>{
    if(!hydrated)return;
    updateCache({filter,query,tagFilter,duplicates});
  },[hydrated,filter,query,tagFilter,duplicates]);
  useEffect(()=>{
    if(!hydrated)return;
    const host=scrollHost();
    if(!host)return;
    if(restoreScroll.current){
      restoreScroll.current=false;
      host.scrollTop=cache.current.scans[cache.current.selected]?.scrollTop??0;
    }
    const onScroll=()=>rememberScroll();
    host.addEventListener("scroll",onScroll,{passive:true});
    return()=>host.removeEventListener("scroll",onScroll);
  },[hydrated,channel,entries.length]);
  useEffect(()=>{
    if(!preview)return;
    if(appLocked){setPreview(null);return;}
    try{assertMessageAllowed(driveFiles,preview.channelId,preview.messageId);}
    catch{setPreview(null);}
  },[privacy,driveFiles,preview,appLocked]);
  const scan=async(id:string,reset:boolean)=>{
    if(!id||(!reset&&running.current))return;
    const token=++generation.current;running.current=true;setBusy(true);setError("");
    let current:BrowserScan=reset?{...emptyScan(),targets:scanTargets(id,cache.current.channels)}:cache.current.scans[id]??emptyScan();
    if(!current.targets.length)current={...current,targets:scanTargets(id,cache.current.channels)};
    storeScan(id,current);showScan(current);
    try{
      const client=getClient();if(!client.connected)await client.connect();
      const valid=()=>alive.current&&generation.current===token&&useAuthStore.getState().phoneNumber===account;
      const map=new Map(current.entries.map(e=>[entryKey(e),e]));
      while(current.offset<current.targets.length&&valid()){
        const target=current.targets[current.offset];const peer=await client.getInputEntity(target);
        while(valid()){
          const page=await client.getMessages(peer,{limit:100,offsetId:current.cursor});
          if(!valid())return;
          if(!page.length){current={...current,offset:current.offset+1,cursor:0};storeScan(id,current);break;}
          const oldest=Math.min(...page.map(m=>Number(m.id)).filter(n=>n>0));
          if(!Number.isFinite(oldest)||(current.cursor&&oldest>=current.cursor))throw Error("History pagination did not advance");
          for(const m of page){const e=toEntry(m,target);if(e)map.set(entryKey(e),e);}
          current={...current,entries:[...map.values()],heads:{...current.heads,[target]:Math.max(current.heads?.[target]??0,...page.map(m=>Number(m.id)||0))},cursor:oldest,scanned:current.scanned+page.length,scrollTop:cache.current.scans[id]?.scrollTop??0};
          storeScan(id,current);showScan(current);
        }
      }
      if(valid()){current={...current,done:true,lastSync:Date.now(),scrollTop:cache.current.scans[id]?.scrollTop??0};storeScan(id,current);showScan(current);}
    }catch(e){if(generation.current===token&&alive.current)setError(String(e));}
    finally{if(generation.current===token&&alive.current){running.current=false;setBusy(false);flushBrowserCache(account);}}
  };
  const syncNew=async(id:string)=>{
    const old=cache.current.scans[id];
    if(!old?.done||running.current||!navigator.onLine||Date.now()-(old.lastSync??0)<60_000)return;
    const token=++generation.current;running.current=true;setBusy(true);setError("");
    const valid=()=>alive.current&&generation.current===token&&useAuthStore.getState().phoneNumber===account;
    try{
      const client=getClient();if(!client.connected)await client.connect();
      const map=new Map(old.entries.map(e=>[entryKey(e),e]));
      const heads={...old.heads};let count=0;
      for(const target of scanTargets(id,cache.current.channels)){
        if(!valid())return;
        const peer=await client.getInputEntity(target);
        const minId=heads[target]??Math.max(0,...old.entries.filter(e=>e.channelId===target).map(e=>e.id));
        let cursor=0,newest=minId;
        while(valid()){
          const page=await client.getMessages(peer,{limit:100,offsetId:cursor,minId});
          if(!valid())return;if(!page.length)break;
          const ids=page.map(m=>Number(m.id)).filter(n=>Number.isSafeInteger(n)&&n>minId);
          if(!ids.length)break;
          const oldest=Math.min(...ids);if(cursor&&oldest>=cursor)throw Error("History pagination did not advance");
          newest=Math.max(newest,...ids);cursor=oldest;count+=ids.length;
          for(const m of page){const e=toEntry(m,target);if(e&&e.id>minId)map.set(entryKey(e),e);}
        }
        heads[target]=newest;
      }
      if(valid()){
        const current={...old,entries:[...map.values()].sort((a,b)=>b.date-a.date||b.id-a.id),heads,scanned:old.scanned+count,lastSync:Date.now(),scrollTop:cache.current.scans[id]?.scrollTop??0};
        storeScan(id,current);showScan(current);
      }
    }catch(e){if(valid())setError(String(e));}
    finally{if(valid()){running.current=false;setBusy(false);flushBrowserCache(account);}}
  };
  useEffect(()=>{
    if(!hydrated||!channel||appLocked)return;
    const run=()=>{if(!document.hidden){const saved=cache.current.scans[channel];if(saved&&!saved.done&&!running.current)void scan(channel,false);else void syncNew(channel);}};
    run();window.addEventListener("online",run);document.addEventListener("visibilitychange",run);
    return()=>{window.removeEventListener("online",run);document.removeEventListener("visibilitychange",run);};
  },[hydrated,channel,appLocked]);
  const select=(id:string)=>{
    if(id===cache.current.selected)return;
    rememberScroll();generation.current++;running.current=false;setBusy(false);setError("");
    setFilter("all");setQuery("");setTagFilter("");setDuplicates(false);setChannel(id);
    updateCache({selected:id,filter:"all",query:"",tagFilter:"",duplicates:false});
    const previous=cache.current.scans[id];restoreScroll.current=true;showScan(previous??emptyScan());
    if(id&&!previous)void scan(id,true);
  };
  useEffect(()=>{
    if(!hydrated||new URLSearchParams(location.search).get("source")!=="me")return;
    if(cache.current.selected!=="me")select("me");
    else if(!cache.current.scans.me)void scan("me",true);
    navigate("/drive/channels",{replace:true});
  },[hydrated,location.search]);
  const previewEntry=(e:Entry)=>{
    if(appLocked||useAuthStore.getState().phoneNumber!==account)return;
    try{
      const latest=useFileStore.getState().files;assertMessageAllowed(latest,e.channelId,e.id);
      const f=latest.find(f=>canonicalChannelId(f.channelId)===e.channelId&&f.messageId===e.id);
      if(e.managed&&!f){toast.error(t("smart.managedUnavailable"));return;}
      const file=f??{id:"channel-preview-"+accountHash+"-"+e.channelId.replace(/[^\w-]/g,"_")+"-"+e.id,channelId:e.channelId,messageId:e.id,name:e.name,mime:e.kind,size:e.size,folderPath:"/",uploadedAt:e.date*1000};
      if(canStreamMedia(file)&&playMedia(file)){setPreview(null);return;}
      setPreview(file);
    }catch(e){toast.error(String(e));}
  };
  const duplicateKeys = useMemo(() => {
    const groups = new Map<string, Entry[]>();
    for (const e of entries) {
      if (e.size <= 0) continue;
      const k = e.name.normalize("NFC").toLowerCase() + ":" + e.size;
      const g = groups.get(k) || []; g.push(e); groups.set(k,g);
    }
    return new Set([...groups.values()].filter(g => g.length > 1).flatMap(g => g.map(entryKey)));
  }, [entries]);
  const exactDuplicateKeys = useMemo(() => {
    const hashes = new Map<string,string[]>();
    for (const f of driveFiles) {
      if (f.trashed || !f.hash || f.size <= 0) continue;
      const k = f.hash.toLowerCase() + ":" + (f.enc?.plainSize ?? f.size);
      const g = hashes.get(k) || []; g.push(canonicalChannelId(f.channelId)+":"+f.messageId); hashes.set(k,g);
    }
    return new Set([...hashes.values()].filter(g => new Set(g).size > 1).flat());
  }, [driveFiles]);
  const visible = useMemo(() => entries.filter(e =>
    !privacy.error && !blockedMessages.has(entryKey(e)) && (!e.managed || managedFiles.has(entryKey(e)) || !privacy.roots.length) &&
    (!privacy.roots.length || (storageChannel && (canonicalChannelId(storageChannel)!==e.channelId || (indexReady && knownMessages.has(entryKey(e)))))) &&
    (filter === "all" || category(e) === filter) &&
    (!tagFilter || tags[entryKey(e)] === tagFilter) &&
    (!duplicates || duplicateKeys.has(entryKey(e)) || exactDuplicateKeys.has(entryKey(e))) &&
    (managedFiles.get(entryKey(e))?.name??e.name).toLowerCase().includes(query.trim().toLowerCase())
  ), [entries, filter, query, tagFilter, tags, duplicates, duplicateKeys, exactDuplicateKeys,blockedMessages,privacy.error,privacy.roots,storageChannel,indexReady,knownMessages,managedFiles]);
  const navigatePhoto=(direction:-1|1)=>{if(!preview)return;const photos=visible.filter(e=>category(e)==="images");const index=photos.findIndex(e=>canonicalChannelId(preview.channelId)===e.channelId&&preview.messageId===e.id);if(index>=0&&photos[index+direction])previewEntry(photos[index+direction]);};
  const prefetch=useMediaPrefetch();
  const mediaFiles=useMemo(()=>entries.filter(e=>!privacy.error&&!blockedMessages.has(entryKey(e))&&(!privacy.roots.length||(storageChannel&&(canonicalChannelId(storageChannel)!==e.channelId||(indexReady&&knownMessages.has(entryKey(e))))))).flatMap(e=>{
    const f=managedFiles.get(entryKey(e));
    if(e.managed&&!f)return [];
    if(category(e)!=="audio"&&category(e)!=="video")return [];
    return [f??{id:"channel-preview-"+accountHash+"-"+e.channelId.replace(/[^\w-]/g,"_")+"-"+e.id,channelId:e.channelId,messageId:e.id,name:e.name,mime:e.kind,size:e.size,folderPath:"/",uploadedAt:e.date*1000}];
  }),[entries,managedFiles,accountHash,privacy.error,privacy.roots,blockedMessages,storageChannel,indexReady,knownMessages]);
  useEffect(()=>{
    if(!hydrated||!channel||!done||appLocked||!isTauriRuntime()||!mediaFiles.length)return;
    try{enqueueMedia(account,channel,mediaFiles);}catch{/* Cache unavailable */}
  },[hydrated,channel,done,appLocked,mediaFiles,account]);
  const prefetchAll=()=>{
    const total=mediaFiles.reduce((n,f)=>n+f.size,0);
    if(!window.confirm(t("media.prefetchConfirm",{size:(total/1024**3).toFixed(2)})))return;
    try{enqueueMedia(account,channel,mediaFiles,true);}catch{toast.error(t("media.prefetchBlocked"));}
  };
  const channelTitle=(id:string)=>id==="me"?t("channels.savedMessages"):channels.find(c=>c.id===id)?.title??id;
  const tagOptions=["personal","work","important"].map(v=>({value:v,label:t("smart."+v),className:v==="important"?"text-red-600 dark:text-red-300":v==="work"?"text-green-600 dark:text-green-300":"text-blue-600 dark:text-blue-300"}));
  if(!hydrated)return <div className="p-6 flex justify-center"><Loader2 className="animate-spin size-6"/></div>;
  return <section ref={sectionRef} className="p-4 space-y-4">
    <h1 className="text-xl font-bold flex items-center gap-2"><Radio className="size-5"/>{t("channels.title")}</h1>
    <OptionMenu label={t("channels.choose")} value={channel} onChange={select} className="w-full" options={[{value:"",label:t("channels.choose")},{value:"me",label:t("channels.savedMessages")},{value:"*",label:t("smart.allChannels")},...channels.map(c=>({value:c.id,label:c.title}))]}/>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={loadingChannels} onClick={() => void loadChannels()}><RefreshCw className="size-4"/>{t("channels.reload")}</Button>
      <Button variant="outline" disabled={!channel || busy} onClick={() => void scan(channel, true)}>{t("channels.scan")}</Button>
      {busy && <Button variant="outline" onClick={() => { generation.current++; running.current = false; setBusy(false); }}>{t("channels.stop")}</Button>}
      {!busy && !done && channel && Boolean(cache.current.scans[channel]) && <Button onClick={() => void scan(channel, false)}>{t("channels.resume")}</Button>}
    </div>
    {channel&&isTauriRuntime()&&<div className="rounded-xl border border-border bg-card p-3 space-y-2"><div className="flex items-center justify-between gap-2"><span className="text-xs font-medium">{t("media.cacheTitle")}</span><Button size="sm" variant="outline" disabled={!mediaFiles.length||busy} onClick={prefetchAll}>{t("media.prefetchAll")}</Button></div>{prefetch.files>0&&<><div className="h-1.5 bg-muted rounded-full overflow-hidden"><div className="h-full bg-blue-500" style={{width:Math.min(100,prefetch.planned?prefetch.cached/prefetch.planned*100:0)+"%"}}/></div><div className="flex justify-between items-center gap-2"><span className="text-xs text-muted-foreground">{t(prefetch.blocked?"media.prefetchBlocked":prefetch.running?"media.prefetchRunning":"media.prefetchProgress",{done:prefetch.finished,total:prefetch.files,size:(prefetch.cached/1024**3).toFixed(2)})}</span><Button size="sm" variant="ghost" onClick={prefetch.running?pauseMediaPrefetch:resumeMediaPrefetch}>{t(prefetch.running?"media.pause":"media.retry")}</Button></div></>}</div>}
    <input className="w-full min-h-11 border border-border rounded-xl px-3 bg-card" placeholder={t("channels.search")} value={query} onChange={e => setQuery(e.target.value)}/>
    {channel && <div role="group" aria-label={t("channels.filterLabel")} className="flex w-full min-w-0 flex-nowrap gap-2 overflow-x-auto overscroll-x-contain no-scrollbar py-1">
      {filters.map(f => <Button key={f} type="button" variant={filter === f ? "default" : "outline"} aria-pressed={filter === f} onClick={() => setFilter(f)} className="shrink-0 min-h-11 rounded-full whitespace-nowrap px-4">
        {filter === f && <Check className="size-4"/>}{t("channels.filters." + f)}
      </Button>)}
    </div>}
    {channel && <div className="flex flex-wrap gap-2 items-center">
      <OptionMenu label={t("smart.tags")} value={tagFilter} onChange={setTagFilter} options={[{value:"",label:t("smart.allTags")},...tagOptions]}/>
      <Button variant="outline" disabled={syncingTags||!account} onClick={()=>void syncTags()}>{t(syncingTags?"smart.syncingTags":"smart.syncTags")}</Button>
      <Button variant={duplicates?"default":"outline"} aria-pressed={duplicates} onClick={()=>setDuplicates(v=>!v)}>{t("smart.duplicates")}</Button>
    </div>}
    {loadingChannels && <Loader2 className="animate-spin size-5"/>}
    {error && <p role="alert" className="text-sm text-red-600 break-words">{error}</p>}
    {channel && <p role="status" className="text-xs text-muted-foreground">{t("channels.summary", { scanned, count: entries.length })} {busy ? t("channels.scanning") : done ? t("channels.done") : ""}</p>}
    {channel && <p className="text-xs text-muted-foreground">{t("channels.filteredCount", { shown: visible.length, total: entries.length })}</p>}
    {channel && !busy && !error && visible.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{t("channels.noMatches")}</p>}
    <div className="divide-y divide-border rounded-xl border border-border bg-card">
    {visible.map(e => {
      const kind=category(e);
      const managed=managedFiles.get(entryKey(e));
      const name=managed?.name??e.name;
      const isPlaying=nowPlaying?.channelId===e.channelId&&nowPlaying.messageId===e.id&&playing;
      const visual=kind==="images"||kind==="video";
      return <article key={entryKey(e)} className="p-3 space-y-2.5">
       {visual&&!e.managed&&<button type="button" className="relative block w-full overflow-hidden text-left" onClick={()=>previewEntry(e)} aria-label={t("channels.preview")}>
        <TelegramThumbnail account={account} channelId={e.channelId} messageId={e.id} video={kind==="video"}/>
        {kind==="video"&&<span className="absolute inset-0 flex items-center justify-center"><span className="size-14 bg-black/55 text-white rounded-full flex items-center justify-center"><Play className="size-7 fill-current"/></span></span>}
        {e.size>0&&<span className="absolute top-2 left-2 rounded-lg bg-black/55 text-white text-xs px-2 py-1">{(e.size/1048576).toFixed(1)} MB</span>}
       </button>}
       <div className="flex items-center gap-3">
        <button type="button" aria-label={t("channels.preview")} onClick={()=>previewEntry(e)} className="size-12 rounded-full bg-[#168bea] text-white flex items-center justify-center shrink-0">
         {kind==="audio"?(isPlaying?<Pause className="size-6 fill-current"/>:<Play className="size-6 fill-current"/>):kind==="video"?<Film className="size-5"/>:kind==="images"?<ImageIcon className="size-5"/>:<File className="size-5"/>}
        </button>
        <button type="button" onClick={()=>previewEntry(e)} className="min-w-0 flex-1 text-left"><p className="break-words [overflow-wrap:anywhere] text-sm font-medium text-[#168bea]">{name}</p><p className="text-xs text-muted-foreground">{e.size>0?((e.size/1048576).toFixed(2)+" MB · "):""}{channelTitle(e.channelId)}</p></button>
        <Button variant="ghost" size="icon" aria-label={t("channels.download")} onClick={()=>void downloadEntry(e).catch(err=>toast.error(String(err)))}><Download className="size-5"/></Button>
       </div>
       <div className="flex flex-wrap gap-2 items-center justify-end">
        {exactDuplicateKeys.has(entryKey(e))?<span className="text-xs text-amber-700 dark:text-amber-300 mr-auto">{t("smart.exact")}</span>:duplicateKeys.has(entryKey(e))?<span className="text-xs text-amber-700 dark:text-amber-300 mr-auto">{t("smart.suspected")}</span>:null}
        <OptionMenu label={t("smart.tags")} value={tags[entryKey(e)]||""} disabled={syncingTags} onChange={v=>changeTag(e,v)} options={[{value:"",label:t("smart.noTag")},...tagOptions]} className="!min-h-8 text-xs"/>
        <Button size="sm" variant="ghost" disabled={e.managed||Boolean(managed?.enc)||(managed?.segments?.length??0)>1} onClick={()=>{setCopyEntry(e);setDestination("");}}>{t("smart.copy")}</Button>
       </div>
      </article>;
    })}
    </div>
    <Dialog open={!!copyEntry} onOpenChange={open=>{if(!open&&!copying)setCopyEntry(null);}}>
      <DialogContent>
        <DialogTitle>{t("smart.copy")}</DialogTitle>
        <DialogDescription>{t("smart.copyHint")}</DialogDescription>
        <OptionMenu label={t("smart.destination")} value={destination} disabled={copying} onChange={setDestination} className="w-full" options={[{value:"",label:t("smart.destination")},...[{id:"me",title:t("channels.savedMessages")},...channels].filter(c=>c.id!==copyEntry?.channelId).map(c=>({value:c.id,label:c.title}))]}/>
        <Button disabled={!destination||copying} onClick={()=>void copyFile()}>{t("smart.copy")}</Button>
      </DialogContent>
    </Dialog>
    {preview&&!appLocked&&createPortal(<FilePreviewModal key={preview.id} file={preview} readOnly onNavigatePhoto={preview.mime.startsWith("image/")?navigatePhoto:undefined} onClose={()=>setPreview(null)}/>,document.body)}
  </section>;
}
