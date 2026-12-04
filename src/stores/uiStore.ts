import { create } from "zustand";
import { persist } from "zustand/middleware";

/** Multi-device sync poll interval in milliseconds (0 = Manual only). */
export type SyncIntervalMs = 0 | 15000 | 30000 | 60000 | 300000 | 600000 | 1800000;

interface UIState {
  viewMode: "grid" | "list";
  theme: "light" | "dark" | "system";
  sidebarOpen: boolean;
  sortBy: string;
  filterType: string;
  syncIntervalMs: SyncIntervalMs;
  lastAutoSyncMs: 300000 | 600000 | 1800000;
  setViewMode: (viewMode: "grid" | "list") => void;
  setTheme: (theme: "light" | "dark" | "system") => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setSortBy: (sortBy: string) => void;
  setFilterType: (filterType: string) => void;
  setSyncIntervalMs: (syncIntervalMs: SyncIntervalMs) => void;
}

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      viewMode: "grid",
      theme: "system",
      sidebarOpen: false,
      sortBy: "name_asc",
      filterType: "All",
      syncIntervalMs: 600000,
      lastAutoSyncMs: 600000,
      setViewMode: (viewMode) => set({ viewMode }),
      setTheme: (theme) => set({ theme }),
      toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
      setSortBy: (sortBy) => set({ sortBy }),
      setFilterType: (filterType) => set({ filterType }),
      setSyncIntervalMs: (syncIntervalMs) => set((state)=>({ syncIntervalMs: syncIntervalMs===0?0:syncIntervalMs===300000||syncIntervalMs===1800000?syncIntervalMs:600000, lastAutoSyncMs:syncIntervalMs===0?state.lastAutoSyncMs:syncIntervalMs===300000||syncIntervalMs===1800000?syncIntervalMs:600000 })),
    }),
    {
      name: "teledrive-ui-storage",
      version: 1,
      migrate: (persisted) => {
        const old=persisted as Partial<UIState>;
        const interval=old.syncIntervalMs===0?0:old.syncIntervalMs===300000||old.syncIntervalMs===1800000?old.syncIntervalMs:600000;
        return {...old,syncIntervalMs:interval,lastAutoSyncMs:interval===0?600000:interval};
      },
    }
  )
);
