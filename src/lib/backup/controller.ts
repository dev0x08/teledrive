/**
 * Single owner for backup runs. Manual, scheduled, and catch-up callers all
 * funnel through here so there is at most one active run and one cancel path.
 */
import { runBackup, type BackupRunResult } from "./runner";
import { useAuthStore } from "@/stores/authStore";
import { useLicenseStore } from "@/stores/licenseStore";
import { isIOSBackup,setPendingIOSBackup,clearPendingIOSBackup,shouldRetryIOSBackup } from "./iosSources";
import { useFileStore } from "@/stores/fileStore";
import { useBackupProgressStore } from "@/stores/backupProgressStore";

interface ActiveRun {
  controller: AbortController;
  pendingPhone?:string|null;
  promise: Promise<BackupRunResult>;
}

let active: ActiveRun | null = null;

export interface StartBackupOptions {
  triggeredBy: "manual" | "auto";
  reason?: "manual" | "scheduled" | "catch-up";
  signal?: AbortSignal;
  changedPaths?: ReadonlySet<string>;
}

export function isBackupRunning(): boolean {
  return active !== null;
}

export function startBackup(
  opts: StartBackupOptions,
): Promise<BackupRunResult> {
  if (active) return active.promise;

  const controller = new AbortController();
  const ios=isIOSBackup(),auth=useAuthStore.getState(),phone=ios?auth.phoneNumber:null;
  const config=useLicenseStore.getState().backupFolders;
  if(phone)try{setPendingIOSBackup(phone,config);}catch{/* The manifest still persists each verified file. */}
  const sameSession=()=>!ios||(useAuthStore.getState().phoneNumber===auth.phoneNumber&&useAuthStore.getState().sessionString===auth.sessionString);
  const settlePending=(status:string,error:string|null)=>{if(phone&&sameSession())try{if(controller.signal.aborted||status==="success"||(status!=="cancelled"&&!shouldRetryIOSBackup(error)))clearPendingIOSBackup(phone);else setPendingIOSBackup(phone,config);}catch{/* Local storage unavailable. */}};
  const relayAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", relayAbort, { once: true });
  if (opts.signal?.aborted) relayAbort();

  const progress = useBackupProgressStore.getState();
  useFileStore.getState().setIndexQueueState("backup-running");
  progress.start(opts.triggeredBy);

  const promise = (async (): Promise<BackupRunResult> => {
    try {
      const result = await runBackup({
        triggeredBy: opts.triggeredBy,
        signal: controller.signal,
        changedPaths: opts.changedPaths,
        onProgress: (info) => {
          if(sameSession())useBackupProgressStore.getState().setProgress(info);
        },
      });
      settlePending(result.status,result.error);
      if(sameSession())useBackupProgressStore.getState().finish({
        filesUploaded: result.filesUploaded,
        filesSkipped: result.filesSkipped,
        filesFailed: result.filesFailed,
        status: result.status,
        error: result.error,
        missingRoots: result.missingFolders,
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      settlePending("failed",message);
      if(sameSession())useBackupProgressStore.getState().fail(message);
      return {
        triggeredBy: opts.triggeredBy,
        deviceRoot: "",
        totalFound: 0,
        filesUploaded: 0,
        filesSkipped: 0,
        filesFailed: 0,
        missingFolders: [],
        auditJobId: null,
        status: "failed",
        error: message,
        durationMs: 0,
        finishedAt: Date.now(),
      };
    } finally {
      opts.signal?.removeEventListener("abort", relayAbort);
      // Don't overwrite a real index state (saving/retrying/failed) that the
      // queue reported while the backup was finishing.
      if (sameSession()&&useFileStore.getState().indexQueueState === "backup-running") {
        useFileStore.getState().setIndexQueueState("idle");
      }
      active = null;
    }
  })();

  active = { controller, promise,pendingPhone:phone };
  return promise;
}

export function cancelBackup(): boolean {
  if (!active) return false;
  if(active.pendingPhone)try{clearPendingIOSBackup(active.pendingPhone);}catch{}
  active.controller.abort();
  useBackupProgressStore.getState().cancel();
  return true;
}

/** Test-only: clear the active slot. */
export function resetBackupControllerForTests(): void {
  active = null;
}
