const KEY = "ptn:reloaded-for-lost-file";
const PAUSE_MS = 60_000;

/** The browsers' and Vite's errors for a code or style file that did not arrive. */
export function isLostFile(error: unknown): boolean {
  return error instanceof Error &&
    /dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(error.message);
}

/**
 * Reloads the page when `error` is a lost file, at most once a minute. The
 * browser remembers the failure, so asking again in the same page cannot help.
 * Returns whether it reloads; if not, the caller shows the error.
 */
export function reloadForLostFile(error: unknown, reload: () => void = () => globalThis.location.reload()): boolean {
  if (!isLostFile(error) || navigator.onLine === false) return false;
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY)) < PAUSE_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false; // Without the note it could reload forever.
  }
  reload();
  return true;
}
