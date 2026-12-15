export type ActivityBadgeKind = 'game' | 'music';
export type ActivityBadgeTone = 'bronze' | 'ice' | 'emerald' | 'amethyst' | 'gold' | 'ruby';

export interface ActivityBadgeTier {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  hours: 5 | 10 | 20 | 50 | 75 | 100;
  thresholdSeconds: number;
  kind: ActivityBadgeKind;
  title: string;
  tone: ActivityBadgeTone;
  accent: string;
  glow: boolean;
  holographic: boolean;
}

export interface ActivityBadgeProgress {
  kind: ActivityBadgeKind;
  totalSeconds: number;
  current: ActivityBadgeTier | null;
  next: ActivityBadgeTier | null;
  progressPct: number;
  remainingSeconds: number;
}

export interface VisibleActivityBadges {
  visible: boolean;
  hasAny: boolean;
  totalGameSeconds: number;
  totalMusicSeconds: number;
  game: ActivityBadgeProgress | null;
  music: ActivityBadgeProgress | null;
}

export const GAME_BADGE_TIERS: readonly ActivityBadgeTier[] = [
  { level: 1, hours: 5, thresholdSeconds: 5 * 3600, kind: 'game', title: 'Çaylak Oyuncu', tone: 'bronze', accent: '#cd7f32', glow: false, holographic: false },
  { level: 2, hours: 10, thresholdSeconds: 10 * 3600, kind: 'game', title: 'Düzenli Oyuncu', tone: 'ice', accent: '#7dd3fc', glow: false, holographic: false },
  { level: 3, hours: 20, thresholdSeconds: 20 * 3600, kind: 'game', title: 'Deneyimli', tone: 'emerald', accent: '#34d399', glow: false, holographic: false },
  { level: 4, hours: 50, thresholdSeconds: 50 * 3600, kind: 'game', title: 'Veteran', tone: 'amethyst', accent: '#c084fc', glow: true, holographic: false },
  { level: 5, hours: 75, thresholdSeconds: 75 * 3600, kind: 'game', title: 'Usta', tone: 'gold', accent: '#fbbf24', glow: true, holographic: false },
  { level: 6, hours: 100, thresholdSeconds: 100 * 3600, kind: 'game', title: 'Efsane', tone: 'ruby', accent: '#fb7185', glow: true, holographic: true },
];

export const MUSIC_BADGE_TIERS: readonly ActivityBadgeTier[] = [
  { level: 1, hours: 5, thresholdSeconds: 5 * 3600, kind: 'music', title: 'Dinleyici', tone: 'bronze', accent: '#cd7f32', glow: false, holographic: false },
  { level: 2, hours: 10, thresholdSeconds: 10 * 3600, kind: 'music', title: 'Ritim Tutkunu', tone: 'ice', accent: '#7dd3fc', glow: false, holographic: false },
  { level: 3, hours: 20, thresholdSeconds: 20 * 3600, kind: 'music', title: 'Meloman', tone: 'emerald', accent: '#34d399', glow: false, holographic: false },
  { level: 4, hours: 50, thresholdSeconds: 50 * 3600, kind: 'music', title: 'Odyofil', tone: 'amethyst', accent: '#c084fc', glow: true, holographic: false },
  { level: 5, hours: 75, thresholdSeconds: 75 * 3600, kind: 'music', title: 'Ses Efsanesi', tone: 'gold', accent: '#fbbf24', glow: true, holographic: false },
  { level: 6, hours: 100, thresholdSeconds: 100 * 3600, kind: 'music', title: 'Ölümsüz Ritim', tone: 'ruby', accent: '#fb7185', glow: true, holographic: true },
];

export function formatDurationHoursMinutes(totalSeconds: number | null | undefined): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds as number) ? Number(totalSeconds) : 0));
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours} sa ${minutes} dk`;
}

export function getBadgeProgress(
  kind: ActivityBadgeKind,
  totalSeconds: number | null | undefined
): ActivityBadgeProgress {
  const tiers = kind === 'game' ? GAME_BADGE_TIERS : MUSIC_BADGE_TIERS;
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds as number) ? Number(totalSeconds) : 0));

  let current: ActivityBadgeTier | null = null;
  let next: ActivityBadgeTier | null = null;
  for (const tier of tiers) {
    if (safe >= tier.thresholdSeconds) {
      current = tier;
    } else {
      next = tier;
      break;
    }
  }

  if (!next) {
    return {
      kind,
      totalSeconds: safe,
      current,
      next: null,
      progressPct: 100,
      remainingSeconds: 0,
    };
  }

  const floorSecs = current ? current.thresholdSeconds : 0;
  const span = Math.max(1, next.thresholdSeconds - floorSecs);
  const progressPct = Math.min(100, Math.max(0, Math.round(((safe - floorSecs) / span) * 100)));

  return {
    kind,
    totalSeconds: safe,
    current,
    next,
    progressPct,
    remainingSeconds: Math.max(0, next.thresholdSeconds - safe),
  };
}

export function getVisibleActivityBadges(input: {
  totalGameSeconds?: number | null;
  totalMusicSeconds?: number | null;
  showActivityBadges?: boolean | null;
  isBot?: boolean | null;
  ignoreVisibility?: boolean;
}): VisibleActivityBadges {
  const totalGameSeconds = Math.max(
    0,
    Math.floor(Number.isFinite(input.totalGameSeconds as number) ? Number(input.totalGameSeconds) : 0)
  );
  const totalMusicSeconds = Math.max(
    0,
    Math.floor(Number.isFinite(input.totalMusicSeconds as number) ? Number(input.totalMusicSeconds) : 0)
  );

  if (input.isBot === true) {
    return {
      visible: false,
      hasAny: false,
      totalGameSeconds: 0,
      totalMusicSeconds: 0,
      game: null,
      music: null,
    };
  }

  const visible = input.ignoreVisibility === true || input.showActivityBadges !== false;
  if (!visible) {
    return {
      visible: false,
      hasAny: false,
      totalGameSeconds,
      totalMusicSeconds,
      game: null,
      music: null,
    };
  }

  const game = getBadgeProgress('game', totalGameSeconds);
  const music = getBadgeProgress('music', totalMusicSeconds);

  return {
    visible: true,
    hasAny: Boolean(game.current || music.current),
    totalGameSeconds,
    totalMusicSeconds,
    game,
    music,
  };
}
