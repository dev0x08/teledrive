import { folderMutationBlocked, folderBlocked } from "@/lib/secure/folderPrivacy";
import i18nPrivacy from "@/i18n";
import { getSecret, VAULT_KEY_CHANNEL_ID, channelIdKey } from "../lib/secure/vault";
import { logger } from "@/lib/logger";
import { getErrorMessage } from "@/lib/utils";
import {
  deleteTelegramMessage,
  fullPathForFolder,
  findFoldersByPath,
} from "../lib/storage/metadataStore";
import { reserveFolderId } from "../lib/storage/folderIdentity";
import { useFileStore } from "../stores/fileStore";
import { useAuthStore } from "../stores/authStore";
import { useAppLockStore } from "../stores/appLockStore";
import { useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import {planRename,type RenameSpec,type RenameRow} from "@/lib/smart/fileManagement";
import {canonicalChannelId} from "@/lib/telegram/peerId";
import { TeleFile } from "../lib/types";
import { toast } from "sonner";
import { cacheFileOffline, removeOfflineCache } from "../lib/storage/offlineStorage";
import {
  clearDeletedMessages,
  recordDeletedMessages,
} from "../lib/storage/tombstones";
import { isBackupItem } from "../lib/backup/visibility";
import { getFileMessageIds } from "../lib/files/segmentHelpers";
import { removeManifestEntriesByMessageIds } from "../lib/backup/manifest";
import { logVaultState } from "../lib/runtime/bridge";
import {
  enqueueSave,
  flushAllQueues,
  retryQueue,
  IndexRetryExhaustedError,
} from "../lib/storage/indexQueue";
import { IndexNotReadyError, isIndexReady } from "../lib/telegram/indexReadiness";
import { useCallback, useMemo } from "react";
import { logEvent } from "../lib/events";
import i18n from "../i18n";
import { useTranslation } from "react-i18next";


/**
 * ActionQueue — serializes offline-toggle operations (which touch local FS)
 * so a single file can't have two concurrent download/remove flows.
 *
 * Index writes are no longer serialized here. The IndexQueue owns all
 * index persistence and coalesces concurrent actions automatically.
 */
class ActionQueue {
  private queue: (() => Promise<any>)[] = [];
  private running = false;

  async enqueue<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(async () => {
        try {
          const res = await task();
          resolve(res);
        } catch (err) {
          reject(err);
        }
      });
      this.process();
    });
  }

  private async process() {
    if (this.running) return;
    this.running = true;
    useFileStore.getState().setIsOperating(true);

    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift();
        if (task) {
          try {
            await task();
          } catch (err) {
            logger.error("Error executing queued task:", err);
          }
        }
      }
    } finally {
      this.running = false;
      useFileStore.getState().setIsOperating(false);
    }
  }
}

const fileActionQueue = new ActionQueue();

const DIRECTORY_MIMES = new Set(["inode/directory", "application/x-directory"]);

function isFolder(file: TeleFile): boolean {
  return DIRECTORY_MIMES.has(file.mime);
}

function normalizeFolderPath(path: string): string {
  if (!path || path === "/") return "/";
  return `/${path.split("/").filter(Boolean).join("/")}`;
}

function getFolderFullPath(folder: TeleFile): string {
  const parentPath = normalizeFolderPath(folder.folderPath);
  return parentPath === "/" ? `/${folder.name}` : `${parentPath}/${folder.name}`;
}

function isSameOrDescendantPath(path: string, parentPath: string): boolean {
  const normalizedPath = normalizeFolderPath(path);
  const normalizedParentPath = normalizeFolderPath(parentPath);
  return normalizedPath === normalizedParentPath || normalizedPath.startsWith(`${normalizedParentPath}/`);
}

/**
 * Push a snapshot of the current files array onto the rollback ring.
 * Each call to `applyOptimistic` does this BEFORE mutating, so each action
 * gets its own independent rollback target (replaces the old global
 * `originalFilesBeforeOptimistic` which only worked for the first action).
 */
function pushSnapshotForRollback(): void {
  useFileStore.getState().pushSnapshot();
}

/**
 * Pop the most recent rollback snapshot and restore the files array to it.
 * Called when an action's index save fails with a HARD error.
 */
/** Exported for tests: only the action that still owns the store may roll it back. */
export function isCurrentOptimisticState(appliedFiles: TeleFile[]): boolean {
  return useFileStore.getState().files === appliedFiles;
}

function rollbackToLastSnapshot(): boolean {
  const snap = useFileStore.getState().popSnapshot();
  if (!snap) return false;
  useFileStore.getState().setFiles(snap);
  return true;
}

/**
 * Optimistically apply a new files array and persist it to Telegram.
 *
 * - Pushes a rollback snapshot BEFORE the optimistic update so each call
 *   has its own independent rollback target.
 * - Routes the persistence through the IndexQueue, which coalesces
 *   concurrent calls into a single Telegram edit. Transient errors
 *   (FLOOD_WAIT, timeout) stay optimistic and retry indefinitely; hard
 *   errors trigger a rollback to the snapshot.
 */
async function applyOptimistic(
  channelId: string,
  nextFiles: TeleFile[],
  options: { skipRollbackOnHardError?: boolean; waitForRetry?: boolean; eventType?: string; eventPayload?: Record<string, unknown> } = {}
): Promise<boolean> {
  const store = useFileStore.getState();

  // Suppress writes unless discovery produced a complete index AND the initial
  // bootstrap has finished applying it. A cached file list is NOT enough:
  // persisting an optimistic state on top of unknown Telegram state can
  // overwrite a newer index with a stale/partial one.
  if (!isIndexReady() || !store.bootstrapComplete) {
    await logVaultState(
      `ACTION_SUPPRESSED_INDEX_NOT_READY state=${store.indexLoadState} files=${nextFiles.length}`
    );
    // Nothing was applied yet, so there is nothing to roll back. Popping a
    // snapshot here would restore a *previous* action's state.
    toast.error(i18n.t("files:actions.bootstrapPending"));
    throw new IndexNotReadyError();
  }

  pushSnapshotForRollback();
  store.setFiles(nextFiles);
  // setFiles normalizes into a new array; remember the exact reference that
  // this action applied so we only roll back our own optimistic state.
  const appliedFiles = useFileStore.getState().files;
  store.setSyncing(true);

  try {
    await enqueueSave(channelId, nextFiles, { waitForRetry: options.waitForRetry });
    // Commit succeeded (or is being transparently retried). Clear this
    // snapshot from the ring — the optimistic state is now canonical.
    useFileStore.getState().popSnapshot();
    await logVaultState(`ACTION_OK files=${nextFiles.length}`);
    // Audit-log this action. Fire-and-forget — failures never interrupt
    // the user's flow. Caller passes `eventType` for known actions;
    // falls back to a generic type for un-tagged callers (none today,
    // but keeps the hook forward-compatible).
    if (options.eventType) {
      logEvent({
        type: options.eventType,
        payload: { fileCount: nextFiles.length, ...options.eventPayload },
      });
    }
    return true;
  } catch (err: unknown) {
    // Retry exhaustion is not a hard failure: the state was intentionally
    // kept and will be retried (60s timer / manual Retry). Never roll it back.
    if (err instanceof IndexRetryExhaustedError) {
      if (isCurrentOptimisticState(appliedFiles)) {
        useFileStore.getState().popSnapshot();
      }
      await logVaultState(`ACTION_INDEX_STUCK kept=true: ${getErrorMessage(err, String(err))}`);
      toast.warning(i18n.t("files:actions.indexStuck"));
      return false;
    }
    if (options.skipRollbackOnHardError) {
      await logVaultState(`ACTION_HARD_ERR_NO_ROLLBACK: ${getErrorMessage(err, String(err))}`);
      throw err;
    }
    // Only roll back if the store still holds *this* action's optimistic
    // state. A newer action may already have applied its own state; rolling
    // back then would clobber it.
    const isCurrent = isCurrentOptimisticState(appliedFiles);
    const rolled = isCurrent ? rollbackToLastSnapshot() : false;
    await logVaultState(
      `ACTION_HARD_ERR rolled=${rolled} current=${isCurrent}: ${getErrorMessage(err, String(err))}`
    );
    if (!isCurrent) throw err;
    toast.error(
      i18n.t("files:actions.saveFailed", { error: getErrorMessage(err, i18n.t("files:actions.unknownError")) })
    );
    throw err;
  } finally {
    useFileStore.getState().setSyncing(false);
  }
}

function messageIdsFor(files: TeleFile[]): number[] {
  return [...new Set(files.flatMap((f) => getFileMessageIds(f)))];
}

async function deleteRemoteResourcesForFiles(
  channelId: string,
  targets: TeleFile[],
  logContext: string
): Promise<void> {
  await Promise.allSettled(targets.map((f) => removeOfflineCache(f.id)));
  const msgIds = messageIdsFor(targets);
  if (msgIds.length === 0) return;
  await Promise.allSettled(
    msgIds.map((msgId) =>
      deleteTelegramMessage(channelId, msgId).catch((err) => {
        logger.warn(
          `[${logContext}] Could not delete message ${msgId}:`,
          err?.message || err
        );
      })
    )
  );
}

/** Remove durable manifest rows for backup files the user deleted. */
async function forgetDeletedBackupEntries(
  channelId: string,
  targets: TeleFile[],
): Promise<void> {
  const backupIds = messageIdsFor(targets.filter((f) => isBackupItem(f)));
  if (backupIds.length === 0) return;
  try {
    await removeManifestEntriesByMessageIds(channelId, backupIds);
  } catch (err) {
    logger.warn("[useFileActions] Failed to prune backup manifest:", err);
  }
}

/**
 * Permanently removing entries must also stop the orphan scan and manifest
 * merge from treating their still-existing Telegram messages as live files.
 * Record local tombstones before the index commit; clear them again if the
 * commit rolls the optimistic state back.
 */
async function applyDeletion(
  channelId: string,
  remainingFiles: TeleFile[],
  targets: TeleFile[],
  options: { eventType: string; eventPayload?: Record<string, unknown> },
): Promise<boolean> {
  // Never tombstone or remove a Telegram message still referenced by a surviving file.
  const remainingRefs=new Set(remainingFiles.flatMap(f=>getFileMessageIds(f).map(id=>canonicalChannelId(f.channelId)+":"+id)));
  if(targets.some(f=>getFileMessageIds(f).some(id=>remainingRefs.has(canonicalChannelId(f.channelId)+":"+id))))throw Error("File content is still referenced by another entry");
  if(targets.some(f=>getFileMessageIds(f).length>0&&canonicalChannelId(f.channelId)!==canonicalChannelId(channelId)))throw Error("Deletion channel mismatch");
  const messageIds = messageIdsFor(targets);
  recordDeletedMessages(channelId, messageIds);
  try {
    return await applyOptimistic(channelId, remainingFiles, { ...options, waitForRetry: true });
  } catch (err) {
    const stillPresent = new Set(
      messageIdsFor(useFileStore.getState().files),
    );
    clearDeletedMessages(
      channelId,
      messageIds.filter((id) => stillPresent.has(id)),
    );
    throw err;
  }
}

if (typeof window !== "undefined") {
  // Best-effort flush on tab close. The queue resolves any pending entries
  // so callers don't hang. We don't try to await (browsers can't).
  window.addEventListener("beforeunload", () => {
    void flushAllQueues();
  });

  // Expose a tiny dev hook so the diagnostics page can force a retry.
  (window as any).__teledriveRetryIndex = (channelId: string) =>
    retryQueue(channelId);

  // Emergency gate release. If bootstrap ever wedges past its safety nets
  // (Tauri IPC deadlock, hung GramJS request, etc.), the user can open
  // DevTools and run `__teledriveForceBootstrapComplete()` to flip the gate
  // so drag/drop/rename/delete work again. This should never normally need
  // to run — the dead-man switch in bootstrap.ts handles it — but it's a
  // cheap last-resort escape hatch.
  (window as any).__teledriveForceBootstrapComplete = () => {
    useFileStore.getState().setBootstrapComplete(true);
    useFileStore.getState().setIndexLoadState("ready");
    logger.warn(
      "[teledrive] bootstrapComplete and indexLoadState forced to ready via dev hook — gate bypassed"
    );
  };
}

export function useFileActions() {
  const isOperating = useFileStore((state) => state.isOperating);
  const currentFolder = useFileStore((state) => state.currentFolder);
  const phoneNumber = useAuthStore((state) => state.phoneNumber);
  const { t } = useTranslation("files");

  const getChannelId = useCallback(async () => {
    let cid: string | null = null;
    if (phoneNumber) {
      cid = await getSecret(channelIdKey(phoneNumber));
    }
    if (!cid) {
      cid = await getSecret(VAULT_KEY_CHANNEL_ID);
    }
    if (!cid) {
      toast.error(t("actions.channelNotInitialized"));
      throw new Error("Channel ID missing");
    }
    return cid;
  }, [phoneNumber, t]);

  const createFolder = useCallback(async (name: string) => {
    if (!name.trim()) return;
    try {
      const channelId = await getChannelId();
      const trimmed = name.trim();

      // No-op if a folder with the same full path already exists. With the
      // pre-fix code, the UI would happily create a second `Code` folder
      // every time the user typed the same name — and `reconstructMissingFolders`
      // would also re-create one on the next bootstrap. This guard closes that
      // loop at the user-facing entry point.
      const files = useFileStore.getState().files;
      const targetParent = normalizeFolderPath(currentFolder);
      if(folderBlocked(targetParent)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const newFullPath =
        targetParent === "/" ? `/${trimmed}` : `${targetParent}/${trimmed}`;
      if (findFoldersByPath(files, newFullPath).length > 0) {
        toast.info(t("actions.folder.alreadyExists", { name: trimmed }));
        return;
      }

      const newFolder: TeleFile = {
        id: reserveFolderId(newFullPath, new Set(files.map((file) => file.id))),
        name: trimmed,
        size: 0,
        mime: "inode/directory",
        folderPath: targetParent,
        messageId: 0,
        channelId,
        uploadedAt: Date.now(),
        starred: false,
        trashed: false,
      };

      toast.success(t("actions.folder.created", { name: trimmed }));
      await applyOptimistic(channelId, [...files, newFolder], { eventType: "folder.created", eventPayload: { name: trimmed } });
    } catch (err: unknown) {
      logger.error("Failed to create folder:", err);
      toast.error(getErrorMessage(err, t("actions.folder.createFailed")));
    }
  }, [currentFolder, getChannelId, t]);

  const renameFile = useCallback(async (fileId: string, newName: string) => {
    if (!newName.trim()) return;
    try {
      const channelId = await getChannelId();
      const allFiles = useFileStore.getState().files;
      const fileToRename = allFiles.find((f) => f.id === fileId);
      if (!fileToRename) throw new Error(t("actions.fileNotFound"));
      if(folderMutationBlocked(fileToRename)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));

      const isFolderRename = fileToRename.mime === "inode/directory" || fileToRename.mime === "application/x-directory";

      let oldPath = "";
      let newPath = "";
      if (isFolderRename) {
        // Match by path, not by id — every folder entry sharing the same
        // full path gets renamed together. With duplicates, matching by id
        // would only rename one entry and leave the others at the old name,
        // which is exactly what produced the "stale folder" bug.
        oldPath = fullPathForFolder(fileToRename);
        const trimmedName = newName.trim();
        newPath = fullPathForFolder({ ...fileToRename, name: trimmedName });
        // FIX: Reject a rename that would merge two distinct folder paths.
        if (newPath !== oldPath && findFoldersByPath(allFiles, newPath).length > 0) {
          toast.info(t("actions.folder.alreadyExists", { name: trimmedName }));
          return;
        }
      }

      const updatedFiles = allFiles.map((f) => {
        if (isFolderRename) {
          // Apply rename to ALL folder entries sharing the old full path
          // (handles duplicates from the pre-fix bootstrap bug).
          if (isFolder(f) && fullPathForFolder(f) === oldPath) {
            return { ...f, name: newName.trim() };
          }
          // Children whose folderPath equals the old folder path get moved.
          if (f.folderPath === oldPath) {
            return { ...f, folderPath: newPath };
          }
          // Descendants (subfolders / files inside subfolders) get the new prefix.
          if (f.folderPath.startsWith(oldPath + "/")) {
            return { ...f, folderPath: newPath + f.folderPath.substring(oldPath.length) };
          }
          return f;
        }
        // File (non-folder) rename: id-based rename still works because
        // each uploaded file has exactly one entry per messageId now.
        if (f.id === fileId) {
          return { ...f, name: newName.trim() };
        }
        return f;
      });

      toast.success(t("actions.rename.success"));
      await applyOptimistic(channelId, updatedFiles, { eventType: "file.renamed", eventPayload: { name: fileToRename.name } });
    } catch (err: unknown) {
      logger.error("Failed to rename:", err);
      toast.error(getErrorMessage(err, t("actions.rename.failed")));
    }
  }, [getChannelId, t]);

  const toggleStar = useCallback(async (file: TeleFile) => {
    try {
      if(folderMutationBlocked(file)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const channelId = await getChannelId();
      const allFiles = useFileStore.getState().files;
      const currentFile = allFiles.find((f) => f.id === file.id);
      const nextStarred = currentFile ? !currentFile.starred : !file.starred;

      const updatedFiles = allFiles.map((f) =>
        f.id === file.id ? { ...f, starred: nextStarred } : f
      );

      toast.success(nextStarred ? t("actions.star.added") : t("actions.star.removed"));
      // skipRollbackOnHardError: star is a low-stakes metadata toggle. If the index
      // queue hits a transient error it retries automatically; we never want the
      // star to snap back on a timeout — the queue will eventually persist it.
      await applyOptimistic(channelId, updatedFiles, {
        eventType: nextStarred ? "file.starred" : "file.unstarred",
        eventPayload: { name: file.name },
        skipRollbackOnHardError: true,
      });
    } catch (err: unknown) {
      logger.error("Failed to toggle star:", err);
      toast.error(getErrorMessage(err, t("actions.star.failed")));
    }
  }, [getChannelId, t]);

  const moveToTrash = useCallback(async (file: TeleFile) => {
    try {
      if(folderMutationBlocked(file)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const channelId = await getChannelId();
      const isFolder = file.mime === "inode/directory" || file.mime === "application/x-directory";
      const allFiles = useFileStore.getState().files;

      const folderPathPrefix = file.folderPath === "/"
        ? `/${file.name}`
        : `${file.folderPath}/${file.name}`;

      const updatedFiles = allFiles.map((f) => {
        if (f.id === file.id || (isFolder && (f.folderPath === folderPathPrefix || f.folderPath.startsWith(folderPathPrefix + "/")))) {
          return { ...f, trashed: true, trashedAt: f.trashed ? f.trashedAt : Date.now() };
        }
        return f;
      });

      toast.success(t("actions.trash.moved", { name: file.name }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "file.trashed", eventPayload: { name: file.name } });
    } catch (err: unknown) {
      logger.error("Failed to move to trash:", err);
      toast.error(getErrorMessage(err, t("actions.trash.moveFailed")));
    }
  }, [getChannelId, t]);

  const restoreFromTrash = useCallback(async (file: TeleFile) => {
    try {
      if(folderMutationBlocked(file)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const channelId = await getChannelId();
      const isFolder = file.mime === "inode/directory" || file.mime === "application/x-directory";
      const allFiles = useFileStore.getState().files;

      const folderPathPrefix = file.folderPath === "/"
        ? `/${file.name}`
        : `${file.folderPath}/${file.name}`;

      const updatedFiles = allFiles.map((f) => {
        if (f.id === file.id || (isFolder && (f.folderPath === folderPathPrefix || f.folderPath.startsWith(folderPathPrefix + "/")))) {
          return { ...f, trashed: false, trashedAt: undefined };
        }
        return f;
      });

      toast.success(t("actions.trash.restored", { name: file.name }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "file.restored", eventPayload: { name: file.name } });
    } catch (err: unknown) {
      logger.error("Failed to restore from trash:", err);
      toast.error(getErrorMessage(err, t("actions.trash.restoreFailed")));
    }
  }, [getChannelId, t]);

  const archiveFile = useCallback(async (file: TeleFile) => {
    try {
      if(folderMutationBlocked(file)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const channelId = await getChannelId();
      const isFolder = file.mime === "inode/directory" || file.mime === "application/x-directory";
      const allFiles = useFileStore.getState().files;

      const folderPathPrefix = file.folderPath === "/"
        ? `/${file.name}`
        : `${file.folderPath}/${file.name}`;

      const updatedFiles = allFiles.map((f) => {
        if (f.id === file.id || (isFolder && (f.folderPath === folderPathPrefix || f.folderPath.startsWith(folderPathPrefix + "/")))) {
          return { ...f, archived: true, starred: false };
        }
        return f;
      });

      toast.success(t("actions.archive.archived", { name: file.name }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "file.archived", eventPayload: { name: file.name } });
    } catch (err: unknown) {
      logger.error("Failed to archive:", err);
      toast.error(getErrorMessage(err, t("actions.archive.archiveFailed")));
    }
  }, [getChannelId, t]);

  const unarchiveFile = useCallback(async (file: TeleFile) => {
    try {
      if(folderMutationBlocked(file)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const channelId = await getChannelId();
      const isFolder = file.mime === "inode/directory" || file.mime === "application/x-directory";
      const allFiles = useFileStore.getState().files;

      const folderPathPrefix = file.folderPath === "/"
        ? `/${file.name}`
        : `${file.folderPath}/${file.name}`;

      const updatedFiles = allFiles.map((f) => {
        if (f.id === file.id || (isFolder && (f.folderPath === folderPathPrefix || f.folderPath.startsWith(folderPathPrefix + "/")))) {
          return { ...f, archived: false };
        }
        return f;
      });

      toast.success(t("actions.archive.unarchived", { name: file.name }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "file.unarchived", eventPayload: { name: file.name } });
    } catch (err: unknown) {
      logger.error("Failed to unarchive:", err);
      toast.error(getErrorMessage(err, t("actions.archive.unarchiveFailed")));
    }
  }, [getChannelId, t]);

  const deletePermanently = useCallback(async (fileId: string) => {
    try {
      const channelId = await getChannelId();
      const allFiles = useFileStore.getState().files;
      const fileToDelete = allFiles.find((f) => f.id === fileId);
      if(fileToDelete&&folderMutationBlocked(fileToDelete)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      if (!fileToDelete) throw new Error(t("actions.fileNotFound"));

      const isFolder = fileToDelete.mime === "inode/directory" || fileToDelete.mime === "application/x-directory";

      let targets: TeleFile[] = [];
      let active: TeleFile[] = [];

      if (isFolder) {
        const folderPathPrefix = fileToDelete.folderPath === "/"
          ? `/${fileToDelete.name}`
          : `${fileToDelete.folderPath}/${fileToDelete.name}`;

        targets = allFiles.filter((f) => f.id === fileId || f.folderPath === folderPathPrefix || f.folderPath.startsWith(folderPathPrefix + "/"));
        active = allFiles.filter((f) => f.id !== fileId && f.folderPath !== folderPathPrefix && !f.folderPath.startsWith(folderPathPrefix + "/"));
      } else {
        targets = [fileToDelete];
        active = allFiles.filter((f) => f.id !== fileId);
      }

      if (!await applyDeletion(channelId, active, targets, {
        eventType: "file.deleted",
        eventPayload: { fileId },
      })) return;
      toast.success(t("actions.delete.success"));
      void forgetDeletedBackupEntries(channelId, targets);

      // After the index commits, asynchronously delete offline caches and
      // Telegram messages in the background. If the index save had failed,
      // applyOptimistic would have rolled back and we'd never reach here.
      void (async () => {
        try {
          await deleteRemoteResourcesForFiles(channelId, targets, "deletePermanently");
          logEvent({ type: "file.deleted.acknowledged", payload: { fileId } });
        } catch (err) {
          logger.error("[deletePermanently] Background deletion error:", err);
        }
      })();
    } catch (err: unknown) {
      logger.error("Failed to delete permanently:", err);
      toast.error(getErrorMessage(err, t("actions.delete.failed")));
    }
  }, [getChannelId, t]);

  const emptyTrash = useCallback(async () => {
    try {
      const channelId = await getChannelId();
      const allFiles = useFileStore.getState().files;
      const trashed = allFiles.filter((f) => f.trashed);
      if(trashed.some(f=>folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const active = allFiles.filter((f) => !f.trashed);

      if (trashed.length === 0) {
        toast.info(t("actions.emptyTrash.alreadyEmpty"));
        return;
      }

      if (!await applyDeletion(channelId, active, trashed, {
        eventType: "files.deleted",
        eventPayload: { count: trashed.length },
      })) return;
      toast.success(t("actions.emptyTrash.success", { count: trashed.length }));
      void forgetDeletedBackupEntries(channelId, trashed);

      // After the index commits, asynchronously clear cache & delete telegram messages in background
      void (async () => {
        try {
          await deleteRemoteResourcesForFiles(channelId, trashed, "emptyTrash");
        } catch (err) {
          logger.error("[emptyTrash] Background deletion error:", err);
        }
      })();
    } catch (err: unknown) {
      logger.error("Failed to empty trash:", err);
      toast.error(getErrorMessage(err, t("actions.emptyTrash.failed")));
    }
  }, [getChannelId, t]);

  const moveMultipleToTrash = useCallback(async (fileIds: string[]) => {
    if (fileIds.length === 0) return;
    const auth=useAuthStore.getState();
    try {
      const channelId = await getChannelId();
      const latest=useAuthStore.getState();
      if(!latest.isAuthenticated||latest.phoneNumber!==auth.phoneNumber||latest.sessionString!==auth.sessionString||useAppLockStore.getState().isLocked||document.hidden)throw Error("Session changed");
      const files = useFileStore.getState().files;
      if(files.some(f=>fileIds.includes(f.id)&&folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const fileIdSet = new Set(fileIds);
      const targetFiles = files.filter((f) => fileIdSet.has(f.id));

      const folderPrefixes = targetFiles
        .filter(isFolder)
        .map(getFolderFullPath);

      const updatedFiles = files.map((f) => {
        const isInTarget = fileIdSet.has(f.id);
        const isInTrashedFolder = folderPrefixes.some(
          (prefix) => f.folderPath === prefix || f.folderPath.startsWith(prefix + "/")
        );
        if (isInTarget || isInTrashedFolder) {
          return { ...f, trashed: true, trashedAt: f.trashed ? f.trashedAt : Date.now() };
        }
        return f;
      });

      toast.success(t("actions.bulk.trashed", { count: fileIds.length }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "files.trashed", eventPayload: { count: fileIds.length } });
    } catch (err: unknown) {
      logger.error("Failed to move multiple to trash:", err);
      toast.error(getErrorMessage(err, t("actions.bulk.trashFailed")));
    }
  }, [getChannelId, t]);

  const restoreMultipleFromTrash = useCallback(async (fileIds: string[]) => {
    if (fileIds.length === 0) return;
    try {
      const channelId = await getChannelId();
      const files = useFileStore.getState().files;
      if(files.some(f=>fileIds.includes(f.id)&&folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const fileIdSet = new Set(fileIds);
      const targetFiles = files.filter((f) => fileIdSet.has(f.id));

      const folderPrefixes = targetFiles
        .filter(isFolder)
        .map(getFolderFullPath);

      const updatedFiles = files.map((f) => {
        const isInTarget = fileIdSet.has(f.id);
        const isInRestoredFolder = folderPrefixes.some(
          (prefix) => f.folderPath === prefix || f.folderPath.startsWith(prefix + "/")
        );
        if (isInTarget || isInRestoredFolder) {
          return { ...f, trashed: false, trashedAt: undefined };
        }
        return f;
      });

      toast.success(t("actions.bulk.restored", { count: fileIds.length }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "files.restored", eventPayload: { count: fileIds.length } });
    } catch (err: unknown) {
      logger.error("Failed to restore multiple from trash:", err);
      toast.error(getErrorMessage(err, t("actions.bulk.restoreFailed")));
    }
  }, [getChannelId, t]);

  const deleteMultiplePermanently = useCallback(async (fileIds: string[],guard?:()=>boolean) => {
    if (fileIds.length === 0) return;
    const auth=useAuthStore.getState();
    try {
      const channelId = await getChannelId();
      const live=useAuthStore.getState();if(!live.isAuthenticated||live.phoneNumber!==auth.phoneNumber||live.sessionString!==auth.sessionString||document.hidden||useAppLockStore.getState().isLocked||guard&&!guard())throw Error("Deletion authorization changed");
      const files = useFileStore.getState().files;
      if(files.some(f=>fileIds.includes(f.id)&&folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const fileIdSet = new Set(fileIds);
      const targetFiles = files.filter((f) => fileIdSet.has(f.id));
      
      const folderPrefixes = targetFiles
        .filter(isFolder)
        .map(getFolderFullPath);

      const isTargetOrInFolder = (f: TeleFile) => {
        return fileIdSet.has(f.id) || folderPrefixes.some(
          (prefix) => f.folderPath === prefix || f.folderPath.startsWith(prefix + "/")
        );
      };

      const targets = files.filter(isTargetOrInFolder);
      if(guard&&(targets.length!==fileIdSet.size||targets.some(f=>!fileIdSet.has(f.id)||!f.trashed)||!guard()))throw Error("Guarded trash targets changed");
      const active = files.filter((f) => !isTargetOrInFolder(f));

      if (!await applyDeletion(channelId, active, targets, {
        eventType: "files.deleted",
        eventPayload: { count: fileIds.length },
      })) return;
      toast.success(t("actions.bulk.deleted", { count: fileIds.length }));
      void forgetDeletedBackupEntries(channelId, targets);

      // After the index commits, asynchronously clear cache & delete telegram messages in background
      void (async () => {
        try {
          await deleteRemoteResourcesForFiles(channelId, targets, "deleteMultiplePermanently");
        } catch (err) {
          logger.error("[deleteMultiplePermanently] Background deletion error:", err);
        }
      })();
    } catch (err: unknown) {
      logger.error("Failed to delete multiple permanently:", err);
      toast.error(getErrorMessage(err, t("actions.bulk.deleteFailed")));
    }
  }, [getChannelId, t]);

  const archiveMultiple = useCallback(async (fileIds: string[]) => {
    if (fileIds.length === 0) return;
    try {
      const channelId = await getChannelId();
      const files = useFileStore.getState().files;
      if(files.some(f=>fileIds.includes(f.id)&&folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const fileIdSet = new Set(fileIds);
      const targetFiles = files.filter((f) => fileIdSet.has(f.id));

      const folderPrefixes = targetFiles
        .filter(isFolder)
        .map(getFolderFullPath);

      const updatedFiles = files.map((f) => {
        const isInTarget = fileIdSet.has(f.id);
        const isInArchivedFolder = folderPrefixes.some(
          (prefix) => f.folderPath === prefix || f.folderPath.startsWith(prefix + "/")
        );
        if (isInTarget || isInArchivedFolder) {
          return { ...f, archived: true, starred: false };
        }
        return f;
      });

      toast.success(t("actions.bulk.archived", { count: fileIds.length }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "files.archived", eventPayload: { count: fileIds.length } });
    } catch (err: unknown) {
      logger.error("Failed to archive multiple:", err);
      toast.error(getErrorMessage(err, t("actions.bulk.archiveFailed")));
    }
  }, [getChannelId, t]);

  const starMultiple = useCallback(async (fileIds: string[]) => {
    if (fileIds.length === 0) return;
    try {
      const channelId = await getChannelId();
      const files = useFileStore.getState().files;
      if(files.some(f=>fileIds.includes(f.id)&&folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const fileIdSet = new Set(fileIds);
      const targetFiles = files.filter((f) => fileIdSet.has(f.id));

      const folderPrefixes = targetFiles
        .filter(isFolder)
        .map(getFolderFullPath);

      const updatedFiles = files.map((f) => {
        const isInTarget = fileIdSet.has(f.id);
        const isInTargetFolder = folderPrefixes.some(
          (prefix) => f.folderPath === prefix || f.folderPath.startsWith(prefix + "/")
        );
        if ((isInTarget || isInTargetFolder) && !f.trashed && !f.archived) {
          return { ...f, starred: true };
        }
        return f;
      });

      toast.success(t("actions.bulk.starred", { count: fileIds.length }));
      // skipRollbackOnHardError: same rationale as toggleStar — queue retries automatically.
      await applyOptimistic(channelId, updatedFiles, {
        eventType: "files.starred",
        eventPayload: { count: fileIds.length },
        skipRollbackOnHardError: true,
      });
    } catch (err: unknown) {
      logger.error("Failed to star multiple:", err);
      toast.error(getErrorMessage(err, t("actions.bulk.starFailed")));
    }
  }, [getChannelId, t]);

  const unarchiveMultiple = useCallback(async (fileIds: string[]) => {
    if (fileIds.length === 0) return;
    try {
      const channelId = await getChannelId();
      const files = useFileStore.getState().files;
      if(files.some(f=>fileIds.includes(f.id)&&folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const fileIdSet = new Set(fileIds);
      const targetFiles = files.filter((f) => fileIdSet.has(f.id));

      const folderPrefixes = targetFiles
        .filter(isFolder)
        .map(getFolderFullPath);

      const updatedFiles = files.map((f) => {
        const isInTarget = fileIdSet.has(f.id);
        const isInArchivedFolder = folderPrefixes.some(
          (prefix) => f.folderPath === prefix || f.folderPath.startsWith(prefix + "/")
        );
        if (isInTarget || isInArchivedFolder) {
          return { ...f, archived: false };
        }
        return f;
      });

      toast.success(t("actions.bulk.unarchived", { count: fileIds.length }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "files.unarchived", eventPayload: { count: fileIds.length } });
    } catch (err: unknown) {
      logger.error("Failed to unarchive multiple:", err);
      toast.error(getErrorMessage(err, t("actions.bulk.unarchiveFailed")));
    }
  }, [getChannelId, t]);

  const toggleOffline = useCallback(async (file: TeleFile) => {
    return fileActionQueue.enqueue(async () => {
      try {
        if(folderMutationBlocked(file)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
        const channelId = await getChannelId();
        const allFiles = useFileStore.getState().files;
        const currentFile = allFiles.find((f) => f.id === file.id);
        const nextOffline = currentFile ? !currentFile.offline : !file.offline;

        if (nextOffline) {
          toast.info(t("actions.offline.downloading", { name: file.name }));
          await cacheFileOffline(channelId, file.messageId, file.id, undefined, {
            segments: file.segments,
            enc: file.enc,
            plainSize: file.enc?.plainSize ?? file.size,
          });
          toast.success(t("actions.offline.available", { name: file.name }));
        } else {
          await removeOfflineCache(file.id);
          toast.success(t("actions.offline.unavailable", { name: file.name }));
        }

        // Update the offline flag through the same optimistic + queue path
        // as every other action. This way a flood-wait on the index write
        // doesn't block the user, and the toggle stays consistent with the
        // visible files array.
        const updatedFiles = useFileStore
          .getState()
          .files.map((f) =>
            f.id === file.id ? { ...f, offline: nextOffline } : f
          );
        await applyOptimistic(channelId, updatedFiles, { eventType: "file.offlineToggled", eventPayload: { name: file.name, offline: nextOffline } });
      } catch (err: unknown) {
        logger.error("Failed to toggle offline availability:", err);
        toast.error(getErrorMessage(err, t("actions.offline.failed")));
      }
    });
  }, [getChannelId, t]);

  const moveMultipleFilesOrFolders = useCallback(async (fileIds: string[], targetFolderPath: string) => {
    if (fileIds.length === 0) return;
    try {
      const channelId = await getChannelId();
      const normalizedTargetPath = normalizeFolderPath(targetFolderPath);
      if(folderBlocked(normalizedTargetPath)) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      
      const files = useFileStore.getState().files;
      if(files.some(f=>fileIds.includes(f.id)&&folderMutationBlocked(f))) throw new Error(i18nPrivacy.t("settings:security.advanced.folderDenied"));
      const selectedIdSet = new Set(fileIds);
      const selectedFiles = files.filter((f) => selectedIdSet.has(f.id));

      if (selectedFiles.length === 0) {
        toast.info(t("actions.move.nothingToMove"));
        return;
      }

      if (normalizedTargetPath !== "/") {
        const targetFolderExists = files.some(
          (f) => isFolder(f) && getFolderFullPath(f) === normalizedTargetPath
        );
        if (!targetFolderExists) {
          throw new Error(t("actions.move.destinationMissing"));
        }
      }

      const selectedFolders = selectedFiles.filter(isFolder);
      const selectedFolderPaths = selectedFolders.map((folder) => ({
        folder,
        fullPath: getFolderFullPath(folder),
      }));

      for (const { folder, fullPath } of selectedFolderPaths) {
        if (isSameOrDescendantPath(normalizedTargetPath, fullPath)) {
          throw new Error(t("actions.move.intoItself", { name: folder.name }));
        }
      }

      const rootSelectedIds = new Set<string>();
      for (const file of selectedFiles) {
        const folderEntry = isFolder(file);
        const filePath = folderEntry ? getFolderFullPath(file) : normalizeFolderPath(file.folderPath);
        // FIX: Duplicate entries for the same folder are peers, not ancestors.
        const isCoveredBySelectedParent = selectedFolderPaths.some(
          ({ folder, fullPath }) => folder.id !== file.id &&
            (!folderEntry || filePath !== fullPath) && isSameOrDescendantPath(filePath, fullPath)
        );

        if (!isCoveredBySelectedParent) {
          rootSelectedIds.add(file.id);
        }
      }

      const movedRootFolders = selectedFolders
        .filter((folder) => rootSelectedIds.has(folder.id))
        .map((folder) => {
          const oldFullPath = getFolderFullPath(folder);
          const newFullPath = normalizedTargetPath === "/"
            ? `/${folder.name}`
            : `${normalizedTargetPath}/${folder.name}`;
          return { folder, oldFullPath, newFullPath };
        });

      // FIX: Reserve destination paths before changing any entry, including in batch moves.
      const sourceByDestination = new Map<string, string>();
      for (const file of files) {
        if (isFolder(file)) {
          const path = getFolderFullPath(file);
          sourceByDestination.set(path, path);
        }
      }
      for (const { folder, oldFullPath, newFullPath } of movedRootFolders) {
        const otherSource = sourceByDestination.get(newFullPath);
        if (otherSource !== undefined && otherSource !== oldFullPath) {
          throw new Error(t("actions.folder.alreadyExists", { name: folder.name }));
        }
        sourceByDestination.set(newFullPath, oldFullPath);
      }
      
      const updatedFiles = files.map((f) => {
        // Files/folers explicitly selected: re-home them.
        if (rootSelectedIds.has(f.id)) {
          if (normalizeFolderPath(f.folderPath) === normalizedTargetPath) return f;
          return { ...f, folderPath: normalizedTargetPath };
        }

        for (const { oldFullPath, newFullPath } of movedRootFolders) {
          if (oldFullPath === newFullPath) continue;
          // Apply the path shift to EVERY folder entry sharing the old full
          // path — handles duplicates from the pre-fix bootstrap bug. Files
          // (non-folders) match by their `folderPath` field as before.
          if (isFolder(f) && getFolderFullPath(f) === oldFullPath) {
            // FIX: The duplicate entry belongs in the destination parent.
            return { ...f, folderPath: normalizedTargetPath };
          }
          const currentPath = normalizeFolderPath(f.folderPath);
          if (currentPath === oldFullPath) {
            return { ...f, folderPath: newFullPath };
          }
          if (currentPath.startsWith(`${oldFullPath}/`)) {
            return { ...f, folderPath: `${newFullPath}${currentPath.substring(oldFullPath.length)}` };
          }
        }

        return f;
      });

      const hasChanges = updatedFiles.some((file, index) => file !== files[index]);
      if (!hasChanges) {
        toast.info(t("actions.move.alreadyInFolder"));
        return;
      }

      toast.success(t("actions.move.success", { count: fileIds.length }));
      await applyOptimistic(channelId, updatedFiles, { eventType: "files.moved", eventPayload: { count: fileIds.length, target: targetFolderPath } });
    } catch (err: unknown) {
      logger.error("Failed to move items:", err);
      toast.error(getErrorMessage(err, t("actions.move.failed")));
    }
  }, [getChannelId, t]);

  const renameBatch=useCallback(async (preview:RenameRow[],spec:RenameSpec)=>{
    const auth=useAuthStore.getState(),channel=await getChannelId(),live=useAuthStore.getState(),privacy=useFolderPrivacy.getState();
    if(!auth.isAuthenticated||!live.isAuthenticated||auth.phoneNumber!==live.phoneNumber||auth.sessionString!==live.sessionString||document.hidden||useAppLockStore.getState().isLocked||privacy.error||privacy.account!==live.phoneNumber)throw Error("Session changed");
    const files=useFileStore.getState().files,plan=planRename(files,preview.map(p=>p.id),spec,privacy.roots);
    if(JSON.stringify(plan)!==JSON.stringify(preview))throw Error("Rename preview changed");
    const names=new Map(plan.map(p=>[p.id,p.name]));
    await applyOptimistic(channel,files.map(f=>names.has(f.id)?{...f,name:names.get(f.id)!}:f),{eventType:"files.renamed",eventPayload:{count:plan.length}});
  },[getChannelId]);

  return useMemo(() => ({
    renameBatch,
    isOperating,
    createFolder,
    renameFile,
    toggleStar,
    moveToTrash,
    restoreFromTrash,
    archiveFile,
    unarchiveFile,
    deletePermanently,
    emptyTrash,
    moveMultipleToTrash,
    restoreMultipleFromTrash,
    deleteMultiplePermanently,
    starMultiple,
    archiveMultiple,
    unarchiveMultiple,
    toggleOffline,
    moveMultipleFilesOrFolders,
  }), [
    renameBatch,
    isOperating,
    createFolder,
    renameFile,
    toggleStar,
    moveToTrash,
    restoreFromTrash,
    archiveFile,
    unarchiveFile,
    deletePermanently,
    emptyTrash,
    moveMultipleToTrash,
    restoreMultipleFromTrash,
    deleteMultiplePermanently,
    starMultiple,
    archiveMultiple,
    unarchiveMultiple,
    toggleOffline,
    moveMultipleFilesOrFolders,
  ]);
}
