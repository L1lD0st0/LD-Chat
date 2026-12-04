/**
 * LD Chat — soft, warm UI / voice-channel sound engine.
 *
 * One lazily created AudioContext feeds a single persistent master bus:
 *
 *   osc sine → note gain (envelope) ─┐
 *   osc triangle → harmonic gain ────┴→ lowpass Biquad → master gain → destination
 *
 * Only sine + a whisper of triangle is used — square/sawtooth are never created,
 * so nothing can turn into an old-school harsh beep.
 *
 * WebView2 keeps an AudioContext `suspended` until a real user gesture arrives, and
 * its `resume()` promise can stay pending forever. So every play awaits `resume()`
 * with a short deadline, logs the outcome, and falls back to a synthesized PCM WAV
 * played through an `<audio>` element when Web Audio cannot run.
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
const MAX_VOLUME = 1;
const ATTACK = 0.006; // 6 ms
const LOWPASS_HZ = 2400;
const HARMONIC = 0.15; // triangle level relative to the sine fundamental (≤ 0.18)
/** Exponential ramps may never touch 0; 0.0001 is the audible-free floor. */
const FLOOR = 0.0001;
/** Scheduling slack after `resume()`, seconds. */
const START_PAD = 0.006;
/** WebView2 can leave `resume()` pending forever — never wait longer than this. */
const RESUME_TIMEOUT_MS = 500;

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

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_VOLUME;
  return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, value));
}

/**
 * Only the literal stored value `'false'` disables SFX. Legacy sinks wrote `'0'`,
 * `'null'`, `''` or nothing at all — those must stay enabled, otherwise the whole
 * engine silently early-returns and the app looks broken.
 */
function readEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = localStorage.getItem(ENABLED_KEY);
    return raw === null || raw.trim().toLowerCase() !== 'false';
  } catch {
    return true;
  }
}

function readVolume(): number {
  if (typeof window === 'undefined') return DEFAULT_VOLUME;
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    const parsed = raw === null ? NaN : parseFloat(raw);
    // NaN / empty / zero / negative all mean "unset" → default, never a silent engine.
    return Number.isFinite(parsed) && parsed > 0 ? clampVolume(parsed) : DEFAULT_VOLUME;
  } catch {
    return DEFAULT_VOLUME;
  }
}

let enabled = readEnabled();
let masterVolume = readVolume();
let soundSink: string | null = null;
let appliedSink: string | null = null;
let outputCache: { ids: Set<string>; at: number } | null = null;
let sinkErrorLogged = false;
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let fallbackEl: HTMLAudioElement | null = null;
let fallbackPrimed = false;
let unlockBound = false;
const wavCache = new Map<number, string>();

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
  const next = clampVolume(volume);
  masterVolume = next;
  if (master && ctx && ctx.state !== 'closed') {
    try {
      master.gain.setValueAtTime(next, ctx.currentTime);
    } catch {
      // closed mid-flight
    }
  }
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
}

function ctxClosed(c: AudioContext): boolean {
  return c.state === 'closed';
}

/** Persistent master bus — created once per context, connected to destination exactly once. */
function ensureMaster(c: AudioContext): GainNode {
  if (!master) {
    master = c.createGain();
    master.gain.value = clampVolume(masterVolume);
    master.connect(c.destination);
  }
  return master;
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ctx && ctxClosed(ctx)) {
    ctx = null;
    master = null;
    appliedSink = null;
  }
  if (ctx) return ctx;

  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) {
    console.error('[sfx] Web Audio API yok — yalnızca WAV yedeği kullanılabilir');
    return null;
  }

  let created: AudioContext | null = null;
  try {
    created = new Ctor({ latencyHint: 'interactive' });
  } catch {
    try {
      created = new Ctor();
    } catch (err) {
      console.error('[sfx] AudioContext oluşturulamadı', err);
      return null;
    }
  }
  if (!created) return null;
  ctx = created;
  appliedSink = null;
  ensureMaster(created);
  return created;
}

function dropContext(dead: AudioContext): void {
  if (ctx === dead) {
    ctx = null;
    master = null;
    appliedSink = null;
  }
  try {
    void dead.close().catch(() => {});
  } catch {
    // already closed
  }
}

/**
 * One-time global unlock: WebView2 only lets an AudioContext leave `suspended`
 * inside a real user gesture, so the very first pointerdown/keydown anywhere in
 * the app creates and resumes the context.
 */
function bindUnlock(): void {
  if (unlockBound || typeof window === 'undefined') return;
  unlockBound = true;
  const onGesture = () => {
    void unlockAudio();
  };
  window.addEventListener('pointerdown', onGesture, { capture: true, once: true });
  window.addEventListener('keydown', onGesture, { capture: true, once: true });
}

/** Call from a user-gesture handler (test buttons) to make sure audio can start. */
export async function unlockAudio(): Promise<boolean> {
  const c = getContext();
  if (!c) return false;
  const running = await ensureRunning(c);
  console.info('[sfx] unlock', { state: c.state, running });
  if (running) {
    primeFallback();
  } else {
    console.warn('[sfx] AudioContext hâlâ çalışmıyor; WAV yedeği kullanılacak');
  }
  return running;
}

async function ensureRunning(c: AudioContext): Promise<boolean> {
  if (c.state === 'running') return true;
  try {
    await Promise.race([
      c.resume(),
      new Promise<void>((resolve) => setTimeout(resolve, RESUME_TIMEOUT_MS)),
    ]);
  } catch (err) {
    console.error('[sfx] resume() reddedildi', err);
  }
  // `resume()` mutates state asynchronously; re-read it as the wide enum.
  return (c.state as AudioContextState) === 'running';
}

async function enumerateOutputs(): Promise<Set<string>> {
  const now = Date.now();
  if (outputCache && now - outputCache.at < 5000) return outputCache.ids;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const ids = new Set(
      devices.filter((d) => d.kind === 'audiooutput' && !!d.deviceId).map((d) => d.deviceId)
    );
    outputCache = { ids, at: now };
    return ids;
  } catch (err) {
    console.error('[sfx] çıkış cihaz listesi okunamadı', err);
    outputCache = { ids: new Set<string>(), at: now };
    return outputCache.ids;
  }
}

/**
 * A stale/unknown device id must never mute the app: the sink is only applied when
 * `AudioContext.setSinkId` exists and the device is a real `audiooutput`.
 */
async function ensureSink(c: AudioContext, wanted: string | null | undefined): Promise<string | null> {
  const setter = (c as AudioContext & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
  const raw = typeof wanted === 'string' ? wanted.trim() : '';
  let target: string | null = raw && raw !== 'default' ? raw : null;

  if (target) {
    if (typeof setter !== 'function') {
      target = null;
    } else if (!(await enumerateOutputs()).has(target)) {
      console.warn('[sfx] çıkış cihazı listede yok — varsayılan çıkış kullanılacak', target);
      target = null;
    }
  }
  if (!target && soundSink) soundSink = null;
  if (typeof setter !== 'function') return null;
  if (target === appliedSink) return target;

  try {
    await setter.call(c, target ?? '');
    appliedSink = target;
    return target;
  } catch (err) {
    logSinkError(err);
    if ((err as { name?: string } | null)?.name === 'InvalidStateError') {
      console.error('[sfx] çıkış cihazı değiştirilemedi — AudioContext yeniden oluşturulacak');
      dropContext(c);
    }
    appliedSink = null;
    soundSink = null;
    return null;
  }
}

function logSinkError(err: unknown): void {
  if (sinkErrorLogged) return;
  sinkErrorLogged = true;
  console.error('[sfx] Çıkış cihazı seçilemedi, varsayılan çıkış kullanılacak.', err);
}

/**
 * Build and start the graph for one cue:
 * osc → harmonic osc gain → note gain (envelope) → lowpass → master → destination.
 * Every node is connected; the master bus is never reconnected.
 */
function schedule(c: AudioContext, design: EventDesign, t0: number): void {
  const bus = ensureMaster(c);

  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(LOWPASS_HZ, t0);
  filter.Q.setValueAtTime(0.7, t0);
  filter.connect(bus);

  let live = design.notes.length;
  const release = () => {
    if (--live > 0) return;
    try {
      filter.disconnect();
    } catch {
      // already torn down
    }
  };

  for (const note of design.notes) {
    const t = t0 + note.at;
    const end = t + note.dur;
    const peak = Math.min(1, Math.max(FLOOR, design.level * (note.level ?? 1)));

    const env = c.createGain();
    env.gain.setValueAtTime(FLOOR, t);
    env.gain.linearRampToValueAtTime(peak, t + ATTACK);
    env.gain.exponentialRampToValueAtTime(FLOOR, end);
    env.connect(filter);

    const fundamental = c.createOscillator();
    fundamental.type = 'sine';
    fundamental.frequency.setValueAtTime(note.f, t);
    if (note.glideTo && note.glideTo > 0) {
      fundamental.frequency.exponentialRampToValueAtTime(note.glideTo, t + note.dur * 0.9);
    }
    fundamental.connect(env);

    const harmonic = c.createOscillator();
    harmonic.type = 'triangle';
    harmonic.frequency.setValueAtTime(note.f * 2, t);
    if (note.glideTo && note.glideTo > 0) {
      harmonic.frequency.exponentialRampToValueAtTime(note.glideTo * 2, t + note.dur * 0.9);
    }
    const harmonicGain = c.createGain();
    harmonicGain.gain.setValueAtTime(HARMONIC, t);
    harmonic.connect(harmonicGain);
    harmonicGain.connect(env);

    fundamental.onended = () => {
      try {
        env.disconnect();
        fundamental.disconnect();
        harmonic.disconnect();
        harmonicGain.disconnect();
      } catch {
        // already torn down
      }
      release();
    };

    fundamental.start(t);
    harmonic.start(t);
    fundamental.stop(end + 0.02);
    harmonic.stop(end + 0.02);
  }
}

/** 44.1 kHz / 16-bit / mono sine with a 5 ms attack and exponential decay, ~120 ms. */
function makeWavUrl(freq: number): string {
  const rate = 44100;
  const duration = 0.12;
  const samples = Math.floor(rate * duration);
  const dataBytes = samples * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i);
  };

  write(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true); // file size - 8
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true); // sample rate
  view.setUint32(28, rate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  write(36, 'data');
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples; i += 1) {
    const t = i / rate;
    const attack = Math.min(1, t / 0.005);
    const decay = Math.exp(-t * 26);
    const sample = Math.sin(2 * Math.PI * freq * t) * attack * decay * 0.85;
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  }

  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

function wavUrl(freq: number): string {
  const key = Math.round(freq);
  const cached = wavCache.get(key);
  if (cached) return cached;
  const url = makeWavUrl(key);
  wavCache.set(key, url);
  return url;
}

function ensureFallbackElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!fallbackEl) {
    fallbackEl = new Audio();
    fallbackEl.preload = 'auto';
  }
  return fallbackEl;
}

/** Warm the fallback element inside the first gesture so later plays are not blocked. */
function primeFallback(): void {
  if (fallbackPrimed) return;
  const el = ensureFallbackElement();
  if (!el) return;
  fallbackPrimed = true;
  try {
    el.muted = true;
    el.src = wavUrl(660);
    void el
      .play()
      .then(() => {
        el.pause();
        el.currentTime = 0;
        el.muted = false;
      })
      .catch(() => {
        el.muted = false;
      });
  } catch {
    el.muted = false;
  }
}

function playFallback(
  event: SoundEvent,
  design: EventDesign,
  opts: PlaySoundOptions | undefined,
  sinkId: string | null
): void {
  const el = ensureFallbackElement();
  if (!el) {
    console.error('[sfx] yedek ses öğesi oluşturulamadı', event);
    return;
  }
  const note = design.notes[0];
  const volume = clampVolume(masterVolume * (opts?.volume ?? 1) * design.level);
  const setter = (el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId;

  try {
    el.src = wavUrl(note.f);
    el.loop = false;
    el.volume = volume;
    if (sinkId && typeof setter === 'function') {
      void setter.call(el, sinkId).catch((err) => {
        console.error('[sfx] yedek çıkış cihazı seçilemedi', err);
      });
    }
    console.info('[sfx] scheduled', event, { mode: 'wav-fallback', volume, sinkId });
    void el.play().catch((err) => {
      console.error('[sfx] yedek ses çalınamadı', err);
    });
  } catch (err) {
    console.error('[sfx] yedek ses hatası', event, err);
  }
}

async function play(event: SoundEvent, design: EventDesign, opts?: PlaySoundOptions): Promise<void> {
  const c = getContext();
  if (!c) {
    console.error('[sfx] AudioContext yok — WAV yedeğine geçiliyor', event);
    playFallback(event, design, opts, null);
    return;
  }

  const running = await ensureRunning(c);
  const sinkId = await ensureSink(c, opts?.sinkId !== undefined ? opts.sinkId : soundSink);
  const volume = clampVolume(masterVolume * (opts?.volume ?? 1));

  console.info('[sfx]', event, { state: c.state, volume, sinkId });

  if (!running || c.state !== 'running') {
    console.warn('[sfx] AudioContext çalışmıyor — WAV yedeğine geçiliyor', event, { state: c.state });
    playFallback(event, design, opts, sinkId);
    return;
  }

  // All scheduling times are computed AFTER resume(), on the live audio clock.
  const bus = ensureMaster(c);
  bus.gain.setValueAtTime(volume, c.currentTime);
  const t0 = c.currentTime + START_PAD;
  schedule(c, design, t0);

  console.info('[sfx] scheduled', event, {
    mode: 'web-audio',
    start: Number(t0.toFixed(3)),
    notes: design.notes.length,
    state: c.state,
    sinkId,
  });
}

/**
 * Play one UI cue. Safe on the server, safe when audio is disabled or broken:
 * it never throws and never returns a rejected promise.
 */
export function playSound(event: SoundEvent, opts?: PlaySoundOptions): void {
  if (typeof window === 'undefined') return;
  bindUnlock();
  if (!enabled) {
    console.info('[sfx] atlandı: ses efektleri kapalı', event);
    return;
  }
  const design = EVENTS[event];
  if (!design) {
    console.warn('[sfx] bilinmeyen olay', event);
    return;
  }
  void play(event, design, opts).catch((err: unknown) => {
    console.error('[sfx] çalınamadı', event, err);
    playFallback(event, design, opts, appliedSink);
  });
}

// Bind the gesture unlock as soon as the engine is imported anywhere in the app.
bindUnlock();
