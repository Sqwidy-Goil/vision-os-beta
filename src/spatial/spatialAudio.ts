/**
 * Spatial audio — positional cues for the immersive scene.
 *
 * Horizon OS places sound where the virtual object is. Inside a Cardboard viewer there is no
 * head-tracked rendering of sound, but a WebAudio panner with a head-relative listener gives
 * the same directional cue for UI feedback, media playback and ambient beds.
 *
 * The module degrades to a plain stereo gain when the WebAudio API is missing, so it is safe
 * in tests and in older browsers.
 */

export interface SpatialAudioListener {
  /** Head position, metres. */
  x: number;
  y: number;
  z: number;
  /** Head forward direction (unit vector). */
  forwardX: number;
  forwardY: number;
  forwardZ: number;
}

export interface SpatialAudioOptions {
  volume?: number;
  muted?: boolean;
}

export const DEFAULT_LISTENER: SpatialAudioListener = { x: 0, y: 0, z: 0, forwardX: 0, forwardY: 0, forwardZ: -1 };

type AudioContextConstructor = new () => AudioContext;

function audioContextConstructor(): AudioContextConstructor | null {
  const candidate = (globalThis as unknown as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor });
  return candidate.AudioContext ?? candidate.webkitAudioContext ?? null;
}

/** Pan value (-1 left … 1 right) for a source relative to the listener, from the head's right vector. */
export function panForSource(listener: SpatialAudioListener, source: { x: number; y: number; z: number }): number {
  const dx = source.x - listener.x;
  const dy = source.y - listener.y;
  const dz = source.z - listener.z;
  const length = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(length) || length < 0.0001) return 0;
  // Right vector = forward × up, with up = (0, 1, 0): right = (-fz, 0, fx).
  // Facing -Z this gives +X, so a source on the right of the head pans right.
  const rightX = -listener.forwardZ;
  const rightZ = listener.forwardX;
  const rightLength = Math.hypot(rightX, rightZ) || 1;
  // Project onto the right vector and normalise by the distance: a source straight to the side
  // is a full pan whatever its distance, a source ahead is centred.
  const planar = Math.hypot(dx, dz);
  if (planar < 0.0001) return 0;
  const dot = (dx * rightX + dz * rightZ) / (planar * rightLength);
  return Math.max(-1, Math.min(1, dot));
}

/** Distance attenuation in the inverse-distance model, clamped to a floor so nothing is silent. */
export function distanceGain(distance: number, refDistance = 1, rolloff = 0.6): number {
  const d = Number.isFinite(distance) ? Math.max(0, distance) : 0;
  const reference = Number.isFinite(refDistance) && refDistance > 0 ? refDistance : 1;
  const roll = Number.isFinite(rolloff) ? Math.min(4, Math.max(0, rolloff)) : 0.6;
  const gain = reference / (reference + roll * Math.max(0, d - reference));
  return Math.max(0.05, Math.min(1, gain));
}

export class SpatialAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private listener: SpatialAudioListener = { ...DEFAULT_LISTENER };
  private volume = 0.6;
  private muted = false;

  constructor(options: SpatialAudioOptions = {}) {
    if (typeof options.volume === 'number' && Number.isFinite(options.volume)) this.volume = Math.min(1, Math.max(0, options.volume));
    this.muted = options.muted === true;
  }

  get available(): boolean {
    return audioContextConstructor() !== null;
  }

  get running(): boolean {
    return this.context?.state === 'running';
  }

  /** Must be called from a user gesture on iOS. Safe to call repeatedly. */
  unlock(): void {
    const Constructor = audioContextConstructor();
    if (!Constructor) return;
    try {
      if (!this.context) {
        this.context = new Constructor();
        this.master = this.context.createGain();
        this.master.gain.value = this.muted ? 0 : this.volume;
        this.master.connect(this.context.destination);
      }
      if (this.context.state === 'suspended') void this.context.resume();
    } catch {
      this.context = null;
      this.master = null;
    }
  }

  setVolume(volume: number): void {
    this.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : this.volume;
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : this.volume;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  setListener(listener: SpatialAudioListener): void {
    this.listener = { ...listener };
    const context = this.context;
    if (!context) return;
    const source = context.listener as unknown as {
      positionX?: AudioParam;
      positionY?: AudioParam;
      positionZ?: AudioParam;
      forwardX?: AudioParam;
      forwardY?: AudioParam;
      forwardZ?: AudioParam;
      upX?: AudioParam;
      upY?: AudioParam;
      upZ?: AudioParam;
      setPosition?: (x: number, y: number, z: number) => void;
      setOrientation?: (x: number, y: number, z: number, ux: number, uy: number, uz: number) => void;
    };
    if (source.positionX && source.forwardX) {
      source.positionX.value = listener.x;
      source.positionY!.value = listener.y;
      source.positionZ!.value = listener.z;
      source.forwardX.value = listener.forwardX;
      source.forwardY!.value = listener.forwardY;
      source.forwardZ!.value = listener.forwardZ;
      if (source.upX) source.upX.value = 0;
      if (source.upY) source.upY.value = 1;
      if (source.upZ) source.upZ.value = 0;
      return;
    }
    source.setPosition?.(listener.x, listener.y, listener.z);
    source.setOrientation?.(listener.forwardX, listener.forwardY, listener.forwardZ, 0, 1, 0);
  }

  get currentListener(): SpatialAudioListener {
    return { ...this.listener };
  }

  /**
   * Routes a media element through a panner placed in the scene. Returns a disposer that
   * disconnects it. When WebAudio is unavailable the element plays untouched.
   */
  attachElement(element: HTMLMediaElement, position: { x: number; y: number; z: number }): () => void {
    this.unlock();
    const context = this.context;
    const master = this.master;
    if (!context || !master) return () => undefined;
    try {
      const source = context.createMediaElementSource(element);
      const panner = context.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1.2;
      panner.rolloffFactor = 0.6;
      panner.positionX.value = position.x;
      panner.positionY.value = position.y;
      panner.positionZ.value = position.z;
      source.connect(panner).connect(master);
      return () => {
        try {
          source.disconnect();
          panner.disconnect();
        } catch {
          // Already disconnected.
        }
      };
    } catch {
      return () => undefined;
    }
  }

  /** A short positional tone, used for UI feedback that should feel located in space. */
  ping(position: { x: number; y: number; z: number }, frequency = 660, duration = 0.12): void {
    this.unlock();
    const context = this.context;
    const master = this.master;
    if (!context || !master) return;
    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const panner = context.createPanner();
      panner.panningModel = 'equalpower';
      panner.positionX.value = position.x;
      panner.positionY.value = position.y;
      panner.positionZ.value = position.z;
      oscillator.type = 'sine';
      oscillator.frequency.value = Math.min(4000, Math.max(80, frequency));
      const now = context.currentTime;
      const seconds = Math.min(1.5, Math.max(0.03, duration));
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.16, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
      oscillator.connect(gain).connect(panner).connect(master);
      oscillator.start(now);
      oscillator.stop(now + seconds + 0.02);
    } catch {
      // Audio is a nicety: never break the scene for it.
    }
  }

  dispose(): void {
    try {
      void this.context?.close();
    } catch {
      // Ignore.
    }
    this.context = null;
    this.master = null;
  }
}
