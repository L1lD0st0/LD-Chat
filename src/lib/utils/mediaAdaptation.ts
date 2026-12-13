import {
  ConnectionQuality,
  VideoPreset,
  VideoQuality,
  type TrackPublishOptions,
  type VideoCodec,
} from 'livekit-client';
import {
  effectiveDegradationPreference,
  screenShareMaxBitrate,
  type ScreenShareFps,
  type ScreenShareQuality,
  type ScreenShareResolution,
} from './screenShareQuality';

export type UplinkTier = 'ultraLow' | 'low' | 'balanced' | 'high';
export type LiveConnectionQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown';

export interface SenderStatsSample {
  bandwidthLimited: boolean;
  cpuLimited: boolean;
  hasNoneLimitation: boolean;
  fractionLost: number;
  rttMs: number | null;
  availableOutgoingBitrate: number | null;
}

export interface AdaptationCounters {
  congestedTicks: number;
  healthyTicks: number;
  lastAdaptAt: number;
}

export const TIER_ORDER: readonly UplinkTier[] = ['ultraLow', 'low', 'balanced', 'high'] as const;

export const CAMERA_TIER_BITRATES: Record<UplinkTier, { maxBitrate: number; maxFramerate: number }> = {
  ultraLow: { maxBitrate: 220_000, maxFramerate: 15 },
  low: { maxBitrate: 500_000, maxFramerate: 24 },
  balanced: { maxBitrate: 1_250_000, maxFramerate: 30 },
  high: { maxBitrate: 1_800_000, maxFramerate: 30 },
};

export function createAdaptationCounters(): AdaptationCounters {
  return { congestedTicks: 0, healthyTicks: 0, lastAdaptAt: 0 };
}

export function mapConnectionQuality(q: ConnectionQuality | string | undefined): LiveConnectionQuality {
  switch (q) {
    case ConnectionQuality.Excellent:
    case 'excellent':
      return 'excellent';
    case ConnectionQuality.Good:
    case 'good':
      return 'good';
    case ConnectionQuality.Poor:
    case 'poor':
      return 'poor';
    case ConnectionQuality.Lost:
    case 'lost':
      return 'lost';
    default:
      return 'unknown';
  }
}

export function clampTier(tier: UplinkTier, maxTier: UplinkTier): UplinkTier {
  const idx = TIER_ORDER.indexOf(tier);
  const maxIdx = TIER_ORDER.indexOf(maxTier);
  return idx > maxIdx ? maxTier : tier;
}

/**
 * Camera 3-layer simulcast publish options (180p / 360p / 720p).
 * Works cleanly with E2EE + `dynacast: true` + `adaptiveStream` so weak-downlink
 * viewers receive 180p/360p and unread upper layers automatically pause on the SFU.
 */
export function buildCameraPublishOptions(
  tier: UplinkTier,
  codec: VideoCodec = 'h264',
  lowCaptureOnly = false,
): TrackPublishOptions {
  const primary = CAMERA_TIER_BITRATES[tier];
  const simulcastLayers = lowCaptureOnly
    ? [new VideoPreset(320, 180, 160_000, 15)]
    : [
        new VideoPreset(320, 180, 160_000, 15),
        new VideoPreset(640, 360, 500_000, 24),
      ];

  return {
    simulcast: true,
    videoCodec: codec,
    videoEncoding: {
      maxBitrate: primary.maxBitrate,
      maxFramerate: primary.maxFramerate,
    },
    videoSimulcastLayers: simulcastLayers,
    degradationPreference: 'maintain-framerate',
  };
}

export function computeScreenShareLowerLayer(
  resolution: ScreenShareResolution,
  fps: ScreenShareFps,
): VideoPreset {
  if (resolution === '480p') {
    return new VideoPreset(426, 240, 220_000, Math.min(fps, 15));
  }
  if (resolution === '720p') {
    return new VideoPreset(640, 360, fps >= 60 ? 550_000 : 350_000, Math.min(fps, 24));
  }
  // 1080p / source -> sharp 540p base layer for weak connections, grid tiles, and PiP
  return new VideoPreset(960, 540, fps >= 60 ? 900_000 : 550_000, Math.min(fps, 30));
}

/**
 * Screen share 2-layer simulcast publish options.
 * Sets `screenShareEncoding` (NOT `videoEncoding` — fixing livekit-client ignoring
 * `videoEncoding` for ScreenShare and defaulting to 15 FPS!).
 */
export function buildScreenSharePublishOptions(
  quality: Pick<ScreenShareQuality, 'resolution' | 'fps'>,
  codec: VideoCodec = 'h264',
): TrackPublishOptions {
  const maxBitrate = screenShareMaxBitrate(quality.resolution, quality.fps);
  const lowerLayer = computeScreenShareLowerLayer(quality.resolution, quality.fps);

  return {
    simulcast: true,
    videoCodec: codec,
    screenShareEncoding: {
      maxBitrate,
      maxFramerate: quality.fps,
    },
    screenShareSimulcastLayers: [lowerLayer],
    degradationPreference: effectiveDegradationPreference(quality),
  };
}

/**
 * Adjust per-layer `active` / `maxBitrate` / `maxFramerate` safely on an active
 * WebRTC RTCRtpSender without changing `scaleResolutionDownBy` (avoids pipeline resets).
 */
export function applySimulcastTierToEncodings(
  encodings: RTCRtpEncodingParameters[],
  kind: 'camera' | 'screen',
  tier: UplinkTier,
  targetMaxBitrate: number,
  targetMaxFps: number,
): RTCRtpEncodingParameters[] {
  if (encodings.length === 0) return encodings;

  if (kind === 'camera') {
    if (encodings.length >= 3) {
      // Ordered [q (180p), h (360p), f (720p)]
      const [q, h, f] = [encodings[0], encodings[1], encodings[2]];
      q.active = true;
      q.maxBitrate = tier === 'ultraLow' ? 220_000 : 160_000;
      q.maxFramerate = 15;

      h.active = tier !== 'ultraLow';
      h.maxBitrate = tier === 'high' ? 500_000 : tier === 'balanced' ? 450_000 : 500_000;
      h.maxFramerate = 24;

      f.active = tier === 'high' || tier === 'balanced';
      f.maxBitrate = tier === 'high' ? 1_800_000 : 1_250_000;
      f.maxFramerate = 30;
    } else if (encodings.length === 2) {
      const [low, high] = [encodings[0], encodings[1]];
      low.active = true;
      low.maxBitrate = tier === 'ultraLow' ? 220_000 : 160_000;
      low.maxFramerate = 15;

      high.active = tier !== 'ultraLow';
      high.maxBitrate = tier === 'high' ? 600_000 : 480_000;
      high.maxFramerate = 24;
    } else {
      const cfg = CAMERA_TIER_BITRATES[tier];
      encodings[0].active = true;
      encodings[0].maxBitrate = cfg.maxBitrate;
      encodings[0].maxFramerate = cfg.maxFramerate;
    }
    return encodings;
  }

  // Screen share
  if (encodings.length >= 2) {
    const base = encodings[0];
    const top = encodings[encodings.length - 1];
    const baseBudget = Math.min(550_000, Math.max(250_000, Math.round(targetMaxBitrate * 0.32)));

    if (tier === 'ultraLow') {
      base.active = true;
      base.maxBitrate = Math.min(480_000, baseBudget);
      base.maxFramerate = Math.min(targetMaxFps, 15);
      for (let i = 1; i < encodings.length; i++) {
        encodings[i].active = false;
      }
      return encodings;
    }

    base.active = true;
    base.maxBitrate = tier === 'low' ? Math.min(450_000, baseBudget) : Math.min(850_000, baseBudget);
    base.maxFramerate = Math.min(targetMaxFps, tier === 'high' ? 30 : 24);

    top.active = true;
    if (tier === 'high') {
      top.maxBitrate = targetMaxBitrate;
      top.maxFramerate = targetMaxFps;
    } else if (tier === 'balanced') {
      top.maxBitrate = Math.max(500_000, Math.round(targetMaxBitrate * 0.7));
      top.maxFramerate = targetMaxFps;
    } else {
      // 'low': trim top bitrate significantly & cap 60fps -> 30fps or 30fps -> 15fps
      top.maxBitrate = Math.max(400_000, Math.round(targetMaxBitrate * 0.45));
      top.maxFramerate = targetMaxFps >= 60 ? 30 : Math.min(targetMaxFps, 15);
    }
    return encodings;
  }

  // Single screen-share layer fallback
  const single = encodings[0];
  single.active = true;
  if (tier === 'high') {
    single.maxBitrate = targetMaxBitrate;
    single.maxFramerate = targetMaxFps;
  } else if (tier === 'balanced') {
    single.maxBitrate = Math.max(450_000, Math.round(targetMaxBitrate * 0.7));
    single.maxFramerate = targetMaxFps;
  } else if (tier === 'low') {
    single.maxBitrate = Math.max(350_000, Math.round(targetMaxBitrate * 0.45));
    single.maxFramerate = targetMaxFps >= 60 ? 30 : Math.min(targetMaxFps, 15);
  } else {
    single.maxBitrate = Math.min(350_000, Math.round(targetMaxBitrate * 0.3));
    single.maxFramerate = Math.min(targetMaxFps, 15);
  }
  return encodings;
}

function minOutgoingForTier(tier: UplinkTier): number {
  switch (tier) {
    case 'high':
      return 900_000;
    case 'balanced':
      return 550_000;
    case 'low':
      return 280_000;
    case 'ultraLow':
      return 0;
  }
}

function upgradeOutgoingThreshold(fromTier: UplinkTier): number {
  switch (fromTier) {
    case 'ultraLow':
      return 450_000;
    case 'low':
      return 850_000;
    case 'balanced':
      return 1_450_000;
    case 'high':
      return Number.POSITIVE_INFINITY;
  }
}

/**
 * Hysteresis-protected uplink tier state machine:
 * - Drops after 2 consecutive congested samples (~4s) with a 6s cooldown.
 * - Recovers only after 5 consecutive healthy samples (~10s) with a 10s cooldown.
 */
export function stepUplinkTier(
  currentTier: UplinkTier,
  counters: AdaptationCounters,
  sample: SenderStatsSample,
  nowMs: number,
  maxTier: UplinkTier = 'high',
): { nextTier: UplinkTier; counters: AdaptationCounters; changed: boolean } {
  const clamped = clampTier(currentTier, maxTier);
  if (clamped !== currentTier) {
    return {
      nextTier: clamped,
      counters: { congestedTicks: 0, healthyTicks: 0, lastAdaptAt: nowMs },
      changed: true,
    };
  }

  const nextCounters: AdaptationCounters = { ...counters };
  const idx = TIER_ORDER.indexOf(currentTier);
  const maxIdx = TIER_ORDER.indexOf(maxTier);

  const isCongested =
    sample.bandwidthLimited ||
    sample.cpuLimited ||
    sample.fractionLost >= 0.05 ||
    (sample.rttMs !== null && sample.rttMs >= 240) ||
    (sample.availableOutgoingBitrate !== null &&
      sample.availableOutgoingBitrate < minOutgoingForTier(currentTier));

  const isHealthy =
    !sample.bandwidthLimited &&
    !sample.cpuLimited &&
    (sample.hasNoneLimitation || sample.rttMs !== null || sample.availableOutgoingBitrate !== null) &&
    sample.fractionLost < 0.015 &&
    (sample.rttMs === null || sample.rttMs < 140) &&
    (sample.availableOutgoingBitrate === null ||
      sample.availableOutgoingBitrate >= upgradeOutgoingThreshold(currentTier));

  if (isCongested) {
    nextCounters.congestedTicks += 1;
    nextCounters.healthyTicks = 0;
    if (idx > 0 && nextCounters.congestedTicks >= 2 && nowMs - counters.lastAdaptAt >= 6_000) {
      nextCounters.congestedTicks = 0;
      nextCounters.lastAdaptAt = nowMs;
      return { nextTier: TIER_ORDER[idx - 1], counters: nextCounters, changed: true };
    }
    return { nextTier: currentTier, counters: nextCounters, changed: false };
  }

  if (isHealthy) {
    nextCounters.healthyTicks += 1;
    nextCounters.congestedTicks = 0;
    if (idx < maxIdx && nextCounters.healthyTicks >= 5 && nowMs - counters.lastAdaptAt >= 10_000) {
      nextCounters.healthyTicks = 0;
      nextCounters.lastAdaptAt = nowMs;
      return { nextTier: TIER_ORDER[idx + 1], counters: nextCounters, changed: true };
    }
    return { nextTier: currentTier, counters: nextCounters, changed: false };
  }

  nextCounters.congestedTicks = 0;
  nextCounters.healthyTicks = 0;
  return { nextTier: currentTier, counters: nextCounters, changed: false };
}

export function screenShareAudioBitrateForTier(tier: UplinkTier): number {
  switch (tier) {
    case 'high':
      return 160_000;
    case 'balanced':
      return 128_000;
    case 'low':
      return 96_000;
    case 'ultraLow':
      return 64_000;
  }
}

export function extractSenderStatsSample(
  senderStats: RTCStatsReport | null | undefined,
  roomRttMs: number | null,
  availableOutgoingBitrate: number | null,
): SenderStatsSample {
  let bandwidthLimited = false;
  let cpuLimited = false;
  let hasNoneLimitation = false;
  let fractionLost = 0;

  senderStats?.forEach((rawReport) => {
    const report = rawReport as unknown as Record<string, unknown>;
    if (report.type === 'outbound-rtp' && (report.kind === 'video' || report.mediaType === 'video')) {
      if (report.active === false) return;
      if (report.qualityLimitationReason === 'bandwidth') {
        bandwidthLimited = true;
      } else if (report.qualityLimitationReason === 'cpu') {
        cpuLimited = true;
      } else if (report.qualityLimitationReason === 'none') {
        hasNoneLimitation = true;
      }
    }
    if (
      report.type === 'remote-inbound-rtp' &&
      (report.kind === 'video' || report.mediaType === 'video') &&
      typeof report.fractionLost === 'number'
    ) {
      if (report.fractionLost > fractionLost) {
        fractionLost = report.fractionLost;
      }
    }
  });

  return {
    bandwidthLimited,
    cpuLimited,
    hasNoneLimitation,
    fractionLost,
    rttMs: roomRttMs,
    availableOutgoingBitrate,
  };
}

/**
 * Determine optimal subscribed video layer based on layout visibility, PiP state,
 * connection health, and user Data Saver preference.
 */
export function resolveSubscriberVideoQuality(opts: {
  focused: boolean;
  compact: boolean;
  isPiP: boolean;
  viewerDataSaver: boolean;
  connectionQuality: LiveConnectionQuality;
  isScreenShare: boolean;
}): VideoQuality {
  if (opts.isPiP) {
    return VideoQuality.LOW;
  }
  if (opts.viewerDataSaver) {
    return opts.focused && opts.isScreenShare ? VideoQuality.MEDIUM : VideoQuality.LOW;
  }
  if (opts.connectionQuality === 'poor' || opts.connectionQuality === 'lost') {
    return opts.focused && opts.isScreenShare ? VideoQuality.MEDIUM : VideoQuality.LOW;
  }
  if (opts.focused) {
    return VideoQuality.HIGH;
  }
  if (opts.compact) {
    return VideoQuality.LOW;
  }
  return VideoQuality.MEDIUM;
}
