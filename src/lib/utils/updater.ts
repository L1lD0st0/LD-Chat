import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  body: string;
  date?: string;
}

export interface UpdateProgress {
  status: 'idle' | 'downloading' | 'installing' | 'ready' | 'error';
  downloadedBytes: number;
  totalBytes: number;
  percentage: number;
  errorMessage?: string;
}

let cachedUpdate: Update | null = null;

export async function checkAvailableUpdate(): Promise<UpdateInfo | null> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return null;
  }

  try {
    const update = await check();
    if (!update) {
      if (cachedUpdate) {
        await cachedUpdate.close().catch(() => {});
        cachedUpdate = null;
      }
      return null;
    }

    cachedUpdate = update;
    return {
      version: update.version,
      currentVersion: update.currentVersion,
      body: update.body ?? 'Yeni sürüm iyileştirmeleri ve hata düzeltmeleri içerir.',
      date: update.date,
    };
  } catch (error) {
    console.warn('OTA Updater check error (offline or unreachable server):', error);
    return null;
  }
}

export async function downloadAndApplyUpdate(
  onProgress: (progress: UpdateProgress) => void
): Promise<void> {
  if (!cachedUpdate) {
    throw new Error('İndirilecek güncelleme bulunamadı veya güncelleme oturumu kapandı.');
  }

  let totalBytes = 0;
  let downloadedBytes = 0;

  try {
    onProgress({
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: 0,
      percentage: 0,
    });

    await cachedUpdate.downloadAndInstall((event) => {
      switch (event.event) {
        case 'Started':
          totalBytes = event.data.contentLength ?? 0;
          onProgress({
            status: 'downloading',
            downloadedBytes: 0,
            totalBytes,
            percentage: 0,
          });
          break;
        case 'Progress': {
          downloadedBytes += event.data.chunkLength;
          const percentage = totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0;
          onProgress({
            status: 'downloading',
            downloadedBytes,
            totalBytes,
            percentage,
          });
          break;
        }
        case 'Finished':
          onProgress({
            status: 'installing',
            downloadedBytes: totalBytes,
            totalBytes,
            percentage: 100,
          });
          break;
      }
    });

    onProgress({
      status: 'ready',
      downloadedBytes: totalBytes,
      totalBytes,
      percentage: 100,
    });

    await relaunch();
  } catch (err: any) {
    onProgress({
      status: 'error',
      downloadedBytes,
      totalBytes,
      percentage: 0,
      errorMessage: err?.message || err?.toString() || 'Güncelleme indirilemedi.',
    });
    throw err;
  }
}

export async function closeCachedUpdate(): Promise<void> {
  if (cachedUpdate) {
    try {
      await cachedUpdate.close();
    } catch {
      // Ignore cleanup error
    }
    cachedUpdate = null;
  }
}
