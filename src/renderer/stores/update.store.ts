import { create } from 'zustand';

import { ipcErrorMessage } from '@/lib/ipc-error-message';

import { useToastStore } from './toast.store';

let checkingTimeout: ReturnType<typeof setTimeout> | null = null;

function clearCheckingTimeout(): void {
  if (checkingTimeout !== null) {
    clearTimeout(checkingTimeout);
    checkingTimeout = null;
  }
}

/** `manual`: a new version to download, where Komla can't update itself (some Linux installs). */
type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'manual'
  | 'error';

interface UpdateInfo {
  version: string;
  releaseNotes: string | null;
  releaseName: string | null;
  downloadUrl?: string;
}

interface UpdateState {
  status: UpdateStatus;
  version: string | null;
  releaseNotes: string | null;
  releaseName: string | null;
  downloadUrl: string | null;
  error: string | null;
  dismissed: boolean;
  /**
   * Restarting to update is under way. On macOS the windows can take a few seconds to close, and
   * until they do this says the click was taken.
   */
  installing: boolean;

  // Actions
  setChecking: () => void;
  setAvailable: (info: UpdateInfo) => void;
  setNotAvailable: () => void;
  setReady: (version: string) => void;
  setError: (message: string) => void;
  checkForUpdates: () => void;
  downloadUpdate: () => void;
  installUpdate: () => void;
  /** Opens the new version's download, for the `manual` status. */
  openDownload: () => void;
  dismiss: () => void;
  /** Brings a dismissed notice back. */
  showNotice: () => void;
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  status: 'idle',
  version: null,
  releaseNotes: null,
  releaseName: null,
  downloadUrl: null,
  error: null,
  dismissed: false,
  installing: false,

  setChecking: () => {
    clearCheckingTimeout();
    set({ status: 'checking', error: null });
  },

  setAvailable: (info) => {
    clearCheckingTimeout();
    if (info.downloadUrl) {
      const { status, version, dismissed } = get();
      set({
        status: 'manual',
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        downloadUrl: info.downloadUrl,
        // Checks repeat every few hours; a dismissed download notice stays away for that version.
        dismissed: status === 'manual' && version === info.version && dismissed,
        error: null,
      });
      return;
    }
    set({
      status: 'downloading',
      version: info.version,
      releaseNotes: info.releaseNotes,
      releaseName: info.releaseName,
      dismissed: false,
      error: null,
    });
  },

  setNotAvailable: () => {
    clearCheckingTimeout();
    set({ status: 'idle', error: null });
  },

  setReady: (version) => {
    clearCheckingTimeout();
    set({ status: 'ready', version, dismissed: false, error: null });
  },

  setError: (message) => {
    clearCheckingTimeout();
    set({ installing: false });
    // A later check that fails, as when offline, leaves the version to download offered.
    if (get().status === 'manual') return;
    set({ status: 'error', error: message });
  },

  checkForUpdates: async () => {
    clearCheckingTimeout();
    set({ status: 'checking', error: null });
    try {
      await window.api.checkForUpdates();
    } catch (error) {
      clearCheckingTimeout();
      if (get().status === 'checking') {
        set({ status: 'error', error: ipcErrorMessage(error) });
      }
      return;
    }
    if (get().status !== 'checking') return;
    clearCheckingTimeout();
    // If still checking after 10s (e.g. dev mode where no events fire), reset to idle
    checkingTimeout = setTimeout(() => {
      checkingTimeout = null;
      if (get().status === 'checking') {
        set({ status: 'idle', error: null });
      }
    }, 10_000);
  },

  downloadUpdate: () => {
    const { status } = get();
    if (status !== 'available') return;
    set({ status: 'downloading' });
    void window.api.downloadUpdate();
  },

  installUpdate: () => {
    if (get().installing) return;
    set({ installing: true });
    window.api
      .installUpdate()
      // Not started where the user kept unsaved edits.
      .then((started) => {
        if (!started) set({ installing: false });
      })
      .catch(() => set({ installing: false }));
  },

  openDownload: () => {
    const { downloadUrl } = get();
    if (!downloadUrl) return;
    window.api.openExternal(downloadUrl).catch(() => {
      useToastStore.getState().addToast(`Couldn't open ${downloadUrl}`, 'error');
    });
  },

  dismiss: () => {
    set({ dismissed: true });
  },

  showNotice: () => {
    set({ dismissed: false });
  },
}));
