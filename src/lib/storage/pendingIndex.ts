/**
 * Pending index marker — a tiny, synchronous record that an optimistic file
 * state has not been committed to Telegram yet.
 *
 * The payload lives in a separately written local file cache. The marker
 * identifies which snapshot can be replayed if the cache write survived.
 */

import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import type { TeleFile } from "../types";
import { logger } from "@/lib/logger";
import { canonicalChannelId, channelKeyVariants } from "../telegram/peerId";

const KEY_PREFIX = "teledrive_pending_index:";

export interface PendingIndexMarker {
  channelId: string;
  /** Effective `savedAt` of the epoch the local state was based on. 0 = unknown. */
  baseSavedAt: number;
  /** Unix ms when the local change was recorded. */
  at: number;
  snapshotDigest?: string;
}

export function pendingSnapshotDigest(files: TeleFile[]): string {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(files))));
}

export function writePendingMarker(marker: PendingIndexMarker): void {
  if (typeof localStorage === "undefined") return;
  try {
    const channelId = canonicalChannelId(marker.channelId);
    localStorage.setItem(
      KEY_PREFIX + channelId,
      JSON.stringify({ ...marker, channelId })
    );
  } catch (err) {
    logger.warn("[pendingIndex] Failed to write marker:", err);
  }
}

export function readPendingMarker(channelId: string): PendingIndexMarker | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const canonical = canonicalChannelId(channelId);
    for (const key of channelKeyVariants(channelId)) {
      const raw = localStorage.getItem(KEY_PREFIX + key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.channelId !== "string") continue;
      if (canonicalChannelId(parsed.channelId) !== canonical) continue;
      if (
        typeof parsed.baseSavedAt !== "number" ||
        !Number.isFinite(parsed.baseSavedAt) ||
        parsed.baseSavedAt < 0
      ) {
        continue;
      }
      if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at)) {
        continue;
      }
      return {
        channelId: canonical,
        baseSavedAt: parsed.baseSavedAt,
        at: parsed.at,
        ...(typeof parsed.snapshotDigest === "string" && { snapshotDigest: parsed.snapshotDigest }),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearPendingMarker(channelId: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    for (const key of channelKeyVariants(channelId)) {
      localStorage.removeItem(KEY_PREFIX + key);
    }
  } catch (err) {
    logger.warn("[pendingIndex] Failed to clear marker:", err);
  }
}

export type PendingIndexResolution =
  | { kind: "none"; files: TeleFile[]; replay: false }
  | { kind: "keep-cache"; files: TeleFile[]; replay: true }
  | { kind: "merge"; files: TeleFile[]; replay: boolean }
  | { kind: "discard"; files: TeleFile[]; replay: false };

/**
 * Decide what to do with the local cache when Telegram's index has loaded.
 *
 * - Newer/equal base: replay only the snapshot paired with this marker.
 * - Older base: the remote epoch already includes (or supersedes) the change ->
 *   discard the marker.
 * - Unknown base (legacy queue, no epoch): additive merge only. Never remove
 *   loaded files, and only replay when the cache contributes ids the loaded
 *   index lacks.
 */
export function resolvePendingIndex(
  marker: PendingIndexMarker | null,
  cachedFiles: TeleFile[],
  loadedFiles: TeleFile[],
  loadedSavedAt: number
): PendingIndexResolution {
  if (!marker) {
    return { kind: "none", files: loadedFiles, replay: false };
  }

  const verifiedCache = marker.snapshotDigest !== undefined &&
    marker.snapshotDigest === pendingSnapshotDigest(cachedFiles);
  if (marker.snapshotDigest !== undefined && !verifiedCache) {
    return { kind: "discard", files: loadedFiles, replay: false };
  }
  if (marker.baseSavedAt > 0) {
    if (marker.baseSavedAt >= loadedSavedAt && verifiedCache) {
      return { kind: "keep-cache", files: cachedFiles, replay: true };
    }
    return { kind: "discard", files: loadedFiles, replay: false };
  }

  const loadedIds = new Set(loadedFiles.map((f) => f.id));
  const seen = new Set(cachedFiles.map((f) => f.id));
  const merged = [...cachedFiles];
  for (const file of loadedFiles) {
    if (seen.has(file.id)) continue;
    merged.push(file);
    seen.add(file.id);
  }

  const cacheHasExtra = cachedFiles.some((f) => !loadedIds.has(f.id));
  if (!cacheHasExtra) {
    return { kind: "discard", files: loadedFiles, replay: false };
  }
  return { kind: "merge", files: merged, replay: true };
}
