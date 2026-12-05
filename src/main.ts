import './styles.css';
import { tutorialStepsFor } from './core/tutorial';
import { APPLICATIONS, getApplication } from './applications/registry';
import { ai, appendBoundedChatMessage, type ChatMessage } from './core/ai';
import { FrontCamera, RearCamera } from './core/camera';
import { CameraCoordinator } from './core/cameraCoordinator';
import { deviceStatusText, inspectDevices, requestBluetoothDevice } from './core/deviceCapabilities';
import { ensurePanoramaUrl, getPanoramaUrl, initializePanoramaLibrary, releasePanoramaUrls } from './core/environments';
import { MotionController } from './core/motion';
import { isFirstLaunch, loadSettings, loadWindowRecords, saveSettings, saveWindowRecords, sanitizeSettings } from './core/settings';
import { findNewerBuild, registerAppServiceWorker } from './core/serviceWorkerRegistration';
import { createUpdateNotice } from './core/updateNotice';
import { storage } from './core/storage';
import { viewerProfile } from './spatial/viewerProfiles';
import { IMMERSIVE_ENVIRONMENTS } from './spatial/environments';
import { applyInterfacePalette, getInterfacePalette, HAND_COLORS, INTERFACE_PALETTES } from './core/theme';
import { uiSound, type UiSoundName } from './core/uiSound';
import type { GamepadCommand, GamepadControl } from './input/gamepad';
import { UniversalKeyboardManager } from './input/keyboardManager';
import { SpatialScene } from './spatial/scene';
import { createInterfaceIcon } from './spatial/interfaceIcons';
import { ArmTracker } from './tracking/armTracking';
import { HandTracker } from './tracking/handTracking';
import type { AppSettings, EnvironmentId, StoredFileMetadata, TextRequestOptions, WindowState } from './types';
import type { SpatialCapabilities } from './spatial/intelligence/types';

function element<T extends HTMLElement>(id: string): T {
  const result = document.getElementById(id);
  if (!result) throw new Error(`Missing interface element: ${id}`);
  return result as T;
}

const canvas = element<HTMLCanvasElement>('spatial-canvas');
const launcher = element('launcher');
const settingsPanel = element('settings-panel');
const utilityPanel = element('utility-panel');
const utilityContent = element('utility-content');
const emptyState = element('window-empty');
const toastElement = element('toast');
const updateButton = element<HTMLButtonElement>('update-button');
// The worker already precached the new shell, so a reload is the whole update — offered, never forced.
const updateNotice = createUpdateNotice(
  updateButton,
  () => findNewerBuild(import.meta.env.BASE_URL, location.href),
  () => notify('A newer build is available.'),
);
const modalBackdrop = element('modal-backdrop');
const modalContent = element('modal-content');
const modalTitle = element('modal-title');
const handCursor = element('hand-cursor');
const handsButton = element<HTMLButtonElement>('hands-button');
const handModelButton = element<HTMLButtonElement>('hand-model-button');
let settings = loadSettings();
document.body.classList.toggle('camera-environment', settings.environment === 'camera');
uiSound.configure(settings);
applyInterfacePalette(settings.palette);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let vrActive = false;
let vrEntering = false;
let vrGeneration = 0;
let handsActive = false;
let handsBusy = false;
let vrHandsStarting = false;
let handRequestGeneration = 0;
let handCameraOwner: string | null = null;
let handSource: 'rear' | 'front' = 'rear';
let vrAutoHands = false;
let vrHandsWereActive = false;
let vrEnvironmentBeforeEntry: EnvironmentId | null = null;
let vrForcedCamera = false;
let vrMotionWasEnabled = false;
let vrMotionWasGyro = false;
let spatialCameraOwner: string | null = null;
let spatialModeGeneration = 0;
let environmentCameraOwner: string | null = null;
let environmentCameraGeneration = 0;
let manualCameraOwned = false;
let vrFullscreenEntered = false;
let vrOrientationLocked = false;
let deviceBusy = false;
let selectedBluetoothName: string | null = null;
let modalResolver: ((value: string | boolean | null) => void) | null = null;
let utilityMode: 'library' | 'ai' | null = null;
let utilityRender: (() => void) | null = null;
let aiAbort: AbortController | null = null;
const aiHistory: ChatMessage[] = [];
const universalKeyboard = new UniversalKeyboardManager({
  getLayout: () => settings.keyboardLayout,
  getTransparency: () => settings.glassTransparency,
  getAccent: () => getInterfacePalette(settings.palette).accent,
  isVrActive: () => vrActive,
  notify,
});

interface HandFrame {
  x: number;
  y: number;
  pinching: boolean;
  progress: number;
  cursor: boolean;
  hands: Array<{ id: number; handedness: string; landmarks: Array<{ x: number; y: number; z?: number; visibility?: number }>; pinching: boolean }>;
  arms: Array<{ x: number; y: number; z?: number; visibility?: number }>;
}

function notify(message: string): void {
  if (vrActive) scene.showSpatialNotification(message);
  toastElement.textContent = message;
  toastElement.classList.add('show');
  if (toastTimer) globalThis.clearTimeout(toastTimer);
  toastTimer = globalThis.setTimeout(() => toastElement.classList.remove('show'), 3600);
}

function setStatus(id: string, text: string, error = false): void {
  const pill = element(id);
  pill.classList.toggle('muted', !error && /off|touch|unavailable/i.test(text));
  pill.classList.toggle('error', error);
  const label = pill.querySelector('span');
  if (label) label.textContent = text;
}

function syncHandControls(active: boolean): void {
  handsActive = active;
  document.body.classList.toggle('hands-on', active);
  handsButton.classList.toggle('active', active);
  handsButton.setAttribute('aria-pressed', String(active));
  handsButton.setAttribute('aria-label', active ? 'Disable hand controls' : 'Enable hand controls');
  handsButton.title = active ? 'Disable hand controls' : 'Enable hand controls';
  if (!active) {
    handCursor.classList.add('hidden');
    handCursor.classList.remove('pinching');
  }
}

function syncHandModelControl(): void {
  const shown = settings.showHandModel !== false;
  handModelButton.classList.toggle('active', shown);
  handModelButton.setAttribute('aria-pressed', String(shown));
  handModelButton.setAttribute('aria-label', shown ? 'Hide the 3D hand model' : 'Show the 3D hand model');
  handModelButton.title = shown ? 'Hide the 3D hand model' : 'Show the 3D hand model';
}

function toggleHandModel(force?: boolean): void {
  const next = force ?? settings.showHandModel === false;
  updateSettings({ showHandModel: next });
  notify(next
    ? '3D hands shown. Hand navigation keeps working the same way.'
    : '3D hands hidden. The cursor and every gesture still work.');
}

function updateHandFrame(frame: HandFrame | null): void {
  if (!frame) {
    handCursor.classList.add('hidden');
    handCursor.classList.remove('pinching');
    return;
  }
  handCursor.classList.toggle('hidden', !frame.cursor || vrActive);
  handCursor.classList.toggle('pinching', frame.pinching);
  handCursor.style.left = `${frame.x}px`;
  handCursor.style.top = `${frame.y}px`;
  handCursor.style.setProperty('--hand-progress', `${frame.progress * 360}deg`);
}

function activateDomElement(x: number, y: number): boolean {
  const target = document.elementFromPoint(x, y);
  if (!(target instanceof Element) || target === handCursor || target.id === 'spatial-canvas') return false;
  if (target.closest('iframe, .orientation-warning, .boot-screen')) return true;
  const label = target.closest('label');
  const control = target.closest<HTMLElement>('button, input, textarea, select, a, [role="button"], [contenteditable="true"]') ?? label?.querySelector<HTMLElement>('input, textarea, select');
  if (!control) return Boolean(target.closest('.topbar, .dock, #launcher, #settings-panel, #modal-backdrop'));
  if (control.matches(':disabled')) return true;
  if (control instanceof HTMLInputElement && control.type === 'range') {
    const bounds = control.getBoundingClientRect();
    const direction = x < bounds.left + bounds.width / 2 ? -1 : 1;
    const step = Number(control.step) || 1;
    const next = Math.min(Number(control.max), Math.max(Number(control.min), Number(control.value) + step * direction));
    control.value = String(next);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if (control instanceof HTMLSelectElement) {
    const bounds = control.getBoundingClientRect();
    const direction = x < bounds.left + bounds.width / 2 ? -1 : 1;
    control.selectedIndex = (control.selectedIndex + direction + control.options.length) % control.options.length;
    control.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if (control instanceof HTMLTextAreaElement || control.isContentEditable || (control instanceof HTMLInputElement && ['text', 'url', 'search', 'email', 'password'].includes(control.type))) {
    control.focus();
    universalKeyboard.openDom(control);
    return true;
  }
  const init: PointerEventInit = { clientX: x, clientY: y, pointerId: -2, pointerType: 'hand', bubbles: true };
  control.dispatchEvent(new PointerEvent('pointerdown', init));
  control.dispatchEvent(new PointerEvent('pointerup', init));
  control.click();
  return true;
}

function refreshDeviceStatus(): void {
  const status = inspectDevices();
  const connected = status.gamepads.length > 0;
  const button = element<HTMLButtonElement>('device-button');
  button.disabled = deviceBusy;
  button.classList.toggle('active', connected);
  button.setAttribute('aria-pressed', String(connected));
  button.setAttribute('aria-label', connected ? `Authorize Bluetooth devices; ${status.gamepads.length} game controller connected` : 'Authorize Bluetooth devices');
  button.title = connected ? status.gamepads.map((gamepad) => `${gamepad.id} (${gamepad.mapping})`).join(', ') : 'Bluetooth devices and game controllers';
  element('device-status-text').textContent = `${deviceStatusText(status)}${selectedBluetoothName ? ` • Selected: ${selectedBluetoothName}` : ''}`;
  const accessButton = element<HTMLButtonElement>('device-access-button');
  accessButton.disabled = deviceBusy;
  accessButton.textContent = deviceBusy ? 'Waiting for Bluetooth selection…' : 'Authorize Bluetooth devices';
}

async function requestDeviceAccess(): Promise<void> {
  if (deviceBusy) return;
  deviceBusy = true;
  refreshDeviceStatus();
  uiSound.unlock();
  try {
    const device = await requestBluetoothDevice();
    selectedBluetoothName = device.name || 'Bluetooth device';
    uiSound.play('connect');
    notify(`${selectedBluetoothName} selected. For a controller, also pair it in system settings and press a button; Gamepad detection is separate from Web Bluetooth.`);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') {
      notify('No Bluetooth device was selected.');
    } else {
      uiSound.play('error');
      notify(error instanceof Error ? error.message : 'Bluetooth device access failed.');
    }
  } finally {
    deviceBusy = false;
    refreshDeviceStatus();
  }
}

function visibleDomControls(): HTMLElement[] {
  const selector = 'button, input:not([type="hidden"]), textarea, select, a[href], [tabindex]:not([tabindex="-1"])';
  const scope = modalBackdrop.classList.contains('open') ? modalBackdrop : document;
  return [...scope.querySelectorAll<HTMLElement>(selector)].filter((control) => {
    if (control.matches(':disabled') || control.getAttribute('aria-hidden') === 'true' || control.closest('[inert], [aria-hidden="true"]')) return false;
    const style = getComputedStyle(control);
    const bounds = control.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && bounds.width > 0 && bounds.height > 0
      && bounds.bottom > 0 && bounds.right > 0 && bounds.top < innerHeight && bounds.left < innerWidth;
  });
}

function focusDomControl(control: HTMLElement): void {
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function moveDomFocus(direction: 'up' | 'down' | 'left' | 'right'): void {
  const controls = visibleDomControls();
  if (!controls.length) return;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const currentIndex = active ? controls.indexOf(active) : -1;
  if (currentIndex >= 0 && active instanceof HTMLInputElement && active.type === 'range' && (direction === 'left' || direction === 'right')) {
    const step = Number(active.step) || 1;
    active.value = String(Math.min(Number(active.max), Math.max(Number(active.min), Number(active.value) + step * (direction === 'left' ? -1 : 1))));
    active.dispatchEvent(new Event('input', { bubbles: true }));
    active.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  if (currentIndex >= 0 && active instanceof HTMLSelectElement && (direction === 'left' || direction === 'right')) {
    active.selectedIndex = (active.selectedIndex + (direction === 'left' ? -1 : 1) + active.options.length) % active.options.length;
    active.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  if (!active || currentIndex === -1) {
    focusDomControl(controls[0]);
    uiSound.play('move');
    return;
  }
  const origin = active.getBoundingClientRect();
  const x = origin.left + origin.width / 2;
  const y = origin.top + origin.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const candidate of controls) {
    if (candidate === active) continue;
    const bounds = candidate.getBoundingClientRect();
    const dx = bounds.left + bounds.width / 2 - x;
    const dy = bounds.top + bounds.height / 2 - y;
    const primary = direction === 'left' ? -dx : direction === 'right' ? dx : direction === 'up' ? -dy : dy;
    const secondary = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
    if (primary <= 6) continue;
    const score = primary + secondary * 1.6;
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  if (!best) best = direction === 'left' || direction === 'up' ? controls[controls.length - 1] : controls[0];
  focusDomControl(best);
  uiSound.play('move');
}

function activateFocusedDomControl(): void {
  const controls = visibleDomControls();
  const active = document.activeElement instanceof HTMLElement && controls.includes(document.activeElement)
    ? document.activeElement
    : controls[0];
  if (!active) return;
  if (active instanceof HTMLInputElement && active.type === 'range') {
    moveDomFocus('right');
    return;
  }
  if (active instanceof HTMLSelectElement) {
    active.selectedIndex = (active.selectedIndex + 1) % active.options.length;
    active.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  if (active instanceof HTMLTextAreaElement || active.isContentEditable || (active instanceof HTMLInputElement && ['text', 'url', 'search', 'email', 'password'].includes(active.type))) {
    active.focus();
    universalKeyboard.openDom(active);
    return;
  }
  active.click();
}

function handleGamepadDomInput(control: GamepadControl): boolean {
  if (control === 'a') {
    activateFocusedDomControl();
    return true;
  }
  if (control === 'up' || control === 'down' || control === 'left' || control === 'right') {
    moveDomFocus(control);
    return true;
  }
  return false;
}

function handleGamepadCommand(command: GamepadCommand): void {
  if (vrActive && command !== 'back') return;
  if (modalBackdrop.classList.contains('open') && command !== 'back') return;
  switch (command) {
    case 'back':
      if (modalBackdrop.classList.contains('open')) closeModal();
      else if (universalKeyboard.isOpen) closeKeyboard();
      else if (utilityPanel.classList.contains('open')) closeUtility();
      else if (vrActive && scene.dismissSpatialPrompt()) return;
      else if (vrActive) setVrActive(false);
      else {
        toggleLauncher(false);
        toggleSettings(false);
      }
      break;
    case 'launcher':
      if (vrActive) openOrFocusApp('windows');
      else toggleLauncher();
      break;
    case 'settings':
      if (vrActive) openOrFocusApp('settings');
      else toggleSettings();
      break;
    case 'keyboard': toggleKeyboard(); break;
    case 'windows': openOrFocusApp('windows'); break;
    case 'environment': openOrFocusApp('environments'); break;
    case 'guide':
      if (vrActive) scene.showSpatialGuide();
      else showControlsGuide();
      break;
  }
}

function currentHandCamera(): RearCamera | FrontCamera {
  return cameraCoordinator.getCamera(handCameraOwner) as RearCamera | FrontCamera;
}

function releaseHandCamera(): void {
  const owner = handCameraOwner;
  handCameraOwner = null;
  if (owner) cameraCoordinator.release(owner);
  handSource = 'rear';
}

function releaseEnvironmentRequest(): void {
  environmentCameraGeneration += 1;
  if (environmentCameraOwner) rearCamera.release(environmentCameraOwner);
  environmentCameraOwner = null;
}

async function requestEnvironmentCamera(): Promise<boolean> {
  if (environmentCameraOwner && rearCamera.active) return true;
  releaseEnvironmentRequest();
  const generation = environmentCameraGeneration;
  const owner = `environment:${generation}`;
  try {
    const lease = await rearCamera.acquire(owner);
    if (generation !== environmentCameraGeneration || !rearCamera.active) {
      lease.release();
      return false;
    }
    environmentCameraOwner = owner;
    return true;
  } catch {
    if (generation === environmentCameraGeneration) environmentCameraOwner = null;
    return false;
  }
}

function disableHandControls(): void {
  handRequestGeneration += 1;
  if (handTracker.active) handTracker.disable();
  armTracker.disable();
  syncHandControls(false);
  releaseHandCamera();
  handsActive = false;
}

async function acquireHandCamera(preferFront: boolean, owner: string, current: () => boolean): Promise<boolean> {
  releaseHandCamera();
  const source = await cameraCoordinator.acquire(owner, preferFront && !vrActive);
  if (!current() || !source) return false;
  handCameraOwner = owner;
  handSource = source === 'user' ? 'front' : 'rear';
  return true;
}

async function enableHandControls(vrEntryGeneration = vrGeneration): Promise<boolean> {
  if (!handTracker.available) {
    notify('Hand controls need WebAssembly, which is unavailable in this browser. Hand navigation cannot start.');
    return false;
  }
  const request = ++handRequestGeneration;
  const current = (): boolean => request === handRequestGeneration && vrEntryGeneration === vrGeneration;
  try {
    const owner = `hands:${request}`;
    const acquired = await acquireHandCamera(vrActive, owner, current);
    if (!acquired || !current()) return false;
    const enabled = await handTracker.enable();
    if (!current()) return false;
    if (!enabled || !currentHandCamera().ready) {
      disableHandControls();
      return false;
    }
    handsActive = true;
    syncHandControls(true);
    if (vrActive) vrAutoHands = true;
    notify(handSource === 'front'
      ? 'Front-camera hands active. Point and pinch to select; use two hands to resize.'
      : vrActive
        ? 'Rear-camera hands active. Hold your hands in front of the phone; passthrough stays live.'
        : 'Hands active. Point and pinch to activate; use two hands over a window to pinch-resize it.');
    return true;
  } catch {
    if (!current()) return false;
    disableHandControls();
    notify('Hand tracking could not access a camera. Check camera permission and close other apps using the camera.');
    return false;
  }
}

async function toggleHandControls(): Promise<void> {
  if (handsBusy || vrHandsStarting) return;
  handsBusy = true;
  handsButton.disabled = true;
  try {
    if (handsActive || handTracker.active) {
      vrAutoHands = false;
      disableHandControls();
      return;
    }
    await enableHandControls();
  } finally {
    handsBusy = false;
    handsButton.disabled = false;
  }
}

function updateConnectionStatus(): void {
  setStatus('connection-status', navigator.onLine ? 'Online' : 'Offline', !navigator.onLine);
}

function updateMotionStatus(message: string, error = false): void {
  const tracking = motion.enabled && motion.hasData;
  setStatus('motion-status', error ? 'Motion issue' : tracking ? 'Head tracking' : motion.enabled ? 'Motion waiting' : 'Touch look', error);
  const button = element<HTMLButtonElement>('motion-button');
  button.setAttribute('aria-pressed', String(motion.enabled));
  button.setAttribute('aria-label', motion.enabled ? 'Disable motion controls' : 'Enable motion controls');
  button.title = motion.enabled ? 'Disable motion controls' : 'Motion controls';
  if (error || /active|calibrated|enabled/i.test(message)) notify(message);
}

function updateCameraStatus(message: string, error = false): void {
  const cameraLabel = rearCamera.active
    ? rearCamera.facingMode === 'unknown' ? 'Camera • facing unknown' : 'Rear camera'
    : 'Camera off';
  setStatus('camera-status', error ? 'Camera issue' : cameraLabel, error);
  const button = element<HTMLButtonElement>('camera-button');
  button.setAttribute('aria-pressed', String(rearCamera.active));
  button.setAttribute('aria-label', rearCamera.active ? 'Disable rear camera' : 'Enable rear camera');
  button.title = rearCamera.active ? 'Disable rear camera' : 'Rear camera';
  if (!rearCamera.active) {
    if (rearCamera.health === 'failed') cameraCoordinator.releaseAll();
    environmentCameraOwner = null;
    spatialCameraOwner = null;
    manualCameraOwned = false;
    if (handsActive && handSource !== 'front') disableHandControls();
  }
  if (error || /active|off/i.test(message)) notify(message);
}

const motion = new MotionController(updateMotionStatus);
const rearCamera = new RearCamera(updateCameraStatus);
const frontCamera = new FrontCamera((message, error = false) => {
  notify(message);
  if (error && handCameraOwner && handSource === 'front') disableHandControls();
});
const cameraCoordinator = new CameraCoordinator(rearCamera, frontCamera);
const handTracker = new HandTracker((message, error = false) => {
  notify(message);
  if (error) disableHandControls();
});
const armTracker = new ArmTracker((message, error = false) => {
  if (error) notify(message);
});

function setPanelOpen(panel: HTMLElement, open: boolean): void {
  panel.classList.toggle('open', open);
  panel.inert = !open;
  panel.setAttribute('aria-hidden', String(!open));
}

/**
 * The "more tools" popover. The top bar keeps only what a first visit needs — the launcher is in
 * the dock, so the bar shows Settings and Enter VR — and everything else lives here, which is
 * what keeps every control on screen on a 390 px phone instead of running off the edge.
 */
const topbarMore = element('topbar-more');
const moreButton = element<HTMLButtonElement>('more-button');

/**
 * The popover is `position: fixed`, so it is anchored to the viewport rather than to the bar.
 * Clamping its box to the visual viewport keeps it on screen when the phone is rotated or the
 * on-screen keyboard shrinks the visible area.
 */
function placeTopbarMore(): void {
  if (!topbarMore.classList.contains('open')) return;
  const rect = topbarMore.getBoundingClientRect();
  const maxRight = globalThis.innerWidth - 10;
  const maxBottom = globalThis.innerHeight - 10;
  if (rect.right > maxRight) topbarMore.style.right = `${Math.max(10, globalThis.innerWidth - maxRight)}px`;
  if (rect.bottom > maxBottom) {
    topbarMore.style.maxHeight = `${Math.max(160, maxBottom - rect.top)}px`;
    topbarMore.style.overflowY = 'auto';
  }
}

function toggleTopbarMore(force?: boolean): void {
  const open = force ?? !topbarMore.classList.contains('open');
  if (open === topbarMore.classList.contains('open')) return;
  setPanelOpen(topbarMore, open);
  moreButton.classList.toggle('active', open);
  moreButton.setAttribute('aria-expanded', String(open));
  moreButton.setAttribute('aria-label', open ? 'Close more tools' : 'More tools');
  if (open) {
    toggleLauncher(false);
    toggleSettings(false);
    closeUtility();
    placeTopbarMore();
    focusPanelControl(topbarMore, 'button');
  }
}

globalThis.addEventListener('resize', placeTopbarMore, { passive: true });
globalThis.addEventListener('orientationchange', () => globalThis.setTimeout(placeTopbarMore, 120), { passive: true });

moreButton.onclick = () => toggleTopbarMore();

// Any control inside the popover closes it, so the next tap lands on the interface, not the menu.
topbarMore.addEventListener('click', (event) => {
  if ((event.target as Element | null)?.closest('button')) toggleTopbarMore(false);
});

function focusPanelControl(panel: HTMLElement, selector: string): void {
  requestAnimationFrame(() => panel.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));
}

function restorePanelFocus(panel: HTMLElement, fallback: HTMLElement): void {
  if (panel.contains(document.activeElement)) fallback.focus({ preventScroll: true });
}

function toggleLauncher(force?: boolean): void {
  const open = force ?? !launcher.classList.contains('open');
  if (open) toggleTopbarMore(false);
  if (open === launcher.classList.contains('open')) return;
  setPanelOpen(launcher, open);
  uiSound.play(open ? 'open' : 'close');
  const button = element<HTMLButtonElement>('launcher-button');
  button.classList.toggle('active', open);
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-label', open ? 'Close launcher' : 'Open launcher');
  if (open) {
    toggleSettings(false);
    closeKeyboard();
    closeUtility();
    focusPanelControl(launcher, '.launcher-app');
  } else {
    restorePanelFocus(launcher, button);
  }
}

function toggleSettings(force?: boolean): void {
  const open = force ?? !settingsPanel.classList.contains('open');
  if (open) toggleTopbarMore(false);
  if (open === settingsPanel.classList.contains('open')) return;
  setPanelOpen(settingsPanel, open);
  uiSound.play(open ? 'open' : 'close');
  const button = element<HTMLButtonElement>('settings-button');
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-label', open ? 'Close settings' : 'Open settings');
  if (open) {
    toggleLauncher(false);
    closeKeyboard();
    closeUtility();
    focusPanelControl(settingsPanel, '#settings-close');
  } else {
    restorePanelFocus(settingsPanel, button);
  }
}

function closeUtility(): void {
  const wasOpen = utilityMode !== null;
  const previousMode = utilityMode;
  if (utilityMode === 'ai') aiAbort?.abort();
  setPanelOpen(utilityPanel, false);
  utilityMode = null;
  utilityRender = null;
  if (wasOpen) uiSound.play('close');
  for (const id of ['library-button', 'ai-button']) {
    const button = element<HTMLButtonElement>(id);
    button.classList.remove('active');
    button.setAttribute('aria-expanded', 'false');
  }
  if (wasOpen && previousMode) {
    const active = document.activeElement;
    if (active && utilityPanel.contains(active)) element<HTMLButtonElement>(`${previousMode}-button`).focus({ preventScroll: true });
  }
}

function closeKeyboard(): void {
  const wasOpen = universalKeyboard.isOpen;
  universalKeyboard.close();
  element('keyboard-button').classList.remove('active');
  if (wasOpen) uiSound.play('close');
}

function toggleKeyboard(): void {
  if (universalKeyboard.isOpen) closeKeyboard();
  else {
    toggleLauncher(false);
    toggleSettings(false);
    closeUtility();
    scene.showSpatialKeyboard();
    element('keyboard-button').classList.add('active');
    uiSound.play('open');
  }
}

function openUtility(mode: 'library' | 'ai'): void {
  closeKeyboard();
  if (utilityMode === mode) {
    closeUtility();
    return;
  }
  toggleLauncher(false);
  toggleSettings(false);
  closeUtility();
  utilityMode = mode;
  setPanelOpen(utilityPanel, true);
  for (const id of ['library-button', 'ai-button']) element<HTMLButtonElement>(id).setAttribute('aria-expanded', String(id === `${mode}-button`));
  element(`${mode}-button`).classList.add('active');
  element('utility-title').textContent = mode === 'library' ? 'Shared library' : 'AI assistant';
  element('utility-eyebrow').textContent = mode === 'library' ? 'LOCAL MEDIA' : 'OPENAI • OPTIONAL';
  uiSound.play('open');
  if (mode === 'library') renderLibrary();
  else renderAiPanel();
  focusPanelControl(utilityPanel, '#utility-content button');
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function openSharedFile(appId: 'photos' | 'video', metadata: StoredFileMetadata): void {
  void storage.getFile(metadata.id).then((file) => {
    if (!file) return;
    let window = [...scene.windows.values()].find((candidate) => candidate.state.appId === appId);
    if (!window) window = scene.openApp(appId) ?? undefined;
    if (!window) return;
    scene.focusWindow(window.state.id);
    window.openFile(file);
    closeUtility();
  }).catch((error: unknown) => notify(error instanceof Error ? error.message : 'Could not open local media.'));
}

function renderLibrary(): void {
  utilityContent.replaceChildren();
  const description = document.createElement('p');
  description.className = 'utility-description';
  description.textContent = 'Import photos and videos before putting on the headset. Files stay in this browser and open directly in Photos or Video.';
  const actions = document.createElement('div');
  actions.className = 'library-actions';
  const importButton = document.createElement('button');
  importButton.type = 'button';
  importButton.className = 'primary-button';
  importButton.textContent = 'Import media';
  const refreshButton = document.createElement('button');
  refreshButton.type = 'button';
  refreshButton.className = 'secondary-button';
  refreshButton.textContent = 'Refresh';
  actions.append(importButton, refreshButton);
  const list = document.createElement('div');
  list.className = 'library-list';
  utilityContent.append(description, actions, list);

  const refresh = async (): Promise<void> => {
    if (utilityMode !== 'library') return;
    refreshButton.disabled = true;
    list.textContent = 'Loading local media…';
    try {
      const files = (await storage.listFileMetadata()).filter((file) => file.type.startsWith('image/') || file.type.startsWith('video/'));
      if (utilityMode !== 'library') return;
      list.replaceChildren();
      if (!files.length) {
        const empty = document.createElement('p');
        empty.className = 'utility-description';
        empty.textContent = 'No photos or videos yet. Use Import media to add them.';
        list.append(empty);
        return;
      }
      for (const file of files) {
        const item = document.createElement('article');
        item.className = 'library-item';
        const head = document.createElement('div');
        head.className = 'library-item-head';
        const type = document.createElement('span');
        type.className = 'library-type';
        type.textContent = file.type.startsWith('video/') ? '▶' : '✦';
        const identity = document.createElement('div');
        identity.style.minWidth = '0';
        identity.style.flex = '1';
        const name = document.createElement('div');
        name.className = 'library-name';
        name.textContent = file.name;
        name.title = file.name;
        const detail = document.createElement('div');
        detail.className = 'library-detail';
        detail.textContent = `${file.type.startsWith('video/') ? 'Video' : 'Image'} • ${formatFileSize(file.size)} • ${new Date(file.createdAt).toLocaleDateString()}`;
        identity.append(name, detail);
        head.append(type, identity);
        const itemActions = document.createElement('div');
        itemActions.className = 'library-item-actions';
        if (file.type.startsWith('image/')) {
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'secondary-button';
          open.textContent = 'Open in Photos';
          open.onclick = () => openSharedFile('photos', file);
          itemActions.append(open);
        } else {
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'secondary-button';
          open.textContent = 'Play in Video';
          open.onclick = () => openSharedFile('video', file);
          itemActions.append(open);
        }
        item.append(head, itemActions);
        list.append(item);
      }
    } catch (error) {
      list.textContent = error instanceof Error ? error.message : 'Could not read local media.';
    } finally {
      refreshButton.disabled = false;
    }
  };

  importButton.onclick = () => {
    void pickFiles('image/*,video/*', true).then(async (files) => {
      let imported = 0;
      for (const file of files) {
        try {
          await storage.putFile(file);
          imported += 1;
        } catch (error) {
          notify(error instanceof Error ? error.message : 'Could not import media.');
        }
      }
      notify(`${imported} media file${imported === 1 ? '' : 's'} imported.`);
      await refresh();
    }).catch((error: unknown) => notify(error instanceof Error ? error.message : 'Could not import media.'));
  };
  refreshButton.onclick = () => { void refresh(); };
  utilityRender = () => { void refresh(); };
  void refresh();
}

function renderAiPanel(): void {
  utilityContent.replaceChildren();
  const description = document.createElement('p');
  description.className = 'utility-description';
  description.textContent = 'Optional OpenAI assistant. Your key is held in memory for this session only and is never saved by VISI0N OS.';
  const warning = document.createElement('p');
  warning.className = 'privacy-warning';
  warning.textContent = 'Privacy: prompts and chat history are sent to OpenAI only when you press Send. Do not include private camera, file, or scan content.';

  const keyField = document.createElement('label');
  keyField.className = 'ai-field';
  keyField.textContent = 'OpenAI API key';
  const keyInput = document.createElement('input');
  keyInput.type = 'password';
  keyInput.autocomplete = 'off';
  keyInput.spellcheck = false;
  keyInput.placeholder = ai.hasApiKey() ? 'Key active for this session' : 'sk-…';
  const keyActions = document.createElement('div');
  keyActions.className = 'ai-actions';
  const saveKey = document.createElement('button');
  saveKey.type = 'button';
  saveKey.className = 'secondary-button';
  saveKey.textContent = 'Use key';
  const forgetKey = document.createElement('button');
  forgetKey.type = 'button';
  forgetKey.className = 'secondary-button';
  forgetKey.textContent = 'Forget key';
  keyActions.append(saveKey, forgetKey);
  keyField.append(keyInput, keyActions);

  const modelField = document.createElement('label');
  modelField.className = 'ai-field';
  modelField.textContent = 'Model';
  const modelInput = document.createElement('input');
  modelInput.type = 'text';
  modelInput.value = 'gpt-4o-mini';
  modelInput.autocomplete = 'off';
  modelField.append(modelInput);

  const promptField = document.createElement('label');
  promptField.className = 'ai-field';
  promptField.textContent = 'Message';
  const promptInput = document.createElement('textarea');
  promptInput.placeholder = 'Ask the assistant to help with your spatial workspace…';
  promptField.append(promptInput);

  const sendActions = document.createElement('div');
  sendActions.className = 'ai-actions';
  const sendButton = document.createElement('button');
  sendButton.type = 'button';
  sendButton.className = 'primary-button';
  sendButton.textContent = 'Send';
  const cancelButton = document.createElement('button');
  cancelButton.type = 'button';
  cancelButton.className = 'secondary-button';
  cancelButton.textContent = 'Cancel';
  cancelButton.disabled = true;
  sendActions.append(sendButton, cancelButton);
  const response = document.createElement('pre');
  response.className = 'ai-response';
  response.setAttribute('aria-live', 'polite');

  saveKey.onclick = () => {
    try {
      ai.setApiKey(keyInput.value);
      keyInput.value = '';
      keyInput.placeholder = 'Key active for this session';
      notify('OpenAI key activated in memory. It will be forgotten when this page closes.');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Enter a valid API key.');
    }
  };
  forgetKey.onclick = () => {
    aiAbort?.abort();
    aiAbort = null;
    ai.forgetApiKey();
    aiHistory.length = 0;
    keyInput.value = '';
    keyInput.placeholder = 'sk-…';
    response.textContent = '';
    sendButton.disabled = false;
    cancelButton.disabled = true;
    notify('OpenAI key and chat history forgotten.');
  };
  cancelButton.onclick = () => aiAbort?.abort();
  sendButton.onclick = () => {
    const prompt = promptInput.value.trim();
    if (!prompt) {
      notify('Enter a message first.');
      return;
    }
    if (!ai.hasApiKey()) {
      notify('Set an OpenAI API key before sending.');
      keyInput.focus();
      return;
    }
    const userMessage = appendBoundedChatMessage(aiHistory, { role: 'user', content: prompt });
    promptInput.value = '';
    const controller = new AbortController();
    aiAbort = controller;
    sendButton.disabled = true;
    cancelButton.disabled = false;
    response.textContent = 'Thinking…';
    void ai.send([{ role: 'system', content: 'You are a concise assistant inside a spatial computing interface. Be practical and honest about device limitations.' }, ...aiHistory], { model: modelInput.value, signal: controller.signal }).then((answer) => {
      if (aiAbort !== controller) return;
      appendBoundedChatMessage(aiHistory, { role: 'assistant', content: answer });
      response.textContent = answer;
    }).catch((error: unknown) => {
      if (aiAbort !== controller) return;
      const index = aiHistory.indexOf(userMessage);
      if (index >= 0) aiHistory.splice(index, 1);
      response.textContent = error instanceof Error ? error.message : 'The AI request failed.';
    }).finally(() => {
      if (aiAbort !== controller) return;
      aiAbort = null;
      sendButton.disabled = false;
      cancelButton.disabled = true;
    });
  };
  utilityContent.append(description, warning, keyField, modelField, promptField, sendActions, response);
  utilityRender = () => promptInput.focus();
}

function updateSpatialStatus(capabilities: SpatialCapabilities): void {
  const label = capabilities.activeMode === 'off' ? 'Off' : capabilities.activeMode === 'full' ? 'Full • metric' : capabilities.activeMode === 'camera' ? 'Camera • relative' : 'Economy • orientation';
  setStatus('spatial-status', label, capabilities.activeMode === 'off' && capabilities.requestedMode !== 'off');
}

async function setSpatialMode(mode: AppSettings['spatialMode'], requestSensors = vrActive): Promise<void> {
  const generation = ++spatialModeGeneration;
  if (spatialCameraOwner) {
    rearCamera.release(spatialCameraOwner);
    spatialCameraOwner = null;
  }
  let cameraAvailable = false;
  if (requestSensors && (mode === 'camera' || mode === 'full')) {
    const owner = `spatial:${generation}`;
    try {
      const lease = await rearCamera.acquire(owner);
      if (generation !== spatialModeGeneration) {
        lease.release();
        return;
      }
      spatialCameraOwner = owner;
      cameraAvailable = rearCamera.ready;
    } catch {
      if (generation !== spatialModeGeneration) return;
      notify('Spatial analysis needs rear-camera permission. VR remains available without it.');
    }
  }
  if (generation !== spatialModeGeneration) return;
  try {
    if (mode === 'off') {
      if (!vrActive && motion.enabled) await motion.enable({ gyro: false });
    } else if (requestSensors) {
      await motion.enable({ gyro: true, landscapeOnly: vrActive, onGyro: (sample) => {
        if (generation !== spatialModeGeneration) return;
        const orientation = motion.getTarget() ?? scene.camera.quaternion;
        scene.ingestMotion({
          timestamp: sample.timestamp,
          quaternion: [orientation.x, orientation.y, orientation.z, orientation.w],
          gyro: [sample.angularVelocity.x, sample.angularVelocity.y, sample.angularVelocity.z],
        });
      } });
    }
  } catch (error) {
    if (generation !== spatialModeGeneration) return;
    notify(error instanceof Error ? error.message : 'Motion fusion could not start.');
  }
  if (generation !== spatialModeGeneration) return;
  try {
    const capabilities = await scene.setSpatialMode(mode, cameraAvailable);
    if (generation !== spatialModeGeneration) return;
    updateSpatialStatus(capabilities);
    if (capabilities.activeMode !== mode) notify(capabilities.reasons.at(-1) ?? `Spatial mode fallback: ${capabilities.activeMode}.`);
  } catch (error) {
    if (generation !== spatialModeGeneration) return;
    setStatus('spatial-status', 'Unavailable', true);
    notify(error instanceof Error ? error.message : 'Spatial analysis could not start.');
  }
}

function updateSettings(partial: Partial<AppSettings>): void {
  const spatialChanged = partial.spatialMode !== undefined && partial.spatialMode !== settings.spatialMode;
  const environmentChanged = partial.environment !== undefined && partial.environment !== settings.environment;
  settings = sanitizeSettings({ ...settings, ...partial });
  document.body.classList.toggle('camera-environment', settings.environment === 'camera');
  uiSound.configure(settings);
  scene.applySettings(settings);
  if (!saveSettings(settings)) notify('Settings are active for this session but could not be persisted.');
  if (spatialChanged) void setSpatialMode(settings.spatialMode);
  if (environmentChanged) {
    releaseEnvironmentRequest();
    if (settings.environment === 'camera') void requestEnvironmentCamera();
  }
  syncSettingsControls();
}

function syncSettingsControls(): void {
  applyInterfacePalette(settings.palette);
  element<HTMLInputElement>('motion-sensitivity').value = String(settings.motionSensitivity);
  element<HTMLSelectElement>('quality-select').value = settings.quality;
  element<HTMLInputElement>('ipd-range').value = String(settings.ipd);
  element<HTMLInputElement>('distance-range').value = String(settings.vrDistance);
  element<HTMLInputElement>('fov-range').value = String(settings.fov);
  element<HTMLInputElement>('distortion-range').value = String(settings.distortion);
  element<HTMLSelectElement>('viewer-profile-select').value = settings.viewerProfile;
  element<HTMLSelectElement>('guardian-enabled-select').value = String(settings.guardianEnabled);
  element<HTMLInputElement>('guardian-cone-range').value = String(settings.guardianConeDegrees);
  element('guardian-cone-output').textContent = `${settings.guardianConeDegrees}°`;
  element<HTMLSelectElement>('turn-mode-select').value = settings.turnMode;
  element<HTMLInputElement>('snap-degrees-range').value = String(settings.snapDegrees);
  element('snap-degrees-output').textContent = `${settings.snapDegrees}°`;
  element<HTMLSelectElement>('vignette-select').value = settings.vignetteComfort;
  element<HTMLInputElement>('horizon-lock-toggle').checked = settings.horizonLock;
  element<HTMLInputElement>('motion-gain-range').value = String(settings.motionGain);
  element('motion-gain-output').textContent = `${settings.motionGain.toFixed(2)}×`;
  element<HTMLInputElement>('stereo-comfort-toggle').checked = settings.stereoComfort;
  element<HTMLInputElement>('spatial-audio-toggle').checked = settings.spatialAudio;
  element('viewer-profile-note').textContent = viewerProfile(settings.viewerProfile).note;
  element<HTMLSelectElement>('layout-select').value = settings.preferredLayout;
  document.querySelectorAll<HTMLButtonElement>('.environment-tile[data-environment]').forEach((button) => {
    const active = button.dataset.environment === (settings.environment === 'camera' ? 'camera' : settings.environment);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  element<HTMLInputElement>('glass-transparency-range').value = String(settings.glassTransparency);
  element<HTMLInputElement>('glass-blur-range').value = String(settings.glassBlur);
  element<HTMLInputElement>('window-scale-range').value = String(settings.defaultWindowScale);
  element<HTMLInputElement>('environment-exposure-range').value = String(settings.environmentExposure);
  element<HTMLInputElement>('hand-smoothing-range').value = String(settings.handSmoothing);
  element<HTMLSelectElement>('camera-rotation-select').value = String(settings.cameraRotation);
  element<HTMLInputElement>('dwell-time-range').value = String(settings.dwellTime);
  element<HTMLSelectElement>('head-lock-select').value = String(settings.headLockDefault);
  element<HTMLSelectElement>('keyboard-layout-select').value = settings.keyboardLayout;
  element<HTMLSelectElement>('taskbar-mode-select').value = settings.taskbarMode;
  element<HTMLSelectElement>('spatial-mode-select').value = settings.spatialMode;
  element<HTMLInputElement>('environment-map-toggle').checked = settings.showEnvironmentMap;
  element<HTMLInputElement>('companion-enabled-toggle').checked = settings.companionEnabled;
  element<HTMLInputElement>('window-inertia-toggle').checked = settings.windowInertia;
  element<HTMLInputElement>('window-snapping-toggle').checked = settings.windowSnapping;
  element<HTMLInputElement>('ui-sound-toggle').checked = settings.uiSoundEnabled;
  element<HTMLInputElement>('ui-sound-volume').value = String(settings.uiSoundVolume);
  element('ui-sound-volume-output').textContent = `${Math.round(settings.uiSoundVolume * 100)}%`;
  document.querySelectorAll<HTMLButtonElement>('.palette-swatch[data-palette]').forEach((button) => {
    const active = button.dataset.palette === settings.palette;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll<HTMLButtonElement>('.hand-color-swatch').forEach((button) => {
    const active = button.dataset.handColor === settings.handColor;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  element<HTMLInputElement>('show-hand-model-toggle').checked = settings.showHandModel !== false;
  element<HTMLInputElement>('hand-gestures-toggle').checked = settings.handGestures !== false;
  syncHandModelControl();
  element('ipd-output').textContent = `${settings.ipd} mm`;
  element('distance-output').textContent = `${settings.vrDistance.toFixed(1)} m`;
  element('fov-output').textContent = `${settings.fov}°`;
  element('distortion-output').textContent = settings.distortion.toFixed(2);
  element('glass-transparency-output').textContent = `${Math.round(settings.glassTransparency * 100)}%`;
  element('glass-blur-output').textContent = `${settings.glassBlur} px`;
  element('window-scale-output').textContent = `${Math.round(settings.defaultWindowScale * 100)}%`;
  element('environment-exposure-output').textContent = settings.environmentExposure.toFixed(2);
  element('hand-smoothing-output').textContent = settings.handSmoothing.toFixed(2);
  element('dwell-time-output').textContent = `${settings.dwellTime.toFixed(1)} s`;
  const alpha = 0.035 + (1 - settings.glassTransparency) * 0.55;
  document.documentElement.style.setProperty('--glass-alpha', alpha.toFixed(3));
  document.documentElement.style.setProperty('--glass-alpha-soft', (alpha * 0.38).toFixed(3));
  document.documentElement.style.setProperty('--glass-blur', `${settings.glassBlur}px`);
}

let modalReturnFocus: HTMLElement | null = null;
const modalInertState = new Map<HTMLElement, boolean>();

function modalFocusableElements(): HTMLElement[] {
  return [...modalBackdrop.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')]
    .filter((control) => control.getClientRects().length > 0 && !control.closest('[inert], [aria-hidden="true"]'));
}

function openModal(focusTarget?: HTMLElement | null): void {
  if (!modalBackdrop.classList.contains('open')) {
    modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const app = element('app');
    for (const child of app.children) {
      if (!(child instanceof HTMLElement) || child === modalBackdrop || child.id === 'boot') continue;
      modalInertState.set(child, child.inert);
      child.inert = true;
    }
  }
  modalBackdrop.inert = false;
  modalBackdrop.setAttribute('aria-hidden', 'false');
  modalBackdrop.classList.add('open');
  requestAnimationFrame(() => (focusTarget ?? modalFocusableElements()[0])?.focus({ preventScroll: true }));
}

function closeModal(value: string | boolean | null = null): void {
  const wasOpen = modalBackdrop.classList.contains('open');
  modalBackdrop.classList.remove('open');
  modalBackdrop.inert = true;
  modalBackdrop.setAttribute('aria-hidden', 'true');
  for (const [element, inert] of modalInertState) element.inert = inert;
  modalInertState.clear();
  if (wasOpen) uiSound.play(value === null ? 'back' : 'close');
  const resolver = modalResolver;
  modalResolver = null;
  resolver?.(value);
  const returnFocus = modalReturnFocus;
  modalReturnFocus = null;
  if (wasOpen && returnFocus?.isConnected && !returnFocus.closest('[inert]')) returnFocus.focus({ preventScroll: true });
}

modalBackdrop.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab') return;
  const controls = modalFocusableElements();
  if (!controls.length) return;
  const first = controls[0];
  const last = controls[controls.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !modalBackdrop.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !modalBackdrop.contains(active))) {
    event.preventDefault();
    first.focus();
  }
});

function requestText(options: TextRequestOptions): Promise<string | null> {
  if (vrActive) return universalKeyboard.open(options);
  closeModal();
  modalTitle.textContent = options.title;
  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'secondary-button';
  cancel.textContent = options.cancelLabel ?? 'Cancel';
  const submit = document.createElement('button');
  submit.type = 'button';
  submit.className = 'primary-button';
  submit.textContent = options.submitLabel;
  actions.append(cancel, submit);
  if (options.mode === 'information' || options.mode === 'confirm') {
    const description = document.createElement('p');
    description.textContent = options.value || options.placeholder || '';
    description.style.whiteSpace = 'pre-line';
    modalContent.replaceChildren(description, actions);
    uiSound.play('open');
    openModal(submit);
    return new Promise<string | null>((resolve) => {
      modalResolver = (value) => resolve(typeof value === 'string' || value === null ? value : null);
      cancel.onclick = () => closeModal(null);
      submit.onclick = () => closeModal(options.value);
    });
  }
  const label = document.createElement('label');
  label.className = 'sr-only';
  label.htmlFor = 'modal-text-field';
  label.textContent = options.title;
  const field: HTMLInputElement | HTMLTextAreaElement = options.multiline ? document.createElement('textarea') : document.createElement('input');
  field.id = 'modal-text-field';
  field.value = options.value;
  field.placeholder = options.placeholder ?? '';
  if (field instanceof HTMLInputElement) {
    field.type = options.secret ? 'password' : 'text';
    field.autocomplete = 'off';
  }
  field.spellcheck = !options.secret;
  field.addEventListener('keydown', (event) => {
    const keyboardEvent = event as KeyboardEvent;
    if (keyboardEvent.key === 'Enter' && !(keyboardEvent.shiftKey && field instanceof HTMLTextAreaElement)) {
      event.preventDefault();
      submit.click();
    }
  });
  modalContent.replaceChildren(label, field, actions);
  uiSound.play('open');
  openModal(field);
  return new Promise<string | null>((resolve) => {
    modalResolver = (value) => resolve(typeof value === 'string' || value === null ? value : null);
    cancel.onclick = () => closeModal(null);
    submit.onclick = () => closeModal(field.value);
  });
}

function requestUrl(current: string): Promise<string | null> {
  return requestText({ title: 'Open a website', value: current, placeholder: 'https://example.com — embedding depends on site permissions', submitLabel: 'Open' });
}

function confirmAction(message: string): Promise<boolean> {
  closeModal();
  modalTitle.textContent = 'Confirm action';
  const description = document.createElement('p');
  description.textContent = message;
  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'secondary-button';
  cancel.textContent = 'Cancel';
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'primary-button';
  confirm.textContent = 'Delete';
  actions.append(cancel, confirm);
  modalContent.replaceChildren(description, actions);
  uiSound.play('open');
  openModal(confirm);
  return new Promise<boolean>((resolve) => {
    modalResolver = (value) => resolve(value === true);
    cancel.onclick = () => closeModal(false);
    confirm.onclick = () => closeModal(true);
  });
}

function showInstallGuide(): void {
  closeModal();
  modalTitle.textContent = 'Install on iPhone';
  const intro = document.createElement('p');
  intro.textContent = 'VISI0N OS is a PWA, not an IPA. Safari cannot install it silently; you confirm the home-screen icon yourself.';
  const list = document.createElement('ol');
  [
    'Open the GitHub Pages site in Safari.',
    'Tap the Share button.',
    'Choose “Add to Home Screen”.',
    'Confirm the name and tap Add.',
    'Launch VISI0N OS from the home screen in landscape.',
  ].forEach((text) => {
    const item = document.createElement('li');
    item.textContent = text;
    list.append(item);
  });
  const note = document.createElement('p');
  note.textContent = 'Camera and motion permissions are requested only when you enable those features. Offline availability begins after the app has loaded once and cached its assets.';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'primary-button';
  close.textContent = 'Got it';
  modalContent.replaceChildren(intro, list, note, close);
  uiSound.play('open');
  openModal(close);
  close.onclick = () => closeModal();
}

let tutorialStep = 0;

/**
 * The first-run tour. Shown once per device (the choice is stored), then reachable again from
 * the guide and from Settings. Each step names one gesture and where it works, because a
 * gesture you cannot find is the same as one that does not exist.
 */
function showTutorial(fromStart = true): void {
  closeModal();
  if (fromStart) tutorialStep = 0;
  const steps = tutorialStepsFor({
    handTracking: handTracker.available,
    vr: true,
  });
  const step = steps[Math.min(tutorialStep, steps.length - 1)];
  if (!step) return;
  modalTitle.textContent = `How it works · ${tutorialStep + 1}/${steps.length}`;
  const content = document.createDocumentFragment();

  const title = document.createElement('h3');
  title.className = 'tutorial-title';
  title.textContent = step.title;
  const body = document.createElement('p');
  body.className = 'tutorial-body';
  body.textContent = step.body;
  const action = document.createElement('p');
  action.className = 'tutorial-action';
  action.textContent = step.action;
  const where = document.createElement('p');
  where.className = 'tutorial-where';
  where.textContent = step.where === 'hands'
    ? 'Hands · front or rear camera'
    : step.where === 'vr'
      ? 'Cardboard VR'
      : 'Anywhere';

  const progress = document.createElement('div');
  progress.className = 'tutorial-progress';
  steps.forEach((entry, index) => {
    const dot = document.createElement('i');
    if (index === tutorialStep) dot.className = 'active';
    dot.title = entry.title;
    progress.append(dot);
  });

  const actions = document.createElement('div');
  actions.className = 'tutorial-actions';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'secondary-button';
  back.textContent = 'Back';
  back.disabled = tutorialStep === 0;
  back.onclick = () => {
    tutorialStep = Math.max(0, tutorialStep - 1);
    showTutorial(false);
  };
  const next = document.createElement('button');
  next.type = 'button';
  next.className = 'primary-button';
  const last = tutorialStep >= steps.length - 1;
  next.textContent = last ? 'Start using it' : 'Next';
  next.onclick = () => {
    if (last) {
      finishTutorial();
      closeModal();
      return;
    }
    tutorialStep += 1;
    showTutorial(false);
  };
  const skip = document.createElement('button');
  skip.type = 'button';
  skip.className = 'ghost-button';
  skip.textContent = 'Skip';
  skip.onclick = () => {
    finishTutorial();
    closeModal();
  };
  actions.append(back, next, skip);

  content.append(title, body, action, where, progress, actions);
  modalContent.replaceChildren(content);
  uiSound.play('open');
  openModal(next);
}

function finishTutorial(): void {
  if (settings.showTutorial === false) return;
  updateSettings({ showTutorial: false });
}

function showControlsGuide(): void {
  closeModal();
  modalTitle.textContent = 'Controls & commands';
  const intro = document.createElement('p');
  intro.textContent = 'Use touch or mouse outside VR. Inside VR, only your hands control the view and interface; finger swiping, gaze, physical keyboards and controllers cannot navigate.';
  const sections: Array<[string, string[]]> = [
    ['Touch and mouse', [
      'Drag a window title bar to move it. Use the rotate control to tilt it, or the bottom-right corner to resize it.',
      'Pinch with two fingers to resize a window. Scroll or use the mouse wheel over a window to change its depth.',
      'Tap app buttons, title-bar controls, launcher items, settings, and Window Manager actions.',
    ]],
    ['Hand controls', [
      'Enable Hands in the top bar before VR, or enter VR to start hand tracking automatically. The MediaPipe runtime and hand model are bundled locally.',
      'Point with your index fingertip. Pinch thumb and index, or hold the cursor still for the configured delay, to activate a control.',
      'Pinch a title bar, rotate control, or resize corner and keep holding to drag.',
      'Bring two hands together, pinch both, then spread their index fingertips over a window to resize it. Lower either hand to finish.',
      'Pinch empty space and move your hand to look around. In a panorama, the same gesture turns the environment.',
      'Detailed 3D hands include the model forearm. The wrist follows the detected hand; the elbow is not measured.',
      'Use Library to prepare local media and the curved French AZERTY keyboard for real text fields. Anchor preserves the focused window’s current world pose.',
    ]],
    ['Spatial space and Cardboard', [
      'Cycle a window between World, Head, and Individual anchoring with its mode button.',
      'Choose “Arrange around me” in Settings or Window Manager to place floating windows in a world-space arc.',
      'Use the title-bar Anchor control or Window Manager action for persistent placement. Drag, roll, depth, and two-hand resize are managed in 6DOF.',
      'Enter VR for live fullscreen rear-camera passthrough and separate left/right eye rendering. Hands use the front camera when available; on single-camera iPhones the live rear feed is retained and also used for hand tracking.',
      'Point and pinch to select. Phone orientation controls the view; use Recalibrate orientation while holding the phone in your preferred landscape position. Touch, mouse, physical-keyboard, gaze and controller navigation are disabled in VR.',
    ]],
    ['Game controller', [
      'Pair the controller in system Bluetooth settings, then press a button. Detection is automatic through the Gamepad API; Web Bluetooth selection is separate.',
      'D-pad or left stick moves DOM focus. A activates, B goes back, and X opens the keyboard.',
      'Y opens the launcher or Window Manager, Start opens Settings, shoulder buttons switch windows, triggers change depth, and the Home button opens this guide. Controller navigation is disabled in VR.',
      'Browsers cannot scan, join, or grant permission for Wi-Fi networks. The device button reports this limitation instead of faking a permission.',
    ]],
    ['Keyboard and privacy', [
      'Use 123 on the universal keyboard for direct digits and a decimal point, then ABC to return to letters. Shift, Caps, accents and QWERTY remain available.',
      'L: launcher. H: hand controls. G: this guide. A: arrange windows. K: keyboard. P: anchor/release. Escape: close a panel, dialog, or VR.',
      'Camera frames, scans, and files remain on this device. Only AI prompts explicitly sent with your key go to OpenAI.',
      'Hand tracking uses the bundled local model and runtime. Camera and motion access require HTTPS and your permission; VR remains available when hand tracking is unavailable.',
    ]],
  ];
  const content = document.createDocumentFragment();
  content.append(intro);
  for (const [heading, items] of sections) {
    const title = document.createElement('h3');
    title.textContent = heading;
    const list = document.createElement('ul');
    for (const item of items) {
      const entry = document.createElement('li');
      entry.textContent = item;
      list.append(entry);
    }
    content.append(title, list);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'primary-button';
  close.textContent = 'Got it';
  close.onclick = () => closeModal();
  content.append(close);
  modalContent.replaceChildren(content);
  uiSound.play('open');
  openModal(close);
}

function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    const finish = (): void => {
      const files = [...(input.files ?? [])];
      input.remove();
      resolve(files);
    };
    input.onchange = finish;
    input.oncancel = finish;
    document.body.append(input);
    input.click();
  });
}

function syncPinButton(windows: WindowState[]): void {
  const anchored = windows[0]?.anchor !== undefined;
  const button = element<HTMLButtonElement>('pin-button');
  button.classList.toggle('active', anchored);
  button.setAttribute('aria-pressed', String(anchored));
  button.setAttribute('aria-label', anchored ? 'Release focused window anchor' : 'Anchor focused window');
  const label = button.querySelector('span');
  if (label) label.textContent = anchored ? 'Release' : 'Anchor';
}

function onWindowsChanged(windows: WindowState[]): void {
  if (!saveWindowRecords(windows)) notify('Window layout is active for this session but could not be persisted.');
  const empty = windows.length === 0;
  emptyState.classList.toggle('hidden', !empty);
  emptyState.inert = !empty;
  emptyState.setAttribute('aria-hidden', String(!empty));
  syncPinButton(windows);
}

const scene: SpatialScene = new SpatialScene(canvas, element('dom-layer'), motion, rearCamera, settings, {
  getDefinition: getApplication,
  getApplications: () => APPLICATIONS,
  openApp: (appId) => { scene.openOrFocusApp(appId); },
  openSharedFile,
  setVrActive,
  showControlsGuide,
  toggleKeyboard,
  keyboard: universalKeyboard,
  setSpatialMode,
  onSpatialFrame: (frame) => updateSpatialStatus(frame.capabilities),
  notify,
  pickFiles,
  requestUrl,
  requestText,
  requestConfirm: confirmAction,
  confirm: confirmAction,
  getSettings: () => settings,
  updateSettings,
  toggleHandControls,
  recalibrate: () => scene.recalibrate(),
  setEnvironment: (environment) => updateSettings({ environment }),
  focusWindow: (id) => scene.focusWindow(id),
  closeWindow: (id) => scene.closeWindow(id),
  listWindows: (): WindowState[] => scene.listWindows(),
  showScan: (record) => scene.showScan(record),
  rearCamera,
  getHandCamera: currentHandCamera,
  handTracker,
  armTracker,
  onWindowsChanged,
  onHandFrame: updateHandFrame,
  activateDomElement,
  gamepadDomInput: handleGamepadDomInput,
  gamepadCommand: handleGamepadCommand,
  isDomModalOpen: () => modalBackdrop.classList.contains('open'),
  onGamepadsChanged: refreshDeviceStatus,
  requestDeviceAccess,
  getDeviceStatus: () => deviceStatusText(inspectDevices()),
  arrangeWindows: () => scene.arrangeWindowsSurround(),
  toggleWindowPin: (id) => { scene.toggleWindowPin(id); },
  pinFocusedWindow: () => scene.toggleFocusedWindowPin(),
  getPanoramaUrl,
  ensurePanoramaUrl,
  releasePanoramaUrls,
});

for (const application of APPLICATIONS.filter((candidate) => !candidate.spatialOnly)) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'launcher-app';
  button.style.setProperty('--app-color', application.color);
  button.title = application.description;
  const icon = document.createElement('span');
  icon.className = 'app-icon';
  icon.append(createInterfaceIcon(application.id));
  const label = document.createElement('span');
  label.textContent = application.name;
  button.append(icon, label);
  button.onclick = () => {
    scene.openOrFocusApp(application.id);
    if (globalThis.innerWidth < 760) toggleLauncher(false);
  };
  element('launcher-grid').append(button);
}

const storedWindows = loadWindowRecords();
if (storedWindows.length) scene.restoreWindows(storedWindows);
else onWindowsChanged([]);
if (settings.environment === 'camera') void requestEnvironmentCamera();
void setSpatialMode(settings.spatialMode, false);

type LockableScreenOrientation = ScreenOrientation & {
  lock?: (orientation: 'landscape') => Promise<void>;
  unlock?: () => void;
};

async function requestVrLandscape(generation: number): Promise<void> {
  const current = (): boolean => generation === vrGeneration && (vrEntering || vrActive);
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
      if (!current()) {
        if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
        return;
      }
      vrFullscreenEntered = true;
    }
  } catch {
    vrFullscreenEntered = false;
  }
  try {
    const orientation = screen.orientation as LockableScreenOrientation | undefined;
    if (orientation?.lock) {
      await orientation.lock('landscape');
      if (!current()) {
        orientation.unlock?.();
        return;
      }
      vrOrientationLocked = true;
    }
  } catch {
    vrOrientationLocked = false;
  }
}

function releaseVrLandscape(): void {
  if (vrOrientationLocked) (screen.orientation as LockableScreenOrientation | undefined)?.unlock?.();
  vrOrientationLocked = false;
  if (vrFullscreenEntered && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  vrFullscreenEntered = false;
}

async function waitForOrientationReading(timeoutMs = 3_500): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (motion.hasData) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return motion.hasData;
}

function syncVrButton(): void {
  const button = element<HTMLButtonElement>('vr-button');
  const label = button.querySelector('span');
  button.disabled = vrEntering;
  if (label) label.textContent = vrEntering ? 'Preparing VR…' : vrActive ? 'Exit VR' : 'Enter VR';
  button.setAttribute('aria-label', vrEntering ? 'Preparing VR' : vrActive ? 'Exit VR' : 'Enter VR');
  button.setAttribute('aria-pressed', String(vrActive));
}

function applyVrPresentation(active: boolean): void {
  document.body.classList.toggle('vr-mode', active);
  scene.setVrActive(active);
  syncVrButton();
  if (!active) return;
  toggleLauncher(false);
  toggleSettings(false);
  closeKeyboard();
  closeUtility();
  if (modalBackdrop.classList.contains('open')) closeModal();
}

function restoreVrResources(): void {
  const restoreHands = vrHandsWereActive;
  vrHandsStarting = false;
  cameraCoordinator.exitVr();
  releaseVrLandscape();
  spatialModeGeneration += 1;
  if (spatialCameraOwner) {
    rearCamera.release(spatialCameraOwner);
    spatialCameraOwner = null;
  }
  if (vrForcedCamera && vrEnvironmentBeforeEntry && settings.environment === 'camera') {
    updateSettings({ environment: vrEnvironmentBeforeEntry });
  }
  if (vrAutoHands) {
    vrAutoHands = false;
    disableHandControls();
  } else if (restoreHands) {
    disableHandControls();
    void enableHandControls();
  }
  vrHandsWereActive = false;
  if (!vrMotionWasEnabled) motion.disable();
  else {
    motion.setLandscapeOnly(false);
    if (!vrMotionWasGyro && motion.gyroEnabled) void motion.enable({ gyro: false });
  }
  vrMotionWasEnabled = false;
  vrMotionWasGyro = false;
  vrForcedCamera = false;
  vrEnvironmentBeforeEntry = null;
  scene.resize();
}

function failVrEntry(message: string): void {
  if (!vrEntering) return;
  vrGeneration += 1;
  vrEntering = false;
  restoreVrResources();
  syncVrButton();
  notify(message);
}

async function activateVr(generation: number): Promise<void> {
  const current = (): boolean => vrEntering && generation === vrGeneration;
  vrMotionWasEnabled = motion.enabled;
  vrMotionWasGyro = motion.gyroEnabled;
  const motionRequest = motion.enable({ gyro: true, landscapeOnly: true }).catch(() => false);
  const handsWereActive = handsActive || handTracker.active;
  vrHandsWereActive = handsWereActive;
  vrAutoHands = !handsWereActive;
  vrEnvironmentBeforeEntry = settings.environment;
  vrForcedCamera = settings.environment !== 'camera';
  if (vrForcedCamera) updateSettings({ environment: 'camera' });
  void requestVrLandscape(generation).finally(() => {
    if (generation === vrGeneration && (vrEntering || vrActive)) scene.resize();
  });
  const cameraReady = await cameraCoordinator.enterVr();
  if (!current()) return;
  if (!cameraReady) {
    failVrEntry('VR could not keep a live rear-camera passthrough. Check camera permission and close other apps using the camera.');
    return;
  }
  try {
    const environmentReady = await requestEnvironmentCamera();
    if (!current()) return;
    if (!environmentReady) throw new Error('Rear-camera passthrough did not become ready.');
  } catch {
    if (!current()) return;
    failVrEntry('Rear-camera passthrough is unavailable. VR was not entered.');
    return;
  }
  const motionEnabled = await motionRequest;
  if (!current()) return;
  if (!motionEnabled || !motion.enabled) {
    failVrEntry('VR needs orientation access. Allow motion and orientation permissions, then try again.');
    return;
  }
  if (!await waitForOrientationReading()) {
    failVrEntry('VR is waiting for landscape orientation data. Keep the phone horizontal and make sure motion access is allowed.');
    return;
  }
  if (!current()) return;
  motion.calibrate();
  if (!rearCamera.ready) {
    failVrEntry('The rear-camera image stalled before VR started. Close other camera apps and try again.');
    return;
  }
  if (handsWereActive) {
    handSource = cameraCoordinator.getSource(handCameraOwner) === 'user' ? 'front' : 'rear';
    syncHandControls(true);
  }
  scene.resize();
  if (!handsWereActive) {
    vrHandsStarting = true;
    try {
      const enabled = await enableHandControls(generation);
      if (!current()) return;
      if (!enabled) vrAutoHands = false;
    } finally {
      if (generation === vrGeneration || !vrActive) vrHandsStarting = false;
    }
  }
  if (!current()) return;
  vrEntering = false;
  vrActive = true;
  applyVrPresentation(true);
  notify('VR ready. Landscape head tracking is active. Hold one or two hands in front of the rear camera, point, then pinch or hold to select.');
  void setSpatialMode(settings.spatialMode, true);
}

function setVrActive(active: boolean): void {
  if (active) {
    if (vrActive || vrEntering) return;
    if (globalThis.innerWidth <= globalThis.innerHeight) {
      notify('VR requires landscape. Rotate the phone horizontally, then tap Enter VR.');
      return;
    }
    const generation = ++vrGeneration;
    vrEntering = true;
    uiSound.play('open');
    syncVrButton();
    notify('Preparing VR: camera, landscape head tracking, and hand controls…');
    void activateVr(generation).catch((error: unknown) => {
      if (generation !== vrGeneration || !vrEntering) return;
      failVrEntry(error instanceof Error ? `VR could not start: ${error.message}` : 'VR could not start.');
    });
    return;
  }
  if (vrEntering) {
    vrGeneration += 1;
    vrEntering = false;
    restoreVrResources();
    syncVrButton();
    notify('VR preparation cancelled.');
    return;
  }
  if (!vrActive) return;
  vrGeneration += 1;
  vrActive = false;
  uiSound.play('close');
  applyVrPresentation(false);
  restoreVrResources();
  notify('VR mode exited.');
}

element('launcher-button').onclick = () => toggleLauncher();
element('launcher-close').onclick = () => toggleLauncher(false);
element('empty-launch').onclick = () => toggleLauncher(true);
element('settings-button').onclick = () => toggleSettings();
element('settings-close').onclick = () => toggleSettings(false);
function openOrFocusApp(appId: string): void {
  const existing = scene.openOrFocusApp(appId);
  if (existing) notify(`${existing.definition.name} focused.`);
}

element('windows-button').onclick = () => openOrFocusApp('windows');
element('environment-button').onclick = () => openOrFocusApp('environments');
element('scan-button').onclick = () => openOrFocusApp('scanner');
element('vr-button').onclick = () => {
  // iOS only starts WebAudio from a user gesture, and the VR button is the one that matters.
  scene.unlockAudio();
  if (!vrEntering) setVrActive(!vrActive);
};
element('vr-exit').onclick = () => setVrActive(false);
element('hands-button').onclick = () => { void toggleHandControls(); };
element('device-button').onclick = () => { void requestDeviceAccess(); };
element('device-access-button').onclick = () => { void requestDeviceAccess(); };
element('guide-button').onclick = showControlsGuide;
element('tutorial-button').onclick = () => {
  toggleSettings(false);
  showTutorial();
};
element('surround-button').onclick = () => scene.arrangeWindowsSurround();
element('anchor-button').onclick = () => scene.toggleFocusedWindowAnchor();
element('pin-button').onclick = () => scene.toggleFocusedWindowPin();
element('library-button').onclick = () => openUtility('library');
element('ai-button').onclick = () => openUtility('ai');
element('keyboard-button').onclick = toggleKeyboard;
element('utility-close').onclick = () => { closeKeyboard(); closeUtility(); };
element('calibrate-button').onclick = () => scene.recalibrate();
element('install-button').onclick = showInstallGuide;
element('modal-close').onclick = () => closeModal();
modalBackdrop.onclick = (event) => {
  if (event.target === modalBackdrop) closeModal();
};
element('motion-button').onclick = () => {
  if (motion.enabled) motion.disable();
  else void motion.enable().catch(() => undefined);
};
element('camera-button').onclick = () => {
  if (manualCameraOwned) {
    rearCamera.stop();
    manualCameraOwned = false;
  } else {
    manualCameraOwned = true;
    void rearCamera.start().catch(() => { manualCameraOwned = false; });
  }
};

/**
 * Horizon OS home spaces: switches the immersive environment from the catalogue, whether it is a
 * built-in panorama or the live camera passthrough.
 */
function selectEnvironment(id: string): void {
  const catalogue = IMMERSIVE_ENVIRONMENTS.find((entry) => entry.id === id);
  if (!catalogue) return;
  const target = catalogue.passthrough ? 'camera' : (id as AppSettings['environment']);
  updateSettings({ environment: target });
  notify(`${catalogue.name} environment selected.`);
}

const environmentControl = element('environment-control');
for (const space of IMMERSIVE_ENVIRONMENTS) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'environment-tile';
  button.dataset.environment = space.id;
  button.title = space.note;
  button.setAttribute('aria-label', `${space.name} environment`);
  button.style.setProperty('--sky-top', space.sky[0]);
  button.style.setProperty('--sky-bottom', space.sky[1]);
  button.style.setProperty('--tile-accent', space.accent);
  const label = document.createElement('span');
  label.textContent = space.name;
  button.append(label);
  button.onclick = () => selectEnvironment(space.id);
  environmentControl.append(button);
}

const paletteControl = element('palette-control');
for (const palette of INTERFACE_PALETTES) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'palette-swatch';
  button.dataset.palette = palette.id;
  button.title = palette.name;
  button.setAttribute('aria-label', `${palette.name} interface palette`);
  button.style.setProperty('--swatch', palette.accent);
  button.style.setProperty('--swatch-secondary', palette.secondary);
  button.onclick = () => updateSettings({ palette: palette.id });
  paletteControl.append(button);
}

const handColorControl = element('hand-color-control');
for (const handColor of HAND_COLORS) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'palette-swatch hand-color-swatch';
  button.dataset.handColor = handColor.id;
  button.title = `${handColor.name} hand`;
  button.setAttribute('aria-label', `${handColor.name} 3D hand color`);
  button.style.setProperty('--swatch', handColor.color);
  button.style.setProperty('--swatch-secondary', handColor.color);
  button.onclick = () => updateSettings({ handColor: handColor.id });
  handColorControl.append(button);
}

const sensitivity = element<HTMLInputElement>('motion-sensitivity');
sensitivity.oninput = () => updateSettings({ motionSensitivity: Number(sensitivity.value) });
const quality = element<HTMLSelectElement>('quality-select');
quality.onchange = () => updateSettings({ quality: quality.value as AppSettings['quality'] });
const ipd = element<HTMLInputElement>('ipd-range');
ipd.oninput = () => updateSettings({ ipd: Number(ipd.value) });
const distance = element<HTMLInputElement>('distance-range');
distance.oninput = () => updateSettings({ vrDistance: Number(distance.value) });
const fov = element<HTMLInputElement>('fov-range');
fov.oninput = () => updateSettings({ fov: Number(fov.value) });
const distortion = element<HTMLInputElement>('distortion-range');
distortion.oninput = () => updateSettings({ distortion: Number(distortion.value) });
const glassTransparency = element<HTMLInputElement>('glass-transparency-range');
glassTransparency.oninput = () => updateSettings({ glassTransparency: Number(glassTransparency.value) });
const glassBlur = element<HTMLInputElement>('glass-blur-range');
glassBlur.oninput = () => updateSettings({ glassBlur: Number(glassBlur.value) });
const windowScale = element<HTMLInputElement>('window-scale-range');
windowScale.oninput = () => updateSettings({ defaultWindowScale: Number(windowScale.value) });
const environmentExposure = element<HTMLInputElement>('environment-exposure-range');
environmentExposure.oninput = () => updateSettings({ environmentExposure: Number(environmentExposure.value) });
const handSmoothing = element<HTMLInputElement>('hand-smoothing-range');
handSmoothing.oninput = () => updateSettings({ handSmoothing: Number(handSmoothing.value) });
const showHandModelToggle = element<HTMLInputElement>('show-hand-model-toggle');
showHandModelToggle.onchange = () => updateSettings({ showHandModel: showHandModelToggle.checked });
const handGesturesToggle = element<HTMLInputElement>('hand-gestures-toggle');
handGesturesToggle.onchange = () => {
  updateSettings({ handGestures: handGesturesToggle.checked });
  notify(handGesturesToggle.checked ? 'Gesture navigation on.' : 'Gesture navigation off. Pinch and dwell still work.');
};
handModelButton.onclick = () => toggleHandModel();
const cameraRotation = element<HTMLSelectElement>('camera-rotation-select');
cameraRotation.onchange = () => updateSettings({ cameraRotation: Number(cameraRotation.value) as AppSettings['cameraRotation'] });
const viewerProfileSelect = element<HTMLSelectElement>('viewer-profile-select');
viewerProfileSelect.onchange = () => {
  const profile = viewerProfile(viewerProfileSelect.value);
  // Picking a viewer profile writes its lens numbers into the manual sliders too, so the
  // Cardboard VR section always shows what is actually being rendered.
  updateSettings({ viewerProfile: viewerProfileSelect.value, fov: profile.fov, ipd: profile.ipd, distortion: profile.distortion });
};
element<HTMLSelectElement>('guardian-enabled-select').onchange = (event) => updateSettings({ guardianEnabled: (event.currentTarget as HTMLSelectElement).value === 'true' });
const guardianCone = element<HTMLInputElement>('guardian-cone-range');
guardianCone.oninput = () => updateSettings({ guardianConeDegrees: Number(guardianCone.value) });
element<HTMLSelectElement>('turn-mode-select').onchange = (event) => updateSettings({ turnMode: (event.currentTarget as HTMLSelectElement).value as AppSettings['turnMode'] });
const snapDegrees = element<HTMLInputElement>('snap-degrees-range');
snapDegrees.oninput = () => updateSettings({ snapDegrees: Number(snapDegrees.value) });
element<HTMLSelectElement>('vignette-select').onchange = (event) => updateSettings({ vignetteComfort: (event.currentTarget as HTMLSelectElement).value as AppSettings['vignetteComfort'] });
element<HTMLInputElement>('horizon-lock-toggle').onchange = (event) => updateSettings({ horizonLock: (event.currentTarget as HTMLInputElement).checked });
const motionGain = element<HTMLInputElement>('motion-gain-range');
motionGain.oninput = () => updateSettings({ motionGain: Number(motionGain.value) });
element<HTMLInputElement>('stereo-comfort-toggle').onchange = (event) => updateSettings({ stereoComfort: (event.currentTarget as HTMLInputElement).checked });
element<HTMLInputElement>('spatial-audio-toggle').onchange = (event) => updateSettings({ spatialAudio: (event.currentTarget as HTMLInputElement).checked });
element<HTMLSelectElement>('layout-select').onchange = (event) => updateSettings({ preferredLayout: (event.currentTarget as HTMLSelectElement).value as AppSettings['preferredLayout'] });
element('apply-layout-button').onclick = () => scene.applyLayout(element<HTMLSelectElement>('layout-select').value as Parameters<typeof scene.applyLayout>[0]);
const dwellTime = element<HTMLInputElement>('dwell-time-range');
dwellTime.oninput = () => updateSettings({ dwellTime: Number(dwellTime.value) });
const headLock = element<HTMLSelectElement>('head-lock-select');
headLock.onchange = () => updateSettings({ headLockDefault: headLock.value === 'true' });
const keyboardLayout = element<HTMLSelectElement>('keyboard-layout-select');
keyboardLayout.onchange = () => updateSettings({ keyboardLayout: keyboardLayout.value as AppSettings['keyboardLayout'] });
const taskbarMode = element<HTMLSelectElement>('taskbar-mode-select');
taskbarMode.onchange = () => updateSettings({ taskbarMode: taskbarMode.value as AppSettings['taskbarMode'] });
element('taskbar-reposition-button').onclick = () => scene.repositionTaskbar();
element<HTMLInputElement>('window-inertia-toggle').onchange = (event) => updateSettings({ windowInertia: (event.currentTarget as HTMLInputElement).checked });
element<HTMLInputElement>('window-snapping-toggle').onchange = (event) => updateSettings({ windowSnapping: (event.currentTarget as HTMLInputElement).checked });
element<HTMLInputElement>('ui-sound-toggle').onchange = (event) => updateSettings({ uiSoundEnabled: (event.currentTarget as HTMLInputElement).checked });
const uiSoundVolume = element<HTMLInputElement>('ui-sound-volume');
uiSoundVolume.oninput = () => updateSettings({ uiSoundVolume: Number(uiSoundVolume.value) });
const spatialMode = element<HTMLSelectElement>('spatial-mode-select');
spatialMode.onchange = () => updateSettings({ spatialMode: spatialMode.value as AppSettings['spatialMode'] });
element<HTMLInputElement>('environment-map-toggle').onchange = (event) => updateSettings({ showEnvironmentMap: (event.currentTarget as HTMLInputElement).checked });
element<HTMLInputElement>('companion-enabled-toggle').onchange = (event) => updateSettings({ companionEnabled: (event.currentTarget as HTMLInputElement).checked });
element('companion-open-button').onclick = () => openOrFocusApp('companion');
syncSettingsControls();

function soundForClick(target: Element): UiSoundName {
  if (target.closest('#modal-close, #settings-close, #launcher-close, #utility-close, .launcher-close, [data-sound="back"]')) return 'back';
  if (target.closest('input[type="checkbox"], .palette-swatch, [aria-pressed]')) return 'toggle';
  if (target.closest('.primary-button')) return 'confirm';
  if (target.closest('.launcher-app, #launcher-button, #windows-button, #environment-button, #scan-button, #library-button, #ai-button, #keyboard-button')) return 'open';
  return 'tap';
}

document.addEventListener('pointerdown', () => uiSound.unlock(), { capture: true });
document.addEventListener('keydown', () => uiSound.unlock(), { capture: true });
const clickSoundStarts = new WeakMap<Event, number>();
document.addEventListener('click', (event) => {
  clickSoundStarts.set(event, globalThis.performance.now());
}, { capture: true });
document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element) || event.target instanceof HTMLCanvasElement) return;
  const started = clickSoundStarts.get(event);
  if (started !== undefined && uiSound.hasSoundRequestSince(started)) return;
  uiSound.play(soundForClick(event.target));
});
document.addEventListener('input', (event) => {
  if (event.target instanceof HTMLInputElement && event.target.type === 'range') uiSound.play('move');
}, { capture: true });
document.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement && ['checkbox', 'radio'].includes(event.target.type)) uiSound.play('toggle');
  else if (event.target instanceof HTMLSelectElement) uiSound.play('tap');
}, { capture: true });
globalThis.addEventListener('gamepadconnected', refreshDeviceStatus);
globalThis.addEventListener('gamepaddisconnected', refreshDeviceStatus);
refreshDeviceStatus();

let resizeFrame = 0;
function synchronizeViewport(): void {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    scene.resize();
  });
}
globalThis.addEventListener('resize', synchronizeViewport);
globalThis.addEventListener('orientationchange', synchronizeViewport);
globalThis.screen?.orientation?.addEventListener?.('change', synchronizeViewport);
globalThis.visualViewport?.addEventListener('resize', synchronizeViewport);
globalThis.addEventListener('pointermove', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const panel = target.closest<HTMLElement>('.glass');
  if (!panel) return;
  const bounds = panel.getBoundingClientRect();
  panel.style.setProperty('--glass-x', `${event.clientX - bounds.left}px`);
  panel.style.setProperty('--glass-y', `${event.clientY - bounds.top}px`);
});
globalThis.addEventListener('online', () => {
  updateConnectionStatus();
  notify('Back online.');
});
globalThis.addEventListener('offline', () => {
  updateConnectionStatus();
  notify('Offline mode. Cached apps and local data remain available.');
});
globalThis.addEventListener('keydown', (event) => {
  if (scene.handlePhysicalKey(event)) {
    event.preventDefault();
    return;
  }
  if (event.key === 'Escape') {
    if (topbarMore.classList.contains('open')) toggleTopbarMore(false);
    else if (modalBackdrop.classList.contains('open')) closeModal();
    else if (universalKeyboard.isOpen) closeKeyboard();
    else if (utilityPanel.classList.contains('open')) closeUtility();
    else if (vrActive) setVrActive(false);
    else {
      toggleLauncher(false);
      toggleSettings(false);
    }
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || vrActive) return;
  const target = event.target;
  const typing = target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable);
  if (typing || target instanceof HTMLElement && target.closest('button, a[href], [role="button"], [contenteditable="true"]') || modalBackdrop.classList.contains('open') || event.repeat) return;
  const key = event.key.toLowerCase();
  if (key === 'l') toggleLauncher();
  else if (key === 'h' && event.shiftKey) toggleHandModel();
  else if (key === 'h') void toggleHandControls();
  else if (key === 'g') {
    if (vrActive) scene.showSpatialGuide();
    else showControlsGuide();
  }
  else if (key === 'a') scene.arrangeWindowsSurround();
  else if (key === 'k') toggleKeyboard();
  else if (key === 'p') scene.toggleFocusedWindowPin();
});

updateConnectionStatus();
setStatus('motion-status', 'Touch look');
setStatus('camera-status', 'Camera off');
void storage.open().catch((error: unknown) => notify(error instanceof Error ? error.message : 'Local storage is unavailable.'));
void initializePanoramaLibrary().then(() => {
  if (settings.environment.startsWith('custom:') && !getPanoramaUrl(settings.environment)) updateSettings({ environment: 'loft' });
  scene.refreshEnvironment();
  if (utilityMode === 'library') utilityRender?.();
}).catch((error: unknown) => notify(error instanceof Error ? error.message : 'Custom panoramas are unavailable.'));

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  globalThis.addEventListener('load', () => {
    void registerAppServiceWorker(import.meta.env.BASE_URL, location.href, navigator.serviceWorker).catch((error: unknown) => {
      notify(`Offline setup failed: ${error instanceof Error ? error.message : 'service worker unavailable'}`);
    });
  });
  // A home-screen install can keep an old bundle alive for days. Look for a newer one when the
  // app comes back to the foreground (cheap: one small JSON file) and offer a reload, never a
  // silent reload that would drop the user mid-gesture.
  globalThis.addEventListener('focus', () => { void updateNotice.check(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void updateNotice.check(); });
  window.setTimeout(() => { void updateNotice.check(); }, 4000);
}

/** What happens once the app is up: retire the boot overlay, open the launcher or the tour. */
function finishBoot(): void {
  const boot = element('boot');
  boot.classList.add('done');
  // Belt and braces with the CSS retirement: the overlay must never intercept a tap.
  boot.setAttribute('aria-hidden', 'true');
  boot.style.pointerEvents = 'none';
  window.setTimeout(() => { boot.style.display = 'none'; }, 560);
  // On a first visit the tour leads: the launcher stays shut until it is done or skipped,
  // because two panels opening at once is exactly the clutter the tour is meant to explain.
  if (isFirstLaunch() && settings.showTutorial !== false) {
    toggleLauncher(false);
  } else {
    toggleLauncher(true);
  }
  // First visit: explain the gestures before dropping anyone into an empty room. The flag
  // lives in the saved settings, so it is genuinely once per device and can be replayed.
  if (settings.showTutorial !== false) {
    window.setTimeout(() => {
      if (!modalBackdrop.classList.contains('open') && !vrActive) showTutorial();
      else if (isFirstLaunch()) window.setTimeout(() => showTutorial(), 600);
    }, 900);
  }

}

// The overlay is retired as early as possible, but never at the mercy of a single frame: if the
// render loop is busy (a stalled camera, a slow model load) the double rAF can be delayed for
// tens of seconds, leaving a full-screen "Preparing" panel that swallows every tap. A timer
// guarantees it, and `finishBoot` is idempotent.
let bootFinished = false;
function finishBootOnce(): void {
  if (bootFinished) return;
  bootFinished = true;
  finishBoot();
}
requestAnimationFrame(() => requestAnimationFrame(finishBootOnce));
window.setTimeout(finishBootOnce, 2600);
