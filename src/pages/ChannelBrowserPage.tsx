import { isPrefetchMedia, telegramMediaSize } from "@/lib/telegram/mediaDiskCache";
import { enqueueMedia } from "@/lib/telegram/mediaPrefetch";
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
import { RefreshCw, Download, Radio, File, Loader2, Check, Play, Pause, Image as ImageIcon, Film, Search, ScanLine, Square, Tags, AlertCircle, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirmAction } from "@/components/ui/use-confirm-action";
import { hasNewHistoryWindow, newHistoryPage } from "@/lib/telegram/channelHistoryPagination";
import { logger } from "@/lib/logger";
import { getClient } from "@/lib/telegram/client";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { downloadFileFromTelegram } from "@/lib/telegram/downloader";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Channel = { id: string; title: string };
type Entry = { managed: boolean; channelId: string; id: number; name: string; size: number; kind: string; date: number };
const PAGE_SIZE = 40;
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
  if (!managed && /^(?:tdv1:|teledrive[_:-]|\{\s*"teledrive_)/i.test(caption)) return null;
  const doc = m.media?.document;
  const photo = m.media?.photo;
  if (!doc && !photo) return null;
  const id = Number(m.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const mime = doc?.mimeType || (photo ? "image/jpeg" : "application/octet-stream");
  const name = doc?.attributes?.find((a: any) => typeof a.fileName === "string")?.fileName
    || (photo ? `photo-${id}.jpg` : `file-${id}`);
  return { managed, channelId, id, name, size: telegramMediaSize(m), kind: mime, date: Number(m.date || 0) };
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
  const [hydrated,setHydrated]=useState(false);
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
  const confirmation=useConfirmAction();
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
  const syncTags=()=>{
    if(!account||syncingTags)return;
    confirmation.request({title:t("smart.syncTagsConfirm"),description:"",label:t("actions.confirm",{defaultValue:"OK"}),destructive:false,run:async()=>{
    if(useAuthStore.getState().phoneNumber!==account||useAppLockStore.getState().isLocked)return;
    setSyncingTags(true);
    try{const next=await syncChannelTags(account);if(useAuthStore.getState().phoneNumber===account){setTags(next);toast.success(t("smart.tagsSynced"));}}
    catch{toast.error(t("smart.tagsSyncFailed"));}
    finally{setSyncingTags(false);}
    }});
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
  const [channels, setChannels] = useState<Channel[]>(initial.channels.filter(c=>c.title!=="TeleDrive Private Vault"));
  const [channel, setChannel] = useState(initial.selected);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [pageIndex,setPageIndex]=useState(initialScan.pageIndex??0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"scan"|"sync"|null>(null);
  const [channelError,setChannelError]=useState(false);
  const loadingRef=useRef(false);
  const [done, setDone] = useState(initialScan.done);
  const [scanned, setScanned] = useState(initialScan.scanned);
  const [query, setQuery] = useState(initial.query);
  const [filter, setFilter] = useState<Filter>(filters.includes(initial.filter as Filter)?initial.filter as Filter:"all");
  const [loadingChannels, setLoadingChannels] = useState(false);
  const generation=useRef(0);
  const alive=useRef(false);
  const running=useRef(false);
  const scrollHost=()=>sectionRef.current?.closest("main") ?? sectionRef.current?.parentElement;
  const rememberScroll=()=>{const host=scrollHost();const id=cache.current.selected;const scan=cache.current.scans[id];if(host&&scan&&scan.scrollTop!==host.scrollTop)storeScan(id,{...scan,scrollTop:host.scrollTop});};
  const changePage=(page:number)=>{setPageIndex(page);const id=cache.current.selected;const scan=cache.current.scans[id];if(scan)storeScan(id,{...scan,pageIndex:page,scrollTop:0});const host=scrollHost();if(host)host.scrollTop=0;};
  const showScan=(scan:BrowserScan)=>{setEntries(scan.entries);setScanned(scan.scanned);setDone(scan.done);};
  const loadChannels=async()=>{
    if(loadingRef.current||useAppLockStore.getState().isLocked)return;
    loadingRef.current=true;setLoadingChannels(true);setChannelError(false);
    try{
      const client=getClient();if(!client.connected)await client.connect();
      const result=new Map<string,Channel>();
      for await(const dialog of client.iterDialogs({})){
        if(!alive.current||useAuthStore.getState().phoneNumber!==account||useAppLockStore.getState().isLocked)return;
        const entity=dialog.entity as any;
        if(entity?.className!=="Channel"||dialog.title==="TeleDrive Private Vault")continue;
        const id=canonicalChannelId(String(entity.id));
        result.set(id,{id,title:dialog.title||String(entity.id)});
      }
      if(alive.current&&useAuthStore.getState().phoneNumber===account&&!useAppLockStore.getState().isLocked){const list=[...result.values()];setChannels(list);updateCache({channels:list});}
    }catch(e){logger.warn("[ChannelBrowser] Channel list refresh failed",e);if(alive.current)setChannelError(true);}
    finally{loadingRef.current=false;if(alive.current)setLoadingChannels(false);}
  };
  useEffect(()=>{
    alive.current=true;
    let cancelled=false;
    void loadBrowserCache(account).then(value=>{
      if(cancelled)return;
      cache.current=value;
      const safeChannels=value.channels.filter(c=>c.title!=="TeleDrive Private Vault");
      const vaultIds=new Set(value.channels.filter(c=>c.title==="TeleDrive Private Vault").map(c=>c.id));
      const selected=vaultIds.has(value.selected)?"":value.selected;
      const scans=vaultIds.size?Object.fromEntries(Object.entries(value.scans).filter(([id])=>!vaultIds.has(id)).map(([id,scan])=>[id,{...scan,entries:scan.entries.filter(e=>!vaultIds.has(e.channelId)),targets:scan.targets.filter(id=>!vaultIds.has(id)),offset:scan.targets.some(id=>vaultIds.has(id))?0:scan.offset,cursor:scan.targets.some(id=>vaultIds.has(id))?0:scan.cursor}])):value.scans;
      cache.current=vaultIds.size?{...value,channels:safeChannels,selected,scans}:value;if(vaultIds.size)saveBrowserCache(account,cache.current);
      setChannels(safeChannels);setChannel(selected);showScan(scans[selected]??emptyScan());setPageIndex(scans[selected]?.pageIndex??0);
      setQuery(value.query);setFilter(filters.includes(value.filter as Filter)?value.filter as Filter:"all");
      setTagFilter(value.tagFilter);setDuplicates(value.duplicates);restoreScroll.current=true;setHydrated(true);
      if(!value.channels.length&&!useAppLockStore.getState().isLocked)void loadChannels();
    });
    return()=>{cancelled=true;alive.current=false;generation.current++;running.current=false;flushBrowserCache(account);};
  },[account]);
  useEffect(()=>{if(hydrated&&!appLocked&&!cache.current.channels.length&&!loadingRef.current)void loadChannels();},[hydrated,appLocked]);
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
    const source=channel;
    const persist=()=>{if(cache.current.selected!==source)return;const saved=cache.current.scans[source];if(saved&&saved.scrollTop!==host.scrollTop)storeScan(source,{...saved,scrollTop:host.scrollTop});};
    let timer:ReturnType<typeof setTimeout>|undefined;
    const onScroll=()=>{if(timer!==undefined)clearTimeout(timer);timer=setTimeout(()=>{timer=undefined;persist();},250);};
    host.addEventListener("scroll",onScroll,{passive:true});
    return()=>{host.removeEventListener("scroll",onScroll);if(timer!==undefined){clearTimeout(timer);persist();if(!alive.current)flushBrowserCache(account);}};
  },[hydrated,channel]);
  useEffect(()=>{
    if(!preview)return;
    if(appLocked){setPreview(null);return;}
    try{assertMessageAllowed(driveFiles,preview.channelId,preview.messageId);}
    catch{setPreview(null);}
  },[privacy,driveFiles,preview,appLocked]);
  const scan=async(id:string,reset:boolean)=>{
    if(!id||running.current||useAppLockStore.getState().isLocked||document.hidden)return;
    const token=++generation.current;running.current=true;setBusy(true);setError(null);
    const valid=()=>alive.current&&generation.current===token&&useAuthStore.getState().phoneNumber===account&&!useAppLockStore.getState().isLocked;
    if(reset)changePage(0);
    let lastPaint=0;
    let current:BrowserScan=reset?{...emptyScan(),targets:scanTargets(id,cache.current.channels)}:cache.current.scans[id]??emptyScan();
    if(!current.targets.length)current={...current,targets:scanTargets(id,cache.current.channels)};
    storeScan(id,current);showScan(current);
    try{
      const client=getClient();if(!client.connected)await client.connect();
      if(!valid())return;
      const map=new Map(current.entries.map(e=>[entryKey(e),e]));
      while(current.offset<current.targets.length&&valid()){
        const target=current.targets[current.offset];const peer=await client.getInputEntity(target);
        while(valid()){
          const page=await client.getMessages(peer,{limit:100,offsetId:current.cursor});
          if(!valid())return;
          if(!page.length){current={...current,offset:current.offset+1,cursor:0,scrollTop:cache.current.scans[id]?.scrollTop??0,pageIndex:cache.current.scans[id]?.pageIndex??0};storeScan(id,current);break;}
          const oldest=Math.min(...page.map(m=>Number(m.id)).filter(n=>n>0));
          if(!Number.isFinite(oldest)||(current.cursor&&oldest>=current.cursor))throw Error("History pagination did not advance");
          for(const m of page){const e=toEntry(m,target);if(e)map.set(entryKey(e),e);}
          current={...current,entries:[...map.values()],heads:{...current.heads,[target]:Math.max(current.heads?.[target]??0,...page.map(m=>Number(m.id)||0))},cursor:oldest,scanned:current.scanned+page.length,scrollTop:cache.current.scans[id]?.scrollTop??0,pageIndex:cache.current.scans[id]?.pageIndex??0};
          storeScan(id,current);
          if(Date.now()-lastPaint>=250){lastPaint=Date.now();showScan(current);}
          // Yield between Telegram pages so WebKit can handle taps and scrolling.
          await new Promise<void>(resolve=>setTimeout(resolve,0));
        }
      }
      if(valid()){current={...current,done:true,lastSync:Date.now(),scrollTop:cache.current.scans[id]?.scrollTop??0,pageIndex:cache.current.scans[id]?.pageIndex??0};storeScan(id,current);showScan(current);}
    }catch(e){logger.warn("[ChannelBrowser] History scan failed",e);if(valid()){showScan(cache.current.scans[id]??current);setError("scan");}}
    finally{if(generation.current===token&&alive.current){running.current=false;setBusy(false);flushBrowserCache(account);}}
  };
  const syncNew=async(id:string,force=false)=>{
    const old=cache.current.scans[id];
    if(!old?.done||running.current||useAppLockStore.getState().isLocked||document.hidden||!navigator.onLine||(!force&&Date.now()-(old.lastSync??0)<60_000))return;
    const token=++generation.current;running.current=true;setBusy(true);setError(null);
    const valid=()=>alive.current&&generation.current===token&&useAuthStore.getState().phoneNumber===account&&!useAppLockStore.getState().isLocked;
    try{
      const client=getClient();if(!client.connected)await client.connect();
      if(!valid())return;
      const map=new Map(old.entries.map(e=>[entryKey(e),e]));
      const heads={...old.heads};let count=0;
      for(const target of scanTargets(id,cache.current.channels)){
        if(!valid())return;
        const peer=await client.getInputEntity(target);
        if(!valid())return;
        const minId=heads[target]??old.entries.reduce((max,e)=>e.channelId===target?Math.max(max,e.id):max,0);
        let cursor=0,newest=minId;
        while(valid()&&hasNewHistoryWindow(cursor,minId)){
          // Avoid GramJS's uninitialized request on an exhausted minId/offsetId window.
          const page=await client.getMessages(peer,{limit:100,offsetId:cursor});
          if(!valid())return;
          const step=newHistoryPage(page.map(m=>Number(m.id)),cursor,minId);
          if(!step.ids.length)break;
          newest=Math.max(newest,...step.ids);cursor=step.cursor;count+=step.ids.length;
          for(const m of page){const e=toEntry(m,target);if(e&&step.ids.includes(e.id))map.set(entryKey(e),e);}
          if(step.done)break;
          await new Promise<void>(resolve=>setTimeout(resolve,0));
        }
        heads[target]=newest;
      }
      if(valid()){
        const current={...old,entries:count?[...map.values()].sort((a,b)=>b.date-a.date||b.id-a.id):old.entries,heads,scanned:old.scanned+count,lastSync:Date.now(),scrollTop:cache.current.scans[id]?.scrollTop??0,pageIndex:cache.current.scans[id]?.pageIndex??0};
        storeScan(id,current);showScan(current);
      }
    }catch(e){logger.warn("[ChannelBrowser] Incremental sync failed",e);if(valid())setError("sync");}
    finally{if(generation.current===token&&alive.current){running.current=false;setBusy(false);flushBrowserCache(account);}}
  };
  useEffect(()=>{
    if(!hydrated||!channel||appLocked||(channel==="*"&&loadingChannels&&!cache.current.channels.length))return;
    const run=()=>{if(!document.hidden&&cache.current.selected===channel&&!running.current&&!(channel==="*"&&loadingRef.current&&!cache.current.channels.length)){const saved=cache.current.scans[channel];if(!saved)void scan(channel,true);else if(!saved.done)void scan(channel,false);else void syncNew(channel);}};
    // Let selection and cached rows paint before any network/history work begins.
    const timer=setTimeout(run,150);window.addEventListener("online",run);document.addEventListener("visibilitychange",run);
    return()=>{clearTimeout(timer);window.removeEventListener("online",run);document.removeEventListener("visibilitychange",run);};
  },[hydrated,channel,appLocked,loadingChannels]);
  useEffect(()=>{if(appLocked){generation.current++;running.current=false;setBusy(false);flushBrowserCache(account);}},[appLocked,account]);
  const select=(id:string)=>{
    if(id===cache.current.selected)return;
    rememberScroll();generation.current++;running.current=false;setBusy(false);setError(null);setPreview(null);
    setFilter("all");setQuery("");setTagFilter("");setDuplicates(false);setChannel(id);
    updateCache({selected:id,filter:"all",query:"",tagFilter:"",duplicates:false});
    const previous=cache.current.scans[id];restoreScroll.current=true;setPageIndex(previous?.pageIndex??0);showScan(previous??emptyScan());
  };
  useEffect(()=>{
    if(!hydrated||new URLSearchParams(location.search).get("source")!=="me")return;
    if(cache.current.selected!=="me")select("me");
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
    (!tagFilter || (tagFilter==="__untagged"?!tags[entryKey(e)]:tags[entryKey(e)] === tagFilter)) &&
    (!duplicates || duplicateKeys.has(entryKey(e)) || exactDuplicateKeys.has(entryKey(e))) &&
    (managedFiles.get(entryKey(e))?.name??e.name).toLowerCase().includes(query.trim().toLowerCase())
  ), [entries, filter, query, tagFilter, tags, duplicates, duplicateKeys, exactDuplicateKeys,blockedMessages,privacy.error,privacy.roots,storageChannel,indexReady,knownMessages,managedFiles]);
  const totalPages=Math.max(1,Math.ceil(visible.length/PAGE_SIZE));
  const activePage=Math.max(0,Math.min(pageIndex,totalPages-1));
  const pageEntries=visible.slice(activePage*PAGE_SIZE,(activePage+1)*PAGE_SIZE);
  const navigatePhoto=(direction:-1|1)=>{if(!preview)return;const photos=visible.filter(e=>category(e)==="images");const index=photos.findIndex(e=>canonicalChannelId(preview.channelId)===e.channelId&&preview.messageId===e.id);if(index>=0&&photos[index+direction])previewEntry(photos[index+direction]);};
  useEffect(()=>{
    if(!hydrated||!channel||!done||appLocked||!isTauriRuntime()||!entries.length)return;
    const timer=setTimeout(()=>{
      if(useAuthStore.getState().phoneNumber!==account||useAppLockStore.getState().isLocked||cache.current.selected!==channel)return;
      try{
        const mediaFiles=entries.filter(e=>!privacy.error&&!blockedMessages.has(entryKey(e))&&(!privacy.roots.length||(storageChannel&&(canonicalChannelId(storageChannel)!==e.channelId||(indexReady&&knownMessages.has(entryKey(e))))))).flatMap(e=>{
    const f=managedFiles.get(entryKey(e));
    if(e.managed&&!f)return [];
    if(!["audio","video","images"].includes(category(e)))return [];
    return [f??{id:"channel-preview-"+accountHash+"-"+e.channelId.replace(/[^\w-]/g,"_")+"-"+e.id,channelId:e.channelId,messageId:e.id,name:e.name,mime:e.kind,size:e.size,folderPath:"/",uploadedAt:e.date*1000}];
  });
        if(mediaFiles.length)enqueueMedia(account,channel,mediaFiles.filter(isPrefetchMedia));
      }catch(e){logger.warn("[ChannelBrowser] Prefetch enqueue failed",e);}
    },600);
    return()=>clearTimeout(timer);
  },[hydrated,channel,done,appLocked,account,entries,managedFiles,accountHash,privacy.error,privacy.roots,blockedMessages,storageChannel,indexReady,knownMessages]);
  const titles=useMemo(()=>new Map(channels.map(c=>[c.id,c.title])),[channels]);
  const channelTitle=(id:string)=>id==="me"?t("channels.savedMessages"):titles.get(id)??id;
  const tagOptions=["personal","work","important"].map(v=>({value:v,label:t("smart."+v),className:v==="important"?"text-red-600 dark:text-red-300":v==="work"?"text-green-600 dark:text-green-300":"text-blue-600 dark:text-blue-300"}));
  if(!hydrated)return <div className="p-6 flex justify-center"><Loader2 className="animate-spin size-6"/></div>;
  const retry=()=>{if(channelError)void loadChannels();if(error==="sync")void syncNew(channel,true);else if(error==="scan")void scan(channel,false);};
  return <section ref={sectionRef} className="px-3 py-3 sm:px-4 space-y-3 min-w-0">
    <h1 className="text-lg font-semibold flex items-center gap-2"><Radio className="size-5 text-primary"/>{t("channels.title")}</h1>
    <div className="rounded-2xl border border-border/70 bg-card p-2.5 space-y-2">
      <div className="flex items-center gap-2 min-w-0">
        <label className="relative flex-1 min-w-0 h-11">
          <select aria-label={t("channels.choose")} value={channel} disabled={appLocked} onChange={e=>select(e.currentTarget.value)} className="block w-full h-full appearance-none rounded-xl border border-border bg-background pl-3 pr-9 text-base font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 truncate">
            <option value="">{t("channels.choose")}</option><option value="me">{t("channels.savedMessages")}</option><option value="*">{t("smart.allChannels")}</option>
            {channel&&channel!=="me"&&channel!=="*"&&!titles.has(channel)&&<option value={channel}>{channel}</option>}
            {channels.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
          </select><ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 size-4 opacity-60"/>
        </label>
        <Button type="button" variant="outline" size="icon" disabled={loadingChannels||appLocked} onClick={()=>void loadChannels()} className="size-11 rounded-xl" title={t("channels.reload")} aria-label={t("channels.reload")}><RefreshCw className={loadingChannels?"size-4 animate-spin":"size-4"}/></Button>
        <Button type="button" variant="outline" size="icon" disabled={!channel||appLocked} onClick={()=>{if(busy){generation.current++;running.current=false;setBusy(false);showScan(cache.current.scans[channel]??emptyScan());flushBrowserCache(account);}else void scan(channel,true);}} className="size-11 rounded-xl" title={t(busy?"channels.stop":"channels.scan")} aria-label={t(busy?"channels.stop":"channels.scan")}>{busy?<Square className="size-4"/>:<ScanLine className="size-5"/>}</Button>
        {!busy&&!done&&channel&&Boolean(cache.current.scans[channel])&&<Button type="button" size="icon" variant="outline" className="size-11 rounded-xl" disabled={appLocked} title={t("channels.resume")} aria-label={t("channels.resume")} onClick={()=>void scan(channel,false)}><Play className="size-4"/></Button>}
      </div>
      {channel&&<>
        <div className="flex items-center gap-2 min-w-0">
          <label className="flex flex-1 min-w-0 items-center gap-2 rounded-xl border border-border bg-background px-3 h-11 focus-within:ring-2 focus-within:ring-primary/30"><Search className="size-4 shrink-0 text-muted-foreground"/><input className="w-full min-w-0 bg-transparent outline-none text-base placeholder:text-muted-foreground" aria-label={t("channels.search")} placeholder={t("channels.search")} value={query} onChange={e=>{changePage(0);setQuery(e.target.value);}}/></label>
          <OptionMenu label={t("channels.filterLabel")} value={filter} onChange={v=>{if(filters.includes(v as Filter)){changePage(0);setFilter(v as Filter);}}} options={filters.map(f=>({value:f,label:t("channels.filters."+f)}))} className="w-[38%] max-w-36 !h-11 !min-h-11"/>
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <Tags className="size-4 text-muted-foreground shrink-0" aria-hidden="true"/>
          <OptionMenu label={t("smart.tags")} value={tagFilter} onChange={v=>{changePage(0);setTagFilter(v);}} options={[{value:"",label:t("smart.allTags")},{value:"__untagged",label:t("smart.noTag")},...tagOptions]} className="flex-1 !h-11 !min-h-11"/>
          <Button type="button" variant={duplicates?"default":"outline"} aria-pressed={duplicates} onClick={()=>{changePage(0);setDuplicates(v=>!v);}} className="!h-11 rounded-xl px-2 text-xs">{duplicates&&<Check className="size-3.5"/>}{t("smart.duplicates")}</Button>
          <Button type="button" variant="outline" size="icon" disabled={syncingTags||confirmation.busy||appLocked} onClick={syncTags} title={t("smart.syncTags")} aria-label={t("smart.syncTags")} className="size-11 rounded-xl"><RefreshCw className={syncingTags?"size-4 animate-spin":"size-4"}/></Button>
        </div>
      </>}
    </div>
    {(error||channelError)&&<div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/5 p-2.5 text-xs"><AlertCircle className="size-4 shrink-0 text-amber-600 mt-0.5"/><p className="flex-1 text-muted-foreground">{t(channelError?"channels.listFailed":error==="sync"?"channels.syncFailed":"channels.scanFailed")}</p><Button type="button" size="sm" variant="outline" disabled={busy||loadingChannels||appLocked} onClick={retry} className="min-h-8 rounded-lg shrink-0">{t("channels.retry")}</Button></div>}
    {channel&&<div role="status" className="flex flex-wrap justify-between gap-x-3 gap-y-1 px-1 text-xs text-muted-foreground"><span>{t("channels.summary",{scanned,count:entries.length})}</span><span className="flex items-center gap-1">{busy&&<Loader2 className="size-3 animate-spin"/>}{busy?t("channels.scanning"):done?t("channels.done"):""}{(query||filter!=="all"||tagFilter||duplicates)&&" · "+t("channels.filteredCount",{shown:visible.length,total:entries.length})}</span></div>}
    {channel && !busy && !error && visible.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{t("channels.noMatches")}</p>}
    <div className="divide-y divide-border rounded-xl border border-border bg-card">
    {pageEntries.map(e => {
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
    {channel&&totalPages>1&&<nav aria-label={t("channels.pagination")} className="flex items-center justify-between gap-2 py-2">
      <Button type="button" variant="outline" disabled={activePage===0} onClick={()=>changePage(activePage-1)} aria-label={t("channels.previousPage")}><ChevronLeft className="size-4"/>{t("channels.previousPage")}</Button>
      <span className="text-xs text-muted-foreground tabular-nums">{activePage+1} / {totalPages}</span>
      <Button type="button" variant="outline" disabled={activePage+1>=totalPages} onClick={()=>changePage(activePage+1)} aria-label={t("channels.nextPage")}>{t("channels.nextPage")}<ChevronRight className="size-4"/></Button>
    </nav>}
    <Dialog open={!!copyEntry} onOpenChange={open=>{if(!open&&!copying)setCopyEntry(null);}}>
      <DialogContent>
        <DialogTitle>{t("smart.copy")}</DialogTitle>
        <DialogDescription>{t("smart.copyHint")}</DialogDescription>
        <OptionMenu label={t("smart.destination")} value={destination} disabled={copying} onChange={setDestination} className="w-full" options={[{value:"",label:t("smart.destination")},...[{id:"me",title:t("channels.savedMessages")},...channels].filter(c=>c.id!==copyEntry?.channelId).map(c=>({value:c.id,label:c.title}))]}/>
        <Button disabled={!destination||copying} onClick={()=>void copyFile()}>{t("smart.copy")}</Button>
      </DialogContent>
    </Dialog>
    {preview&&!appLocked&&createPortal(<FilePreviewModal key={preview.id} file={preview} readOnly onNavigatePhoto={preview.mime.startsWith("image/")?navigatePhoto:undefined} onClose={()=>setPreview(null)}/>,document.body)}
  {confirmation.dialog}
</section>;
}
