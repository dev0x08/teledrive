import { useTelegramProfileLifecycle } from "@/lib/telegram/accountProfile";
import { useMediaPrefetchWorker } from "@/lib/telegram/mediaPrefetch";
import {useChannelSmartSync} from "@/lib/smart/channelSmartSync";
import {useSecurityMonitor} from "@/lib/smart/securityMonitor";
import {usePlaylistLifecycle} from "@/lib/smart/playlist";
import TelegramMediaPlayer from "@/components/preview/TelegramMediaPlayer";
import StreamingWarningDialog from "@/components/preview/StreamingWarningDialog";
import { getPlatform } from "@/lib/platform";
import { isTauriRuntime } from "@/lib/runtime/bridge";
import { initializeFolderPrivacy, useFolderPrivacy } from "@/lib/secure/folderPrivacy";
import { useHistoryRecorder } from "@/hooks/useLocalHistory";
import { lazy, Suspense, useState, useEffect } from "react";
import { logger } from "@/lib/logger";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { useAuthStore } from "./stores/authStore";
import { useFileStore } from "./stores/fileStore";
import { useTranslation } from "react-i18next";
import { restoreSession } from "./lib/telegram/restoreSession";
import { bootstrapTeleDrive } from "./lib/telegram/bootstrap";
import { Toaster } from "@/components/ui/sonner";
import { invoke } from "@tauri-apps/api/core";
import { logVaultState } from "./lib/runtime/bridge";
import DriveBrowserPage from "./pages/DriveBrowserPage";
import RecentPage from "./pages/RecentPage";
import StarredPage from "./pages/StarredPage";
import TrashPage from "./pages/TrashPage";
import { useAutomaticTrashRetention } from "./components/files/TrashRetention";
import ArchivedPage from "./pages/ArchivedPage";
import SearchPage from "./pages/SearchPage";
import BackupsPage from "./pages/BackupsPage";
import BackupsFolderPage from "./pages/BackupsFolderPage";

// Lazy pages
const DriveLayout = lazy(() => import("./components/layout/DriveLayout"));
const TransferCenterPage = lazy(() => import("./pages/TransferCenterPage"));
const OfflineLibraryPage = lazy(() => import("./pages/OfflineLibraryPage"));
const MediaLibraryPage = lazy(() => import("./pages/MediaLibraryPage"));
const FileToolsPage = lazy(() => import("./pages/FileToolsPage"));
const ChannelBrowserPage = lazy(() => import("./pages/ChannelBrowserPage"));
const BrowserPage = lazy(() => import("./pages/BrowserPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const AuthPage = lazy(() => import("./pages/AuthPage"));
const NotFoundPage = lazy(() => import("./pages/NotFoundPage"));
const RemoteSyncOrchestrator = lazy(() => import("./components/RemoteSyncOrchestrator"));
const StarPromptDialog = lazy(() => import("./components/support/StarPromptDialog"));
const WhatsNewDialog = lazy(() => import("./components/support/WhatsNewDialog"));
import { useSupportStore } from "./stores/supportStore";
import { useEncryptionStore } from "./lib/secure/e2ee";
import { UnlockEncryptionDialog } from "./components/files/UnlockEncryptionDialog";
import { LockScreen } from "./components/auth/LockScreen";
import { useAppLockWatcher } from "./hooks/useAppLockWatcher";
import { useAppLockStore } from "./stores/appLockStore";
import {
  hasCachedFilesHint,
  loadCachedFilesSnapshot,
} from "./lib/storage/localIndexCache";

// FIX: Keep the startup, session restore and route fallback on the same terminal screen.
function SplashLoader({ status }: { status?: string }) {
  const { t } = useTranslation("drive");
  const label = status ?? t("splash.loading");

  return (
    <main className="td-boot">
      <div className="td-boot-panel">
        <div className="td-boot-header">
          <span className="td-boot-mark" aria-hidden="true">&gt;_</span>
          <strong className="td-boot-name">TeleDrive</strong>
          <span className="td-boot-led" aria-hidden="true" />
        </div>
        <p className="td-boot-status" role="status">
          <span className="td-boot-prompt" aria-hidden="true">&gt;</span>
          <span key={label} className="td-boot-output">{label}</span>
        </p>
        <div className="td-boot-track" role="progressbar" aria-label={label}>
          <span className="td-boot-fill td-boot-fill--pending" />
        </div>
      </div>
    </main>
  );
}

// Protected Route Guard
function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  return isAuthenticated ? <>{children}</> : <Navigate to="/auth" replace />;
}

// Guest/Auth Route Guard
function GuestRoute({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  return !isAuthenticated ? <>{children}</> : <Navigate to="/drive/my-drive" replace />;
}

import { useTheme } from "./hooks/useTheme";

import {queueBrowserCommand, resetBrowserDraft} from "@/lib/browser/nativeSession";

function App() {
  useEffect(()=>{
    if(!isTauriRuntime()||getPlatform()!=="ios")return;
    const close=()=>{resetBrowserDraft();void queueBrowserCommand(()=>invoke("close_private_browser")).catch(()=>{});};
    const auth=useAuthStore.subscribe((n,p)=>{if(!n.isAuthenticated||n.phoneNumber!==p.phoneNumber||n.sessionString!==p.sessionString)close();});
    const lock=useAppLockStore.subscribe((n,p)=>{if(n.isLocked&&!p.isLocked)close();});
    return()=>{auth();lock();close();};
  },[]);
  useHistoryRecorder();
  useTelegramProfileLifecycle();
  useMediaPrefetchWorker();
  useChannelSmartSync();
  useSecurityMonitor();
  usePlaylistLifecycle();
  useAutomaticTrashRetention();
  useEffect(()=>{const stop=initializeFolderPrivacy();const unsub=useAppLockStore.subscribe((n,p)=>{if(n.isLocked&&!p.isLocked)useFolderPrivacy.setState(s=>({unlocked:[],revision:s.revision+1}));});return()=>{unsub();stop();};},[]);
  useTheme(); // Initialize theme logic
  useAppLockWatcher(); // Inactivity, blur, and Cmd+L hotkey watcher
  const [isRestoring, setIsRestoring] = useState(true);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isLocked = useAppLockStore((state) => state.isLocked);
  const { t } = useTranslation("drive");
  const [status, setStatus] = useState(() => t("splash.loading"));

  useEffect(() => {
    useSupportStore.getState().initFirstLaunch();
    void useEncryptionStore.getState().initFromVault();
    void useAppLockStore.getState().init();
    let active = true;
    let stopIndexWatch: (() => void) | undefined;
    const finish = () => {
      if (active) setIsRestoring(false);
    };

    async function initSession() {
      let startupSession: string | undefined;
      try {
        const stored = await invoke<{ session: string | null; phone: string | null }>("load_session");
        if (!active || !stored?.session) return;
        const session = stored.session;
        startupSession = session;
        const phone = stored.phone ?? "";
        const isCurrent = () => active && useAuthStore.getState().sessionString === session;

        useAuthStore.getState().setSession(session, phone, true);
        setStatus(t("splash.restoringSession"));
        // FIX: A cache hint alone does not mean there are files ready to show.
        if (phone && hasCachedFilesHint(phone)) {
          const snapshot = await loadCachedFilesSnapshot(phone).catch(() => []);
          if (!isCurrent()) return;
          if (snapshot.length > 0) {
            useFileStore.getState().hydrateCachedFiles(snapshot);
            finish();
          }
        }

        useFileStore.getState().setSyncing(true);
        setStatus(t("splash.connecting"));
        if (!await restoreSession() || !isCurrent()) return;

        // FIX: Cold launches wait until the index is applied. Recovery work can continue in Drive.
        stopIndexWatch = useFileStore.subscribe((next, previous) => {
          if (isCurrent() && next.bootstrapComplete && !previous.bootstrapComplete) finish();
        });
        await bootstrapTeleDrive(message => {
          if (isCurrent()) setStatus(message);
        }, phone);
      } catch (err) {
        logger.error("Failed to restore session or load the Drive index:", err);
        void logVaultState(`BOOTSTRAP_ERR: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        stopIndexWatch?.();
        if (active && startupSession && useAuthStore.getState().sessionString === startupSession) {
          const store = useFileStore.getState();
          // FIX: Expose the retry banner after a failed cold load instead of leaving Drive on its skeleton.
          if (store.indexLoadState === "loading") {
            store.setIndexLoadState("incomplete", "network");
            store.setBootstrapComplete(true);
          }
          store.setSyncing(false);
        }
        finish();
      }
    }

    void initSession();
    return () => {
      active = false;
      stopIndexWatch?.();
    };
  }, []);

  useEffect(() => {
    if (isRestoring || getPlatform() !== "ios" || !isTauriRuntime()) return;
    const request = () => { if (!document.hidden) void invoke("request_transfer_notifications").catch(() => {}); };
    request();
    document.addEventListener("visibilitychange", request);
    return () => document.removeEventListener("visibilitychange", request);
  }, [isRestoring]);

  if (isRestoring) {
    return <SplashLoader status={status} />;
  }

  return (
    <BrowserRouter>
      <Suspense fallback={<SplashLoader />}>
        <Routes>
          {/* Redirect root to /drive */}
          <Route path="/" element={<Navigate to="/drive/my-drive" replace />} />

          {/* Guest routes (Auth) */}
          <Route
            path="/auth"
            element={
              <GuestRoute>
                <AuthPage />
              </GuestRoute>
            }
          />

          {/* Protected routes */}
          <Route
            path="/drive"
            element={
              <ProtectedRoute>
                <DriveLayout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="my-drive" replace />} />
            <Route path="my-drive" element={<DriveBrowserPage root />} />
            <Route path="transfers" element={<TransferCenterPage />} />
            <Route path="offline" element={<OfflineLibraryPage />} />
            <Route path="library" element={<MediaLibraryPage />} />
            <Route path="file-tools" element={<FileToolsPage />} />
            <Route path="channels" element={<ChannelBrowserPage />} />
            <Route path="browser" element={<BrowserPage />} />
            <Route path="recent" element={<RecentPage />} />
            <Route path="starred" element={<StarredPage />} />
            <Route path="trash" element={<TrashPage />} />
            <Route path="archived" element={<ArchivedPage />} />
            <Route path="search" element={<SearchPage />} />
            <Route path="folder/*" element={<DriveBrowserPage />} />
            {/* Device-backup entry points — available to all users. */}
            <Route path="backups" element={<BackupsPage />} />
            <Route path="backups/folder/*" element={<BackupsFolderPage />} />
          </Route>

          {/* Settings protected route */}
          <Route
            path="/settings"
            element={
              <ProtectedRoute>
                <SettingsPage />
              </ProtectedRoute>
            }
          />

          {/* Catch-all */}
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
      {/* Live multi-device sync coordinator. Headless component
          that runs only while authenticated + bootstrapped. */}
      <Suspense fallback={null}>
        <RemoteSyncOrchestrator />
      </Suspense>
      {/* Support & update dialogs */}
      {isAuthenticated && !isLocked && (
        <Suspense fallback={null}>
          <StarPromptDialog />
          <WhatsNewDialog />
        </Suspense>
      )}
      <TelegramMediaPlayer />
      <StreamingWarningDialog />
      <UnlockEncryptionDialog />
      <LockScreen />
      <Toaster />
    </BrowserRouter>
  );
}

export default App;
