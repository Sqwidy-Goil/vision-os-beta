/**
 * QuestRuntime — the Horizon OS feature set, wired to the renderer.
 *
 * `guardian`, `comfort`, `performanceGovernor` and `viewerProfiles` are pure logic; this class
 * is the one place that feeds them the live signals (head yaw, frame time, settings) and hands
 * the renderer what it needs: eye geometry, a comfort vignette, a frame-time tier and the
 * guardian state. Keeping the wiring here means `scene.ts` only calls `step()` once per frame.
 *
 * Nothing here touches WebGL or the DOM, so it stays unit-testable.
 */

import { DEFAULT_COMFORT, vignetteForRate, type ComfortLevel, type ComfortOptions } from './comfort';
import { Guardian, type GuardianSnapshot } from './guardian';
import { PerformanceGovernor, type PerfRecommendation } from './performanceGovernor';
import { recommendedDistance, sanitizeViewerProfile, verticalFovForHorizontal, viewerProfile, type ViewerProfile } from './viewerProfiles';

export interface QuestRuntimeSettings {
  viewerProfile?: string;
  customViewer?: Partial<ViewerProfile> | null;
  guardianEnabled?: boolean;
  guardianConeDegrees?: number;
  turnMode?: ComfortOptions['turnMode'];
  snapDegrees?: number;
  vignetteComfort?: ComfortLevel;
  horizonLock?: boolean;
  motionGain?: number;
  stereoComfort?: boolean;
}

export interface QuestFrameInput {
  /** Head yaw from the calibrated forward direction, degrees. */
  yawDegrees: number;
  /** Head rotation rate, degrees per second, for the comfort vignette. */
  rotationDegPerSecond: number;
  /** Last frame time in milliseconds. */
  frameTimeMs: number;
  /** True while the viewer is rendering both eyes. */
  vrActive: boolean;
  /** Free RAM in GB, when the browser exposes it. */
  deviceMemoryGb?: number;
  /** Thermal pressure 0..1, when the platform exposes it. */
  thermalLoad?: number;
}

export interface QuestFrameResult {
  guardian: GuardianSnapshot | null;
  /** 0..1 vignette opacity to draw over the eyes. */
  vignette: number;
  performance: PerfRecommendation;
  /** True when the guardian raised a new warning this frame. */
  guardianWarning: string | null;
}

export interface EyeGeometry {
  /** Vertical field of view for each eye camera, degrees. */
  fov: number;
  /** Eye separation, millimetres. */
  ipd: number;
  /** Barrel distortion to undo in the lens shader. */
  distortion: number;
  /** Distance to the virtual screen, metres. */
  distance: number;
}

/**
 * Comfort stereo: a smaller eye separation reduces the vergence demand of near panels, which is
 * what makes some people cross-eyed in a Cardboard. 78 % of the real IPD is a common starting point.
 */
export function comfortIpd(ipd: number, stereoComfort: boolean): number {
  const base = Number.isFinite(ipd) ? Math.min(80, Math.max(50, ipd)) : 60;
  return stereoComfort ? Math.max(50, Math.round(base * 0.78)) : base;
}

/** Rotation gain applied to head tracking (Horizon OS lets users soften fast head turns). */
export function applyMotionGain(yawDegrees: number, gain: number): number {
  const safeGain = Number.isFinite(gain) ? Math.min(1.5, Math.max(0.3, gain)) : 1;
  return yawDegrees * safeGain;
}

export class QuestRuntime {
  private readonly guardian = new Guardian();
  private readonly governor = new PerformanceGovernor();
  private settings: QuestRuntimeSettings = {};
  private profile: ViewerProfile = viewerProfile('cardboard-v2');
  private guardianStarted = false;
  private lastRecommendation: PerfRecommendation | null = null;

  /** Applies new user settings; safe to call on every settings change. */
  configure(settings: QuestRuntimeSettings): void {
    this.settings = { ...settings };
    const base = viewerProfile(settings.viewerProfile);
    this.profile = settings.viewerProfile === 'custom' && settings.customViewer
      ? sanitizeViewerProfile({ ...base, ...settings.customViewer, id: 'custom' })
      : base;
    this.guardian.configure({ coneDegrees: settings.guardianConeDegrees ?? 220 });
    if (settings.guardianEnabled === false) {
      this.guardian.stop();
      this.guardianStarted = false;
    }
  }

  get viewer(): ViewerProfile {
    return this.profile;
  }

  get currentTier(): PerfRecommendation['tier'] {
    return this.lastRecommendation?.tier ?? 'balanced';
  }

  get guardianSnapshot(): GuardianSnapshot {
    return this.guardian.snapshot();
  }

  /** Eye geometry for the current viewer and canvas aspect ratio. */
  eyeGeometry(aspect: number): EyeGeometry {
    return {
      fov: verticalFovForHorizontal(this.profile.fov, aspect),
      ipd: comfortIpd(this.profile.ipd, this.settings.stereoComfort === true),
      distortion: this.profile.distortion,
      distance: recommendedDistance(this.profile),
    };
  }

  /** One call per rendered frame. */
  step(input: QuestFrameInput): QuestFrameResult {
    const deltaSeconds = Math.min(0.25, Math.max(0, input.frameTimeMs / 1000));
    let guardian: GuardianSnapshot | null = null;
    let guardianWarning: string | null = null;

    if (input.vrActive && this.settings.guardianEnabled !== false) {
      if (!this.guardianStarted) {
        this.guardian.start();
        this.guardianStarted = true;
      }
      guardian = this.guardian.update({ yawDegrees: input.yawDegrees, deltaSeconds });
      const events = this.guardian.drainEvents();
      if (events.length) guardianWarning = events[events.length - 1];
    } else if (this.guardianStarted) {
      // Leaving VR keeps the budget but stops the monitoring until the viewer is on again.
      this.guardian.stop();
      this.guardianStarted = false;
    }

    // The vignette only matters in VR: on the flat screen it would just darken the phone.
    const vignette = input.vrActive
      ? vignetteForRate(this.settings.vignetteComfort ?? DEFAULT_COMFORT.vignette, input.rotationDegPerSecond)
      : 0;

    this.lastRecommendation = this.governor.sample(input.frameTimeMs, {
      deviceMemoryGb: input.deviceMemoryGb,
      thermalLoad: input.thermalLoad,
    });

    return { guardian, vignette, performance: this.lastRecommendation, guardianWarning };
  }

  reset(): void {
    this.guardian.reset();
    this.guardian.stop();
    this.guardianStarted = false;
    this.governor.reset();
    this.lastRecommendation = null;
  }
}
