import { create } from "zustand";
import { recordSecurityEvent } from "@/lib/secure/securityHistory";
import { clearCachedFilesSnapshot } from "../lib/storage/localIndexCache";

interface AuthState {
  isAuthenticated: boolean;
  phoneNumber: string | null;
  sessionString: string | null;
  apiId: number | null;
  apiHash: string | null;
  setCredentials: (apiId: number, apiHash: string) => void;
  setSession: (sessionString: string, phoneNumber: string, restored?: boolean) => void;
  logout: (options?: { preserveCache?: boolean }) => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  isAuthenticated: false,
  phoneNumber: null,
  sessionString: null,
  apiId: null,
  apiHash: null,
  setCredentials: (apiId, apiHash) => set({ apiId, apiHash }),
  setSession: (sessionString, phoneNumber, restored=false) => {
    const previous=get();
    set({ sessionString, phoneNumber, isAuthenticated: true });
    if(!previous.isAuthenticated||previous.phoneNumber!==phoneNumber||previous.sessionString!==sessionString)recordSecurityEvent(phoneNumber,restored?"sessionRestored":"login",{reason:restored?"session_restore":"new_session"});
  },
  logout: (options) => {
    if(get().isAuthenticated)recordSecurityEvent(get().phoneNumber,"logout");
    if (!options?.preserveCache) {
      void clearCachedFilesSnapshot(get().phoneNumber);
    }
    set({
      sessionString: null,
      phoneNumber: null,
      isAuthenticated: false,
      apiId: null,
      apiHash: null,
    });
  },
}));
