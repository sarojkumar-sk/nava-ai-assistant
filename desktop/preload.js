/**
 * Nova Command Center — Electron preload script
 *
 * Runs in the renderer context BEFORE any page scripts load.
 * Has access to Node.js APIs but exposes only a tightly-scoped
 * API to the renderer via contextBridge (never the full Node API).
 *
 * What it does:
 *   1. Fetches the backend URL from the main process via IPC.
 *   2. Writes it to window.API_BASE_URL — this overrides whatever
 *      config.js sets, so the desktop app always points to localhost.
 *
 * What it does NOT do:
 *   - Does not expose require(), __dirname, or any Node module.
 *   - Does not read secrets from disk.
 *   - Does not bypass Electron's sandbox.
 */

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// ── 1. Expose a minimal safe API to the page ──────────────────────────────────
contextBridge.exposeInMainWorld('electronNova', {
  /** Desktop app version string from package.json */
  appVersion: process.env.npm_package_version || '1.0.0',
  /** OS platform — 'win32' | 'darwin' | 'linux' */
  platform:   process.platform,
  /** Signals to the page that it is running inside Electron */
  isDesktop:  true,

  /**
   * Open a URL in the system browser.
   * More reliable than window.open() — no popup blocker in Electron.
   * @param {string} url — must start with http:// or https://
   * @returns {Promise<{ok:boolean, url?:string, error?:string}>}
   */
  openUrl(url) {
    return ipcRenderer.invoke('open-external-url', url);
  },

  /**
   * Launch an allowlisted local app by name.
   * The main process enforces the allowlist — the renderer cannot supply
   * an arbitrary executable path.
   * @param {string} appId — e.g. 'calculator', 'notepad', 'explorer'
   * @returns {Promise<{ok:boolean, label?:string, icon?:string, error?:string}>}
   */
  openApp(appId) {
    return ipcRenderer.invoke('open-local-app', appId);
  },

  /**
   * Get the list of allowlisted apps and their availability on this platform.
   * @returns {Promise<Array<{appId:string, label:string, icon:string, available:boolean}>>}
   */
  getAllowedApps() {
    return ipcRenderer.invoke('get-app-allowlist');
  },
});

// ── 2. Override API_BASE_URL before config.js fires ───────────────────────────
// config.js reads window.API_BASE_URL.  By setting it here (preload runs first)
// we ensure the desktop window always talks to the local backend.
// The page script (config.js) will assign to window.API_BASE_URL again, but
// we re-apply after DOMContentLoaded to win the race.
(async () => {
  try {
    const backendUrl = await ipcRenderer.invoke('get-backend-url');

    // Set immediately (before any script runs)
    window.API_BASE_URL = backendUrl;

    // Re-apply once DOM is ready, in case config.js overwrote it
    document.addEventListener('DOMContentLoaded', () => {
      window.API_BASE_URL = backendUrl;
    }, { once: true });

  } catch (err) {
    // Non-fatal: if IPC fails, config.js value is used as-is
    console.warn('[preload] Could not get backend URL from main process:', err?.message);
  }
})();
