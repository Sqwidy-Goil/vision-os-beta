/**
 * The first-run tour.
 *
 * It is data, not markup: the steps are plain objects so they can be unit-tested (no step
 * without a title, no gesture left undocumented) and rendered by whichever surface the app is
 * in — the DOM modal on a flat screen, the spatial panel inside VR.
 */

export interface TutorialStep {
  id: string;
  title: string;
  /** One short paragraph: what the step is for. */
  body: string;
  /** The exact gesture or key that performs it. */
  action: string;
  /** Which surface draws it. */
  where: 'touch' | 'hands' | 'vr' | 'any';
}

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'look',
    title: 'Look around',
    body: 'Your phone is the window. Turn your head and the space turns with you; there is nothing to drag first.',
    action: 'Turn your head · or drag anywhere on a flat screen',
    where: 'any',
  },
  {
    id: 'point',
    title: 'Point at anything',
    body: 'Raise one hand in front of the camera and point with your index finger. A dot follows your fingertip and highlights whatever it touches.',
    action: 'Point with your index finger',
    where: 'hands',
  },
  {
    id: 'pinch',
    title: 'Pinch to select',
    body: 'Touch thumb and index together to press what the dot is on. Keep them together and move your hand to drag it. Holding still for a moment selects too, for when a pinch is awkward.',
    action: 'Pinch thumb and index · or hold the dot still',
    where: 'hands',
  },
  {
    id: 'flick',
    title: 'Flick to move between windows',
    body: 'With your palm open, flick left or right to jump to the previous or next window. Flick down to minimise the front one.',
    action: 'Open palm, quick flick left or right',
    where: 'hands',
  },
  {
    id: 'fist',
    title: 'Fist to scroll',
    body: 'Close your hand into a fist and move it up or down: the page under the dot scrolls with you, with no pinch needed.',
    action: 'Closed fist, move up or down',
    where: 'hands',
  },
  {
    id: 'two-hands',
    title: 'Two hands to zoom and slide',
    body: 'Show both hands and spread them apart to enlarge the windows, bring them together to shrink them, or slide both sideways to push the row of windows along.',
    action: 'Both palms open, spread or slide',
    where: 'hands',
  },
  {
    id: 'palm',
    title: 'Palm to pause',
    body: 'Hold an open palm towards the camera for a moment and hand navigation pauses, so you can scratch your nose without clicking anything. Show the palm again to resume.',
    action: 'Open palm held still',
    where: 'hands',
  },
  {
    id: 'vr',
    title: 'Step into VR',
    body: 'The VR button splits the screen for a Cardboard viewer and passes the rear camera through, so the interface floats in the room. The same hand gestures work inside.',
    action: 'Tap VR · or press V',
    where: 'vr',
  },
  {
    id: 'keys',
    title: 'Keys, if you have them',
    body: 'Everything the hands can do has a shortcut: L for the launcher, H for hands, Shift+H to hide the 3D hands, A to arrange windows, K for the keyboard, G for the full guide.',
    action: 'L · H · Shift+H · A · K · G',
    where: 'any',
  },
];

/** Steps worth showing given what the device can actually do. */
export function tutorialStepsFor(options: { handTracking: boolean; vr: boolean }): TutorialStep[] {
  return TUTORIAL_STEPS.filter((step) => {
    if (step.where === 'hands') return options.handTracking;
    if (step.where === 'vr') return options.vr;
    return true;
  });
}
