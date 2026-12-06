export type ScreenShareResolution = '720p' | '1080p' | 'source';
export type ScreenShareFps = 30 | 60;
export type ScreenShareContentHint = 'motion' | 'detail';

export interface ScreenShareQuality {
  resolution: ScreenShareResolution;
  fps: ScreenShareFps;
  contentHint: ScreenShareContentHint;
  audio: boolean;
}

const STORAGE_KEY = 'ldchat_screen_quality';

/** Tek içerik ipucu kaynağı: 60 FPS oyun/video, 30 FPS kod/ekran metni. */
export function effectiveContentHint(
  quality: Pick<ScreenShareQuality, 'fps'>
): ScreenShareContentHint {
  return quality.fps >= 60 ? 'motion' : 'detail';
}

export const DEFAULT_SCREEN_SHARE_QUALITY: ScreenShareQuality = {
  resolution: 'source',
  fps: 60,
  contentHint: 'motion',
  audio: true,
};

export function loadScreenShareQuality(): ScreenShareQuality {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_SCREEN_SHARE_QUALITY };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SCREEN_SHARE_QUALITY };
    const parsed = JSON.parse(raw) as Partial<ScreenShareQuality>;
    const fps: ScreenShareFps = parsed.fps === 30 ? 30 : 60;
    return {
      resolution:
        parsed.resolution === '720p' || parsed.resolution === '1080p' || parsed.resolution === 'source'
          ? parsed.resolution
          : DEFAULT_SCREEN_SHARE_QUALITY.resolution,
      fps,
      contentHint: effectiveContentHint({ fps }),
      audio: parsed.audio !== false,
    };
  } catch {
    return { ...DEFAULT_SCREEN_SHARE_QUALITY };
  }
}

export function saveScreenShareQuality(quality: ScreenShareQuality): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...quality, contentHint: effectiveContentHint(quality) })
    );
  } catch { /* storage may be unavailable */ }
}

/** Capture resolution for `getDisplayMedia`; `source` keeps the native monitor size. */
export function resolutionToCapture(
  resolution: ScreenShareResolution
): { width: number; height: number } | undefined {
  if (resolution === '720p') return { width: 1280, height: 720 };
  if (resolution === '1080p') return { width: 1920, height: 1080 };
  return undefined;
}

/** Bitrate budget: never lower than the previous defaults, higher for source 60fps. */
export function screenShareMaxBitrate(
  resolution: ScreenShareResolution,
  fps: ScreenShareFps
): number {
  const base = resolution === 'source' ? 6_000_000 : resolution === '1080p' ? 4_500_000 : 3_500_000;
  return fps >= 60 ? base : Math.round(base * 0.65);
}

export function qualityLabel(quality: ScreenShareQuality): string {
  const res = quality.resolution === 'source' ? 'Kaynak' : quality.resolution;
  return `${res} • ${quality.fps} FPS`;
}
