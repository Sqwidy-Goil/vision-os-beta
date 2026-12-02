import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  Group,
  LinearFilter,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Quaternion,
  Raycaster,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  Vector2,
  Vector3,
  VideoTexture,
  WebGLRenderer,
} from 'three';
import type { CameraSource, RearCamera } from '../core/camera';
import { orientCameraDimensions, viewportPointToNdc } from '../core/cameraPresentation';
import { getInterfacePalette } from '../core/theme';
import { uiSound } from '../core/uiSound';
import type { GamepadSummary } from '../core/deviceCapabilities';
import { GamepadMapper, type GamepadCommand, type GamepadControl, type GamepadDevice } from '../input/gamepad';
import type { HandTracker } from '../tracking/handTracking';
import type { MotionController } from '../core/motion';
import type { AppSettings, ApplicationDefinition, EnvironmentId, HandVisualPoint, ScanRecord, StoredFile, TextRequestOptions, WindowHitRegion, WindowMode, WindowState } from '../types';
import type { UniversalKeyboardManager } from '../input/keyboardManager';
import { EnvironmentRenderer } from './intelligence/environmentRenderer';
import { SpatialIntelligence } from './intelligence/spatialIntelligence';
import type { MotionSample, SpatialCapabilities, SpatialFrame } from './intelligence/types';
import { WindowManager } from './windowManager';
import type { ArmTracker } from '../tracking/armTracking';
import { HandInteractionController } from '../tracking/handInteraction';
import { HandGestureRecognizer, type GestureCommand } from '../tracking/handGestures';
import { mapCameraLandmarkToViewport } from '../tracking/handMapping';
import { SpatialInput } from './spatialInput';
import { SpatialHands } from './spatialHands';
import { SpatialNotification } from './spatialNotification';
import { StereoRenderer, undoLensDistortion } from './stereo';
import { QuestRuntime, type QuestFrameResult } from './questRuntime';
import { SpatialAudio } from './spatialAudio';
import { assignSlots, focusOpacity, layoutPoses, type LayoutId } from './layouts';
import { SpatialTaskbar, type TaskbarAction } from './taskbar';
import { SpatialWindow, type WindowHooks } from './window';
import { restoreWindowState } from './windowState';
import { avoidObservedObstacles, type OccupiedWindowPose } from './placement';
import { CompanionClient } from './companion/client';
import type { CompanionClientStatus } from './companion/types';
import { CameraAnalysisClient } from '../services/cameraAnalysis';

type SceneHooks = SpatialSceneOptions;

type HandVisualObservation = {
  id: number;
  handedness: string;
  landmarks: HandVisualPoint[];
  pinching: boolean;
};

type HandVisualFrame = {
  x: number;
  y: number;
  pinching: boolean;
  progress: number;
  cursor: boolean;
  hands: HandVisualObservation[];
  arms: HandVisualPoint[];
};

interface DragState {
  pointerId: number;
  window: SpatialWindow;
  action: WindowHitRegion['action'];
  start: Vector2;
  plane: Plane;
  offset: Vector3;
  startPosition: Vector3;
  startSize: { width: number; height: number };
  startRotation: { x: number; y: number };
  lastUpdate: number;
  startPinchDistance?: number;
  handPinchDistance?: number;
}

const BUILTIN_ENVIRONMENT_COLORS = {
  venice: { background: new Color('#121a20'), grid: 0xdde7ed },
  loft: { background: new Color('#17191d'), grid: 0xe5e9ef },
  camera: { background: new Color('#080b0e'), grid: 0xcfdae2 },
};

function environmentColors(id: EnvironmentId): { background: Color; grid: number } {
  if (id === 'venice' || id === 'loft' || id === 'camera') return BUILTIN_ENVIRONMENT_COLORS[id];
  return { background: new Color('#111418'), grid: 0xdde5eb };
}

const PANORAMA_URLS = {
  venice: `${import.meta.env.BASE_URL}environments/venice-360.jpg`,
  loft: `${import.meta.env.BASE_URL}environments/loft-360.jpg`,
};

const CAMERA_BACKGROUND_VERTEX = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const CAMERA_BACKGROUND_FRAGMENT = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D tVideo;
  uniform vec2 sourceSize;
  uniform vec2 viewportSize;
  uniform float sourceAngle;

  void main() {
    float cosine = cos(sourceAngle);
    float sine = sin(sourceAngle);
    vec2 orientedSize = vec2(
      abs(cosine) * sourceSize.x + abs(sine) * sourceSize.y,
      abs(sine) * sourceSize.x + abs(cosine) * sourceSize.y
    );
    float scale = max(viewportSize.x / orientedSize.x, viewportSize.y / orientedSize.y);
    vec2 renderedSize = orientedSize * scale;
    vec2 offset = (viewportSize - renderedSize) * 0.5;
    vec2 screenPoint = vec2(vUv.x, 1.0 - vUv.y) * viewportSize;
    vec2 point = (screenPoint - offset) / renderedSize;
    if (point.x < 0.0 || point.x > 1.0 || point.y < 0.0 || point.y > 1.0) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    vec2 centered = point - 0.5;
    vec2 sourcePoint = vec2(
      cosine * centered.x + sine * centered.y,
      -sine * centered.x + cosine * centered.y
    ) + 0.5;
    gl_FragColor = sRGBTransferEOTF(texture2D(tVideo, vec2(sourcePoint.x, 1.0 - sourcePoint.y)));
    #include <colorspace_fragment>
  }
`;

export interface SpatialSceneOptions {
  getDefinition: (id: string) => ApplicationDefinition | undefined;
  getApplications: () => ApplicationDefinition[];
  openApp: (appId: string) => void;
  openSharedFile: (appId: 'photos' | 'video', file: StoredFile) => void;
  setVrActive: (active: boolean) => void;
  showControlsGuide: () => void;
  toggleKeyboard: () => void;
  keyboard: UniversalKeyboardManager;
  setSpatialMode: (mode: AppSettings['spatialMode']) => Promise<void>;
  onSpatialFrame: (frame: SpatialFrame) => void;
  onWindowsChanged: (windows: WindowState[]) => void;
  onHandFrame: (frame: HandVisualFrame | null) => void;
  activateDomElement: (x: number, y: number) => boolean;
  gamepadDomInput?: (control: GamepadControl) => boolean;
  gamepadCommand?: (command: GamepadCommand) => void;
  isDomModalOpen?: () => boolean;
  onGamepadsChanged?: (gamepads: GamepadSummary[]) => void;
  requestDeviceAccess?: () => Promise<void>;
  getDeviceStatus?: () => string;
  getPanoramaUrl: (id: EnvironmentId) => string | undefined;
  ensurePanoramaUrl?: (id: EnvironmentId) => Promise<string | undefined>;
  releasePanoramaUrls?: () => void;
  armTracker: ArmTracker;
  rearCamera: RearCamera;
  getHandCamera: () => CameraSource;
  handTracker: HandTracker;
  notify: (message: string) => void;
  pickFiles: (accept: string, multiple: boolean) => Promise<File[]>;
  requestUrl: (current: string) => Promise<string | null>;
  requestText: (options: TextRequestOptions) => Promise<string | null>;
  requestConfirm: (message: string) => Promise<boolean>;
  confirm: (message: string) => Promise<boolean>;
  getSettings: () => AppSettings;
  updateSettings: (settings: Partial<AppSettings>) => void;
  toggleHandControls: () => Promise<void>;
  recalibrate: () => void;
  setEnvironment: (environment: EnvironmentId) => void;
  focusWindow: (id: string) => void;
  closeWindow: (id: string) => void;
  listWindows: () => WindowState[];
  arrangeWindows: () => void;
  toggleWindowPin: (id: string) => void;
  pinFocusedWindow: () => void;
  showScan: (record: ScanRecord) => void;
}

export class SpatialScene {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(58, 1, 0.05, 120);
  readonly windows = new Map<string, SpatialWindow>();
  readonly stereo: StereoRenderer;

  private readonly environment = new Group();
  private readonly scanGroup = new Group();
  private readonly textureLoader = new TextureLoader();
  private panorama: Mesh<SphereGeometry, MeshBasicMaterial> | null = null;
  private environmentTexture: Texture | null = null;
  private readonly cameraBackgroundScene = new Scene();
  private readonly cameraBackgroundCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly cameraBackgroundMaterial = new ShaderMaterial({
    vertexShader: CAMERA_BACKGROUND_VERTEX,
    fragmentShader: CAMERA_BACKGROUND_FRAGMENT,
    uniforms: {
      tVideo: { value: null as Texture | null },
      sourceSize: { value: new Vector2(1, 1) },
      viewportSize: { value: new Vector2(1, 1) },
      sourceAngle: { value: 0 },
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private environmentGeneration = 0;
  private cameraEnvironmentReady = false;
  private cameraBackgroundKey = '';
  private handEnvironmentDrag: { x: number; y: number; rotationX: number; rotationY: number } | null = null;
  private handLookDrag: { x: number; y: number; yaw: number; pitch: number } | null = null;
  private readonly handOverlayScene = new Scene();
  private readonly raycaster = new Raycaster();
  private readonly pointerNdc = new Vector2();
  private readonly pointerNdcRight = new Vector2();
  private readonly pointers = new Map<number, Vector2>();
  private readonly taskbar: SpatialTaskbar;
  private readonly windowManager: WindowManager;
  private readonly intelligence = new SpatialIntelligence();
  private readonly companionClient: CompanionClient;
  private readonly environmentRenderer = new EnvironmentRenderer();
  private readonly cameraAnalysis: CameraAnalysisClient;
  private videoTexture: VideoTexture | null = null;
  private stopCameraFrameListener: (() => void) | null = null;
  private latestSpatialFrame: SpatialFrame | null = null;
  private lastSpatialFrameIngest = 0;
  private readonly spatialInput = new SpatialInput();
  private readonly spatialHands: SpatialHands;
  private readonly spatialNotification = new SpatialNotification();
  private readonly viewTarget = new Quaternion();
  private readonly headQuaternion = new Quaternion();
  private readonly identityQuaternion = new Quaternion();
  private readonly manualQuaternion = new Quaternion();
  private readonly manualEuler = new Euler();
  private readonly clock = new (class {
    private previous = performance.now();
    getDelta(): number {
      const now = performance.now();
      const delta = (now - this.previous) / 1000;
      this.previous = now;
      return Math.min(delta, 0.05);
    }
  })();
  private drag: DragState | null = null;
  private contentPointer: { pointerId: number; window: SpatialWindow; region: WindowHitRegion; x: number; y: number; lastY: number; moved: boolean } | null = null;
  private handScroll: { window: SpatialWindow; region: WindowHitRegion; contentX: number; contentY: number; y: number; lastY: number; moved: boolean } | null = null;
  private handDragging = false;
  private twoHandResizing = false;
  private suppressHandActivation = false;
  private readonly smoothedHands = new Map<number, { landmarks: HandVisualPoint[]; lastUpdate: number }>();
  private readonly handInteractions = new Map<number, HandInteractionController>();
  /** Turns bare-hand motion into flicks, fist scrolls, two-hand zoom and pan. */
  private readonly handGestures = new HandGestureRecognizer();
  /** True while the palm-stop gesture has paused hand navigation. */
  private handNavigationPaused = false;
  /** Extra scale applied to windows by the two-hand zoom gesture. */
  private gestureScale = 1;
  private primaryHandId: number | null = null;
  private lastHandSequence = -1;
  private lastHandObservationAt = 0;
  private handVisualFrame: HandVisualFrame | null = null;
  private lookPointer: { id: number; x: number; y: number; yaw: number; pitch: number } | null = null;
  private readonly gamepad = new GamepadMapper(() => {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return [];
    try {
      return navigator.getGamepads() as Array<GamepadDevice | null>;
    } catch {
      return [];
    }
  });
  private gamepadEngaged = false;
  private yaw = 0;
  private pitch = 0;
  private animationFrame = 0;
  private spatialAnalysisTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private vrActive = false;
  private vrFade = 1;
  private lastStatusMinute = -1;
  private systemClock = '';
  private systemBattery: string | null = null;
  private pixelRatio = 1;
  private maxPixelRatio = 1;
  private readonly quest = new QuestRuntime();
  private questFrame: QuestFrameResult | null = null;
  private lastQuestYaw = 0;
  private lastGuardianWarningAt = 0;
  private vignetteOverlay: HTMLDivElement | null = null;
  private readonly spatialAudio = new SpatialAudio();
  private lastAudioTick = 0;
  private lastAudioPan = 0;
  private audioListenerKey = '';
  private fpsElapsed = 0;
  private fpsFrames = 0;
  private hoveredWindow: SpatialWindow | null = null;
  private settings: AppSettings;
  private currentEnvironment: EnvironmentId;
  private lastRuntimeError = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly domLayer: HTMLElement,
    private readonly motion: MotionController,
    private readonly rearCamera: RearCamera,
    settings: AppSettings,
    private readonly hooks: SceneHooks,
  ) {
    this.settings = settings;
    this.currentEnvironment = settings.environment;
    this.spatialHands = new SpatialHands(undefined, (message) => this.hooks.notify(message));
    this.companionClient = new CompanionClient({
      intelligence: this.intelligence,
      getCompanionEnabled: () => this.settings.companionEnabled,
      onFallbackRequired: (reason) => {
        this.hooks.notify(`${reason} Relative camera fallback remains active; open windows were preserved.`);
        if (this.vrActive) this.spatialNotification.show('LiDAR disconnected • camera fallback active');
      },
    });
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = settings.environment === 'camera' ? NoToneMapping : ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = settings.environmentExposure;
    this.renderer.setClearColor(environmentColors(settings.environment).background);
    this.maxPixelRatio = Math.min(globalThis.devicePixelRatio || 1, settings.quality === 'high' ? 2 : 1.5);
    this.pixelRatio = settings.quality === 'low' ? 0.8 : this.maxPixelRatio;
    this.stereo = new StereoRenderer(this.renderer);
    this.cameraAnalysis = new CameraAnalysisClient((message) => this.hooks.notify(message));
    this.stopCameraFrameListener = rearCamera.addFrameListener(() => this.handleCameraFrame());
    this.windowManager = new WindowManager({
      createWindow: (state) => {
        const window = new SpatialWindow(state, this.hooks.getDefinition(state.appId)!, this.windowHooks(), this.domLayer);
        this.windows.set(state.id, window);
        this.scene.add(window.group);
        return window;
      },
      destroyWindow: (window) => {
        const spatialWindow = window as SpatialWindow;
        if (this.hoveredWindow === spatialWindow) this.clearHoveredWindow();
        this.windows.delete(spatialWindow.state.id);
        spatialWindow.destroy();
      },
      onChange: (states) => {
        const ids = new Set(states.map((state) => state.id));
        for (const id of this.windows.keys()) if (!ids.has(id)) this.windows.delete(id);
        this.hooks.onWindowsChanged(states);
      },
      getSettings: () => this.settings,
    });
    this.taskbar = new SpatialTaskbar({
      applications: hooks.getApplications(),
      getTransparency: () => this.settings.glassTransparency,
      getAccent: () => getInterfacePalette(this.settings.palette).accent,
      getSystemStatus: () => ({ clock: this.systemClock, battery: this.systemBattery }),
      mode: settings.taskbarMode,
      anchor: settings.taskbarAnchor,
    });
    this.observeBattery();
    hooks.keyboard.attach(this.scene);
    this.environmentRenderer.addTo(this.scene);
    this.intelligence.subscribe((frame) => {
      this.latestSpatialFrame = frame;
      this.environmentRenderer.setVisible(this.settings.showEnvironmentMap && frame.capabilities.activeMode !== 'off');
      this.environmentRenderer.update(frame);
      this.hooks.onSpatialFrame(frame);
    });
    this.scene.add(this.environment, this.scanGroup, this.taskbar.group, this.environmentRenderer.group, this.spatialInput.group, this.spatialNotification.group, this.spatialHands.group);
    const cameraBackground = new Mesh(new PlaneGeometry(2, 2), this.cameraBackgroundMaterial);
    cameraBackground.frustumCulled = false;
    this.cameraBackgroundScene.add(cameraBackground);
    this.buildEnvironment(settings.environment);
    domLayer.removeAttribute('aria-hidden');
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerUp);
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.preventContextMenu);
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.resize();
    this.applySettings(settings);
    this.animationFrame = requestAnimationFrame(this.animate);
    this.spatialAnalysisTimer = setInterval(() => this.ingestSpatialCamera(performance.now()), 100);
  }

  openApp(appId: string): SpatialWindow | null {
    const definition = this.hooks.getDefinition(appId);
    if (!definition) {
      this.hooks.notify(`Application ${appId} is not available.`);
      return null;
    }
    for (const existing of this.windows.values()) existing.instance.deactivate?.();
    const managed = this.windowManager.open(appId, definition.name);
    const window = managed as SpatialWindow;
    window.instance.activate?.();
    window.render(performance.now(), true);
    uiSound.play('open');
    this.hooks.notify(`${definition.name} opened.`);
    return window;
  }

  restoreWindows(states: unknown[]): void {
    const valid = states.filter((value) => {
      const state = restoreWindowState(value, this.windows.size);
      return Boolean(state && this.hooks.getDefinition(state.appId));
    });
    this.windowManager.restore(valid);
    const focused = this.listWindows()[0];
    if (focused) this.windows.get(focused.id)?.instance.activate?.();
  }

  closeWindow(id: string): void {
    const window = this.windows.get(id);
    if (!window) return;
    const name = window.definition.name;
    if (this.drag?.window === window || this.handScroll?.window === window || this.contentPointer?.window === window) this.finishHandDrag(false);
    if (this.drag?.window === window) this.endWindowDrag();
    this.contentPointer = null;
    window.instance.suspend?.();
    window.instance.deactivate?.();
    this.windowManager.close(id);
    uiSound.play('close');
    this.hooks.notify(`${name} closed.`);
  }

  focusWindow(id: string): void {
    const window = this.windows.get(id);
    if (!window) return;
    for (const existing of this.windows.values()) {
      if (existing !== window && !existing.state.minimized) existing.instance.deactivate?.();
    }
    window.instance.resume?.();
    this.windowManager.focus(id);
    window.instance.activate?.();
    this.canvas.setAttribute('aria-label', `${window.definition.name} focused. ${this.vrActive ? 'Use hand pointing and pinch to interact.' : 'Use Tab to reach window controls or point and click.'}`);
  }

  listWindows(): WindowState[] {
    return this.windowManager.list();
  }

  arrangeWindowsSurround(): void {
    if (!this.windowManager.arrange()) {
      this.hooks.notify(this.windows.size ? 'Release a window anchor before arranging the space.' : 'Open a window before arranging the space.');
      return;
    }
    let adjusted = false;
    const frame = this.latestSpatialFrame;
    if (frame?.capabilities.activeMode === 'full' && frame.pose.scale === 'metric' && frame.trackingState !== 'lost') {
      const occupied: OccupiedWindowPose[] = [];
      for (const state of this.windowManager.list()) {
        const pose = { position: state.position, quaternion: state.quaternion, size: state.size };
        const placed = avoidObservedObstacles(pose, frame.objects, frame.surfaces, frame.freeSpace, occupied);
        if (placed !== pose) {
          this.windowManager.setPose(state.id, placed);
          adjusted = true;
        }
        occupied.push({ position: placed.position, size: placed.size });
      }
    }
    this.hooks.notify(adjusted ? 'Windows arranged with observed metric obstacle and overlap avoidance.' : 'Windows arranged in a stable 6DOF arc.');
  }

  toggleWindowAnchor(id: string): boolean {
    const window = this.windows.get(id);
    if (!window) return false;
    window.group.updateMatrixWorld(true);
    const anchored = window.state.anchor === undefined;
    const worldPose = this.windowManager.worldPose(id);
    const changed = this.windowManager.setAnchor(id, anchored
      ? { id: `window:${id}`, kind: 'world', transform: worldPose ?? window.group, confidence: 1 }
      : null);
    if (changed) this.hooks.notify(`${window.definition.name} ${anchored ? 'anchored at its current world pose' : 'released from its anchor'}.`);
    return anchored && changed;
  }

  moveWindowDepth(id: string, delta: number): boolean {
    if (!Number.isFinite(delta) || !this.windowManager.beginManipulation(id, 'depth')) return false;
    const changed = this.windowManager.applyManipulation({ depth: delta });
    this.windowManager.endManipulation();
    return changed;
  }

  private minimizeWindow(id: string): boolean {
    const window = this.windows.get(id);
    if (!window) return false;
    window.instance.deactivate?.();
    return this.windowManager.setMinimized(id, true);
  }

  setFocusedWindowMode(mode: WindowMode): boolean {
    const window = [...this.windows.values()]
      .filter((candidate) => !candidate.state.minimized)
      .sort((a, b) => b.state.z - a.state.z)[0];
    if (!window) {
      this.hooks.notify('Open or focus a window before changing its positioning mode.');
      return false;
    }
    const changed = this.windowManager.setPositioning(window.state.id, mode);
    if (changed) this.hooks.notify(`${window.definition.name}: ${mode} positioning.`);
    return changed;
  }

  private cycleFocusedWindowMode(): void {
    const window = [...this.windows.values()]
      .filter((candidate) => !candidate.state.minimized)
      .sort((a, b) => b.state.z - a.state.z)[0];
    if (!window) {
      this.hooks.notify('Open or focus a window before changing its positioning mode.');
      return;
    }
    const mode = this.cycleWindowMode(window.state.id);
    if (mode) this.hooks.notify(`${window.definition.name}: ${mode} positioning.`);
  }

  private cycleWindowMode(id: string): WindowState['mode'] | undefined {
    const window = this.windows.get(id);
    if (!window) return undefined;
    const modes = ['world', 'head', 'individual'] as const;
    const mode = modes[(modes.indexOf(window.state.mode) + 1) % modes.length];
    return this.windowManager.setPositioning(id, mode) ? mode : undefined;
  }

  private rollWindow(id: string, delta: number): boolean {
    if (!Number.isFinite(delta) || !this.windowManager.beginManipulation(id, 'rotate')) return false;
    const changed = this.windowManager.applyManipulation({ roll: delta, dt: 1 / 30 });
    this.windowManager.endManipulation();
    return changed;
  }

  toggleWindowPin(id: string): boolean {
    return this.toggleWindowAnchor(id);
  }

  toggleFocusedWindowPin(): void {
    this.toggleFocusedWindowAnchor();
  }

  toggleFocusedWindowAnchor(): void {
    const window = [...this.windows.values()].sort((a, b) => b.state.z - a.state.z)[0];
    if (window) this.toggleWindowAnchor(window.state.id);
    else this.hooks.notify('Open or focus a window before anchoring it.');
  }

  refreshEnvironment(): void {
    if (this.currentEnvironment.startsWith('custom:')) this.buildEnvironment(this.currentEnvironment);
  }

  setEnvironment(environment: EnvironmentId): void {
    if (this.currentEnvironment === environment) return;
    this.currentEnvironment = environment;
    this.settings.environment = environment;
    this.renderer.toneMapping = environment === 'camera' ? NoToneMapping : ACESFilmicToneMapping;
    this.stereo.setSettings(this.settings.ipd, this.settings.fov, this.settings.distortion);
    this.buildEnvironment(environment);
    this.hooks.notify(`Environment changed to ${environment}.`);
  }

  applySettings(settings: AppSettings): void {
    const environmentChanged = settings.environment !== this.currentEnvironment;
    const taskbarPlacementChanged = settings.taskbarMode !== this.settings.taskbarMode
      || JSON.stringify(settings.taskbarAnchor) !== JSON.stringify(this.settings.taskbarAnchor);
    this.settings = settings;
    uiSound.configure(settings);
    this.companionClient.setEnabled(settings.companionEnabled);
    this.motion.sensitivity = settings.motionSensitivity;
    this.quest.configure({
      viewerProfile: settings.viewerProfile,
      guardianEnabled: settings.guardianEnabled,
      guardianConeDegrees: settings.guardianConeDegrees,
      turnMode: settings.turnMode,
      snapDegrees: settings.snapDegrees,
      vignetteComfort: settings.vignetteComfort,
      horizonLock: settings.horizonLock,
      motionGain: settings.motionGain,
      stereoComfort: settings.stereoComfort,
    });
    const eye = this.quest.eyeGeometry(this.stereo.leftCamera.aspect || 1.6);
    // The viewer profile owns the lens geometry; the manual ipd/fov/distortion sliders still
    // win when the user has tuned them, so nothing they set before is lost.
    this.stereo.setSettings(
      settings.viewerProfile && settings.viewerProfile !== 'custom' ? eye.ipd : settings.ipd,
      settings.viewerProfile && settings.viewerProfile !== 'custom' ? eye.fov : settings.fov,
      settings.viewerProfile && settings.viewerProfile !== 'custom' ? eye.distortion : settings.distortion,
    );
    this.renderer.toneMapping = settings.environment === 'camera' ? NoToneMapping : ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = settings.environmentExposure;
    this.handInteractions.forEach((interaction) => interaction.configure({ dwellTime: settings.dwellTime, movementThreshold: 20 }));
    this.spatialHands.setColor(settings.handColor);
    this.spatialHands.setVisible(settings.showHandModel !== false);
    this.taskbar.setGlassTransparency();
    this.taskbar.setInterfacePalette();
    if (taskbarPlacementChanged) {
      this.taskbar.setMode(settings.taskbarMode);
      if (settings.taskbarMode === 'world' && settings.taskbarAnchor) this.taskbar.captureWorldAnchor(settings.taskbarAnchor);
    }
    this.environmentRenderer.setVisible(settings.showEnvironmentMap && settings.spatialMode !== 'off');
    for (const window of this.windows.values()) {
      window.setGlassTransparency(settings.glassTransparency);
      window.setInterfacePalette(settings.palette);
    }
    const interfaceAccent = getInterfacePalette(settings.palette).accent;
    this.hooks.keyboard.keyboard.setInterfacePalette();
    this.spatialInput.setInterfacePalette(interfaceAccent);
    this.spatialNotification.setInterfacePalette(interfaceAccent);
    if (environmentChanged) this.setEnvironment(settings.environment);
    this.maxPixelRatio = Math.min(globalThis.devicePixelRatio || 1, settings.quality === 'high' ? 2 : 1.5);
    const desired = settings.quality === 'low' ? 0.8 : settings.quality === 'high' ? this.maxPixelRatio : Math.min(this.pixelRatio, this.maxPixelRatio);
    this.setPixelRatio(desired);
  }

  setVrActive(active: boolean): void {
    this.vrActive = active;
    this.vrFade = active ? 0 : 1;
    this.stereo.setFade(this.vrFade);
    this.gamepad.resetInput();
    this.gamepadEngaged = false;
    this.finishHandDrag(false);
    this.endWindowDrag();
    this.windowManager.setWorldLock(active);
    this.contentPointer = null;
    this.lookPointer = null;
    this.pointers.clear();
    this.handInteractions.forEach((interaction) => interaction.reset());
    this.primaryHandId = null;
    this.lastHandSequence = -1;
    this.lastHandObservationAt = 0;
    this.smoothedHands.clear();
    this.emitHandFrame(null);
    if (active) {
      this.yaw = 0;
      this.pitch = 0;
      this.handOverlayScene.add(this.spatialHands.group);
      this.taskbar.setMode('follow');
      this.taskbar.setVisible(true);
      this.taskbar.resetNavigation();
      this.taskbar.recenter(this.camera.quaternion, this.settings.vrDistance / 6, this.camera.position);
      if (![...this.windows.values()].some((window) => !window.state.minimized)) this.openOrFocusApp('app-library');
    } else {
      this.scene.add(this.spatialHands.group);
      this.taskbar.setVisible(false);
      this.spatialInput.close();
      this.hooks.keyboard.close(false);
      this.spatialNotification.hide();
      this.spatialHands.hide();
      this.clearHoveredWindow();
      this.taskbar.hover(-1, -1);
      this.spatialInput.clearHover();
    }
    // Two eyes at once double the fill cost, so VR enters at the governor's pixel ratio rather
    // than the flat-screen one; the governor then tunes it from real frame times.
    const vrRatio = Math.min(this.pixelRatio, 1.05, this.questFrame?.performance.pixelRatio ?? 1);
    this.setPixelRatio(active ? vrRatio : this.settings.quality === 'low' ? 0.8 : this.maxPixelRatio);
    this.resize();
    const focused = this.listWindows()[0];
    const focusedName = this.windows.get(focused?.id ?? '')?.definition.name;
    this.canvas.setAttribute('aria-label', focusedName
      ? `${focusedName} focused. ${active ? 'Use hand pointing and pinch to interact.' : 'Use Tab to reach window controls or point and click.'}`
      : active ? 'Cardboard VR workspace controlled only by hands' : 'Interactive 3D spatial workspace');
  }

  isVrActive(): boolean {
    return this.vrActive;
  }

  setSpatialMode(mode: AppSettings['spatialMode'], cameraAvailable?: boolean): Promise<SpatialCapabilities> {
    return this.intelligence.setMode(mode, cameraAvailable);
  }

  ingestMotion(sample: MotionSample): void {
    this.intelligence.ingestMotion(sample);
  }

  getSpatialFrame(): SpatialFrame {
    return this.intelligence.readLatest();
  }

  getCompanionStatus(): CompanionClientStatus {
    return this.companionClient.getStatus();
  }

  async connectCompanion(endpoint: string): Promise<void> {
    if (!this.settings.companionEnabled) throw new Error('Enable the external LiDAR companion before connecting.');
    await this.companionClient.connect({
      url: endpoint,
      authorizePairing: (request) => this.requestConfirm(
        `Authorize ${request.device.name}${request.device.model ? ` (${request.device.model})` : ''} for local spatial data? Key ${request.keyFingerprint}. Only this paired device may connect.`,
      ),
    });
  }

  disconnectCompanion(): void {
    this.companionClient.disconnect();
  }

  showSpatialNotification(message: string): void {
    if (this.vrActive) this.spatialNotification.show(message);
  }

  handlePhysicalKey(event: KeyboardEvent): boolean {
    if (this.vrActive) return false;
    return this.hooks.keyboard.physicalKey(event);
  }

  private updateGamepad(delta: number): void {
    const frame = this.gamepad.update(delta);
    if (frame.connectionChanged) {
      this.hooks.onGamepadsChanged?.(frame.gamepads);
        if (frame.gamepad) {
        uiSound.play('connect');
        const mappingNote = frame.gamepad.mapping === 'standard' ? '' : ' — non-standard mapping; automatic controls require a standard-mapping controller';
        this.hooks.notify(`Controller connected: ${frame.gamepad.id}${mappingNote}`);
      }
    }
    this.gamepadEngaged = false;
    if (!frame.gamepad) return;
    if (this.vrActive) {
      const dismissPressed = frame.pressed.includes('b') || frame.pressed.includes('back');
      if (dismissPressed && this.spatialInput.isOpen) this.hooks.gamepadCommand?.('back');
      return;
    }
    this.gamepadEngaged = frame.held.length > 0 || Math.abs(frame.moveX) + Math.abs(frame.moveY) + Math.abs(frame.lookX) + Math.abs(frame.lookY) > 0.01;

    const commands: Partial<Record<GamepadControl, GamepadCommand>> = {
      b: 'back', x: 'keyboard', y: 'launcher', start: 'settings', back: 'back',
      ls: 'windows', rs: 'environment', home: 'guide',
    };
    const domModalOpen = this.hooks.isDomModalOpen?.() ?? false;
    let commandHandled = false;
    let windowNavigationHandled = false;
    for (const control of frame.pressed) {
      if (this.spatialInput.isOpen && control !== 'b' && control !== 'back') continue;
      if (domModalOpen && control !== 'b' && control !== 'back') continue;
      const command = commands[control];
      if (command) {
        if (commandHandled) continue;
        this.hooks.gamepadCommand?.(command);
        commandHandled = true;
        continue;
      }
      if (control === 'lb' || control === 'rb') {
        if (commandHandled || windowNavigationHandled) continue;
        this.cycleWindowFocus(control === 'lb' ? -1 : 1);
        windowNavigationHandled = true;
        continue;
      }
      if (control === 'lt' || control === 'rt') {
        if (commandHandled || windowNavigationHandled) continue;
        const focused = this.listWindows()[0];
        if (focused && this.moveWindowDepth(focused.id, control === 'lt' ? -0.35 : 0.35)) uiSound.play('move');
        windowNavigationHandled = true;
      }
    }

    if (!commandHandled && !windowNavigationHandled) {
      for (const control of frame.pressed) this.hooks.gamepadDomInput?.(control);
    }
  }

  private cycleWindowFocus(direction: number): void {
    const windows = [...this.windows.values()].filter((window) => !window.state.minimized);
    if (!windows.length) return;
    const currentId = this.listWindows()[0]?.id;
    const index = windows.findIndex((window) => window.state.id === currentId);
    const next = windows[(index + direction + windows.length) % windows.length];
    this.focusWindow(next.state.id);
    this.hooks.notify(`${next.definition.name} focused.`);
    uiSound.play('move');
  }

  openOrFocusApp(appId: string): SpatialWindow | null {
    const existing = [...this.windows.values()].find((window) => window.state.appId === appId);
    if (existing) {
      this.focusWindow(existing.state.id);
      uiSound.play('tap');
      return existing;
    }
    return this.openApp(appId);
  }

  private windowHooks(): WindowHooks {
    return {
      rearCamera: this.rearCamera,
      handTracker: this.hooks.handTracker,
      notify: this.hooks.notify,
      pickFiles: this.hooks.pickFiles,
      requestUrl: (current) => this.requestUrl(current),
      requestText: (options) => this.requestText(options),
      requestConfirm: (message) => this.requestConfirm(message),
      openSharedFile: (appId, file) => this.hooks.openSharedFile(appId, file),
      openApp: (appId) => this.openOrFocusApp(appId),
      isVrActive: () => this.vrActive,
      confirm: this.hooks.confirm,
      getSettings: () => this.settings,
      updateSettings: this.hooks.updateSettings,
      toggleHandControls: () => this.hooks.toggleHandControls(),
      recalibrate: () => this.recalibrate(),
      setEnvironment: (environment) => this.hooks.setEnvironment(environment),
      focusWindow: (id) => this.focusWindow(id),
      closeWindow: (id) => this.closeWindow(id),
      listWindows: () => this.listWindows(),
      arrangeWindows: () => this.arrangeWindowsSurround(),
      toggleWindowPin: (id) => this.toggleWindowPin(id),
      toggleWindowAnchor: (id) => this.toggleWindowAnchor(id),
      moveWindowDepth: (id, delta) => this.moveWindowDepth(id, delta),
      pinFocusedWindow: () => this.toggleFocusedWindowPin(),
      getCompanionStatus: () => this.getCompanionStatus(),
      connectCompanion: (endpoint) => this.connectCompanion(endpoint),
      disconnectCompanion: () => this.disconnectCompanion(),
      requestDeviceAccess: () => this.hooks.requestDeviceAccess?.() ?? Promise.resolve(),
      getDeviceStatus: () => this.hooks.getDeviceStatus?.() ?? 'Device support unavailable',
      showScan: (record) => this.showScan(record),
      controls: {
        minimize: (id) => this.minimizeWindow(id),
        toggleMaximize: (id) => this.windowManager.toggleMaximize(id),
        cycleMode: (id) => this.cycleWindowMode(id),
        toggleAnchor: (id) => this.toggleWindowAnchor(id),
        moveDepth: (id, delta) => this.moveWindowDepth(id, delta),
        setPose: (id, pose) => this.windowManager.setPose(id, pose),
        roll: (id, delta) => this.rollWindow(id, delta),
      },
    };
  }

  private requestUrl(current: string): Promise<string | null> {
    if (!this.vrActive) return this.hooks.requestUrl(current);
    return this.requestText({ title: 'Open a website', value: current, placeholder: 'https://example.com', submitLabel: 'Open' });
  }

  private requestText(options: TextRequestOptions): Promise<string | null> {
    if (!this.vrActive) return this.hooks.requestText(options);
    if (options.mode === 'information' || options.mode === 'confirm') {
      this.hooks.keyboard.close(false);
      this.spatialInput.group.visible = true;
      return this.spatialInput.requestText(options);
    }
    this.spatialInput.close();
    this.spatialInput.group.visible = false;
    this.finishHandDrag(false);
    return this.hooks.keyboard.open(options);
  }

  private requestConfirm(message: string): Promise<boolean> {
    if (!this.vrActive) return this.hooks.confirm(message);
    this.hooks.keyboard.close(false);
    this.spatialInput.group.visible = true;
    return this.spatialInput.requestConfirm(message);
  }

  private activateTaskbarAction(action: TaskbarAction): void {
    if (action.type === 'section') {
      if (action.section === 'apps' || action.section === 'main') {
        this.taskbar.resetNavigation();
        this.openOrFocusApp('app-library');
      }
      return;
    }
    if (action.type === 'app') {
      this.openOrFocusApp(action.appId);
      return;
    }
    uiSound.play(action.command === 'exit' || action.command === 'hide' ? 'close' : action.command === 'show' || action.command === 'follow' || action.command === 'anchor' ? 'toggle' : 'tap');
    switch (action.command) {
      case 'exit': this.hooks.setVrActive(false); break;
      case 'keyboard': void this.showSpatialKeyboard(); break;
      case 'hands': void this.hooks.toggleHandControls(); break;
      case 'guide': void this.showSpatialGuide(); break;
      case 'settings': this.openOrFocusApp('settings'); break;
      case 'pin': this.toggleFocusedWindowPin(); break;
      case 'anchor': this.taskbar.setMode('world'); this.persistTaskbarAnchor(); break;
      case 'follow': this.taskbar.setMode('follow'); this.persistTaskbarAnchor(); break;
      case 'reposition': this.repositionTaskbar(); break;
      case 'mode-cycle': this.cycleFocusedWindowMode(); break;
      case 'hide':
        if (this.vrActive) this.hooks.notify('The taskbar stays visible in VR so hand navigation remains available.');
        else this.taskbar.setVisible(false);
        break;
      case 'show': this.taskbar.setVisible(this.vrActive); break;
      case 'arrange': this.arrangeWindowsSurround(); break;
      case 'recalibrate': this.recalibrate(); break;
    }
  }

  showSpatialKeyboard(): void {
    const focused = [...this.windows.values()]
      .filter((window) => !window.state.minimized)
      .sort((a, b) => b.state.z - a.state.z)[0];
    if (focused?.openKeyboard()) return;
    void this.hooks.keyboard.open({
      title: 'Spatial keyboard',
      value: '',
      placeholder: 'No compatible field is selected. Open Internet, YouTube, Notes, or AI and choose Keyboard to type into that app.',
      submitLabel: 'Done',
    });
  }

  dismissSpatialPrompt(): boolean {
    if (!this.spatialInput.isOpen) return false;
    this.spatialInput.close();
    return true;
  }

  showSpatialGuide(): void {
    const guide = [
      'PINCH: point at a taskbar item, button, or field and pinch.',
      'LOOK: pinch empty space and move your hand to turn your view; release to stop.',
      'DRAG: pinch a title bar, rotate handle, or resize corner and keep holding.',
      'RESIZE: bring two pinched hands over a window and spread them.',
      'SCROLL: hold in long content and move your hand vertically.',
      'WORLD: use Follow or World Anchored taskbar controls; camera position is relative unless a calibrated companion is connected.',
      'KEYBOARD: French AZERTY is the default; select a real text field or open a scratch keyboard. Use the 123 key for direct digits and decimals.',
      'HAND-ONLY VR: touch, mouse, keyboard shortcuts and controllers do not navigate the headset view.',
      'DEVICES: Web Bluetooth opens a chooser where supported. Wi-Fi scanning or joining cannot be authorized by a browser; pair controllers in system settings.',
      'LIMITS: websites and YouTube video pixels may block cross-origin embedding.',
      'PRIVACY: keys stay in this browser; camera frames and files stay on this device.',
    ].join('\n');
    void this.requestText({ title: 'Controls & commands', value: guide, placeholder: 'VR controls', submitLabel: 'Done', cancelLabel: 'Close', mode: 'information' });
  }

  repositionTaskbar(): void {
    this.taskbar.recenter(this.camera.quaternion, this.settings.vrDistance / 6, this.camera.position);
    this.persistTaskbarAnchor();
    this.hooks.notify('Taskbar positioned in front of you.');
  }

  recalibrate(): void {
    this.yaw = 0;
    this.pitch = 0;
    this.motion.calibrate();
    if (this.vrActive && this.taskbar.getMode() === 'follow') this.taskbar.recenter(this.camera.quaternion, this.settings.vrDistance / 6, this.camera.position);
  }

  private persistTaskbarAnchor(): void {
    this.hooks.updateSettings({ taskbarMode: this.taskbar.getMode(), taskbarAnchor: this.taskbar.getAnchor() ?? undefined });
  }

  showScan(record: ScanRecord): void {
    this.clearScan();
    const positions = new Float32Array(record.points.length * 3);
    const colors = new Float32Array(record.points.length * 3);
    const color = new Color();
    record.points.forEach((point, index) => {
      positions[index * 3] = point.x;
      positions[index * 3 + 1] = point.y;
      positions[index * 3 + 2] = point.z;
      color.setHSL(0.5 + point.intensity * 0.18, 0.85, 0.45 + point.intensity * 0.25);
      colors[index * 3] = color.r;
      colors[index * 3 + 1] = color.g;
      colors[index * 3 + 2] = color.b;
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
    const material = new PointsMaterial({ size: 0.035, vertexColors: true, transparent: true, opacity: 0.9, blending: AdditiveBlending, depthWrite: false });
    const points = new Points(geometry, material);
    points.position.set(0, -0.2, -7);
    this.scanGroup.add(points);
    this.hooks.notify(`Displaying ${record.pointCount.toLocaleString()} estimated scan points.`);
  }

  clearScan(): void {
    for (const child of [...this.scanGroup.children]) {
      if (child instanceof Points) {
        child.geometry.dispose();
        (child.material as PointsMaterial).dispose();
      }
      child.removeFromParent();
    }
  }

  resize = (): void => {
    const width = this.canvas.clientWidth || globalThis.innerWidth;
    const height = this.canvas.clientHeight || globalThis.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.stereo.resize(width, height, this.pixelRatio);
    this.updateCameraBackground();
  };

  dispose(): void {
    this.disposed = true;
    this.quest.reset();
    this.spatialAudio.setMuted(true);
    this.vignetteOverlay?.remove();
    this.vignetteOverlay = null;
    cancelAnimationFrame(this.animationFrame);
    if (this.spatialAnalysisTimer !== null) clearInterval(this.spatialAnalysisTimer);
    this.spatialAnalysisTimer = null;
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerUp);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.canvas.removeEventListener('contextmenu', this.preventContextMenu);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.stopCameraFrameListener?.();
    this.cameraAnalysis.dispose();
    this.environmentGeneration += 1;
    if (this.environmentTexture !== this.videoTexture) this.environmentTexture?.dispose();
    this.environmentTexture = null;
    this.videoTexture?.dispose();
    this.videoTexture = null;
    for (const state of this.windowManager.list()) {
      const window = this.windows.get(state.id);
      window?.instance.suspend?.();
      window?.instance.deactivate?.();
      this.windowManager.close(state.id);
    }
    this.windows.clear();
    this.companionClient.dispose();
    this.intelligence.dispose();
    this.environmentRenderer.dispose();
    this.hooks.keyboard.destroy();
    this.clearScan();
    this.taskbar.destroy();
    this.spatialInput.destroy();
    this.spatialNotification.destroy();
    this.spatialHands.destroy();
    this.cameraBackgroundMaterial.dispose();
    this.cameraBackgroundScene.traverse((object) => {
      if (object instanceof Mesh) object.geometry.dispose();
    });
    this.stereo.dispose();
    this.renderer.dispose();
  }

  private effectiveMaxPixelRatio(): number {
    return this.vrActive ? Math.min(this.maxPixelRatio, 1.05) : this.maxPixelRatio;
  }

  private setPixelRatio(ratio: number): void {
    this.pixelRatio = MathUtils.clamp(ratio, 0.65, this.effectiveMaxPixelRatio());
    this.resize();
  }

  private emitWindowsChanged(): void {
    this.hooks.onWindowsChanged(this.listWindows());
  }

  private buildEnvironment(environment: EnvironmentId): void {
    const generation = ++this.environmentGeneration;
    if (this.environmentTexture !== this.videoTexture) this.environmentTexture?.dispose();
    this.environmentTexture = null;
    this.cameraBackgroundMaterial.uniforms.tVideo.value = null;
    this.panorama = null;
    this.cameraEnvironmentReady = false;
    this.cameraBackgroundKey = '';
    this.environment.rotation.set(0, 0, 0);
    this.environment.traverse((object) => {
      if (object instanceof Mesh || object instanceof Points) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => material.dispose());
      }
    });
    this.environment.clear();
    const colors = environmentColors(environment);
    this.scene.background = environment === 'camera' ? null : colors.background;
    this.scene.fog = null;
    this.renderer.setClearColor(colors.background);
    if (!environment.startsWith('custom:')) this.hooks.releasePanoramaUrls?.();

    if (environment === 'camera') {
      this.ensureVideoTexture();
      this.environmentTexture = this.videoTexture;
      this.cameraEnvironmentReady = this.videoTexture !== null;
      this.cameraBackgroundMaterial.uniforms.tVideo.value = this.videoTexture;
      if (this.cameraEnvironmentReady) this.updateCameraBackground();
      return;
    }

    const loadPanorama = (url: string): void => {
      this.textureLoader.load(url, (texture) => {
        if (generation !== this.environmentGeneration || this.currentEnvironment !== environment) {
          texture.dispose();
          return;
        }
        this.environmentTexture = texture;
        this.addPanorama(texture);
      }, undefined, () => {
        if (generation === this.environmentGeneration) this.hooks.notify('Could not load this 360 panorama.');
      });
    };

    if (environment.startsWith('custom:')) {
      const cached = this.hooks.getPanoramaUrl(environment);
      if (cached) {
        loadPanorama(cached);
        return;
      }
      if (!this.hooks.ensurePanoramaUrl) {
        this.hooks.notify('This panorama is not available on this device.');
        return;
      }
      void this.hooks.ensurePanoramaUrl(environment).then((url) => {
        if (generation !== this.environmentGeneration || this.currentEnvironment !== environment) return;
        if (url) loadPanorama(url);
        else this.hooks.notify('This panorama is not available on this device.');
      }).catch(() => {
        if (generation === this.environmentGeneration) this.hooks.notify('Could not load this 360 panorama.');
      });
      return;
    }

    const url = environment === 'venice' || environment === 'loft' ? PANORAMA_URLS[environment] : undefined;
    if (url) loadPanorama(url);
  }

  private addPanorama(texture: Texture): void {
    texture.colorSpace = SRGBColorSpace;
    texture.minFilter = LinearFilter;
    texture.magFilter = LinearFilter;
    texture.generateMipmaps = false;
    texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    texture.needsUpdate = true;
    const panorama = new Mesh(
      new SphereGeometry(45, 64, 32),
      new MeshBasicMaterial({ map: texture, side: BackSide, fog: false, toneMapped: false }),
    );
    panorama.rotation.y = this.currentEnvironment === 'loft' ? Math.PI : 0;
    this.environment.add(panorama);
    this.panorama = panorama;
  }

  private handleCameraFrame(): void {
    if (this.currentEnvironment !== 'camera' || document.visibilityState === 'hidden') return;
    if (!this.videoTexture) this.ensureVideoTexture();
    if (this.videoTexture) this.videoTexture.needsUpdate = true;
    this.updateCameraBackground();
  }

  private ensureVideoTexture(): VideoTexture | null {
    if (this.videoTexture) return this.videoTexture;
    const video = this.rearCamera.video;
    if (!this.rearCamera.active || !video.videoWidth || !video.videoHeight) return null;
    const texture = new VideoTexture(video);
    texture.colorSpace = SRGBColorSpace;
    texture.minFilter = LinearFilter;
    texture.magFilter = LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    this.videoTexture = texture;
    if (this.currentEnvironment === 'camera' && !this.cameraEnvironmentReady) this.buildEnvironment('camera');
    return texture;
  }

  private updateCameraBackground(): void {
    if (this.currentEnvironment !== 'camera') return;
    const texture = this.ensureVideoTexture();
    if (!texture) return;
    const video = this.rearCamera.video;
    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (!sourceWidth || !sourceHeight) return;
    if (this.environmentTexture !== texture) {
      this.environmentTexture?.dispose();
      this.environmentTexture = texture;
      this.cameraBackgroundMaterial.uniforms.tVideo.value = texture;
      this.cameraEnvironmentReady = true;
    }
    const viewportWidth = this.vrActive
      ? Math.max(1, this.stereo.eyeSize.x)
      : Math.max(1, this.canvas.clientWidth || globalThis.innerWidth);
    const viewportHeight = this.vrActive
      ? Math.max(1, this.stereo.eyeSize.y)
      : Math.max(1, this.canvas.clientHeight || globalThis.innerHeight);
    const sourceAngle = this.settings.cameraRotation;
    const key = `${sourceWidth}x${sourceHeight}:${viewportWidth.toFixed(1)}x${viewportHeight.toFixed(1)}:${this.vrActive}:${sourceAngle}`;
    if (key === this.cameraBackgroundKey) return;
    this.cameraBackgroundKey = key;
    this.cameraBackgroundMaterial.uniforms.sourceSize.value.set(sourceWidth, sourceHeight);
    this.cameraBackgroundMaterial.uniforms.viewportSize.value.set(viewportWidth, viewportHeight);
    this.cameraBackgroundMaterial.uniforms.sourceAngle.value = sourceAngle * Math.PI / 180;
  }

  private handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.hooks.notify('Graphics context paused. Waiting for the browser to restore it.');
  };

  private handleContextRestored = (): void => {
    if (this.videoTexture) this.videoTexture.needsUpdate = true;
    this.resize();
    this.hooks.notify('Graphics context restored.');
  };

  private animate = (): void => {
    if (this.disposed) return;
    try {
      const delta = this.clock.getDelta();
      const time = performance.now();
      this.updateAdaptiveQuality(delta);
      if (this.vrActive && this.vrFade < 1) {
        this.vrFade = Math.min(1, this.vrFade + delta / 0.45);
        this.stereo.setFade(this.vrFade);
      }
      const statusMinute = Math.floor(Date.now() / 60000);
      if (statusMinute !== this.lastStatusMinute) {
        this.lastStatusMinute = statusMinute;
        this.systemClock = new Date().toTimeString().slice(0, 5);
        this.taskbar.refreshStatus();
      }
      const motionTarget = this.motion.getTarget();
      this.stepQuestRuntime(delta, motionTarget ?? this.identityQuaternion);
      this.manualEuler.set(this.pitch, this.yaw, 0, 'YXZ');
      this.manualQuaternion.setFromEuler(this.manualEuler);
      this.viewTarget.copy(motionTarget ?? this.identityQuaternion).multiply(this.manualQuaternion);
      this.applyComfortTransforms();
      this.camera.quaternion.slerp(this.viewTarget, 1 - Math.exp(-delta * 10));
      const spatialFrame = this.latestSpatialFrame;
      const spatialPoseFresh = Boolean(spatialFrame && spatialFrame.capabilities.activeMode !== 'off' &&
        spatialFrame.trackingState !== 'lost' && time - spatialFrame.timestamp < 600);
      // Head-locked panels use the final, un-smoothed view: the smoothing slerp above makes the
      // camera trail the head by a few frames, and a panel attached to the trail visibly leans
      // against the world in VR. This is the residual tilt noted in HANDOFF.
      this.headQuaternion.copy(this.vrActive ? this.viewTarget : this.camera.quaternion);
      if (spatialPoseFresh && spatialFrame) {
        this.camera.position.set(...spatialFrame.pose.position);
      } else if (!this.vrActive) {
        this.camera.position.set(0, 0, 0);
      }
      this.camera.updateMatrixWorld();
      this.updateSpatialAudio(time);
      // In VR the eyes render from the exact view quaternion: they were using the smoothed
      // camera, which lags the head by a few frames and made every surface lean slightly.
      if (this.vrActive) this.stereo.updateCameras(this.camera.position, this.headQuaternion);

      const distanceScale = this.vrActive ? this.settings.vrDistance / 6 : 1;
      this.windowManager.step(delta, {
        position: { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z },
        quaternion: { x: this.camera.quaternion.x, y: this.camera.quaternion.y, z: this.camera.quaternion.z, w: this.camera.quaternion.w },
      });
      for (const window of this.windows.values()) {
        window.updateTransform(this.camera.position, this.headQuaternion, this.vrActive);
        window.update(delta, time);
        window.render(time);
      }
      this.taskbar.update(
        this.camera.position,
        this.camera.quaternion,
        delta,
        this.vrActive,
        this.vrActive ? this.settings.fov : this.camera.fov,
        this.vrActive ? this.stereo.leftCamera.aspect : this.camera.aspect,
      );
      this.hooks.keyboard.update(
        this.camera.position,
        this.camera.quaternion,
        delta,
        this.vrActive,
        this.vrActive ? this.settings.fov : this.camera.fov,
        this.vrActive ? this.stereo.leftCamera.aspect : this.camera.aspect,
        this.stereo.effectiveDistortion,
      );
      if (this.vrActive) {
        this.taskbar.render();
        this.hooks.keyboard.render();
        this.spatialInput.update(this.camera.quaternion, distanceScale, this.camera.position);
        this.spatialInput.render();
        this.spatialNotification.update(this.camera.quaternion, distanceScale, time, this.camera.position);
      }
      this.updateCameraBackground();
      this.scanGroup.rotation.y += delta * 0.08;
      this.updateGamepad(delta);
      this.updateHandTracking();
      const width = this.canvas.clientWidth || globalThis.innerWidth;
      const height = this.canvas.clientHeight || globalThis.innerHeight;
      const handCamera = this.hooks.getHandCamera();
      this.spatialHands.update(
        this.handVisualFrame,
        this.vrActive ? this.stereo.leftCamera.quaternion : this.camera.quaternion,
        this.vrActive ? this.stereo.leftCamera.position : this.camera.position,
        { width: this.vrActive ? width / 2 : width, height },
        orientCameraDimensions({
          width: handCamera.video.videoWidth || width,
          height: handCamera.video.videoHeight || height,
        }, this.settings.cameraRotation),
        this.vrActive ? this.settings.fov : this.camera.fov,
        'cover',
        0,
        handCamera.requestedFacingMode === 'user',
      );
      this.updateOverlays();
      const cameraBackground = this.currentEnvironment === 'camera' && this.cameraEnvironmentReady && this.environmentTexture
        ? this.cameraBackgroundScene
        : null;
      if (this.vrActive) {
        this.stereo.render(this.scene, this.camera.position, this.camera.quaternion, cameraBackground, this.handOverlayScene);
      } else {
        this.renderMainScene(cameraBackground);
      }
    } catch (error) {
      const now = performance.now();
      if (now - this.lastRuntimeError > 5000) {
        this.lastRuntimeError = now;
        this.hooks.notify(`A spatial module recovered from an error: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    } finally {
      this.animationFrame = requestAnimationFrame(this.animate);
    }
  };

  private renderMainScene(background: Scene | null): void {
    this.renderer.setRenderTarget(null);
    this.renderer.setViewport(0, 0, this.canvas.clientWidth || globalThis.innerWidth, this.canvas.clientHeight || globalThis.innerHeight);
    if (!background) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.clear();
    this.renderer.render(background, this.cameraBackgroundCamera);
    this.renderer.clearDepth();
    this.renderer.render(this.scene, this.camera);
    this.renderer.autoClear = autoClear;
  }

  private ingestSpatialCamera(time: number): void {
    const mode = this.latestSpatialFrame?.capabilities.activeMode ?? 'off';
    if ((mode !== 'camera' && mode !== 'full') || !this.rearCamera.ready) return;
    const interval = this.settings.spatialMode === 'economy' ? 160 : this.settings.quality === 'low' ? 120 : 80;
    if (time - this.lastSpatialFrameIngest < interval) return;
    this.lastSpatialFrameIngest = time;
    const video = this.rearCamera.video;
    if (!video.videoWidth || !video.videoHeight) return;
    this.cameraAnalysis.submit(video, this.settings.cameraRotation, (image, timestamp) => {
      if (this.disposed) return;
      const currentMode = this.latestSpatialFrame?.capabilities.activeMode ?? 'off';
      if (currentMode !== 'camera' && currentMode !== 'full') return;
      const focal = image.height * 0.5 / Math.tan(MathUtils.degToRad(this.settings.fov * 0.5));
      this.intelligence.ingestFrame(timestamp, image, {
        width: image.width,
        height: image.height,
        fx: focal,
        fy: focal,
        cx: image.width * 0.5,
        cy: image.height * 0.5,
        timestamp,
        calibration: 'estimated',
      });
    });
  }

  private observeBattery(): void {
    const source = (navigator as Navigator & {
      getBattery?: () => Promise<{ level: number; charging: boolean; addEventListener: (type: string, listener: () => void) => void }>;
    }).getBattery?.();
    if (!source) return;
    void source.then((battery) => {
      const sync = (): void => {
        this.systemBattery = `${Math.round(battery.level * 100)}%${battery.charging ? ' charging' : ''}`;
        this.taskbar.refreshStatus();
      };
      battery.addEventListener('levelchange', sync);
      battery.addEventListener('chargingchange', sync);
      sync();
    }).catch(() => undefined);
  }

  /**
   * Feeds the Quest feature set (guardian, comfort vignette, performance tier) with this frame's
   * signals. Kept out of `animate` so the frame loop stays readable.
   */
  private stepQuestRuntime(delta: number, viewQuaternion: Quaternion): void {
    const euler = this.manualEuler.setFromQuaternion(viewQuaternion, 'YXZ');
    const yawDegrees = MathUtils.radToDeg(euler.y);
    let yawStep = yawDegrees - this.lastQuestYaw;
    if (yawStep > 180) yawStep -= 360;
    if (yawStep < -180) yawStep += 360;
    this.lastQuestYaw = yawDegrees;
    const rotationDegPerSecond = delta > 0 ? Math.abs(yawStep) / delta : 0;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    this.questFrame = this.quest.step({
      yawDegrees,
      rotationDegPerSecond,
      frameTimeMs: delta * 1000,
      vrActive: this.vrActive,
      deviceMemoryGb: typeof memory === 'number' ? memory : undefined,
    });
    this.applyComfortVignette(this.questFrame.vignette);
    const now = performance.now();
    if (this.questFrame.guardianWarning && now - this.lastGuardianWarningAt > 2000) {
      this.lastGuardianWarningAt = now;
      this.spatialNotification.show(this.questFrame.guardianWarning);
    }
  }

  /**
   * Spatial audio: the WebAudio listener follows the head, and a soft tick plays from the side a
   * newly focused window sits on, so panels are audible as well as visible. Off by default.
   */
  private updateSpatialAudio(time: number): void {
    if (!this.settings.spatialAudio) return;
    const forward = new Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const key = `${forward.x.toFixed(2)}:${forward.z.toFixed(2)}`;
    if (key !== this.audioListenerKey) {
      this.audioListenerKey = key;
      this.spatialAudio.setListener({
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z,
        forwardX: forward.x,
        forwardY: forward.y,
        forwardZ: forward.z,
      });
    }
    if (time - this.lastAudioTick < 400) return;
    this.lastAudioTick = time;
    const focused = [...this.windowManager.list()].sort((a, b) => b.z - a.z)[0];
    if (!focused) return;
    const pan = Math.max(-1, Math.min(1, focused.position.x / 1.6));
    if (Math.abs(pan - this.lastAudioPan) > 0.55) {
      this.lastAudioPan = pan;
      this.spatialAudio.ping({ x: pan * 2, y: 0, z: -3 }, 880, 0.08);
    }
  }

  /** Unlocks WebAudio from a user gesture (iOS requires it). */
  unlockAudio(): void {
    if (this.settings.spatialAudio) this.spatialAudio.unlock();
  }

  /**
   * Horizon OS multitasking layouts: places the open windows on the named arrangement, the
   * focused one in the centre slot, and dims the others slightly.
   */
  applyLayout(id: LayoutId): void {
    const windows = [...this.windowManager.list()].filter((window) => !window.minimized && !window.pinned);
    if (!windows.length) {
      this.hooks.notify('Open a window before choosing a layout.');
      return;
    }
    const distance = this.settings.vrDistance || 6;
    // "In front of you" means where you are looking: the layout is built from the head's yaw,
    // so turning the head and re-applying it puts the row in the new direction instead of
    // leaving it behind you.
    const forward = new Vector3(0, 0, -1).applyQuaternion(this.headQuaternion);
    const yaw = Math.atan2(forward.x, -forward.z);
    const poses = layoutPoses(id, {
      distance,
      yaw,
      center: { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z },
    });
    const focused = [...windows].sort((a, b) => b.z - a.z)[0];
    const others = windows.filter((window) => window.id !== focused.id);
    const ordered = [focused, ...others];
    const assigned = assignSlots(poses, 0, (slot) => slot.position);
    let placed = 0;
    ordered.forEach((window, index) => {
      const entry = assigned[index % assigned.length];
      if (!entry) return;
      const { slot } = entry;
      const pose = {
        position: { ...slot.position },
        quaternion: new Quaternion().setFromEuler(new Euler(0, slot.yaw, 0, 'YXZ')),
        size: { width: window.size.width, height: window.size.height },
      };
      if (this.windowManager.setPose(window.id, pose)) placed += 1;
      const opacity = focusOpacity(index === 0, 0.22);
      this.windows.get(window.id)?.setFocusDim?.(opacity);
    });
    this.hooks.notify(placed ? `Layout "${id}" applied to ${placed} window${placed > 1 ? 's' : ''}.` : 'Windows could not be moved: they are anchored or pinned.');
  }

  /**
   * Horizon OS comfort transforms applied to the final view:
   *  - motion gain scales head rotation (0.3× is a gentle, almost tripod-like view),
   *  - horizon lock removes the small roll/lean a phone picks up when held by hand.
   * Both are identity when the options are at their defaults, so nothing changes for most users.
   */
  private applyComfortTransforms(): void {
    const gain = this.settings.motionGain;
    if (Number.isFinite(gain) && gain !== 1) {
      const yaw = this.manualEuler.setFromQuaternion(this.viewTarget, 'YXZ').y;
      const pitched = this.viewTarget;
      this.manualEuler.set(0, yaw * (gain - 1), 0, 'YXZ');
      pitched.premultiply(new Quaternion().setFromEuler(this.manualEuler));
    }
    if (this.settings.horizonLock) {
      // Removing the roll component keeps the floor level whatever the head does.
      const euler = this.manualEuler.setFromQuaternion(this.viewTarget, 'YXZ');
      euler.z = 0;
      this.viewTarget.setFromEuler(euler);
    }
  }

  /** Comfort vignette: a soft dark ring in the periphery while the head turns fast. */
  private applyComfortVignette(strength: number): void {
    const amount = Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 0;
    if (amount <= 0.001) {
      if (this.vignetteOverlay) {
        this.vignetteOverlay.style.opacity = '0';
        this.vignetteOverlay.style.display = 'none';
      }
      return;
    }
    if (!this.vignetteOverlay) {
      const overlay = document.createElement('div');
      overlay.className = 'comfort-vignette';
      overlay.setAttribute('aria-hidden', 'true');
      this.canvas.parentElement?.appendChild(overlay);
      this.vignetteOverlay = overlay;
    }
    this.vignetteOverlay.style.display = 'block';
    this.vignetteOverlay.style.opacity = amount.toFixed(3);
  }

  /** The guardian's live state, for the VR HUD and diagnostics. */
  get guardianState(): QuestFrameResult['guardian'] {
    return this.questFrame?.guardian ?? null;
  }

  /** Current performance tier chosen by the governor. */
  get performanceTier(): string {
    return this.questFrame?.performance.tier ?? this.quest.currentTier;
  }

  /** Snap turning: quantises the swipe/hand yaw in VR so the view never glides. */
  private snapManualYaw(): void {
    if (!this.vrActive || this.settings.turnMode !== 'snap') return;
    const step = Number.isFinite(this.settings.snapDegrees) && this.settings.snapDegrees > 0 ? this.settings.snapDegrees : 30;
    const stepRadians = MathUtils.degToRad(step);
    this.yaw = Math.round(this.yaw / stepRadians) * stepRadians;
  }

  private updateAdaptiveQuality(delta: number): void {
    if (this.settings.quality !== 'auto') return;
    this.fpsElapsed += delta;
    this.fpsFrames += 1;
    if (this.fpsElapsed < 2.5) return;
    const fps = this.fpsFrames / this.fpsElapsed;
    // The performance governor (Horizon OS-style tiers) decides first: it reacts in about ten
    // frames instead of the old 2.5 s average, which is what keeps a phone from overheating.
    const tier = this.questFrame?.performance;
    if (tier) {
      const target = Math.min(this.effectiveMaxPixelRatio(), Math.max(0.7, tier.pixelRatio));
      if (Math.abs(target - this.pixelRatio) >= 0.05) this.setPixelRatio(target);
    } else if (fps < 36 && this.pixelRatio > 0.7) {
      this.setPixelRatio(this.pixelRatio - 0.1);
    } else if (fps > 55 && this.pixelRatio < this.effectiveMaxPixelRatio()) {
      this.setPixelRatio(this.pixelRatio + 0.05);
    }
    this.fpsElapsed = 0;
    this.fpsFrames = 0;
  }

  private updateOverlays(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    for (const window of this.windows.values()) {
      let projected: Array<{ x: number; y: number; z: number }> | null = null;
      if (!this.vrActive && window.visible) {
        window.group.updateMatrixWorld();
        const local = [
          new Vector3(-0.5, 0.5, 0.015),
          new Vector3(0.5, 0.5, 0.015),
          new Vector3(0.5, -0.5, 0.015),
          new Vector3(-0.5, -0.5, 0.015),
        ];
        projected = local.map((point) => {
          point.applyMatrix4(window.group.matrixWorld).project(this.camera);
          return { x: (point.x * 0.5 + 0.5) * width, y: (-point.y * 0.5 + 0.5) * height, z: point.z };
        });
        if (projected.some((point) => point.z > 1 || point.z < -1)) projected = null;
        if (projected) {
          const centerX = projected.reduce((sum, point) => sum + point.x, 0) / 4;
          const centerY = projected.reduce((sum, point) => sum + point.y, 0) / 4;
          this.pointerNdc.set((centerX / width) * 2 - 1, -((centerY / height) * 2 - 1));
          this.raycaster.setFromCamera(this.pointerNdc, this.camera);
          const surfaces = [...this.windows.values()].filter((candidate) => candidate.visible).map((candidate) => candidate.surface);
          const topHit = this.raycaster.intersectObjects(surfaces).sort((a, b) => a.distance - b.distance)[0];
          if (topHit && topHit.object.userData.windowId !== window.state.id) projected = null;
        }
      }
      window.setAccessibilityTransform(projected ? overlayTransformMatrix(projected, window.canvas.width, window.canvas.height) : null);

      const overlay = window.overlay;
      if (!overlay) continue;
      if (!projected) {
        overlay.style.display = 'none';
        continue;
      }
      const rect = window.overlayRect;
      const overlayProjected = [
        new Vector3(rect.x / window.canvas.width - 0.5, 0.5 - rect.y / window.canvas.height, 0.015),
        new Vector3((rect.x + rect.width) / window.canvas.width - 0.5, 0.5 - rect.y / window.canvas.height, 0.015),
        new Vector3((rect.x + rect.width) / window.canvas.width - 0.5, 0.5 - (rect.y + rect.height) / window.canvas.height, 0.015),
        new Vector3(rect.x / window.canvas.width - 0.5, 0.5 - (rect.y + rect.height) / window.canvas.height, 0.015),
      ].map((point) => {
        point.applyMatrix4(window.group.matrixWorld).project(this.camera);
        return { x: (point.x * 0.5 + 0.5) * width, y: (-point.y * 0.5 + 0.5) * height };
      });
      overlay.style.display = 'block';
      overlay.style.width = `${rect.width}px`;
      overlay.style.height = `${rect.height}px`;
      overlay.style.transform = `matrix3d(${overlayTransformMatrix(overlayProjected, rect.width, rect.height).join(',')})`;
    }
  }

  private emitHandFrame(frame: HandVisualFrame | null): void {
    this.handVisualFrame = frame;
    this.hooks.onHandFrame(frame);
  }

  private updateHandTracking(): void {
    const handCamera = this.hooks.getHandCamera();
    if (!this.hooks.handTracker.active || !handCamera.ready) {
      this.finishHandDrag(false);
      this.handInteractions.forEach((interaction) => interaction.reset());
      this.handInteractions.clear();
      this.smoothedHands.clear();
      this.primaryHandId = null;
      this.lastHandSequence = -1;
      this.emitHandFrame(null);
      return;
    }
    const now = performance.now();
    const result = this.hooks.handTracker.detect(handCamera.video, this.settings.cameraRotation);
    handCamera.recordFrameCost(performance.now() - now);
    if (result.sequence === this.lastHandSequence) {
      if (now - this.lastHandObservationAt <= 650) return;
      this.finishHandDrag(false);
      this.handInteractions.forEach((interaction) => interaction.reset());
      this.handInteractions.clear();
      this.smoothedHands.clear();
      this.primaryHandId = null;
      this.emitHandFrame(null);
      return;
    }
    this.lastHandSequence = result.sequence;
    const observationTime = result.updatedAt || now;
    this.lastHandObservationAt = observationTime;
    const arms: HandVisualPoint[] = [];
    const width = this.canvas.clientWidth || globalThis.innerWidth;
    const height = this.canvas.clientHeight || globalThis.innerHeight;
    const camera = orientCameraDimensions({
      width: handCamera.video.videoWidth || width,
      height: handCamera.video.videoHeight || height,
    }, this.settings.cameraRotation);
    const viewport = { width: this.vrActive ? width / 2 : width, height };
    const mirror = handCamera.requestedFacingMode === 'user';
    const seen = new Set<number>();
    const visualHands: Array<HandVisualObservation & {
      tip: { x: number; y: number } | null;
      pinchDistance: number | null;
      delta: number;
    }> = [];

    for (const observation of result.hands) {
      seen.add(observation.id);
      const previous = this.smoothedHands.get(observation.id);
      const delta = previous ? Math.min(Math.max((observationTime - previous.lastUpdate) / 1000, 1 / 240), 0.25) : 1 / 60;
      const blend = 1 - Math.exp(-delta * (16 - this.settings.handSmoothing * 12));
      const landmarks = observation.landmarks.map((point, index): HandVisualPoint => {
        const old = previous?.landmarks[index];
        if (!old) return { ...point };
        const z = point.z === undefined ? old.z : old.z === undefined ? point.z : old.z + (point.z - old.z) * blend;
        return {
          x: old.x + (point.x - old.x) * blend,
          y: old.y + (point.y - old.y) * blend,
          z,
          visibility: point.visibility,
        };
      });
      this.smoothedHands.set(observation.id, { landmarks, lastUpdate: observationTime });
      const tip = landmarks[8];
      const mappedTip = tip ? mapCameraLandmarkToViewport(tip, camera, viewport, 'cover', 0, mirror) : null;
      visualHands.push({
        id: observation.id,
        handedness: observation.handedness,
        landmarks,
        pinching: observation.pinching,
        tip: mappedTip ?? (tip ? { x: (mirror ? 1 - tip.x : tip.x) * viewport.width, y: tip.y * viewport.height } : null),
        pinchDistance: observation.pinchDistance,
        delta,
      });
    }
    for (const id of this.smoothedHands.keys()) if (!seen.has(id)) this.smoothedHands.delete(id);
    for (const id of this.handInteractions.keys()) if (!seen.has(id)) this.handInteractions.delete(id);

    const hands = visualHands.map((hand) => ({
      id: hand.id,
      handedness: hand.handedness,
      landmarks: hand.landmarks,
      pinching: hand.pinching,
    }));
    if (!visualHands.length) {
      this.finishHandDrag(false);
      this.primaryHandId = null;
      this.emitHandFrame(null);
      return;
    }
    if (this.pointers.size > 0) {
      this.finishHandDrag(false);
      this.handInteractions.forEach((interaction) => interaction.reset());
      this.emitHandFrame({ x: 0, y: 0, pinching: false, progress: 0, cursor: false, hands, arms });
      return;
    }

    const primary = visualHands.find((hand) => hand.id === this.primaryHandId) ?? visualHands[0];
    this.primaryHandId = primary.id;
    if (!primary.tip) {
      this.finishHandDrag(false);
      this.handInteractions.forEach((interaction) => interaction.reset());
      this.emitHandFrame({ x: 0, y: 0, pinching: primary.pinching, progress: 0, cursor: false, hands, arms });
      return;
    }
    const { x, y } = primary.tip;
    const second = visualHands.find((hand) => hand.id !== primary.id && hand.tip);
    const bothPinching = visualHands.length >= 2 && visualHands.filter((hand) => hand.pinching).length >= 2;

    if (this.twoHandResizing) {
      if (bothPinching && second?.tip) this.updateHandPinchResize(Math.hypot(x - second.tip.x, y - second.tip.y));
      else this.finishHandDrag(false);
    }
    if (!this.twoHandResizing && bothPinching && second?.tip && !this.hooks.keyboard.isOpen && !this.spatialInput.isOpen && !this.handDragging) {
      const distance = Math.hypot(x - second.tip.x, y - second.tip.y);
      const midpoint = { x: (x + second.tip.x) / 2, y: (y + second.tip.y) / 2 };
      if (distance > 40 && this.updateHandRayAt(midpoint.x, midpoint.y)) {
        const picked = this.pickWindow();
        if (picked && !picked.window.state.pinned) {
          this.focusWindow(picked.window.state.id);
          this.startWindowDrag(picked.window, 'resize', midpoint.x, midpoint.y, -2);
          if (this.drag) {
            this.drag.startPinchDistance = distance;
            this.drag.handPinchDistance = distance;
            this.twoHandResizing = true;
            this.suppressHandActivation = true;
          }
        }
      }
    }
    if (this.twoHandResizing) {
      this.handInteractions.forEach((interaction) => interaction.reset());
      this.emitHandFrame({ x, y, pinching: primary.pinching, progress: 0, cursor: false, hands, arms });
      return;
    }

    if (this.suppressHandActivation) {
      const stillPinching = visualHands.some((hand) => hand.pinching);
      this.handInteractions.forEach((interaction) => interaction.reset());
      this.emitHandFrame({ x, y, pinching: stillPinching, progress: 0, cursor: false, hands, arms });
      if (stillPinching) return;
      this.suppressHandActivation = false;
    }

    let interaction = this.handInteractions.get(primary.id);
    if (!interaction) {
      interaction = new HandInteractionController();
      interaction.configure({ dwellTime: this.settings.dwellTime, movementThreshold: 20 });
      this.handInteractions.set(primary.id, interaction);
    }
    this.handInteractions.forEach((candidate, id) => {
      if (id !== primary.id) candidate.reset();
    });
    const frame = interaction.update(x, y, primary.pinching, primary.delta);
    const cursor = !this.vrActive && x >= 0 && x <= width && y >= 0 && y <= height;
    this.emitHandFrame({ x, y, pinching: frame.pinching, progress: frame.progress, cursor, hands, arms });
    if (this.vrActive) this.updateVrHandHover(x, y);

    // Gestures are read before the pinch so a flick never doubles as a tap. While the palm has
    // paused navigation only the palm itself is watched, which is how you start again.
    const gestures = this.settings.handGestures
      ? this.handGestures.update(
        visualHands.map((hand) => ({
          id: hand.id,
          handedness: hand.handedness,
          landmarks: hand.landmarks,
          pinching: hand.pinching,
          pinchDistance: hand.pinchDistance ?? 1,
          delta: hand.delta,
        })),
        { width, height },
      )
      : null;
    if (gestures) {
      for (const command of gestures.commands) {
        if (this.runGesture(command) && command.type === 'palm-stop') return;
      }
      if (this.handNavigationPaused) {
        this.handInteractions.forEach((candidate) => candidate.reset());
        return;
      }
    }

    if (frame.activate && !this.gamepadEngaged) {
      this.activateHandAt(x, y);
      if (this.drag?.pointerId === -2 && this.drag.action === 'resize' && primary.pinchDistance !== null && primary.pinchDistance > 0) {
        this.drag.startPinchDistance = primary.pinchDistance;
        this.drag.handPinchDistance = primary.pinchDistance;
      }
    } else if (frame.pinching && !this.gamepadEngaged) this.updateHandManipulation(x, y, primary.pinchDistance);
    else if (!this.gamepadEngaged) this.finishHandDrag();
  }

  /**
   * Carry out one gesture. Returns true when the gesture took effect, so the caller can tell
   * a real pause from a stray open palm.
   */
  private runGesture(command: GestureCommand): boolean {
    if (command.type === 'palm-stop') {
      if (this.handNavigationPaused) return false;
      this.handNavigationPaused = true;
      this.finishHandDrag(false);
      this.handInteractions.forEach((interaction) => interaction.reset());
      uiSound.play('toggle');
      this.hooks.notify('Hand navigation paused. Show your palm again to resume.');
      return true;
    }
    if (this.handNavigationPaused) {
      // Any deliberate gesture is also a way back in.
      this.handNavigationPaused = false;
      this.hooks.notify('Hand navigation resumed.');
    }
    const visible = [...this.windowManager.list()].filter((window) => !window.minimized);
    if (command.type === 'swipe') {
      if (visible.length < 2) {
        this.hooks.notify('Open a second window to swipe between windows.');
        return false;
      }
      const order = [...visible].sort((a, b) => a.position.x - b.position.x);
      const activeId = order[order.length - 1]?.id;
      const currentIndex = order.findIndex((window) => window.id === activeId);
      const step = command.direction === 'right' ? -1 : 1;
      const next = order[(currentIndex + step + order.length) % order.length] ?? order[0];
      this.focusWindow(next.id);
      uiSound.play('toggle');
      this.hooks.notify(`${this.windows.get(next.id)?.definition.name ?? 'Window'} focused.`);
      return true;
    }
    if (command.type === 'swipe-up') {
      this.hooks.notify('Flick up again with your palm open to open the launcher.');
      uiSound.play('open');
      return true;
    }
    if (command.type === 'swipe-down') {
      const top = this.windowManager.list().find((window) => !window.minimized);
      if (!top) return false;
      const name = this.windows.get(top.id)?.definition.name ?? 'Window';
      this.minimizeWindow(top.id);
      uiSound.play('close');
      this.hooks.notify(`${name} minimized.`);
      return true;
    }
    if (command.type === 'scroll') {
      const picked = this.pickWindow();
      if (!picked) return false;
      picked.window.scrollContent(command.amount);
      return true;
    }
    if (command.type === 'zoom') {
      this.gestureScale = MathUtils.clamp(this.gestureScale * command.scale, 0.5, 2.2);
      const ratio = command.scale;
      for (const window of this.windowManager.list()) {
        if (window.pinned || window.minimized) continue;
        this.windowManager.setPose(window.id, {
          position: window.position,
          quaternion: new Quaternion().setFromEuler(new Euler(window.rotation.x, window.rotation.y, 0, 'YXZ')),
          size: {
            width: MathUtils.clamp(window.size.width * ratio, 0.5, 3.2),
            height: MathUtils.clamp(window.size.height * ratio, 0.35, 2.4),
          },
        });
      }
      this.hooks.notify(`Windows scaled to ${Math.round(this.gestureScale * 100)}%.`);
      return true;
    }
    if (command.type === 'pan') {
      const right = new Vector3(1, 0, 0).applyQuaternion(this.headQuaternion);
      for (const window of this.windowManager.list()) {
        if (window.pinned || window.minimized) continue;
        this.windowManager.setPose(window.id, {
          position: {
            x: window.position.x + right.x * command.delta * 0.35,
            y: window.position.y + right.y * command.delta * 0.35,
            z: window.position.z + right.z * command.delta * 0.35,
          },
          quaternion: new Quaternion().setFromEuler(new Euler(window.rotation.x, window.rotation.y, 0, 'YXZ')),
          size: window.size,
        });
      }
      return true;
    }
    return false;
  }

  private updateEnvironmentDrag(x: number, y: number): void {
    const drag = this.handEnvironmentDrag;
    if (!drag || !this.panorama) return;
    this.panorama.rotation.y = drag.rotationY - (x - drag.x) * 0.004;
    this.panorama.rotation.x = MathUtils.clamp(drag.rotationX - (y - drag.y) * 0.0025, -0.35, 0.35);
  }

  private updateHandManipulation(x: number, y: number, pinchDistance: number | null): void {
    if (this.handScroll) {
      const scroll = this.handScroll;
      const movement = scroll.lastY - y;
      if (Math.abs(movement) >= 2) {
        scroll.window.scrollContent(movement);
        scroll.moved = true;
        scroll.lastY = y;
      }
      return;
    }
    if (this.handDragging) {
      if (this.drag?.action === 'resize' && pinchDistance !== null) this.updateHandPinchResize(pinchDistance);
      else this.updateDrag(x, y, 1);
      return;
    }
    if (this.handEnvironmentDrag) this.updateEnvironmentDrag(x, y);
    if (this.handLookDrag) {
      this.yaw = this.handLookDrag.yaw - (x - this.handLookDrag.x) * 0.004;
      this.pitch = MathUtils.clamp(this.handLookDrag.pitch - (y - this.handLookDrag.y) * 0.004, -1.25, 1.25);
      this.snapManualYaw();
    }
  }

  private activateHandAt(x: number, y: number): void {
    if (!this.vrActive && this.hooks.activateDomElement(x, y)) return;
    this.activateSpatialAt(x, y);
  }

  private activateSpatialAt(x: number, y: number, event?: PointerEvent): void {
    if (this.drag && !this.handDragging) return;
    if (!this.updateHandRayAt(x, y)) return;
    if (this.hooks.keyboard.isOpen) {
      const target = this.hooks.keyboard.keyboard.pick(this.raycaster);
      if (target) target.action();
      return;
    }
    if (this.spatialInput.isOpen) {
      const inputHit = this.raycaster.intersectObject(this.spatialInput.surface, false)[0];
      if (inputHit?.uv) this.spatialInput.pointer(inputHit.uv.x, inputHit.uv.y);
      return;
    }
    const objects = [
      ...(this.taskbar.group.visible ? [this.taskbar.surface] : []),
      ...[...this.windows.values()].filter((window) => window.visible).map((window) => window.surface),
    ];
    const hit = this.raycaster.intersectObjects(objects, false).sort((a, b) => a.distance - b.distance)[0];
    if (hit?.object === this.taskbar.surface && hit.uv) {
      const action = this.taskbar.pointer(hit.uv.x, hit.uv.y);
      if (action) this.activateTaskbarAction(action);
      return;
    }
    const picked = this.pickWindow();
    if (!picked) {
      if (this.panorama) this.handEnvironmentDrag = { x, y, rotationX: this.panorama.rotation.x, rotationY: this.panorama.rotation.y };
      else this.handLookDrag = { x, y, yaw: this.yaw, pitch: this.pitch };
      return;
    }
    const { window, uv } = picked;
    this.focusWindow(window.state.id);
    const region = window.hitTest(uv.x, uv.y);
    if (region.action === 'content') {
      this.handScroll = {
        window,
        region,
        contentX: region.contentX ?? 0,
        contentY: region.contentY ?? 0,
        y,
        lastY: y,
        moved: false,
      };
      return;
    }
    const pointerEvent = event ?? new PointerEvent('pointerdown', { clientX: x, clientY: y, pointerId: -2, pointerType: 'hand', bubbles: true });
    this.activateWindowRegion(window, region, x, y, pointerEvent);
  }

  private updateVrHandHover(x: number, y: number): void {
    if (!this.updateHandRayAt(x, y)) {
      this.clearHoveredWindow();
      this.taskbar.hover(-1, -1);
      this.spatialInput.clearHover();
      return;
    }
    if (this.hooks.keyboard.isOpen) {
      this.clearHoveredWindow();
      this.taskbar.hover(-1, -1);
      const target = this.hooks.keyboard.keyboard.pick(this.raycaster);
      this.hooks.keyboard.keyboard.hoverKey(target?.key ?? null);
      return;
    }
    if (this.spatialInput.isOpen) {
      this.clearHoveredWindow();
      this.taskbar.hover(-1, -1);
      const hit = this.raycaster.intersectObject(this.spatialInput.surface, false)[0];
      const uv = hit?.uv;
      if (uv) this.spatialInput.hover(uv.x, uv.y);
      else this.spatialInput.clearHover();
      return;
    }
    this.spatialInput.clearHover();
    const objects = [
      ...(this.taskbar.group.visible ? [this.taskbar.surface] : []),
      ...[...this.windows.values()].filter((window) => window.visible).map((window) => window.surface),
    ];
    const hit = this.raycaster.intersectObjects(objects, false).sort((a, b) => a.distance - b.distance)[0];
    if (hit?.object === this.taskbar.surface && hit.uv) {
      this.clearHoveredWindow();
      this.taskbar.hover(hit.uv.x, hit.uv.y);
      return;
    }
    this.taskbar.hover(-1, -1);
    const window = hit ? this.windows.get(hit.object.userData.windowId as string) ?? null : null;
    if (this.hoveredWindow !== window) {
      this.clearHoveredWindow();
      this.hoveredWindow = window;
    }
    if (window && hit.uv) window.setHover(window.hitTest(hit.uv.x, hit.uv.y));
  }

  private clearHoveredWindow(): void {
    this.hoveredWindow?.setHover(null);
    this.hoveredWindow = null;
  }

  private activateWindowRegion(window: SpatialWindow, region: WindowHitRegion, x: number, y: number, event: PointerEvent): void {
    if (region.action === 'close') {
      this.closeWindow(window.state.id);
      return;
    }
    if (region.action === 'minimize') {
      uiSound.play('close');
      this.minimizeWindow(window.state.id);
      this.hooks.notify(`${window.definition.name} minimized. Open Window Manager to restore it.`);
      return;
    }
    if (region.action === 'maximize') {
      uiSound.play('toggle');
      if (window.state.pinned) return this.hooks.notify(`${window.definition.name} is pinned. Unpin it to maximize.`);
      this.windowManager.toggleMaximize(window.state.id);
      return;
    }
    if (region.action === 'mode') {
      uiSound.play('toggle');
      if (window.state.pinned) return this.hooks.notify(`${window.definition.name} is pinned. Unpin it to change anchoring.`);
      const mode = this.cycleWindowMode(window.state.id);
      if (mode) this.hooks.notify(`${window.definition.name}: ${mode} mode.`);
      return;
    }
    if (region.action === 'anchor') {
      uiSound.play('toggle');
      this.toggleWindowAnchor(window.state.id);
      return;
    }
    if (region.action === 'content') {
      window.pointer(region.contentX ?? 0, region.contentY ?? 0, event);
      return;
    }
    this.startWindowDrag(window, region.action, x, y, event.pointerId);
  }

  private startWindowDrag(window: SpatialWindow, action: WindowHitRegion['action'], x: number, y: number, pointerId: number): void {
    if (pointerId === -1 || this.hooks.keyboard.isOpen || this.spatialInput.isOpen) return;
    uiSound.play('move');
    const kind = action === 'rotate' || action === 'roll' ? 'rotate' : action === 'depth' ? 'depth' : action === 'resize' ? 'resize' : 'move';
    if (!this.windowManager.beginManipulation(window.state.id, kind)) {
      if (window.state.pinned) this.hooks.notify(`${window.definition.name} is pinned. Unpin it to move or resize it.`);
      return;
    }
    const normal = (pointerId === -2 && this.vrActive
      ? this.stereo.leftCamera
      : this.camera).getWorldDirection(new Vector3());
    const plane = new Plane().setFromNormalAndCoplanarPoint(normal, window.group.position);
    const intersection = this.raycaster.ray.intersectPlane(plane, new Vector3()) ?? window.group.position.clone();
    this.drag = {
      pointerId,
      window,
      action,
      start: new Vector2(x, y),
      plane,
      offset: window.group.position.clone().sub(intersection),
      startPosition: new Vector3(window.state.position.x, window.state.position.y, window.state.position.z),
      startSize: { ...window.state.size },
      startRotation: { x: window.state.rotation.x, y: window.state.rotation.y },
      lastUpdate: performance.now(),
    };
    if (pointerId === -2) this.handDragging = true;
  }

  private updateDrag(x: number, y: number, pointerCount: number): void {
    const drag = this.drag;
    if (!drag || drag.window.state.pinned) return;
    uiSound.play('move');
    const now = performance.now();
    const dt = MathUtils.clamp((now - drag.lastUpdate) / 1000, 1 / 240, 0.1);
    drag.lastUpdate = now;
    const dx = x - drag.start.x;
    const dy = y - drag.start.y;
    if (pointerCount >= 2 && drag.startPinchDistance) {
      const points = [...this.pointers.values()];
      const distance = points[0].distanceTo(points[1]);
      const ratio = MathUtils.clamp(distance / drag.startPinchDistance, 0.55, 1.8);
      this.windowManager.applyManipulation({
        width: drag.startSize.width * ratio - drag.window.state.size.width,
        height: drag.startSize.height * ratio - drag.window.state.size.height,
        uniform: true,
        dt,
      });
    } else if (drag.action === 'resize') {
      this.windowManager.applyManipulation({
        width: drag.startSize.width + dx * 0.012 - drag.window.state.size.width,
        height: drag.startSize.height - dy * 0.009 - drag.window.state.size.height,
        dt,
      });
    } else if (drag.action === 'rotate') {
      this.windowManager.applyManipulation({ rotation: {
        x: drag.startRotation.x + dy * 0.006 - drag.window.state.rotation.x,
        y: drag.startRotation.y + dx * 0.006 - drag.window.state.rotation.y,
        z: 0,
      }, dt });
    } else if (drag.action === 'roll') {
      this.windowManager.applyManipulation({ roll: -dy * 0.008, dt });
    } else if (drag.action === 'depth') {
      this.windowManager.applyManipulation({ depth: drag.startPosition.z + (drag.start.y - y) * 0.012 - drag.window.state.position.z, dt });
    } else {
      if (!(drag.pointerId === -2 ? this.updateHandRayAt(x, y) : this.updateRayAt(x, y))) return;
      const intersection = this.raycaster.ray.intersectPlane(drag.plane, new Vector3());
      if (!intersection) return;
      intersection.add(drag.offset);
      if (drag.window.state.mode === 'head') intersection.sub(this.camera.position).applyQuaternion(this.camera.quaternion.clone().invert());
      this.windowManager.applyManipulation({ translation: {
        x: intersection.x - drag.window.state.position.x,
        y: intersection.y - drag.window.state.position.y,
        z: intersection.z - drag.window.state.position.z,
      }, dt });
    }
  }

  private updateHandPinchResize(distance: number): void {
    const drag = this.drag;
    if (!drag || drag.action !== 'resize' || drag.window.state.pinned) return;
    const now = performance.now();
    const dt = MathUtils.clamp((now - drag.lastUpdate) / 1000, 1 / 240, 0.1);
    drag.lastUpdate = now;
    const startDistance = drag.startPinchDistance ?? drag.handPinchDistance;
    if (!startDistance || startDistance < 0.001) return;
    const ratio = MathUtils.clamp(distance / startDistance, 0.55, 1.8);
    const width = drag.startSize.width * ratio;
    const height = drag.startSize.height * ratio;
    this.windowManager.applyManipulation({
      width: width - drag.window.state.size.width,
      height: height - drag.window.state.size.height,
      uniform: true,
      dt,
    });
  }

  private finishHandDrag(activateContent = true): void {
    const pendingContent = this.handScroll;
    this.handDragging = false;
    this.twoHandResizing = false;
    this.handEnvironmentDrag = null;
    this.handLookDrag = null;
    this.handScroll = null;
    if (this.drag?.pointerId === -2) this.endWindowDrag();
    if (activateContent && pendingContent && !pendingContent.moved) {
      const event = new PointerEvent('pointerup', {
        clientX: pendingContent.contentX,
        clientY: pendingContent.contentY,
        pointerId: -2,
        pointerType: 'hand',
        bubbles: true,
      });
      this.activateWindowRegion(pendingContent.window, pendingContent.region, pendingContent.contentX, pendingContent.contentY, event);
    }
  }

  private endWindowDrag(): void {
    if (!this.drag) return;
    const handDrag = this.drag.pointerId === -2;
    this.drag = null;
    this.windowManager.endManipulation(!handDrag);
    this.emitWindowsChanged();
  }

  private updateRay(event: PointerEvent | WheelEvent): void {
    this.updateRayAt(event.clientX, event.clientY);
  }

  private updateRayAt(x: number, y: number): boolean {
    const bounds = this.canvas.getBoundingClientRect();
    const localX = x - bounds.left;
    const localY = y - bounds.top;
    if (bounds.width <= 0 || bounds.height <= 0 || localX < 0 || localY < 0 || localX > bounds.width || localY > bounds.height) return false;
    this.pointerNdc.set((localX / bounds.width) * 2 - 1, -(localY / bounds.height) * 2 + 1);
    if (!this.vrActive) {
      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      return true;
    }
    return this.updateVrRayAt(localX, localY);
  }

  private updateVrRayAt(x: number, y: number): boolean {
    const bounds = this.canvas.getBoundingClientRect();
    const eyeWidth = bounds.width / 2;
    if (eyeWidth <= 0 || bounds.height <= 0 || x < 0 || y < 0 || x > bounds.width || y > bounds.height) return false;
    const rightEye = x >= eyeWidth;
    const eye = undoLensDistortion(
      rightEye ? (x - eyeWidth) / eyeWidth : x / eyeWidth,
      y / bounds.height,
      this.stereo.effectiveDistortion,
    );
    const pointer = rightEye ? this.pointerNdcRight : this.pointerNdc;
    pointer.set(eye.u * 2 - 1, -(eye.v * 2 - 1));
    this.raycaster.setFromCamera(pointer, rightEye ? this.stereo.rightCamera : this.stereo.leftCamera);
    return true;
  }

  private updateHandRayAt(x: number, y: number): boolean {
    if (!this.vrActive) return this.updateRayAt(x, y);
    const bounds = this.canvas.getBoundingClientRect();
    const localX = x - bounds.left;
    const localY = y - bounds.top;
    const eyeWidth = bounds.width / 2;
    const point = viewportPointToNdc({ x: localX, y: localY }, { width: eyeWidth, height: bounds.height });
    if (!point) return false;
    this.pointerNdc.set(point.x, point.y);
    this.raycaster.setFromCamera(this.pointerNdc, this.stereo.leftCamera);
    return true;
  }

  private pickWindow(): { window: SpatialWindow; uv: Vector2 } | null {
    const surfaces = [...this.windows.values()].filter((window) => window.visible).map((window) => window.surface).sort((a, b) => b.renderOrder - a.renderOrder);
    const hit = this.raycaster.intersectObjects(surfaces).sort((a, b) => a.distance - b.distance)[0];
    if (!hit?.uv) return null;
    const window = this.windows.get(hit.object.userData.windowId as string);
    return window ? { window, uv: hit.uv.clone() } : null;
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (this.vrActive) return;
    if (this.handDragging) return;
    this.canvas.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, new Vector2(event.clientX, event.clientY));
    if (this.drag && this.pointers.size === 2) {
      const points = [...this.pointers.values()];
      this.drag.startPinchDistance = Math.max(1, points[0].distanceTo(points[1]));
      this.drag.action = 'resize';
      this.contentPointer = null;
      return;
    }
    if (this.contentPointer && this.pointers.size === 2) {
      const points = [...this.pointers.values()];
      const midpoint = points[0].clone().add(points[1]).multiplyScalar(0.5);
      this.startWindowDrag(this.contentPointer.window, 'resize', midpoint.x, midpoint.y, this.contentPointer.pointerId);
      if (this.drag) this.drag.startPinchDistance = Math.max(1, points[0].distanceTo(points[1]));
      this.contentPointer = null;
      return;
    }
    this.updateRay(event);
    if (this.hooks.keyboard.isOpen) {
      const target = this.hooks.keyboard.keyboard.pick(this.raycaster);
      if (target) target.action();
      return;
    }
    const picked = this.pickWindow();
    if (!picked) {
      this.lookPointer = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw: this.yaw, pitch: this.pitch };
      return;
    }
    const { window, uv } = picked;
    this.focusWindow(window.state.id);
    const region = window.hitTest(uv.x, uv.y);
    if (region.action === 'content') {
      this.contentPointer = {
        pointerId: event.pointerId,
        window,
        region,
        x: event.clientX,
        y: event.clientY,
        lastY: event.clientY,
        moved: false,
      };
      return;
    }
    this.activateWindowRegion(window, region, event.clientX, event.clientY, event);
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.vrActive) return;
    if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, new Vector2(event.clientX, event.clientY));
    if (this.lookPointer?.id === event.pointerId) {
      this.yaw = this.lookPointer.yaw - (event.clientX - this.lookPointer.x) * 0.004;
      this.pitch = MathUtils.clamp(this.lookPointer.pitch - (event.clientY - this.lookPointer.y) * 0.004, -1.25, 1.25);
      this.snapManualYaw();
      return;
    }
    if (this.pointers.size >= 2 && this.drag?.action === 'resize' && this.drag.startPinchDistance) {
      this.updateDrag(event.clientX, event.clientY, this.pointers.size);
      return;
    }
    if (this.contentPointer?.pointerId === event.pointerId && this.pointers.size === 1) {
      const movement = this.contentPointer.lastY - event.clientY;
      if (Math.abs(movement) >= 2) {
        this.contentPointer.window.scrollContent(movement);
        this.contentPointer.lastY = event.clientY;
        this.contentPointer.moved = true;
      }
      return;
    }
    if (!this.drag || this.drag.pointerId !== event.pointerId) return;
    this.updateDrag(event.clientX, event.clientY, this.pointers.size);
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.vrActive) return;
    const pendingContent = this.contentPointer;
    const wasPinching = this.pointers.size > 1;
    this.pointers.delete(event.pointerId);
    if (event.type === 'pointerup' && pendingContent?.pointerId === event.pointerId && !wasPinching && !pendingContent.moved) {
      this.activateWindowRegion(pendingContent.window, pendingContent.region, pendingContent.x, pendingContent.y, event);
    }
    if (pendingContent?.pointerId === event.pointerId) this.contentPointer = null;
    if (this.drag?.pointerId === event.pointerId) this.endWindowDrag();
    if (this.lookPointer?.id === event.pointerId) this.lookPointer = null;
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
  };

  private handleWheel = (event: WheelEvent): void => {
    if (this.vrActive) return;
    this.updateRay(event);
    const picked = this.pickWindow();
    if (!picked) return;
    event.preventDefault();
    uiSound.play('move');
    this.focusWindow(picked.window.state.id);
    if (picked.window.hitTest(picked.uv.x, picked.uv.y).action === 'content') {
      picked.window.scrollContent(event.deltaY);
      return;
    }
    if (picked.window.state.pinned) {
      this.hooks.notify(`${picked.window.definition.name} is pinned. Unpin it to change its depth.`);
      return;
    }
    if (!this.windowManager.beginManipulation(picked.window.state.id, 'depth')) return;
    this.windowManager.applyManipulation({ depth: event.deltaY * 0.004, dt: 1 / 30 });
    this.windowManager.endManipulation();
  };

  private preventContextMenu = (event: Event): void => event.preventDefault();
}

export function overlayTransformMatrix(points: Array<{ x: number; y: number }>, width: number, height: number): number[] {
  const matrix = homographyMatrix(points);
  matrix[0] /= width;
  matrix[1] /= width;
  matrix[3] /= width;
  matrix[4] /= height;
  matrix[5] /= height;
  matrix[7] /= height;
  return matrix;
}

function homographyMatrix(points: Array<{ x: number; y: number }>): number[] {
  const [p0, p1, p2, p3] = points;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  const determinant = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(determinant) < 0.00001) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const g = (dx3 * dy2 - dx2 * dy3) / determinant;
  const h = (dx1 * dy3 - dx3 * dy1) / determinant;
  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;
  return [a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, p0.x, p0.y, 0, 1];
}
