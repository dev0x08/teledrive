import { logger } from "@/lib/logger";

let wakeLockSentinel: WakeLockSentinel | null = null;
let pendingRequest: Promise<void> | null = null;
let activeLocksCount = 0;
let listenerAttached = false;

async function ensureLock(): Promise<void> {
  if (wakeLockSentinel || typeof navigator === "undefined" || !navigator.wakeLock) return;
  // FIX: Concurrent callers share the same pending browser request.
  pendingRequest ??= Promise.resolve()
    .then(() => navigator.wakeLock.request("screen"))
    .then(async (sentinel) => {
      pendingRequest = null;
      wakeLockSentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
      });
      // FIX: The last user may have released its lock while the request was pending.
      if (activeLocksCount === 0) await releaseSentinel();
    }, (err) => {
      pendingRequest = null;
      logger.debug("[WakeLock] Failed to acquire screen wake lock:", err);
    });
  await pendingRequest;
}

async function releaseSentinel(): Promise<void> {
  const sentinel = wakeLockSentinel;
  wakeLockSentinel = null;
  try {
    await sentinel?.release();
  } catch {
    // The platform may have released it already.
  }
}

function handleVisibilityChange(): void {
  if (
    typeof document !== "undefined" &&
    document.visibilityState === "visible" &&
    activeLocksCount > 0 &&
    !wakeLockSentinel
  ) {
    void ensureLock();
  }
}

/**
 * Acquire a screen wake lock to keep the device CPU and screen alive
 * during long operations (uploads, downloads, device backup).
 */
export async function acquireWakeLock(): Promise<void> {
  activeLocksCount++;
  if (!listenerAttached && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    listenerAttached = true;
  }
  await ensureLock();
}

/**
 * Release a previously acquired wake lock.
 */
export async function releaseWakeLock(): Promise<void> {
  activeLocksCount = Math.max(0, activeLocksCount - 1);
  if (activeLocksCount === 0) await releaseSentinel();
}

/**
 * Reset all wake locks (e.g. on logout or teardown).
 */
export async function resetWakeLock(): Promise<void> {
  activeLocksCount = 0;
  if (listenerAttached && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    listenerAttached = false;
  }
  await releaseSentinel();
}
