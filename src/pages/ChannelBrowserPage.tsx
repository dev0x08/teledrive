import { changeChannelTag, getChannelTags, syncChannelTags } from "@/lib/telegram/channelTagSync";
import { useEncryptionStore } from "@/lib/secure/e2ee";
import { OptionMenu } from "@/components/ui/option-menu";
import { useFolderPrivacy, fileBlocked, assertMessageAllowed } from "@/lib/secure/folderPrivacy";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Download, Radio, File, Loader2, Check } from "lucide-react";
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
  const { t } = useTranslation("drive");
  const account = useAuthStore(s => s.phoneNumber);
  const driveFiles = useFileStore(s => s.files);
  const privacy=useFolderPrivacy();
  const blockedMessages=useMemo(()=>new Set(driveFiles.filter(f=>fileBlocked(f,privacy)).flatMap(f=>[f.messageId,...(f.segments??[]).map(s=>s.messageId)].map(id=>canonicalChannelId(f.channelId)+":"+id))),[driveFiles,privacy]);
  const storageChannel=useEncryptionStore(s=>s.activeChannelId);
  const indexReady=useFileStore(s=>s.indexLoadState==="ready");
  const knownMessages=useMemo(()=>new Set(driveFiles.flatMap(f=>[f.messageId,...(f.segments??[]).map(s=>s.messageId)].map(id=>canonicalChannelId(f.channelId)+":"+id))),[driveFiles]);
  const managedFiles = useMemo(()=>new Map(driveFiles.map(f=>[canonicalChannelId(f.channelId)+":"+f.messageId,f])),[driveFiles]);
  const [syncingTags,setSyncingTags]=useState(false);
  const [tags, setTags] = useState<Record<string, string>>({});
  const [tagFilter, setTagFilter] = useState("");
  const [duplicates, setDuplicates] = useState(false);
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
      await client.forwardMessages(toPeer, { messages: [copyEntry.id], fromPeer });
      toast.success(t("smart.copied")); setCopyEntry(null);
    } catch (e) { toast.error(t("smart.copyFailed")); }
    finally { setCopying(false); }
  };
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channel, setChannel] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [loadingChannels, setLoadingChannels] = useState(true);
  const generation = useRef(0);
  const cursor = useRef(0);
  const running = useRef(false);
  const channelOffset = useRef(0);
  const scanTargets=useRef<string[]>([]);
  const loadChannels = async () => {
    setLoadingChannels(true); setError("");
    try {
      const client = getClient();
      if (!client.connected) await client.connect();
      const result: Channel[] = [];
      for await (const dialog of client.iterDialogs({})) {
        const entity = dialog.entity as any;
        if (entity?.className !== "Channel") continue;
        result.push({ id: canonicalChannelId(String(entity.id)), title: dialog.title || String(entity.id) });
      }
      setChannels(result);
    } catch (e) { setError(String(e)); }
    finally { setLoadingChannels(false); }
  };
  useEffect(() => { void loadChannels(); return () => { generation.current++; }; }, []);
  const scan = async (id: string, reset: boolean) => {
    if (!id || (!reset && running.current)) return;
    const token = ++generation.current;
    running.current = true;
    setBusy(true); setError("");
    if (reset) { scanTargets.current=id==="*"?channels.map(c=>c.id):[id]; channelOffset.current = 0; cursor.current = 0; setEntries([]); setScanned(0); setDone(false); }
    try {
      const client = getClient();
      if (!client.connected) await client.connect();
      const targets = scanTargets.current;
      while (channelOffset.current < targets.length && generation.current === token) {
      const target = targets[channelOffset.current];
      const peer = await client.getInputEntity(target);
      // Paginate all message history, without Telegram search filters or Drive metadata.
      while (generation.current === token) {
        const page = await client.getMessages(peer, { limit: 100, offsetId: cursor.current });
        if (generation.current !== token) return;
        if (!page.length) { cursor.current = 0; channelOffset.current++; break; }
        const oldest = Math.min(...page.map(m => Number(m.id)).filter(n => n > 0));
        if (!Number.isFinite(oldest) || (cursor.current && oldest >= cursor.current)) throw new Error("History pagination did not advance");
        cursor.current = oldest;
        const found = page.map(m => toEntry(m, target)).filter((m): m is Entry => m !== null);
        setScanned(n => n + page.length);
        setEntries(prev => { const map = new Map(prev.map(e => [entryKey(e), e])); for (const e of found) map.set(entryKey(e), e); return [...map.values()]; });
      }
      }
      if (generation.current === token) setDone(true);
    } catch (e) { if (generation.current === token) setError(String(e)); }
    finally { if (generation.current === token) { running.current = false; setBusy(false); } }
  };
  const select = (id: string) => { setFilter("all"); setQuery(""); setTagFilter(""); setDuplicates(false); setChannel(id); if (id) void scan(id, true); else { generation.current++; running.current = false; setBusy(false); setEntries([]); setDone(false); setScanned(0); } };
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
  const tagOptions=["personal","work","important"].map(v=>({value:v,label:t("smart."+v),className:v==="important"?"text-red-600 dark:text-red-300":v==="work"?"text-green-600 dark:text-green-300":"text-blue-600 dark:text-blue-300"}));
  return <section className="p-4 space-y-4">
    <h1 className="text-xl font-bold flex items-center gap-2"><Radio className="size-5"/>{t("channels.title")}</h1>
    <OptionMenu label={t("channels.choose")} value={channel} onChange={select} className="w-full" options={[{value:"",label:t("channels.choose")},{value:"*",label:t("smart.allChannels"),disabled:!channels.length},...channels.map(c=>({value:c.id,label:c.title}))]}/>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={loadingChannels} onClick={() => void loadChannels()}><RefreshCw className="size-4"/>{t("channels.reload")}</Button>
      <Button variant="outline" disabled={!channel || busy} onClick={() => void scan(channel, true)}>{t("channels.scan")}</Button>
      {busy && <Button variant="outline" onClick={() => { generation.current++; running.current = false; setBusy(false); }}>{t("channels.stop")}</Button>}
      {!busy && !done && channel && scanned > 0 && <Button onClick={() => void scan(channel, false)}>{t("channels.resume")}</Button>}
    </div>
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
    {visible.map(e => <div key={entryKey(e)} className="flex flex-wrap items-center gap-3 p-3">
      <File className="size-5 shrink-0"/><div className="min-w-0 flex-1"><p className="break-all text-sm font-medium">{managedFiles.get(entryKey(e))?.name??e.name}</p><p className="text-xs text-muted-foreground">{e.kind} · #{e.id}{e.size > 0 ? ` · ${(e.size / 1048576).toFixed(2)} MB` : ""}</p></div>
      <Button variant="ghost" size="icon" aria-label={t("channels.download")} onClick={() => { void downloadEntry(e).catch(err => toast.error(String(err))); }}><Download className="size-5"/></Button>
      <div className="basis-full flex flex-wrap gap-2 items-center">
        <span className="text-xs text-muted-foreground">{channels.find(c=>c.id===e.channelId)?.title}</span>
        {exactDuplicateKeys.has(entryKey(e)) ? <span className="text-xs text-amber-700 dark:text-amber-300">{t("smart.exact")}</span> : duplicateKeys.has(entryKey(e)) ? <span className="text-xs text-amber-700 dark:text-amber-300">{t("smart.suspected")}</span> : null}
        <OptionMenu label={t("smart.tags")} value={tags[entryKey(e)]||""} disabled={syncingTags} onChange={v=>changeTag(e,v)} options={[{value:"",label:t("smart.noTag")},...tagOptions]}/>
        <Button size="sm" variant="outline" disabled={e.managed||Boolean(managedFiles.get(entryKey(e))?.enc)||(managedFiles.get(entryKey(e))?.segments?.length??0)>1} onClick={()=>{setCopyEntry(e);setDestination("");}}>{t("smart.copy")}</Button>
      </div>
    </div>)}
    </div>
    <Dialog open={!!copyEntry} onOpenChange={open=>{if(!open&&!copying)setCopyEntry(null);}}>
      <DialogContent>
        <DialogTitle>{t("smart.copy")}</DialogTitle>
        <DialogDescription>{t("smart.copyHint")}</DialogDescription>
        <OptionMenu label={t("smart.destination")} value={destination} disabled={copying} onChange={setDestination} className="w-full" options={[{value:"",label:t("smart.destination")},...channels.filter(c=>c.id!==copyEntry?.channelId).map(c=>({value:c.id,label:c.title}))]}/>
        <Button disabled={!destination||copying} onClick={()=>void copyFile()}>{t("smart.copy")}</Button>
      </DialogContent>
    </Dialog>
  </section>;
}
