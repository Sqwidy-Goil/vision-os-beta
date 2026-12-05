/**
 * The "reload to update" affordance.
 *
 * A home-screen PWA on iOS can keep running an old bundle for days while the service worker
 * quietly precaches a new one. Reloading by itself would throw away whatever the user has open
 * in the middle of a gesture, so the app only offers the reload and the user decides.
 */
export interface UpdateNotice {
  /** Asks the server for its build id; shows the button the first time it is newer. */
  check: () => Promise<void>;
  /** True once a newer build has been found. */
  offered: () => boolean;
}

export function createUpdateNotice(
  button: Pick<HTMLButtonElement, 'hidden' | 'addEventListener'>,
  findNewer: () => Promise<string | null>,
  onFound: (version: string) => void,
  reload: () => void = () => globalThis.location.reload(),
): UpdateNotice {
  let offered = false;
  button.addEventListener('click', () => reload());
  return {
    async check() {
      const newer = await findNewer();
      if (!newer || offered) return;
      offered = true;
      button.hidden = false;
      onFound(newer);
    },
    offered: () => offered,
  };
}
