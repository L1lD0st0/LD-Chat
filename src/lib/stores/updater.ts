import { writable, get } from 'svelte/store';
import { getVersion } from '@tauri-apps/api/app';
import {
  checkAvailableUpdate,
  downloadAndApplyUpdate,
  type UpdateInfo,
  type UpdateProgress,
} from '$lib/utils/updater';
import { toastStore } from '$lib/stores/notifications';

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'uptodate'
  | 'downloading'
  | 'installing'
  | 'ready'
  | 'error';

export interface UpdaterState {
  status: UpdaterStatus;
  currentVersion: string;
  updateInfo: UpdateInfo | null;
  progress: UpdateProgress;
  errorMessage: string | null;
  isBannerVisible: boolean;
  isModalOpen: boolean;
  lastCheckedAt: number | null;
}

const initialProgress: UpdateProgress = {
  status: 'idle',
  downloadedBytes: 0,
  totalBytes: 0,
  percentage: 0,
};

function createUpdaterStore() {
  const store = writable<UpdaterState>({
    status: 'idle',
    currentVersion: '0.1.0',
    updateInfo: null,
    progress: { ...initialProgress },
    errorMessage: null,
    isBannerVisible: false,
    isModalOpen: false,
    lastCheckedAt: null,
  });

  const { subscribe, update } = store;

  async function resolveCurrentVersion(): Promise<string> {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return '0.1.0';
    }
    try {
      const v = await getVersion();
      update((s) => ({ ...s, currentVersion: v }));
      return v;
    } catch {
      return get(store).currentVersion;
    }
  }

  return {
    subscribe,

    async initVersion() {
      await resolveCurrentVersion();
    },

    async checkForUpdates(silent = false): Promise<UpdateInfo | null> {
      const current = get(store);
      if (current.status === 'downloading' || current.status === 'installing') {
        return current.updateInfo;
      }

      await resolveCurrentVersion();

      update((s) => ({
        ...s,
        status: 'checking',
        errorMessage: null,
      }));

      try {
        const info = await checkAvailableUpdate();
        if (info) {
          update((s) => ({
            ...s,
            status: 'available',
            currentVersion: info.currentVersion || s.currentVersion,
            updateInfo: info,
            isBannerVisible: true,
            lastCheckedAt: Date.now(),
          }));
          if (!silent) {
            toastStore.info(`Yeni sürüm mevcut: v${info.version}`);
          }
          return info;
        }

        update((s) => ({
          ...s,
          status: 'uptodate',
          updateInfo: null,
          isBannerVisible: false,
          lastCheckedAt: Date.now(),
        }));
        return null;
      } catch (err: any) {
        const msg = err?.message || String(err) || 'Güncelleme denetimi başarısız.';
        update((s) => ({
          ...s,
          status: silent ? 'idle' : 'error',
          errorMessage: silent ? null : msg,
          lastCheckedAt: Date.now(),
        }));
        return null;
      }
    },

    async startInstall(): Promise<void> {
      const state = get(store);
      if (!state.updateInfo) return;
      if (state.status === 'downloading' || state.status === 'installing') return;

      update((s) => ({
        ...s,
        status: 'downloading',
        errorMessage: null,
        progress: {
          status: 'downloading',
          downloadedBytes: 0,
          totalBytes: 0,
          percentage: 0,
        },
      }));

      try {
        await downloadAndApplyUpdate((progress) => {
          update((s) => ({
            ...s,
            status: progress.status === 'idle' ? s.status : progress.status,
            progress,
            errorMessage: progress.errorMessage ?? null,
          }));
        });
      } catch (err: any) {
        const msg = err?.message || String(err) || 'Güncelleme indirilemedi.';
        update((s) => ({
          ...s,
          status: 'error',
          errorMessage: msg,
        }));
        toastStore.error(`Güncelleme başarısız: ${msg}`);
      }
    },

    openModal() {
      update((s) => ({
        ...s,
        isModalOpen: true,
        isBannerVisible: false,
      }));
    },

    dismissModal() {
      const state = get(store);
      if (state.status === 'downloading' || state.status === 'installing' || state.status === 'ready') {
        return;
      }
      update((s) => ({
        ...s,
        isModalOpen: false,
        isBannerVisible: s.updateInfo ? true : s.isBannerVisible,
      }));
    },

    dismissBanner() {
      update((s) => ({ ...s, isBannerVisible: false }));
    },
  };
}

export const updaterStore = createUpdaterStore();
