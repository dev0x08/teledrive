import { useEffect, useRef } from "react";
import { getPlatform } from "@/lib/platform";
import { useAppLockStore } from "@/stores/appLockStore";

/**
 * Global lifecycle and idle timer watcher for TeleDrive App Lock.
 *
 * Automatically locks the application when:
 * 1. User is idle for longer than `autoLockMinutes`
 * 2. Window is blurred or minimized (if `lockOnMinimize` is enabled)
 * 3. User presses Cmd+L (macOS) or Ctrl+L (Windows/Linux)
 */
export function useAppLockWatcher() {
  const enabled = useAppLockStore((s) => s.enabled);
  const isLocked = useAppLockStore((s) => s.isLocked);
  const autoLockMinutes = useAppLockStore((s) => s.autoLockMinutes);
  const lockOnMinimize = useAppLockStore((s) => s.lockOnMinimize);
  const privacyShield = useAppLockStore((s) => s.privacyShield);
  const lockNow = useAppLockStore((s) => s.lockNow);
  const lockForBackground = useAppLockStore((s) => s.lockForBackground);

  const lastActivityRef = useRef<number>(Date.now());
  const mobile = getPlatform() !== "desktop";
  const backgroundAt = useRef<number | null>(null);

  useEffect(() => {
    if (!mobile || !enabled || isLocked) { backgroundAt.current = null; return; }
    const onVisibility = () => {
      if (document.hidden) {
        backgroundAt.current ??= Date.now();
        if (autoLockMinutes === 0) lockForBackground();
      } else {
        const since = backgroundAt.current;
        backgroundAt.current = null;
        if (since !== null && autoLockMinutes >= 0 && Date.now() - since >= autoLockMinutes * 60_000) lockForBackground();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onVisibility);
    window.addEventListener("focus", onVisibility);
    onVisibility();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [mobile, enabled, isLocked, autoLockMinutes, lockForBackground]);

  // Idle timer check
  useEffect(() => {
    if (mobile || !enabled || isLocked || autoLockMinutes <= 0) return;

    const timeoutMs = autoLockMinutes * 60 * 1000;

    const interval = setInterval(() => {
      const elapsed = Date.now() - lastActivityRef.current;
      if (elapsed >= timeoutMs) {
        lockNow("idle");
      }
    }, 5000); // Check every 5 seconds

    return () => clearInterval(interval);
  }, [mobile, enabled, isLocked, autoLockMinutes, lockNow]);

  // User activity listeners to reset idle timer
  useEffect(() => {
    if (!enabled || isLocked) return;

    lastActivityRef.current = Date.now();
    let throttled = false;
    const handleActivity = () => {
      if (throttled) return;
      throttled = true;
      lastActivityRef.current = Date.now();
      setTimeout(() => {
        throttled = false;
      }, 1000);
    };

    window.addEventListener("mousemove", handleActivity, { passive: true });
    window.addEventListener("mousedown", handleActivity, { passive: true });
    window.addEventListener("keydown", handleActivity, { passive: true });
    window.addEventListener("touchstart", handleActivity, { passive: true });
    window.addEventListener("scroll", handleActivity, { passive: true });

    return () => {
      window.removeEventListener("mousemove", handleActivity);
      window.removeEventListener("mousedown", handleActivity);
      window.removeEventListener("keydown", handleActivity);
      window.removeEventListener("touchstart", handleActivity);
      window.removeEventListener("scroll", handleActivity);
    };
  }, [enabled, isLocked]);

  // Window blur / minimize listener
  useEffect(() => {
    const shouldLockOnBlur = lockOnMinimize || autoLockMinutes === 0;
    if (mobile || !enabled || isLocked || !shouldLockOnBlur) return;

    const handleBlur = () => {
      lockNow("background");
    };

    window.addEventListener("blur", handleBlur);
    return () => window.removeEventListener("blur", handleBlur);
  }, [mobile, enabled, isLocked, lockOnMinimize, autoLockMinutes, lockNow]);

  // Window privacy shield (anti-task-switcher content scraping)
  useEffect(() => {
    if (!privacyShield) {
      document.documentElement.classList.remove("teledrive-privacy-shield");
      return;
    }

    const handleBlur = () => {
      // On mobile, a native text field or sibling WKWebView can take focus
      // while the app remains visible. Only actual page visibility loss
      // should shield the shell; native browser lifecycle covers app resignation.
      document.documentElement.classList.toggle("teledrive-privacy-shield", !mobile || document.hidden);
    };

    const handleFocus = () => {
      document.documentElement.classList.toggle("teledrive-privacy-shield", document.hidden);
    };

    const onVisibility = () => { if (document.hidden) handleBlur(); else handleFocus(); };
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);

    return () => {
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      document.documentElement.classList.remove("teledrive-privacy-shield");
    };
  }, [privacyShield, mobile]);

  // Global keyboard shortcut: Cmd+L (Mac) / Ctrl+L (Win/Linux)
  useEffect(() => {
    if (!enabled || isLocked) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Check Cmd+L on macOS or Ctrl+L on Windows/Linux
      const isMac = navigator.platform.toUpperCase().includes("MAC");
      const modifier = isMac ? e.metaKey : e.ctrlKey;

      if (modifier && e.key.toLowerCase() === "l") {
        e.preventDefault();
        lockNow();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled, isLocked, lockNow]);
}
