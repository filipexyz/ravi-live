import type { Shell } from "../../shared/shell.js";

declare global {
  interface Window {
    raviShell?: Shell;
  }
}

/**
 * The Electron shell, handed to the page by the preload script. Nothing when the page was opened
 * anywhere else: the app's own windows then say so instead of pretending to work.
 */
export function nativeShell(): Shell | null {
  return window.raviShell ?? null;
}
