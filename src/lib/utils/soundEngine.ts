/**
 * LD Chat — soft, warm UI / voice-channel sound engine.
 *
 * One lazily created AudioContext feeds a single gentle bus:
 *
 *   osc sine (+ osc triangle ≤ 18 % harmonic)
 *     → per-note gain (5–8 ms linear attack, exponential decay)
 *     → BiquadFilter lowpass 2400 Hz
 *     → master gain (0.35 by default)
 *     → destination
 *
 * Only sine + a whisper of triangle is used — square/sawtooth are never created,
 * so nothing can turn into an old-school harsh beep.
 *
 * Cues are always synthesized with Web Audio; there is no file override path.
 */

export type SoundEvent =
  | 'join'
  | 'leave'
  | 'mute'
  | 'unmute'
  | 'deafen'
  | 'undeafen'
  | 'message'
  | 'streamStart'
  | 'streamStop';

export interface PlaySoundOptions {
  /** Relative level on top of the master volume (1 = event default). */
  volume?: number;
  /** Output device id for this cue; defaults to the module-level sink. */
  sinkId?: string | null;
}

const ENABLED_KEY = 'ldchat_sfx_enabled';
const VOLUME_KEY = 'ldchat_sfx_volume';

const DEFAULT_VOLUME = 0.35;
const MIN_VOLUME = 0.05;
const ATTACK = 0.006; // 6 ms
const LOWPASS_HZ = 2400;
const HARMONIC = 0.15; // triangle level relative to the sine fundamental (≤ 0.18)

interface Note {
  /** Fundamental in Hz. */
  f: number;
  /** Offset from the start of the event, seconds. */
  at: number;
  /** Decay length, seconds. */
  dur: number;
  /** Optional glide target for a pitch-bend note. */
  glideTo?: number;
  /** Level relative to the event level. */
  level?: number;
}

interface EventDesign {
  level: number;
  notes: Note[];
}

/**
 * Every cue is 60–160 ms long, tuned to a warm D-major pentatonic-ish palette so
 * nothing clashes when two events land together (join + message, etc.).
 */
const EVENTS: Record<SoundEvent, EventDesign> = {
  // D5 → A5, warm rising fifth (70 ms apart, 160 ms total)
  join: { level: 0.95, notes: [{ f: 587.33, at: 0, dur: 0.07 }, { f: 880.0, at: 0.07, dur: 0.09 }] },
  // A4 → D4, soft falling fourth (150 ms total)
  leave: { level: 0.85, notes: [{ f: 440.0, at: 0, dur: 0.07 }, { f: 293.66, at: 0.07, dur: 0.08 }] },
  // single warm glide down, 80 ms
  mute: { level: 0.8, notes: [{ f: 520, at: 0, dur: 0.08, glideTo: 300 }] },
  // single warm glide up, 90 ms
  unmute: { level: 0.85, notes: [{ f: 380, at: 0, dur: 0.09, glideTo: 620 }] },
  // F4 → C4, quick two-note drop (130 ms)
  deafen: { level: 0.85, notes: [{ f: 349.23, at: 0, dur: 0.06 }, { f: 261.63, at: 0.06, dur: 0.07 }] },
  // C4 → F4, quick two-note rise (130 ms)
  undeafen: { level: 0.85, notes: [{ f: 261.63, at: 0, dur: 0.06 }, { f: 349.23, at: 0.06, dur: 0.07 }] },
  // E5 → B5 double soft bloop, low volume (140 ms)
  message: {
    level: 0.55,
    notes: [{ f: 659.25, at: 0, dur: 0.06 }, { f: 987.77, at: 0.07, dur: 0.07 }],
  },
  // bright three-note rise related to join (160 ms)
  streamStart: {
    level: 0.8,
    notes: [
      { f: 587.33, at: 0, dur: 0.06 },
      { f: 739.99, at: 0.045, dur: 0.06 },
      { f: 880.0, at: 0.09, dur: 0.07 },
    ],
  },
  // bright three-note fall related to leave (160 ms)
  streamStop: {
    level: 0.8,
    notes: [
      { f: 880.0, at: 0, dur: 0.06 },
      { f: 739.99, at: 0.045, dur: 0.06 },
      { f: 587.33, at: 0.09, dur: 0.07 },
    ],
  },
};

function readEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = localStorage.getItem(ENABLED_KEY);
    return raw === null ? true : raw !== 'false' && raw !== '0';
  } catch {
    return true;
  }
}

function readVolume(): number {
  if (typeof window === 'undefined') return DEFAULT_VOLUME;
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    const parsed = raw === null ? NaN : parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0
      ? Math.min(1, Math.max(MIN_VOLUME, parsed))
      : DEFAULT_VOLUME;
  } catch {
    return DEFAULT_VOLUME;
  }
}

let enabled = readEnabled();
let masterVolume = readVolume();
let soundSink: string | null = null;
let sinkErrorLogged = false;
let ctx: AudioContext | null = null;

export function getSoundEnabled(): boolean {
  return enabled;
}

export function getSoundVolume(): number {
  return masterVolume;
}

export function setSoundEnabled(value: boolean): void {
  enabled = !!value;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ENABLED_KEY, enabled ? 'true' : 'false');
    } catch {
      // storage is best-effort
    }
  }
}

export function setSoundVolume(volume: number): void {
  const next = Number.isFinite(volume) && volume > 0
    ? Math.min(1, Math.max(MIN_VOLUME, volume))
    : DEFAULT_VOLUME;
  masterVolume = next;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(VOLUME_KEY, String(next));
    } catch {
      // storage is best-effort
    }
  }
}

/** Route every synthesized cue to this output device (`null`/`default` = system default). */
export function setSoundSink(sinkId: string | null): void {
  const clean = typeof sinkId === 'string' ? sinkId.trim() : '';
  soundSink = clean && clean !== 'default' ? clean : null;
  applySinkToContext();
}

function applySinkToContext(): void {
  const c = ctx;
  if (!c || ctxClosed(c) || !soundSink) return;
  const setter = (c as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
  if (typeof setter !== 'function') return;
  try {
    void setter.call(c, soundSink).catch((err: unknown) => {
      logSinkError(err);
    });
  } catch (err) {
    logSinkError(err);
  }
}

function logSinkError(err: unknown): void {
  if (sinkErrorLogged) return;
  sinkErrorLogged = true;
  console.error('[soundEngine] Çıkış cihazı seçilemedi, varsayılan çıkış kullanılacak.', err);
}

function ctxClosed(c: AudioContext): boolean {
  return c.state === 'closed';
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx && ctxClosed(ctx)) ctx = null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      ctx = new Ctor({ latencyHint: 'interactive' });
    } catch {
      try {
        ctx = new Ctor();
      } catch {
        return null;
      }
    }
    applySinkToContext();
  }
  return ctx;
}

async function synthesize(design: EventDesign, opts?: PlaySoundOptions): Promise<void> {
  const c = getContext();
  if (!c) return;
  if (c.state === 'suspended') {
    await c.resume();
  }
  const start = c.currentTime + 0.005;

  try {
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = LOWPASS_HZ;
    filter.Q.value = 0.7;

    const master = c.createGain();
    master.gain.value = Math.min(1, Math.max(0, masterVolume * (opts?.volume ?? 1)));
    filter.connect(master);
    master.connect(c.destination);

    let live = design.notes.length * 2;
    const release = () => {
      if (--live > 0) return;
      try {
        filter.disconnect();
        master.disconnect();
      } catch {
        // already torn down
      }
    };

    for (const note of design.notes) {
      const t = start + note.at;
      const peak = design.level * (note.level ?? 1);
      const end = t + note.dur;

      const tone = c.createOscillator();
      tone.type = 'sine';
      tone.frequency.setValueAtTime(note.f, t);
      if (note.glideTo && note.glideTo > 0) {
        tone.frequency.exponentialRampToValueAtTime(note.glideTo, t + note.dur * 0.9);
      }

      const gain = c.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(peak, t + ATTACK);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      tone.connect(gain);
      gain.connect(filter);

      const harmonic = c.createOscillator();
      harmonic.type = 'triangle';
      harmonic.frequency.setValueAtTime(note.f * 2, t);
      if (note.glideTo && note.glideTo > 0) {
        harmonic.frequency.exponentialRampToValueAtTime(note.glideTo * 2, t + note.dur * 0.9);
      }

      const harmonicGain = c.createGain();
      harmonicGain.gain.setValueAtTime(0.0001, t);
      harmonicGain.gain.linearRampToValueAtTime(peak * HARMONIC, t + ATTACK);
      harmonicGain.gain.exponentialRampToValueAtTime(0.0001, end);
      harmonic.connect(harmonicGain);
      harmonicGain.connect(filter);

      tone.onended = () => {
        try {
          gain.disconnect();
          tone.disconnect();
        } catch {
          // already torn down
        }
        release();
      };
      harmonic.onended = () => {
        try {
          harmonicGain.disconnect();
          harmonic.disconnect();
        } catch {
          // already torn down
        }
        release();
      };

      tone.start(t);
      harmonic.start(t);
      tone.stop(end + 0.02);
      harmonic.stop(end + 0.02);
    }
  } catch {
    // audio is always best-effort
  }
}

/**
 * Play one UI cue. Safe on the server, safe when audio is disabled or broken:
 * it never throws and never returns a rejected promise.
 */
export function playSound(event: SoundEvent, opts?: PlaySoundOptions): void {
  if (typeof window === 'undefined' || !enabled) return;
  if (!EVENTS[event]) return;
  void synthesize(EVENTS[event], opts).catch((err: unknown) => {
    console.error('[soundEngine] Ses efekti çalınamadı.', err);
  });
}
