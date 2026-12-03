import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Download, Radio, File, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getClient } from "@/lib/telegram/client";
import { canonicalChannelId } from "@/lib/telegram/peerId";
import { downloadFileFromTelegram } from "@/lib/telegram/downloader";
import { toast } from "sonner";

type Channel = { id: string; title: string };
type Entry = { id: number; name: string; size: number; kind: string; date: number };
function toEntry(m: any): Entry | null {
  const doc = m.media?.document;
  const photo = m.media?.photo;
  if (!doc && !photo) return null;
  const id = Number(m.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const mime = doc?.mimeType || (photo ? "image/jpeg" : "application/octet-stream");
  const name = doc?.attributes?.find((a: any) => typeof a.fileName === "string")?.fileName
    || (photo ? `photo-${id}.jpg` : `file-${id}`);
  return { id, name, size: Number(doc?.size || m.file?.size || 0), kind: mime, date: Number(m.date || 0) };
}

export default function ChannelBrowserPage() {
  const { t } = useTranslation("drive");
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channel, setChannel] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [query, setQuery] = useState("");
  const [loadingChannels, setLoadingChannels] = useState(true);
  const generation = useRef(0);
  const cursor = useRef(0);
  const running = useRef(false);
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
    if (reset) { cursor.current = 0; setEntries([]); setScanned(0); setDone(false); }
    try {
      const client = getClient();
      if (!client.connected) await client.connect();
      const peer = await client.getInputEntity(id);
      // Paginate all message history, without Telegram search filters or Drive metadata.
      while (generation.current === token) {
        const page = await client.getMessages(peer, { limit: 100, offsetId: cursor.current });
        if (generation.current !== token) return;
        if (!page.length) { setDone(true); break; }
        const oldest = Math.min(...page.map(m => Number(m.id)).filter(n => n > 0));
        if (!Number.isFinite(oldest) || (cursor.current && oldest >= cursor.current)) throw new Error("History pagination did not advance");
        cursor.current = oldest;
        const found = page.map(toEntry).filter((m): m is Entry => m !== null);
        setScanned(n => n + page.length);
        setEntries(prev => { const map = new Map(prev.map(e => [e.id, e])); for (const e of found) map.set(e.id, e); return [...map.values()]; });
      }
    } catch (e) { if (generation.current === token) setError(String(e)); }
    finally { if (generation.current === token) { running.current = false; setBusy(false); } }
  };
  const select = (id: string) => { setChannel(id); if (id) void scan(id, true); else { generation.current++; running.current = false; setBusy(false); setEntries([]); setDone(false); setScanned(0); } };
  const visible = entries.filter(e => e.name.toLowerCase().includes(query.toLowerCase()));
  return <section className="p-4 space-y-4">
    <h1 className="text-xl font-bold flex items-center gap-2"><Radio className="size-5"/>{t("channels.title")}</h1>
    <select aria-label={t("channels.choose")} className="w-full min-h-12 rounded-xl border border-border bg-card px-3" value={channel} onChange={e => select(e.target.value)}>
      <option value="">{t("channels.choose")}</option>
      {channels.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
    </select>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={loadingChannels} onClick={() => void loadChannels()}><RefreshCw className="size-4"/>{t("channels.reload")}</Button>
      <Button variant="outline" disabled={!channel || busy} onClick={() => void scan(channel, true)}>{t("channels.scan")}</Button>
      {busy && <Button variant="outline" onClick={() => { generation.current++; running.current = false; setBusy(false); }}>{t("channels.stop")}</Button>}
      {!busy && !done && channel && scanned > 0 && <Button onClick={() => void scan(channel, false)}>{t("channels.resume")}</Button>}
    </div>
    <input className="w-full min-h-11 border border-border rounded-xl px-3 bg-card" placeholder={t("channels.search")} value={query} onChange={e => setQuery(e.target.value)}/>
    {loadingChannels && <Loader2 className="animate-spin size-5"/>}
    {error && <p role="alert" className="text-sm text-red-600 break-words">{error}</p>}
    {channel && <p role="status" className="text-xs text-muted-foreground">{t("channels.summary", { scanned, count: entries.length })} {busy ? t("channels.scanning") : done ? t("channels.done") : ""}</p>}
    <div className="divide-y divide-border rounded-xl border border-border bg-card">
    {visible.map(e => <div key={e.id} className="flex items-center gap-3 p-3">
      <File className="size-5 shrink-0"/><div className="min-w-0 flex-1"><p className="break-all text-sm font-medium">{e.name}</p><p className="text-xs text-muted-foreground">{e.kind} · #{e.id}{e.size > 0 ? ` · ${(e.size / 1048576).toFixed(2)} MB` : ""}</p></div>
      <Button variant="ghost" size="icon" aria-label={t("channels.download")} onClick={() => { void downloadFileFromTelegram(channel, e.id, e.name).catch(err => toast.error(String(err))); }}><Download className="size-5"/></Button>
    </div>)}
    </div>
  </section>;
}
