import { createDownloadWriteId } from "../storage/downloadDestination";
import { assertMessageAllowed } from "@/lib/secure/folderPrivacy";
import { useFileStore as privacyFileStore } from "@/stores/fileStore";
import { getClient } from "./client";
import { logger } from "@/lib/logger";
import { canonicalChannelId } from "./peerId";
import { telegramMediaSize, diskCacheAllowed, mediaContentKey, readMediaBlock, MEDIA_BLOCK } from "./mediaDiskCache";
import { useAuthStore } from "@/stores/authStore";
import { useAppLockStore } from "@/stores/appLockStore";
import type { TeleFile } from "../types";
import { save as tauriSaveDialog } from "@tauri-apps/plugin-dialog";
import {
  discardDownloadFile,
  finalizeDownloadFile,
  writeDownloadChunk,
} from "../storage/downloadStreamWriter";
import { useTransferStore } from "../../stores/transferStore";
import {
  concatChunks,
  downloadEta,
  downloadPercent,
  downloadSpeed,
} from "../transfer/downloadMath";
import { toast } from "sonner";
import i18n from "@/i18n";
import type { TeleFileEncryption, TeleFileSegment } from "../types";
import {
  EncryptionError,
  requireEncryptionKey,
  StreamDecryptor,
  useEncryptionStore,
} from "../secure/e2ee";
import {
  DEFAULT_DOWNLOAD_CONCURRENCY,
  iteratePipelinedDownloadParts,
} from "./pipelinedDownload";
import { isTauriRuntime, isWebRuntime, triggerBrowserBlobDownload } from "../runtime/bridge";
import { canTransferManually, refreshNetwork, useAutoDownload } from "./autoDownloadPolicy";
import { createDownloadNetworkGate } from "./manualDownloadNetwork";
import { acquireWakeLock, releaseWakeLock } from "@/lib/runtime/wakeLock";

export interface DownloadFileOptions {
  segments?: TeleFileSegment[];
  enc?: TeleFileEncryption;
  encryptionKey?: CryptoKey | null;
  plainSize?: number;
  /** Only set by media preview, never by explicit downloads. */
  beforeMediaRequest?: () => Promise<void>;
}

const DOWNLOAD_CHUNK_SIZE = 512 * 1024;
const WRITE_BATCH_BYTES = 2 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 200;
const PAUSE_POLL_MS = 100;

async function manualDownloadOnline(): Promise<boolean> {
  const browserOnline = typeof navigator === "undefined" ? undefined : navigator.onLine;
  if (!isTauriRuntime()) return canTransferManually("unknown", browserOnline);
  const network = useAutoDownload.getState().network;
  // FIX: A stale WebKit offline event must not stall a connected native path.
  if (network === "offline" || network === "unknown") {
    return canTransferManually(await refreshNetwork(), browserOnline);
  }
  return canTransferManually(network, browserOnline);
}

export function getWriteBatchBytes(): number {
  return WRITE_BATCH_BYTES;
}

export interface ExternalTransferControl {
  pause?: () => void;
  resume?: () => void;
  cancel?: () => void;
}

const externalTransferControls = new Map<string, ExternalTransferControl>();

export function registerExternalTransferControl(
  id: string,
  control: ExternalTransferControl
): void {
  externalTransferControls.set(id, control);
}

export function unregisterExternalTransferControl(id: string): void {
  externalTransferControls.delete(id);
}

interface ResolvedDownloadSegment {
  messageId: number;
  media: any;
  size: number;
}

interface DownloadJob {
  id: string;
  channelId: string;
  messageId: number;
  name: string;
  targetPath: string;
  writeId: string;
  peer: any;
  media: any;
  segments: ResolvedDownloadSegment[];
  decryptor: StreamDecryptor | null;
  encSaltB64?: string;
  size: number;
  received: number;
  written: number;
  pending: Uint8Array[];
  pendingBytes: number;
  state: "running" | "paused" | "cancelling";
  abortController: AbortController;
  running: boolean;
  lastTickAt: number;
  lastTickBytes: number;
  onProgress?: (progress: number) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const activeDownloads = new Map<string, DownloadJob>();

/**
 * Writes buffered chunks in batches so a large download keeps only a few MiB
 * in memory without paying IPC overhead for every 512 KiB Telegram chunk.
 */
async function flushDownloadBuffer(job: DownloadJob): Promise<void> {
  if (job.pendingBytes <= 0) return;
  const merged = concatChunks(job.pending, job.pendingBytes);
  job.pending = [];
  job.pendingBytes = 0;
  await writeDownloadChunk(job.targetPath, merged, job.written > 0, job.writeId);
  job.written += merged.length;
}

function updateProgress(job: DownloadJob, force = false): void {
  const now = Date.now();
  const elapsed = now - job.lastTickAt;
  if (!force && elapsed < PROGRESS_THROTTLE_MS) return;

  const bytes = job.received;
  const progress = Math.min(99, downloadPercent(bytes, job.size));
  const rawSpeed = downloadSpeed(bytes, job.lastTickBytes, elapsed);
  const speed = rawSpeed > 0 ? rawSpeed : undefined;
  const eta =
    speed !== undefined ? downloadEta(job.size, bytes, speed) : undefined;

  useTransferStore.getState().updateDownload(job.id, {
    progress,
    receivedBytes: bytes,
    speed,
    eta,
  });
  job.lastTickAt = now;
  job.lastTickBytes = bytes;
  job.onProgress?.(progress);
}

async function runDownload(job: DownloadJob): Promise<void> {
  if (job.running) return;
  job.running = true;

  const store = useTransferStore.getState();
  store.updateDownload(job.id, { status: "downloading", error: undefined });

  job.lastTickAt = Date.now();
  job.lastTickBytes = job.received;

  await acquireWakeLock();
  try {
    const networkGate = createDownloadNetworkGate(job.name, job.size, job.abortController.signal);
    const waitWhilePaused = async (): Promise<boolean> => {
      while (job.state !== "cancelling") {
        if (job.state === "paused") {
          await sleep(PAUSE_POLL_MS);
        } else {
          const online = networkGate ? (await networkGate(), true) : await manualDownloadOnline();
          if (job.abortController.signal.aborted) return false;
          if (online && job.state === "running") return true;
          if (!online) await sleep(500);
        }
      }
      return false;
    };
    const client = getClient();
    if (await waitWhilePaused() && !client.connected) {
      await client.connect();
    }

    for (const seg of job.segments) {
      if ((job.state as string) === "cancelling") break;

      const iterator = iteratePipelinedDownloadParts({
        client,
        media: seg.media,
        peer: job.peer,
        messageId: seg.messageId,
        fileSize: seg.size,
        requestSize: DOWNLOAD_CHUNK_SIZE,
        concurrency: DEFAULT_DOWNLOAD_CONCURRENCY,
        signal: job.abortController.signal,
        waitWhilePaused,
      });

      for await (const wireChunk of iterator) {
        if ((job.state as string) === "cancelling") break;
        const outChunk = job.decryptor
          ? await job.decryptor.pushChunk(wireChunk)
          : wireChunk;

        if (outChunk.length > 0) {
          job.pending.push(outChunk);
          job.pendingBytes += outChunk.length;
          job.received += outChunk.length;
          if (job.pendingBytes >= getWriteBatchBytes()) {
            await flushDownloadBuffer(job);
          }
          updateProgress(job);
        }
      }
    }

    if ((job.state as string) === "cancelling") {
      await discardDownloadFile(job.targetPath, job.writeId);
      activeDownloads.delete(job.id);
      useTransferStore.getState().updateDownload(job.id, {
        status: "cancelled",
        speed: undefined,
        eta: undefined,
      });
      return;
    }

    if (job.decryptor) {
      job.decryptor.finish();
    }

    if (job.received <= 0) {
      throw new Error(i18n.t("messages:download.errors.mediaFailed"));
    }
    // FIX: Never publish a truncated file if a stream ends before its known size.
    if (job.size > 0 && job.received !== job.size) {
      throw new Error(i18n.t("messages:download.errors.mediaFailed"));
    }

    await flushDownloadBuffer(job);
    updateProgress(job, true);

    useTransferStore.getState().updateDownload(job.id, {
      status: "saving",
      progress: 100,
      receivedBytes: job.received,
      speed: undefined,
      eta: undefined,
    });
    job.onProgress?.(100);

    await finalizeDownloadFile(job.targetPath, job.writeId);

    activeDownloads.delete(job.id);
    useTransferStore.getState().updateDownload(job.id, {
      status: "done",
      progress: 100,
      receivedBytes: job.received,
    });
  } catch (error: any) {
    if (error instanceof EncryptionError && error.code === "invalid_passphrase") {
      void useEncryptionStore.getState().evictDerivedKey(job.encSaltB64);
    }
    const cancelled = job.state === "cancelling" || error?.name === "AbortError";
    await discardDownloadFile(job.targetPath, job.writeId);
    activeDownloads.delete(job.id);
    useTransferStore.getState().updateDownload(job.id, {
      status: cancelled ? "cancelled" : "error",
      error: cancelled ? undefined : error?.message || String(error),
      speed: undefined,
      eta: undefined,
    });
    if (!cancelled) {
      logger.error("[downloader] Download failed:", error);
      toast.error(error?.message || i18n.t("messages:download.failed"));
    }
  } finally {
    job.running = false;
    await releaseWakeLock();
  }
}

/**
 * Pause an in-flight download. The iterator stays open and the bytes already
 * written are kept, so resuming continues from the same position.
 */
export function pauseDownload(id: string): void {
  const ext = externalTransferControls.get(id);
  if (ext?.pause) {
    ext.pause();
    return;
  }
  const job = activeDownloads.get(id);
  if (!job || !job.running || job.state !== "running") return;
  if (job.size > 0 && job.received >= job.size) return;
  job.state = "paused";
  updateProgress(job, true);
  useTransferStore.getState().updateDownload(id, {
    status: "paused",
    speed: undefined,
    eta: undefined,
  });
}

/** Resume a paused download from the last fully received chunk. */
export function resumeDownload(id: string): void {
  const ext = externalTransferControls.get(id);
  if (ext?.resume) {
    ext.resume();
    return;
  }
  const job = activeDownloads.get(id);
  if (!job || !job.running || job.state !== "paused") return;
  job.state = "running";
  job.lastTickAt = Date.now();
  job.lastTickBytes = job.received;
  useTransferStore.getState().updateDownload(id, {
    status: "downloading",
    error: undefined,
  });
}

/** Cancel a download and discard its partial file. */
export function cancelDownload(id: string): void {
  const ext = externalTransferControls.get(id);
  if (ext?.cancel) {
    ext.cancel();
    return;
  }
  const job = activeDownloads.get(id);
  if (!job) {
    useTransferStore.getState().removeDownload(id);
    return;
  }
  job.state = "cancelling";
  job.abortController.abort();
  activeDownloads.delete(id);
  useTransferStore.getState().updateDownload(id, {
    status: "cancelled",
    speed: undefined,
    eta: undefined,
  });
}

/**
 * Safely converts any value (number, bigint, or bigInt.BigInteger object) to a standard JS number.
 */
function toNumber(val: any): number {
  if (val == null) return 0;
  if (typeof val === "number") return val;
  if (typeof val === "bigint") return Number(val);
  if (typeof val === "object" && typeof val.toJSNumber === "function") {
    return val.toJSNumber();
  }
  const n = Number(val);
  return isFinite(n) ? n : 0;
}

/**
 * Safely resolves a channel ID string to a peer entity for GramJS client queries.
 */
async function resolvePeer(channelId: string): Promise<any> {
  const client = getClient();
  const id = canonicalChannelId(channelId);
  try {
    return await client.getInputEntity(id);
  } catch (err) {
    logger.warn(`[downloader] getInputEntity failed for ${id}, trying getEntity:`, err);
    return await client.getEntity(id);
  }
}

export async function resolveDownloadSegments(
  channelId: string,
  messageId: number,
  options?: DownloadFileOptions
): Promise<{ peer: any; segments: ResolvedDownloadSegment[]; totalSize: number }> {
  await options?.beforeMediaRequest?.();
  const client = getClient();
  if (!client.connected) {
    await client.connect();
  }

  const peer = await resolvePeer(channelId);
  const segSpecs =
    options?.segments && options.segments.length > 0
      ? options.segments
      : [{ messageId, size: 0 }];

  const messages = await client.getMessages(peer, {
    ids: segSpecs.map((s) => s.messageId),
  });
  const byId = new Map<number, any>();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m?.id) byId.set(Number(m.id), m);
  }

  const resolved: ResolvedDownloadSegment[] = [];
  let wireTotal = 0;

  for (let i = 0; i < segSpecs.length; i++) {
    const spec = segSpecs[i];
    let msg = byId.get(Number(spec.messageId));
    if (!msg && segSpecs.length === 1 && Array.isArray(messages) && messages.length === 1) {
      msg = messages[0];
    }
    if (!msg || !msg.media) {
      throw new Error(i18n.t("messages:download.errors.mediaNotFound"));
    }
    const segSize = telegramMediaSize(msg) || toNumber(spec.size ?? 0);
    wireTotal += segSize;
    resolved.push({
      messageId: Number(spec.messageId),
      media: msg.media,
      size: segSize,
    });
  }

  const totalSize = options?.plainSize ?? options?.enc?.plainSize ?? wireTotal;
  return { peer, segments: resolved, totalSize };
}

/**
 * Unified multi-segment & E2EE plaintext chunk stream used across disk streaming,
 * preview prefix reads, ZIP bundling, and memory buffer fallbacks.
 */
export async function* iterateTelegramPlainChunks(params: {
  peer: any;
  segments: ResolvedDownloadSegment[];
  enc?: TeleFileEncryption;
  encryptionKey?: CryptoKey | null;
  requestSize?: number;
  signal?: AbortSignal;
  beforeMediaRequest?: () => Promise<void>;
}): AsyncGenerator<Uint8Array> {
  const client = getClient();
  const decryptor =
    params.enc && params.enc.v === 1
      ? new StreamDecryptor(
          params.encryptionKey ?? (await requireEncryptionKey(params.enc.s))
        )
      : null;

  let finishedAllSegments = false;
  try {
    for (const seg of params.segments) {
      if (params.signal?.aborted) {
        throw new DOMException("Download aborted", "AbortError");
      }
      const iterator = iteratePipelinedDownloadParts({
        client,
        media: seg.media,
        peer: params.peer,
        messageId: seg.messageId,
        fileSize: seg.size,
        requestSize: params.requestSize ?? DOWNLOAD_CHUNK_SIZE,
        concurrency: params.beforeMediaRequest?1:DEFAULT_DOWNLOAD_CONCURRENCY,
        signal: params.signal,
        waitWhilePaused: params.beforeMediaRequest?async()=>{await params.beforeMediaRequest!();return !params.signal?.aborted;}:undefined,
      });

      for await (const wireChunk of iterator) {
        if (params.signal?.aborted) {
          throw new DOMException("Download aborted", "AbortError");
        }
        const outChunk = decryptor ? await decryptor.pushChunk(wireChunk) : wireChunk;
        if (outChunk.length > 0) {
          yield outChunk;
        }
      }
    }

    if (params.signal?.aborted) {
      throw new DOMException("Download aborted", "AbortError");
    }
    if (decryptor) {
      decryptor.finish();
    }
    finishedAllSegments = true;
  } catch (err: any) {
    if (err instanceof EncryptionError && err.code === "invalid_passphrase") {
      void useEncryptionStore.getState().evictDerivedKey(params.enc?.s);
    }
    throw err;
  } finally {
    // Do not validate stream EOF truncation if caller intentionally broke early
    // (e.g., prefix inspection at 64 KiB).
    void finishedAllSegments;
  }
}

/**
 * Downloads a file from the Telegram channel and saves it to disk using Tauri file dialog.
 */
export async function downloadFileFromTelegram(
  channelId: string,
  messageId: number,
  fileName: string,
  onProgress?: (progress: number) => void,
  options?: DownloadFileOptions
): Promise<void> {
  assertMessageAllowed(privacyFileStore.getState().files,channelId,messageId);
  await acquireWakeLock();
  try {
    let decryptionKey: CryptoKey | null = options?.encryptionKey ?? null;
    if (options?.enc && options.enc.v === 1 && !decryptionKey) {
      decryptionKey = await requireEncryptionKey(options.enc.s);
    }

    const { peer, segments, totalSize } = await resolveDownloadSegments(
      channelId,
      messageId,
      options
    );

    const sourceFiles=privacyFileStore.getState().files.filter(f=>canonicalChannelId(f.channelId)===canonicalChannelId(channelId)&&(f.messageId===messageId||f.segments?.some(seg=>seg.messageId===messageId)));
    const media=segments[0]?.media;
    const mime=sourceFiles[0]?.mime||media?.document?.mimeType||(media?.photo?"image/jpeg":undefined);
    const historyFolders=sourceFiles.length?[...new Set(sourceFiles.map(f=>f.folderPath))]:undefined;

    // Ask where to save before burning bandwidth.
    const safeFileName =
      fileName.replace(/[/\\?%*:|"<>]/g, "_").trim() || "download";

    if (isWebRuntime()) {
      const BROWSER_DOWNLOAD_RAM_LIMIT = 1.5 * 1024 * 1024 * 1024;
      if (totalSize > BROWSER_DOWNLOAD_RAM_LIMIT) {
        throw new Error(
          "Files larger than 1.5 GiB require the iOS app to stream directly to disk."
        );
      }
      const id = `${channelId}:${messageId}:${Date.now()}`;
      const ac = new AbortController();
      let paused = false;
      registerExternalTransferControl(id, {
        pause: () => {
          paused = true;
          useTransferStore.getState().updateDownload(id, { status: "paused", speed: undefined, eta: undefined });
        },
        resume: () => {
          paused = false;
          useTransferStore.getState().updateDownload(id, { status: "downloading", error: undefined });
        },
        cancel: () => {
          ac.abort();
          unregisterExternalTransferControl(id);
          useTransferStore.getState().updateDownload(id, { status: "cancelled", speed: undefined, eta: undefined });
        },
      });
      useTransferStore.getState().addDownload({
        id,
        name: fileName,
        mime,
        historyFolders,
        size: totalSize,
        progress: 0,
        receivedBytes: 0,
        status: "downloading",
        channelId,
        messageId,
      });

      const chunks: Uint8Array[] = [];
      let received = 0;
      let lastTickAt = Date.now();
      let lastTickBytes = 0;
      try {
        for await (const chunk of iterateTelegramPlainChunks({
          peer,
          segments,
          enc: options?.enc,
          encryptionKey: decryptionKey,
          requestSize: DOWNLOAD_CHUNK_SIZE,
          signal: ac.signal,
        })) {
          while (paused && !ac.signal.aborted) {
            await sleep(PAUSE_POLL_MS);
          }
          if (ac.signal.aborted) break;
          chunks.push(chunk);
          received += chunk.length;
          const now = Date.now();
          const elapsed = now - lastTickAt;
          if (elapsed >= PROGRESS_THROTTLE_MS) {
            const pct = Math.min(99, downloadPercent(received, totalSize));
            const rawSpeed = downloadSpeed(received, lastTickBytes, elapsed);
            const speed = rawSpeed > 0 ? rawSpeed : undefined;
            const eta = speed !== undefined ? downloadEta(totalSize, received, speed) : undefined;
            useTransferStore.getState().updateDownload(id, {
              progress: pct,
              receivedBytes: received,
              speed,
              eta,
            });
            onProgress?.(pct);
            lastTickAt = now;
            lastTickBytes = received;
          }
        }
        if (ac.signal.aborted) return;
        if (totalSize > 0 && received !== totalSize) {
          throw new Error(i18n.t("messages:download.errors.mediaFailed"));
        }
        const blob = new Blob(chunks as BlobPart[]);
        triggerBrowserBlobDownload(blob, safeFileName);
        onProgress?.(100);
        useTransferStore.getState().updateDownload(id, {
          status: "done",
          progress: 100,
          receivedBytes: received,
          speed: undefined,
          eta: undefined,
        });
      } catch (err: any) {
        if (!ac.signal.aborted) {
          useTransferStore.getState().updateDownload(id, {
            status: "error",
            error: err?.message || String(err),
            speed: undefined,
            eta: undefined,
          });
          throw err;
        }
      } finally {
        unregisterExternalTransferControl(id);
      }
      return;
    }

    const targetPath = await tauriSaveDialog({
      defaultPath: safeFileName,
    });

    if (!targetPath) {
      toast.info(i18n.t("messages:download.cancelled"));
      return;
    }

    const writeId = createDownloadWriteId();
    const id = `${channelId}:${messageId}:${writeId}`;
    useTransferStore.getState().addDownload({
      id,
      name: fileName,
        mime,
        historyFolders,
      size: totalSize,
      progress: 0,
      receivedBytes: 0,
      status: "downloading",
      channelId,
      messageId,
    });

    const job: DownloadJob = {
      id,
      channelId,
      messageId,
      name: fileName,
      targetPath,
      writeId,
      peer,
      media: segments[0].media,
      segments,
      decryptor: decryptionKey ? new StreamDecryptor(decryptionKey) : null,
      encSaltB64: options?.enc?.s,
      size: totalSize,
      received: 0,
      written: 0,
      pending: [],
      pendingBytes: 0,
      state: "running",
      abortController: new AbortController(),
      running: false,
      lastTickAt: Date.now(),
      lastTickBytes: 0,
      onProgress,
    };

    activeDownloads.set(id, job);
    void runDownload(job);
  } catch (error: any) {
    logger.error("Failed to download file:", error);
    if (error instanceof EncryptionError && error.code === "locked") {
      return;
    }
    toast.error(error?.message || i18n.t("messages:download.failed"));
    throw error;
  } finally {
    await releaseWakeLock();
  }
}

/**
 * Streams a Telegram file (single or multi-segment, plain or E2EE) directly to
 * a local filesystem path in bounded batches without buffering in JavaScript RAM.
 */
export async function streamFileToLocalPath(
  channelId: string,
  messageId: number,
  targetPath: string,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
  expectedSize = 0,
  options?: DownloadFileOptions
): Promise<number> {
  assertMessageAllowed(privacyFileStore.getState().files,channelId,messageId);
  if (signal?.aborted) {
    throw new DOMException("Download aborted", "AbortError");
  }

  onProgress?.(5);

  let decryptionKey: CryptoKey | null = options?.encryptionKey ?? null;
  if (options?.enc && options.enc.v === 1 && !decryptionKey) {
    decryptionKey = await requireEncryptionKey(options.enc.s);
  }

  const { peer, segments, totalSize } = await resolveDownloadSegments(
    channelId,
    messageId,
    options
  );
  onProgress?.(15);
  const effectiveSize = totalSize > 0 ? totalSize : expectedSize;

  const batchLimit = getWriteBatchBytes();
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let received = 0;
  let written = 0;
  let lastProgressPct = -1;

  const writeId = createDownloadWriteId();
  const flushBatch = async () => {
    if (pendingBytes <= 0) return;
    const merged = concatChunks(pending, pendingBytes);
    pending = [];
    pendingBytes = 0;
    await writeDownloadChunk(targetPath, merged, written > 0, writeId);
    written += merged.length;
  };

  await acquireWakeLock();
  try {
    // Large image preview uses the same verified cache as ordinary previews.
    const cachedImage=!options?.enc&&segments.length===1
      ?await readPrefetchedImage(channelId,messageId,{media:segments[0].media},signal)
      :null;
    const source=cachedImage?(async function*(){for(let offset=0;offset<cachedImage.length;offset+=DOWNLOAD_CHUNK_SIZE)yield cachedImage.subarray(offset,Math.min(cachedImage.length,offset+DOWNLOAD_CHUNK_SIZE));})():iterateTelegramPlainChunks({
      peer,
      segments,
      enc: options?.enc,
      encryptionKey: decryptionKey,
      requestSize: DOWNLOAD_CHUNK_SIZE,
      signal,
      beforeMediaRequest: options?.beforeMediaRequest ?? createDownloadNetworkGate(
        targetPath.split(/[\\/]/).pop() ?? "", effectiveSize, signal,
      ),
    });
    for await (const chunk of source) {
      if (signal?.aborted) {
        throw new DOMException("Download aborted", "AbortError");
      }
      assertMessageAllowed(privacyFileStore.getState().files,channelId,messageId);
      pending.push(chunk);
      pendingBytes += chunk.length;
      received += chunk.length;

      if (pendingBytes >= batchLimit) {
        await flushBatch();
      }

      if (effectiveSize > 0) {
        const rawPct = downloadPercent(received, effectiveSize);
        const pct = Math.min(99, 15 + Math.round((rawPct / 100) * 84));
        if (pct !== lastProgressPct) {
          lastProgressPct = pct;
          onProgress?.(pct);
        }
      }
    }

    if (signal?.aborted) {
      throw new DOMException("Download aborted", "AbortError");
    }

    if (received <= 0 || (effectiveSize>0&&received!==effectiveSize)) {
      throw new Error(i18n.t("messages:download.errors.mediaFailed"));
    }

    await flushBatch();
    await finalizeDownloadFile(targetPath, writeId);
    onProgress?.(100);
    return received;
  } catch (err) {
    await discardDownloadFile(targetPath, writeId);
    throw err;
  } finally {
    await releaseWakeLock();
  }
}

/**
 * Downloads at most `maxBytes` of plaintext from the start of a Telegram file into memory.
 */
export async function downloadFilePrefixToBuffer(
  channelId: string,
  messageId: number,
  maxBytes: number,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
  options?: DownloadFileOptions
): Promise<{ data: Uint8Array; truncated: boolean; totalSize: number }> {
  assertMessageAllowed(privacyFileStore.getState().files,channelId,messageId);
  if (signal?.aborted) {
    throw new DOMException("Download aborted", "AbortError");
  }

  onProgress?.(10);

  let decryptionKey: CryptoKey | null = options?.encryptionKey ?? null;
  if (options?.enc && options.enc.v === 1 && !decryptionKey) {
    decryptionKey = await requireEncryptionKey(options.enc.s);
  }

  const { peer, segments, totalSize } = await resolveDownloadSegments(
    channelId,
    messageId,
    options
  );
  onProgress?.(25);

  // For E2EE streams, block 0 framing requires >= 512 KiB chunks to yield decrypted output cleanly.
  const requestSize =
    options?.enc?.v === 1
      ? DOWNLOAD_CHUNK_SIZE
      : maxBytes <= 64 * 1024
      ? 64 * 1024
      : DOWNLOAD_CHUNK_SIZE;
  const progressDenominator =
    totalSize > 0 ? Math.min(totalSize, maxBytes) : maxBytes;

  const chunks: Uint8Array[] = [];
  let received = 0;

  for await (const chunk of iterateTelegramPlainChunks({
    peer,
    segments,
    enc: options?.enc,
    encryptionKey: decryptionKey,
    requestSize,
    signal,
  })) {
    if (signal?.aborted) {
      throw new DOMException("Download aborted", "AbortError");
    }
    if (chunk.length === 0) continue;

    const remaining = maxBytes - received;
    if (remaining <= 0) break;

    if (chunk.length > remaining) {
      chunks.push(chunk.subarray(0, remaining));
      received += remaining;
    } else {
      chunks.push(chunk);
      received += chunk.length;
    }

    if (progressDenominator > 0) {
      const rawPct = downloadPercent(received, progressDenominator);
      const pct = Math.min(99, 25 + Math.round((rawPct / 100) * 74));
      onProgress?.(pct);
    }
    if (received >= maxBytes) {
      break;
    }
  }

  if (signal?.aborted) {
    throw new DOMException("Download aborted", "AbortError");
  }
  if (received <= 0) {
    throw new Error(i18n.t("messages:download.errors.mediaFailed"));
  }

  onProgress?.(100);
  const data = concatChunks(chunks, received);
  const truncated = totalSize > 0 ? totalSize > data.length : received >= maxBytes;
  return { data, truncated, totalSize };
}

/**
 * Downloads a file's media (plain, encrypted, or multi-segment) into memory.
 */
// Reuse complete, identity-checked image blocks. Never read unencrypted cache
// for encrypted, trashed or privacy-protected files, even if an old key exists.
async function readPrefetchedImage(channelId:string,messageId:number,message:any,signal?:AbortSignal):Promise<Uint8Array|null>{
 const size=telegramMediaSize(message);
 const mime=String(message?.media?.document?.mimeType??(message?.media?.photo?"image/jpeg":""));
 if(!mime.startsWith("image/")||size<=0||size>32*1024**2)return null;
 const auth=useAuthStore.getState(),account=auth.phoneNumber,session=auth.sessionString;
 if(!account||!auth.isAuthenticated)return null;
 const existing=privacyFileStore.getState().files.find(f=>canonicalChannelId(f.channelId)===canonicalChannelId(channelId)&&f.messageId===messageId);
 const file:TeleFile=existing??{id:"cache-image",channelId,messageId,name:"image",mime,size,folderPath:"/",uploadedAt:0};
 const valid=()=>!signal?.aborted&&!useAppLockStore.getState().isLocked&&useAuthStore.getState().phoneNumber===account&&useAuthStore.getState().sessionString===session&&diskCacheAllowed(file);
 if(!valid())return null;
 const key=mediaContentKey(file,[{messageId,size,media:message.media}]);if(!key)return null;
 const first=await readMediaBlock(account,key,0,Math.min(MEDIA_BLOCK,size));
 if(!first||!valid())return null;
 const data=new Uint8Array(size);data.set(first);
 for(let offset=MEDIA_BLOCK;offset<size;offset+=MEDIA_BLOCK){
  if(!valid())return null;
  const block=await readMediaBlock(account,key,offset/MEDIA_BLOCK,Math.min(MEDIA_BLOCK,size-offset));
  if(!block||!valid())return null;
  data.set(block,offset);
 }
 if(!valid())return null;
 assertMessageAllowed(privacyFileStore.getState().files,channelId,messageId);
 return data;
}
export async function downloadFileToBuffer(
  channelId: string,
  messageId: number,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
  options?: DownloadFileOptions
): Promise<Uint8Array> {
  assertMessageAllowed(privacyFileStore.getState().files,channelId,messageId);
  if (signal?.aborted) {
    throw new DOMException("Download aborted", "AbortError");
  }

  onProgress?.(5);

  // Fast path: when multi-segment or E2EE is involved, stream sequentially and decrypt.
  if (options?.enc?.v === 1 || (options?.segments && options.segments.length > 1)) {
    let decryptionKey: CryptoKey | null = options?.encryptionKey ?? null;
    if (options?.enc && options.enc.v === 1 && !decryptionKey) {
      decryptionKey = await requireEncryptionKey(options.enc.s);
    }
    const { peer, segments, totalSize } = await resolveDownloadSegments(
      channelId,
      messageId,
      options
    );
    onProgress?.(15);
    const chunks: Uint8Array[] = [];
    let received = 0;
    for await (const chunk of iterateTelegramPlainChunks({
      peer,
      segments,
      enc: options?.enc,
      encryptionKey: decryptionKey,
      requestSize: DOWNLOAD_CHUNK_SIZE,
      signal,
    })) {
      chunks.push(chunk);
      received += chunk.length;
      if (totalSize > 0) {
        const streamPct = Math.min(99, 15 + Math.round((received / totalSize) * 84));
        onProgress?.(streamPct);
      }
    }
    if (received <= 0) {
      throw new Error(i18n.t("messages:download.errors.mediaFailed"));
    }
    onProgress?.(100);
    return concatChunks(chunks, received);
  }

  const client = getClient();
  try {
    if (!client.connected) {
      await client.connect();
    }
    if (signal?.aborted) {
      throw new DOMException("Download aborted", "AbortError");
    }

    onProgress?.(15);
    const peer = await resolvePeer(channelId);
    const messages = await client.getMessages(peer, {
      ids: [messageId],
    });

    const message = messages[0];
    if (!message || !message.media) {
      throw new Error(i18n.t("messages:download.errors.mediaNotFound"));
    }

    const cached=await readPrefetchedImage(channelId,messageId,message,signal);
    if(cached){onProgress?.(100);return cached;}
    if(signal?.aborted)throw new DOMException("Download aborted","AbortError");
    assertMessageAllowed(privacyFileStore.getState().files,channelId,messageId);
    onProgress?.(25);
    const buffer = (await client.downloadMedia(message.media, {
      progressCallback: (downloadedBytes: any, totalBytes: any) => {
        if (signal?.aborted) return;
        const downloaded = toNumber(downloadedBytes);
        const total = toNumber(totalBytes);
        if (total > 0) {
          const scaledPct = Math.min(99, 25 + Math.round((downloaded / total) * 74));
          onProgress?.(scaledPct);
        }
      },
    })) as any;

    if (signal?.aborted) {
      throw new DOMException("Download aborted", "AbortError");
    }

    if (!buffer) {
      throw new Error(i18n.t("messages:download.errors.mediaFailed"));
    }

    if (typeof Buffer !== "undefined" && Buffer.isBuffer(buffer)) {
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } else if (buffer instanceof Uint8Array) {
      return buffer;
    } else if (buffer instanceof ArrayBuffer) {
      return new Uint8Array(buffer);
    }
    return new Uint8Array(buffer);
  } catch (error: any) {
    if (error?.name !== "AbortError") {
      logger.error("Failed to download file to buffer:", error);
    }
    throw error;
  }
}
