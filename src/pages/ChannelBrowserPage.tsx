import { cacheAccount, diskCacheAllowed, mediaContentKey, isPrefetchMedia, mediaBudget, telegramMediaSize } from "@/lib/telegram/mediaDiskCache";
import { readSmartPolicy,writeSmartPolicy } from "@/lib/smart/syncPolicy";
import { enqueueSmartMedia,enqueueMedia, channelCacheJobs, channelCacheJobId, setChannelCachePaused, removeChannelFileCache, useMediaPrefetch, resumeMediaPrefetch } from "@/lib/telegram/mediaPrefetch";
import { useAutoDownload } from "@/lib/telegram/autoDownloadPolicy";
import { invoke } from "@tauri-apps/api/core";
import { ChannelCacheBadge, cacheStatus, type CacheStatus } from "@/components/preview/ChannelCacheBadge";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { default as TelegramThumbnail, clearTelegramThumbnails } from "@/components/preview/TelegramThumbnail";
import { useMediaPlayback } from "@/lib/telegram/mediaPlayback";
import { canStreamMedia, playMedia, closeMedia } from "@/lib/telegram/mediaPlayback";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useAppLockStore } from "@/stores/appLockStore";
import { FilePreviewModal } from "@/components/preview/FilePreviewModal";
import { emptyCache, emptyScan, reuseChannelScan, channelSource, scanTargets, peekBrowserCache, loadBrowserCache, saveBrowserCache, flushBrowserCache, type BrowserCache, type BrowserScan } from "@/lib/telegram/channelBrowserCache";
import type { TeleFile } from "@/lib/types";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { OptionMenu } from "@/components/ui/option-menu";
import { useFolderPrivacy, fileBlocked, assertMessageAllowed } from "@/lib/secure/folderPrivacy";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Radio, File, Loader2, Check, Play, Pause, Image as ImageIcon, Film, Search, AlertCircle, ChevronDown, ChevronLeft, ChevronRight, MoreVertical, Copy, Link, ExternalLink, Info, Trash2, Share2, Star, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirmAction } from "@/components/ui/use-confirm-action";
import { hasNewHistoryWindow, newHistoryPage } from "@/lib/telegram/channelHistoryPagination";
import { logger } from "@/lib/logger";
import { getClient } from "@/lib/telegram/client";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/authStore";
import { useFileStore } from "@/stores/fileStore";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Channel = { id: string; title: string };
type Entry = { managed: boolean; channelId: string; id: number; name: string; size: number; kind: string; date: number; cacheKey?:string };
const PAGE_SIZE = 40;
function formatSize(n:number){return n>=1024**3?(n/1024**3).toFixed(2)+" GB":n>=1024**2?(n/1024**2).toFixed(2)+" MB":n>=1024?(n/1024).toFixed(1)+" KB":n+" B";}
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
  const size=telegramMediaSize(m),date=Number(m.date||0);
  const file:TeleFile={id:"",channelId,messageId:id,name,size,mime,folderPath:"/",uploadedAt:date*1000};
  const cacheKey=!managed&&size>0?mediaContentKey(file,[{messageId:id,size,media:m.media}])??undefined:undefined;
  return {managed,channelId,id,name,size,kind:mime,date,cacheKey};
}

export default function ChannelBrowserPage() {
  const account = useAuthStore(s => s.phoneNumber);
  return account ? <ChannelBrowserContent key={account} account={account}/> : null;
}
function ChannelBrowserContent({account}:{account:string}) {
  const { t,i18n } = useTranslation("drive");
  const vi=i18n.language.startsWith("vi");
  const [smartPolicy,setSmartPolicy]=useState(()=>readSmartPolicy(account));
  useEffect(()=>{const reload=()=>setSmartPolicy(readSmartPolicy(account));window.addEventListener("td-smart-policy",reload);return()=>window.removeEventListener("td-smart-policy",reload);},[account]);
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
  const [previewCacheKey,setPreviewCacheKey]=useState<string|undefined>(undefined);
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
  const confirmation=useConfirmAction();
  const [copyEntry, setCopyEntry] = useState<Entry | null>(null);
  const [destination, setDestination] = useState("");
  const [copying, setCopying] = useState(false);
  const entryKey = (e: Entry) => e.channelId + ":" + e.id;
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
  const [draft,setDraft]=useState<string[]>(()=>scanTargets(initial.selected,initial.channels));
  const [pickerOpen,setPickerOpen]=useState(false);
  const [channelSearch,setChannelSearch]=useState("");
  const [loadRequest,setLoadRequest]=useState(0);
  const [menuEntry,setMenuEntry]=useState<Entry|null>(null);
  const [infoEntry,setInfoEntry]=useState<Entry|null>(null);
  const [statusByEntry,setStatusByEntry]=useState<Record<string,CacheStatus>>({});
  const network=useAutoDownload(s=>s.network);
  const prefetch=useMediaPrefetch();
  useAutoDownload(s=>s.revision);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [pageIndex,setPageIndex]=useState(initialScan.pageIndex??0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"scan"|"sync"|null>(null);
  const [channelError,setChannelError]=useState(false);
  const loadingRef=useRef(false);
  const [done, setDone] = useState(initialScan.done);
  const [, setScanned] = useState(initialScan.scanned);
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
      setChannels(safeChannels);setChannel(selected);setDraft(scanTargets(selected,safeChannels));showScan(scans[selected]??emptyScan());setPageIndex(scans[selected]?.pageIndex??0);
      setQuery(value.query);setFilter(filters.includes(value.filter as Filter)?value.filter as Filter:"all");
      restoreScroll.current=true;setHydrated(true);
      if(selected&&(!scans[selected]?.done||Date.now()-(scans[selected]?.lastSync??0)>60000))setLoadRequest(n=>n+1);
      if(!value.channels.length&&!useAppLockStore.getState().isLocked)void loadChannels();
    });
    return()=>{cancelled=true;alive.current=false;generation.current++;running.current=false;flushBrowserCache(account);};
  },[account]);
  useEffect(()=>{if(hydrated&&!appLocked&&!cache.current.channels.length&&!loadingRef.current)void loadChannels();},[hydrated,appLocked]);
  useEffect(()=>{
    if(!hydrated)return;
    updateCache({filter,query,tagFilter:"",duplicates:false});
  },[hydrated,filter,query]);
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
    const session=useAuthStore.getState().sessionString;
    const valid=()=>alive.current&&generation.current===token&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&!useAppLockStore.getState().isLocked;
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
    if(!old?.done||running.current||useAppLockStore.getState().isLocked||document.hidden||(!force&&Date.now()-(old.lastSync??0)<60_000))return;
    const token=++generation.current;running.current=true;setBusy(true);setError(null);
    const session=useAuthStore.getState().sessionString;
    const valid=()=>alive.current&&generation.current===token&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&!useAppLockStore.getState().isLocked;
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
  // Confirmed selection and the single refresh button trigger metadata work.
  // Merely ticking draft checkboxes never starts Telegram requests.
  useEffect(()=>{
    if(!hydrated||!channel||appLocked||!loadRequest)return;
    const id=channel;
    const timer=setTimeout(()=>{
      if(cache.current.selected!==id||running.current)return;
      const saved=cache.current.scans[id];
      if(!saved)void scan(id,true);
      else if(!saved.done){
        const work=scan(id,false),token=generation.current;
        // A new combination may reuse histories from old channels. After
        // scanning its missing peers, catch up those reused histories too.
        if(saved.offset>0)void work.then(()=>{if(alive.current&&generation.current===token&&cache.current.selected===id&&cache.current.scans[id]?.done&&!running.current)void syncNew(id,true);});
      }else void syncNew(id,true);
    },150);
    return()=>clearTimeout(timer);
  },[hydrated,channel,loadRequest,appLocked]);
  useEffect(()=>{if(appLocked){generation.current++;running.current=false;setBusy(false);setPickerOpen(false);setMenuEntry(null);setInfoEntry(null);setLoadRequest(0);setStatusByEntry({});flushBrowserCache(account);}},[appLocked,account]);
  useEffect(()=>{if(!hydrated||appLocked||!channel)return;const resume=()=>{const saved=cache.current.scans[cache.current.selected];if(!document.hidden&&!running.current&&(!saved?.done||Date.now()-(saved.lastSync??0)>60000))setLoadRequest(n=>n+1);};document.addEventListener("visibilitychange",resume);window.addEventListener("online",resume);const timer=setInterval(resume,60000);resume();return()=>{clearInterval(timer);document.removeEventListener("visibilitychange",resume);window.removeEventListener("online",resume);};},[hydrated,appLocked,channel]);
  const activate=(ids:string[])=>{
    if(!alive.current||useAppLockStore.getState().isLocked||useAuthStore.getState().phoneNumber!==account)return;
    const id=channelSource(ids);if(!id)return;
    setPickerOpen(false);
    if(id!==cache.current.selected){
      rememberScroll();generation.current++;running.current=false;setBusy(false);setError(null);setPreview(null);setStatusByEntry({});
      setFilter("all");setQuery("");setFavoritesOnly(false);setChannel(id);
      updateCache({selected:id,filter:"all",query:"",tagFilter:"",duplicates:false});
      const previous=cache.current.scans[id]??reuseChannelScan(id,cache.current);storeScan(id,previous);restoreScroll.current=true;setPageIndex(previous.pageIndex??0);showScan(previous);
    }
    setLoadRequest(n=>n+1);
  };
  const requestLoad=()=>{if(!draft.length||appLocked)return;activate(draft);};
  const refreshSelected=()=>{
    if(appLocked)return;
    if(busy||running.current||loadingChannels)return;
    const ids=scanTargets(cache.current.selected,cache.current.channels);
    if(ids.length)activate(ids);else {setDraft([]);setChannelSearch("");setChannelPage(1);setPickerOpen(true);void loadChannels();}
  };
  useEffect(()=>{
    if(!hydrated||new URLSearchParams(location.search).get("source")!=="me")return;
    setDraft(["me"]);setPickerOpen(true);
    navigate("/drive/channels",{replace:true});
  },[hydrated,location.search]);
  const previewEntry=(e:Entry)=>{
    if(appLocked||useAuthStore.getState().phoneNumber!==account)return;
    try{
      const latest=useFileStore.getState().files;assertMessageAllowed(latest,e.channelId,e.id);
      const f=latest.find(f=>canonicalChannelId(f.channelId)===e.channelId&&f.messageId===e.id);
      if(e.managed&&!f){toast.error(t("smart.managedUnavailable"));return;}
      const file=f??entryFile(e);
      if(canStreamMedia(file)&&playMedia(file,statusByEntry[entryKey(e)]?.complete?statusByEntry[entryKey(e)]?.key:undefined)){setPreview(null);return;}
      setPreviewCacheKey(statusByEntry[entryKey(e)]?.complete?statusByEntry[entryKey(e)]?.key:undefined);
      setPreview(file);
    }catch(e){toast.error(String(e));}
  };
  const [favorites,setFavorites]=useState<string[]>(()=>{try{const data=JSON.parse(localStorage.getItem("td-channel-favorites:"+accountHash)||"[]");return Array.isArray(data)?data.filter((x:unknown)=>typeof x==="string"):[];}catch{return [];}});
  const toggleFavorite=(e:Entry)=>{assertEntry(e);const key=entryKey(e);const next=favorites.includes(key)?favorites.filter(x=>x!==key):[...favorites,key];localStorage.setItem("td-channel-favorites:"+accountHash,JSON.stringify(next));setFavorites(next);};
  const [favoritesOnly,setFavoritesOnly]=useState(false);
  const favoriteSet=useMemo(()=>new Set(favorites),[favorites]);
  const visible = useMemo(() => entries.filter(e =>
    !privacy.error && !blockedMessages.has(entryKey(e)) && (!e.managed || managedFiles.has(entryKey(e)) || !privacy.roots.length) &&
    (!privacy.roots.length || (storageChannel && (canonicalChannelId(storageChannel)!==e.channelId || (indexReady && knownMessages.has(entryKey(e)))))) &&
    (filter === "all" || category(e) === filter) &&
    (!favoritesOnly||favoriteSet.has(entryKey(e))) &&
    (managedFiles.get(entryKey(e))?.name??e.name).toLowerCase().includes(query.trim().toLowerCase())
  ), [entries, filter, query, favoritesOnly, favoriteSet, blockedMessages,privacy.error,privacy.roots,storageChannel,indexReady,knownMessages,managedFiles]);
  const totalPages=Math.max(1,Math.ceil(visible.length/PAGE_SIZE));
  const activePage=Math.max(0,Math.min(pageIndex,totalPages-1));
  const pageEntries=useMemo(()=>visible.slice(activePage*PAGE_SIZE,(activePage+1)*PAGE_SIZE),[visible,activePage]);
  const entryFile=(e:Entry):TeleFile=>managedFiles.get(entryKey(e))??{id:"channel-preview-"+accountHash+"-"+e.channelId+"-"+e.id,channelId:e.channelId,messageId:e.id,name:e.name,mime:e.kind,size:e.size,folderPath:"/",uploadedAt:e.date*1000};
  const summaryBytes=useMemo(()=>visible.reduce((sum,e)=>sum+(managedFiles.get(entryKey(e))?.size??e.size),0),[visible,managedFiles]);
  const navigatePhoto=(direction:-1|1)=>{if(!preview)return;const photos=visible.filter(e=>category(e)==="images");const index=photos.findIndex(e=>canonicalChannelId(preview.channelId)===e.channelId&&preview.messageId===e.id);if(index>=0&&photos[index+direction])previewEntry(photos[index+direction]);};
  const titles=useMemo(()=>new Map(channels.map(c=>[c.id,c.title])),[channels]);
  const channelTitle=(id:string)=>id==="me"?t("channels.savedMessages"):titles.get(id)??id;
  const selectedIds=useMemo(()=>scanTargets(channel,channels),[channel,channels]);
  useEffect(()=>{if(!hydrated||appLocked||!indexReady||privacy.error||privacy.account!==account)return;
    for(const peer of selectedIds){if(!smartPolicy.channels.includes(peer))continue;
      const safe=entries.filter(e=>e.channelId===peer&&!blockedMessages.has(entryKey(e))&&!e.managed&&!managedFiles.has(entryKey(e))&&(!privacy.roots.length||(storageChannel&&(canonicalChannelId(storageChannel)!==peer||knownMessages.has(entryKey(e))))));
      enqueueSmartMedia(account,peer,safe.map(entryFile));}
  },[hydrated,appLocked,indexReady,privacy,account,selectedIds,smartPolicy,entries,blockedMessages,managedFiles,storageChannel,knownMessages]);
  const allChannels=useMemo(()=>[{id:"me",title:t("channels.savedMessages")},...channels], [channels,t]);
  const filteredChannels=useMemo(()=>allChannels.filter(c=>c.title.toLowerCase().includes(channelSearch.trim().toLowerCase())),[allChannels,channelSearch]);
  const [channelPage,setChannelPage]=useState(1);
  const toggleChannel=(id:string)=>setDraft(old=>old.includes(id)?old.filter(x=>x!==id):[...old,id]);
  // Native verification reads block metadata only, in one bounded batch for the visible page.
  useEffect(()=>{
    if(!hydrated||appLocked||!isTauriRuntime()||!pageEntries.length){setStatusByEntry({});return;}
    let disposed=false,inFlight=false;
    const check=async()=>{
      if(disposed||inFlight||document.hidden||useAppLockStore.getState().isLocked)return;
      inFlight=true;
      try{
        const jobs=channelCacheJobs(account);
        const rows=pageEntries.map(e=>{
          const file=entryFile(e),job=jobs.get(channelCacheJobId(file));
          const key=job?.key??(!e.managed?e.cacheKey:undefined);
          return {e,file,key:diskCacheAllowed(file)&&file.size>0&&file.size<=16*1024**3?key:undefined,job};
        });
        const checkpoints=rows.flatMap(r=>r.key?[{key:r.key,total:r.file.size,limit:r.file.size}]:[]);
        const [verified,offlineKeys]:[Record<string,number>,string[]]=checkpoints.length?await Promise.all([invoke<Record<string,number>>("verify_media_cache",{account:cacheAccount(account),checkpoints}),invoke<string[]>("offline_media_keys",{account:cacheAccount(account),keys:[...new Set(checkpoints.map(c=>c.key))]})]):[{} as Record<string,number>,[] as string[]];
        const offline=new Set(offlineKeys);
        if(disposed||useAuthStore.getState().phoneNumber!==account||useAppLockStore.getState().isLocked)return;
        const next:Record<string,CacheStatus>={};
        for(const r of rows)next[entryKey(r.e)]=cacheStatus(r.file.size,r.key?verified[r.key]:undefined,r.key,Boolean(r.job?.active),Boolean(r.job?.paused),Boolean(r.job?.requested),Boolean(r.key&&offline.has(r.key)));
        setStatusByEntry(old=>JSON.stringify(old)===JSON.stringify(next)?old:next);
      }catch{if(!disposed)setStatusByEntry({});}finally{inFlight=false;}
    };
    void check();const timer=setInterval(()=>void check(),3000);
    return()=>{disposed=true;clearInterval(timer);};
  },[hydrated,account,channel,pageEntries,appLocked,privacy,managedFiles]);
  const fileLink=(e:Entry)=>/^-100\d+$/.test(e.channelId)?"https://t.me/c/"+e.channelId.slice(4)+"/"+e.id:null;
  const assertEntry=(e:Entry)=>{if(!alive.current||useAuthStore.getState().phoneNumber!==account||useAppLockStore.getState().isLocked)throw Error("Session changed");assertMessageAllowed(useFileStore.getState().files,e.channelId,e.id);};
  const copyLink=async(e:Entry)=>{assertEntry(e);const link=fileLink(e);if(!link)return;await navigator.clipboard.writeText(link);toast.success(t("channels.linkCopied"));};
  const openTelegram=async(e:Entry)=>{assertEntry(e);const link=fileLink(e);if(link)await invoke("open_telegram_app",{url:link});};
  const requestOffline=(e:Entry)=>{
    assertEntry(e);const file=entryFile(e);
    if(!isPrefetchMedia(file))return;
    if(file.size>mediaBudget(account)){toast.error(t("settings:storage.cacheUsage.fileExceedsBudget"));return;}
    const start=()=>{assertEntry(e);if(!diskCacheAllowed(file))return;enqueueMedia(account,channel,[file],true);setStatusByEntry(old=>({...old,[entryKey(e)]:cacheStatus(file.size,old[entryKey(e)]?.bytes,old[entryKey(e)]?.key,false,false,true)}));};
    if(useAutoDownload.getState().network!=="wifi")confirmation.request({title:t("channels.offlineDownload"),description:t("channels.offlineWaitWifi"),label:t("channels.offlineDownload"),destructive:false,run:start});else start();
  };
  const removeCache=(e:Entry)=>{
    const status=statusByEntry[entryKey(e)];if(!status?.key)return;
    const key=status.key;
    confirmation.request({title:t("channels.clearFileCache"),description:t("channels.clearFileCacheWarning"),label:t("channels.clearFileCache"),run:async()=>{assertEntry(e);const active=useMediaPlayback.getState().file;if(active?.channelId===e.channelId&&active.messageId===e.id)closeMedia();await removeChannelFileCache(account,entryFile(e),key);setStatusByEntry(old=>({...old,[entryKey(e)]:cacheStatus(entryFile(e).size,0,key,false,false,false)}));}});
  };
  const shareFile=async(e:Entry)=>{
    assertEntry(e);const status=statusByEntry[entryKey(e)],file=entryFile(e);
    if(!status?.complete||!status.key||file.size>32*1024**2||!navigator.share){toast.error(t("channels.shareUnavailable"));return;}
    const {readMediaBlock,MEDIA_BLOCK}=await import("@/lib/telegram/mediaDiskCache");
    const blocks:Uint8Array<ArrayBuffer>[]=[];
    for(let offset=0;offset<file.size;offset+=MEDIA_BLOCK){assertEntry(e);const block=await readMediaBlock(account,status.key,offset/MEDIA_BLOCK,Math.min(MEDIA_BLOCK,file.size-offset));if(!block)throw Error("Cache incomplete");blocks.push(new Uint8Array(block));}
    assertEntry(e);const shared=new globalThis.File(blocks,file.name,{type:file.mime});
    if(navigator.canShare&&!navigator.canShare({files:[shared]})){toast.error(t("channels.shareUnavailable"));return;}
    await navigator.share({files:[shared]});
  };
  if(!hydrated)return <div className="p-6 flex justify-center"><Loader2 className="animate-spin size-6"/></div>;
  const retry=()=>{if(channelError)void loadChannels();if(error)refreshSelected();};
  return <section ref={sectionRef} className="px-3 py-3 sm:px-4 space-y-3 min-w-0">
    <div className="flex items-center gap-2 min-w-0">
      <h1 className="text-sm sm:text-base font-semibold flex items-center gap-1 shrink-0 whitespace-nowrap"><Radio className="size-4 text-primary"/>{t("channels.title")}</h1>
      <Button type="button" variant="outline" disabled={appLocked} onClick={()=>{setDraft(selectedIds);setChannelSearch("");setChannelPage(1);setPickerOpen(true);}} className="flex-1 min-w-0 rounded-xl h-11 justify-between px-3">
        <span className="truncate">{selectedIds.length===1?channelTitle(selectedIds[0]):selectedIds.length?t("channels.selectedCount",{count:selectedIds.length}):t("channels.choose")}</span><ChevronDown className="size-4 shrink-0"/>
      </Button>
      <Button type="button" variant="outline" size="icon" disabled={appLocked||busy||loadingChannels} aria-label={t("channels.refreshFiles")} title={t("channels.refreshFiles")} onClick={refreshSelected} className="size-11 shrink-0 rounded-xl"><RefreshCw className={busy||loadingChannels?"size-4 animate-spin":"size-4"}/></Button>
    </div>
    {selectedIds.length>0&&<Button type="button" variant="outline" className="w-full rounded-xl" disabled={appLocked} aria-pressed={selectedIds.every(id=>smartPolicy.channels.includes(id))} onClick={()=>{const enabled=selectedIds.every(id=>smartPolicy.channels.includes(id));const next={...smartPolicy,channels:enabled?smartPolicy.channels.filter(id=>!selectedIds.includes(id)):[...new Set([...smartPolicy.channels,...selectedIds])]};try{writeSmartPolicy(account,next);setSmartPolicy(next);}catch{toast.error(vi?"Không lưu được cấu hình":"Could not save settings");}}}>{selectedIds.every(id=>smartPolicy.channels.includes(id))?(vi?"Tắt Smart Sync cho kênh đã chọn":"Disable Smart Sync for selected channels"):(vi?"Bật Smart Sync (Wi-Fi)":"Enable Smart Sync (Wi-Fi)")}</Button>}
    <div className="space-y-2">
      {channel&&<div className="flex items-center gap-2 min-w-0">
        <label className="flex flex-1 min-w-0 items-center gap-2 rounded-xl border border-border bg-background px-3 h-11"><Search className="size-4 shrink-0 text-muted-foreground"/><input className="w-full min-w-0 bg-transparent outline-none text-base" aria-label={t("channels.search")} placeholder={t("channels.search")} value={query} onChange={e=>{changePage(0);setQuery(e.target.value);}}/></label>
        <Button type="button" variant={favoritesOnly?"default":"outline"} size="icon" aria-label={t("channels.favoritesOnly")} aria-pressed={favoritesOnly} onClick={()=>{changePage(0);setFavoritesOnly(v=>!v);}} className="size-11 shrink-0 rounded-xl"><Star className={"size-4 "+(favoritesOnly?"fill-current":"")}/></Button>
        <select aria-label={t("channels.filterLabel")} value={filter} onChange={e=>{changePage(0);setFilter(e.target.value as Filter);}} className="w-[34%] h-11 rounded-xl border border-border bg-background px-2 text-sm">{filters.map(f=><option key={f} value={f}>{t("channels.filters."+f)}</option>)}</select>
      </div>}
    </div>
    {channel&&prefetch.files>prefetch.finished&&<div role="status" className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"><span className="flex-1">{t(prefetch.paused?"channels.autoPaused":network!=="wifi"?"channels.offlineWaitWifi":prefetch.running?"channels.offlineDownloading":prefetch.blocked?"channels.autoRetrying":"channels.autoWaiting")}</span>{prefetch.paused&&<Button size="sm" variant="outline" onClick={()=>resumeMediaPrefetch()}>{t("channels.resume")}</Button>}</div>}
    <Dialog open={pickerOpen&&!appLocked} onOpenChange={open=>{setPickerOpen(open);if(!open)setDraft(selectedIds);}}>
      <DialogContent className="max-w-[420px] max-h-[80dvh] flex flex-col overflow-hidden rounded-2xl">
        <DialogTitle>{t("channels.choose")}</DialogTitle><DialogDescription>{t("channels.selectedCount",{count:draft.length})}</DialogDescription>
        <input value={channelSearch} onChange={e=>{setChannelSearch(e.target.value);setChannelPage(1);}} placeholder={t("channels.searchChannels")} className="h-11 shrink-0 rounded-xl border border-border bg-background px-3 text-base"/>
        <div className="flex gap-2"><Button type="button" variant="outline" size="sm" onClick={()=>setDraft(allChannels.map(c=>c.id))}>{t("channels.selectAll")}</Button><Button type="button" variant="outline" size="sm" onClick={()=>setDraft([])}>{t("channels.clearSelection")}</Button><Button type="button" variant="ghost" size="icon" className="ml-auto" disabled={loadingChannels} onClick={()=>void loadChannels()} aria-label={t("channels.reload")}><RefreshCw className={loadingChannels?"size-4 animate-spin":"size-4"}/></Button></div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain divide-y divide-border">
          {filteredChannels.slice(0,channelPage*60).map(c=><button key={c.id} type="button" role="checkbox" aria-checked={draft.includes(c.id)} onClick={()=>toggleChannel(c.id)} className={"flex items-center gap-3 w-full min-h-12 px-2 rounded-lg text-left "+(draft.includes(c.id)?"bg-blue-500/10":"")}><Radio className="size-4 shrink-0 text-muted-foreground"/><span className="flex-1 min-w-0 break-words text-sm">{c.title}</span><span className={"size-5 border rounded-md flex items-center justify-center shrink-0 "+(draft.includes(c.id)?"bg-blue-600 text-white border-blue-600":"border-border")}>{draft.includes(c.id)&&<Check className="size-4"/>}</span></button>)}
          {filteredChannels.length>channelPage*60&&<Button type="button" variant="ghost" className="w-full" onClick={()=>setChannelPage(n=>n+1)}>{t("channels.moreChannels")}</Button>}
        </div>
        <Button type="button" disabled={!draft.length||appLocked} className="shrink-0 h-11 rounded-xl" onClick={requestLoad}>{t("channels.applySelection")}</Button>
      </DialogContent>
    </Dialog>
    {(error||channelError)&&<div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/5 p-2.5 text-xs"><AlertCircle className="size-4 shrink-0 text-amber-600 mt-0.5"/><p className="flex-1 text-muted-foreground">{t(channelError?"channels.listFailed":error==="sync"?"channels.syncFailed":"channels.scanFailed")}</p><Button type="button" size="sm" variant="outline" disabled={busy||loadingChannels||appLocked} onClick={retry} className="min-h-8 rounded-lg shrink-0">{t("channels.retry")}</Button></div>}
    {channel&&<div role="status" className="flex flex-wrap justify-between gap-x-3 gap-y-1 px-1 text-xs text-muted-foreground"><span>{t("channels.fileSummary",{count:visible.length,size:formatSize(summaryBytes)})}</span><span className="flex items-center gap-1">{busy&&<Loader2 className="size-3 animate-spin"/>}{busy?t("channels.scanning"):done?t("channels.upToDate"):""}{(query||filter!=="all")&&" · "+t("channels.filteredCount",{shown:visible.length,total:entries.length})}</span></div>}
    {channel && !busy && !error && visible.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{t("channels.noMatches")}</p>}
    {channel&&pageEntries.length>0&&<div className="divide-y divide-border rounded-xl border border-border bg-card overflow-hidden">
    {pageEntries.map(e=>{
      const kind=category(e),file=entryFile(e),status=statusByEntry[entryKey(e)];
      const isPlaying=nowPlaying?.channelId===e.channelId&&nowPlaying.messageId===e.id&&playing;
      return <article key={entryKey(e)} className="flex items-center gap-3 p-3 min-w-0">
        <button type="button" aria-label={t("channels.preview")} onClick={()=>previewEntry(e)} className="relative size-11 overflow-hidden rounded-xl bg-gradient-to-br from-sky-400 to-blue-600 text-white flex items-center justify-center shrink-0">
          {(kind==="images"||kind==="video"||kind==="audio")&&<span className="absolute inset-0"><TelegramThumbnail account={account} channelId={e.channelId} messageId={e.id} video={kind==="video"} compact audio={kind==="audio"}/></span>}<span className="relative z-10">{kind==="audio"?(isPlaying?<Pause className="size-5 fill-current"/>:<Play className="size-5 fill-current"/>):kind==="video"?<Film className="size-5"/>:kind==="images"?<ImageIcon className="size-5"/>:<File className="size-5"/>}</span>
        </button>
        <button type="button" onClick={()=>previewEntry(e)} className="min-w-0 flex-1 text-left">
          <p className="break-words [overflow-wrap:anywhere] text-sm font-semibold text-foreground line-clamp-2">{file.name}</p>
          <div className="flex items-center gap-1.5 min-w-0 text-xs text-muted-foreground mt-1"><span className="shrink-0">{formatSize(file.size)} ·</span><span className="min-w-0 truncate">{channelTitle(e.channelId)}</span><ChannelCacheBadge status={status} eligible={isPrefetchMedia(file)} /></div>
        </button>
        {isPrefetchMedia(file)&&!status?.offline&&<Button type="button" variant="ghost" size="icon" className="size-9 shrink-0 text-blue-600" aria-label={t(status?.requested&&!status.paused?"channels.pauseCache":"channels.offlineDownload")} onClick={()=>{if(status?.requested&&!status.paused){setChannelCachePaused(account,file,true);setStatusByEntry(old=>({...old,[entryKey(e)]:{...status,paused:true,active:false}}));}else requestOffline(e);}}>{status?.requested&&!status.paused?<Pause className="size-4"/>:<Download className="size-4"/>}</Button>}<Button type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label={t("channels.fileActions")} onClick={()=>setMenuEntry(e)}><MoreVertical className="size-5"/></Button>
      </article>;
    })}
    </div>}
    {channel&&totalPages>1&&<nav aria-label={t("channels.pagination")} className="flex items-center justify-between gap-2 py-2">
      <Button type="button" variant="outline" disabled={activePage===0} onClick={()=>changePage(activePage-1)} aria-label={t("channels.previousPage")}><ChevronLeft className="size-4"/>{t("channels.previousPage")}</Button>
      <span className="text-xs text-muted-foreground tabular-nums">{activePage+1} / {totalPages}</span>
      <Button type="button" variant="outline" disabled={activePage+1>=totalPages} onClick={()=>changePage(activePage+1)} aria-label={t("channels.nextPage")}>{t("channels.nextPage")}<ChevronRight className="size-4"/></Button>
    </nav>}
    <Dialog open={!!menuEntry&&!appLocked} onOpenChange={open=>{if(!open)setMenuEntry(null);}}>
      <DialogContent className="max-w-[360px] max-h-[80dvh] overflow-y-auto rounded-2xl">
        <DialogTitle className="break-all text-base">{menuEntry&&entryFile(menuEntry).name}</DialogTitle><DialogDescription>{menuEntry&&formatSize(entryFile(menuEntry).size)}</DialogDescription>
        {menuEntry&&(()=>{
          const e=menuEntry,file=entryFile(e),status=statusByEntry[entryKey(e)];
          const action=(run:()=>void|Promise<void>)=>{setMenuEntry(null);setTimeout(()=>{if(!alive.current)return;try{assertEntry(e);void Promise.resolve(run()).catch(err=>{if(err?.name!=="AbortError")toast.error(String(err));});}catch(err){toast.error(String(err));}},80);};
          return <div className="grid gap-1">
            <Button variant="ghost" className="justify-start" onClick={()=>action(()=>previewEntry(e))}><Play className="size-4"/>{t("channels.preview")}</Button>
            <Button variant="ghost" className="justify-start" disabled={!status?.complete||file.size>32*1024**2||!navigator.share} onClick={()=>void shareFile(e).then(()=>setMenuEntry(null)).catch(err=>{if(err?.name!=="AbortError")toast.error(String(err));})}><Share2 className="size-4"/>{t("channels.shareFile")}</Button>
            <Button variant="ghost" className="justify-start" disabled={e.managed||Boolean(file.enc)||(file.segments?.length??0)>1} onClick={()=>action(()=>{setCopyEntry(e);setDestination("");})}><Copy className="size-4"/>{t("smart.copy")}</Button>
            <Button variant="ghost" className="justify-start" disabled={!fileLink(e)} onClick={()=>action(()=>copyLink(e))}><Link className="size-4"/>{t("channels.copyLink")}</Button>
            <Button variant="ghost" className="justify-start" disabled={!fileLink(e)} onClick={()=>action(()=>openTelegram(e))}><ExternalLink className="size-4"/>{t("channels.openTelegram")}</Button>
            <Button variant="ghost" className="justify-start" onClick={()=>action(()=>toggleFavorite(e))}><Star className="size-4"/>{t(favorites.includes(entryKey(e))?"channels.unfavorite":"channels.favorite")}</Button>
            <Button variant="ghost" className="justify-start" disabled={!isPrefetchMedia(file)||status?.offline} onClick={()=>action(()=>{if(status?.requested&&!status.paused)setChannelCachePaused(account,file,true);else requestOffline(e);})}>{status?.requested&&!status.paused?<Pause className="size-4"/>:<Download className="size-4"/>}{t(status?.requested&&!status.paused?"channels.pauseCache":"channels.offlineDownload")}</Button>
            <Button variant="ghost" className="justify-start" onClick={()=>action(()=>setInfoEntry(e))}><Info className="size-4"/>{t("channels.fileInfo")}</Button>
            <Button variant="ghost" className="justify-start text-destructive" disabled={!status?.key||!status.bytes} onClick={()=>action(()=>removeCache(e))}><Trash2 className="size-4"/>{t("channels.clearFileCache")}</Button>
          </div>;
        })()}
      </DialogContent>
    </Dialog>
    <Dialog open={!!infoEntry&&!appLocked} onOpenChange={open=>{if(!open)setInfoEntry(null);}}><DialogContent className="max-w-[360px] rounded-2xl"><DialogTitle>{t("channels.fileInfo")}</DialogTitle><DialogDescription className="break-all">{infoEntry&&entryFile(infoEntry).name}</DialogDescription>{infoEntry&&<div className="space-y-2 text-sm"><p>{channelTitle(infoEntry.channelId)}</p><p>{formatSize(entryFile(infoEntry).size)}</p><p>{t("channels.cachedBytes",{size:formatSize(statusByEntry[entryKey(infoEntry)]?.bytes??0)})}</p></div>}</DialogContent></Dialog>
    <Dialog open={!!copyEntry} onOpenChange={open=>{if(!open&&!copying)setCopyEntry(null);}}>
      <DialogContent>
        <DialogTitle>{t("smart.copy")}</DialogTitle>
        <DialogDescription>{t("smart.copyHint")}</DialogDescription>
        <OptionMenu label={t("smart.destination")} value={destination} disabled={copying} onChange={setDestination} className="w-full" options={[{value:"",label:t("smart.destination")},...[{id:"me",title:t("channels.savedMessages")},...channels].filter(c=>c.id!==copyEntry?.channelId).map(c=>({value:c.id,label:c.title}))]}/>
        <Button disabled={!destination||copying} onClick={()=>void copyFile()}>{t("smart.copy")}</Button>
      </DialogContent>
    </Dialog>
    {preview&&!appLocked&&createPortal(<FilePreviewModal key={preview.id} file={preview} readOnly cacheOnlyActions cachedMediaKey={previewCacheKey} onNavigatePhoto={preview.mime.startsWith("image/")?navigatePhoto:undefined} onClose={()=>setPreview(null)}/>,document.body)}
  {confirmation.dialog}
</section>;
}
