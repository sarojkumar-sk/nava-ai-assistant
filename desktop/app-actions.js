/**
 * desktop/app-actions.js — Nova Command Center
 *
 * Provides two safe IPC handlers for the renderer:
 *
 *   open-external-url   → opens a URL in the system browser via shell.openExternal()
 *   open-local-app      → launches an allowlisted local app via child_process.spawn()
 *
 * SECURITY PRINCIPLES
 * ───────────────────
 * 1. The renderer NEVER touches child_process or shell directly.
 * 2. Local app launches are gated by a strict allowlist (APP_ALLOWLIST below).
 *    Anything not on the list is refused, no exceptions.
 * 3. The renderer must pass an `appId` string (e.g. "calculator").
 *    Main process resolves `appId` → executable path using the allowlist.
 *    The renderer cannot supply an arbitrary executable path.
 * 4. Confirmation is enforced at the UI layer (the renderer shows a
 *    confirmation modal before calling this IPC). The main process does
 *    not show its own dialog — it trusts the renderer to have done so.
 *    This keeps the UX in the renderer where Nova's existing modal lives.
 * 5. URLs are validated (must be http:// or https://) before openExternal.
 * 6. No admin key, no secrets, no arbitrary shell injection.
 *
 * CONFIGURING THE ALLOWLIST
 * ──────────────────────────
 * Edit APP_ALLOWLIST below. Each entry maps an `appId` (lowercase string
 * sent by the agent) to a platform-specific executable path.
 *
 * Example entry:
 *   notepad: { win32: 'notepad.exe', darwin: null, linux: 'gedit' }
 *
 * Platform keys: 'win32' | 'darwin' | 'linux'
 * Set the value to null to disable an app on that platform.
 *
 * The agent calls OPEN_APP with app_id matching one of the keys here.
 * Unknown app_ids are rejected with a clear error.
 *
 * WHAT IS NOT SUPPORTED
 * ──────────────────────
 * - Opening arbitrary executables by path (allowlist only)
 * - Passing arguments to launched apps (no injection vector)
 * - Silent installs, UAC elevation, registry changes
 * - Running scripts, batch files, or shell commands
 * - Accessing files outside the app bundle
 */

'use strict';

const { ipcMain, shell } = require('electron');
const { spawn }          = require('child_process');

// ── Allowed local apps ───────────────────────────────────────────────────────
// Add or remove entries here to extend / restrict local app launching.
// Keys are lowercase appId strings the agent/user will say (e.g. "calculator").
// Values are { win32, darwin, linux } executable paths or null to disable.
//
// Windows notes:
//   - Use the bare executable name when it's on PATH (e.g. "notepad.exe").
//   - Use an absolute path for apps not on PATH.
//   - 'explorer.exe' opens File Explorer.
//
// macOS notes:
//   - Use the .app bundle path, e.g. '/Applications/Calculator.app'.
//   - Launched via 'open -a <path>'.
//
// Linux notes:
//   - Use the command name as it appears on PATH.

const APP_ALLOWLIST = {
  calculator: {
    win32:  'calc.exe',
    darwin: '/System/Applications/Calculator.app',
    linux:  'gnome-calculator',
    label:  'Calculator',
    icon:   '🧮',
  },
  notepad: {
    win32:  'notepad.exe',
    darwin: null,       // use TextEdit on macOS — add if desired
    linux:  'gedit',
    label:  'Notepad',
    icon:   '📝',
  },
  explorer: {
    win32:  'explorer.exe',
    darwin: null,       // use 'open .' on macOS — out of scope
    linux:  'nautilus',
    label:  'File Explorer',
    icon:   '📁',
  },
  browser: {
    win32:  null,       // handled by shell.openExternal for URLs; not a direct launch
    darwin: null,
    linux:  null,
    label:  'Browser',
    icon:   '🌐',
    // Note: to open the default browser, use open-external-url with a URL instead.
    _note:  'Use openUrl() for browser. This entry is a placeholder for the agent prompt.',
  },
};

// ── Public helper: get the allowlist as a safe display list ─────────────────
// Returns an array of { appId, label, icon, available } for the renderer to display.
function getAllowlistInfo() {
  const platform = process.platform;
  return Object.entries(APP_ALLOWLIST)
    .filter(([, v]) => !v._note)   // skip placeholder entries
    .map(([appId, v]) => ({
      appId,
      label:     v.label || appId,
      icon:      v.icon  || '🖥️',
      available: Boolean(v[platform]),
    }));
}

// ── IPC: open-external-url ───────────────────────────────────────────────────
// Renderer sends a URL string; main process validates and opens in system browser.
ipcMain.handle('open-external-url', async (_event, url) => {
  // Validate: must be a string, must be http:// or https://
  if (typeof url !== 'string') {
    return { ok: false, error: 'URL must be a string.' };
  }
  const trimmed = url.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return { ok: false, error: `URL must start with http:// or https://. Got: ${trimmed.slice(0, 60)}` };
  }

  try {
    await shell.openExternal(trimmed);
    return { ok: true, url: trimmed };
  } catch (err) {
    return { ok: false, error: `shell.openExternal failed: ${err.message}` };
  }
});

// ── IPC: open-local-app ──────────────────────────────────────────────────────
// Renderer sends an appId string; main process checks allowlist and spawns.
ipcMain.handle('open-local-app', async (_event, appId) => {
  if (typeof appId !== 'string' || !appId.trim()) {
    return { ok: false, error: 'appId must be a non-empty string.' };
  }

  const id      = appId.trim().toLowerCase();
  const entry   = APP_ALLOWLIST[id];

  if (!entry) {
    const available = Object.keys(APP_ALLOWLIST).filter(k => !APP_ALLOWLIST[k]._note);
    return {
      ok:    false,
      error: `'${id}' is not on the allowed app list. Allowed: ${available.join(', ')}.`,
    };
  }

  if (entry._note) {
    return { ok: false, error: entry._note };
  }

  const platform = process.platform;
  const exe      = entry[platform];

  if (!exe) {
    return {
      ok:    false,
      error: `'${entry.label || id}' is not available on ${platform}.`,
    };
  }

  // macOS apps are launched via 'open -a <path>'
  if (platform === 'darwin' && exe.endsWith('.app')) {
    return _spawnApp('open', ['-a', exe], entry);
  }

  return _spawnApp(exe, [], entry);
});

// ── IPC: get-app-allowlist ────────────────────────────────────────────────────
// Renderer fetches the allowlist to populate the Tools panel or confirmation UI.
ipcMain.handle('get-app-allowlist', () => getAllowlistInfo());

// ── Spawn helper ──────────────────────────────────────────────────────────────
function _spawnApp(exe, args, entry) {
  return new Promise(resolve => {
    try {
      const child = spawn(exe, args, {
        detached: true,    // let the child live independently
        stdio:    'ignore',
        shell:    false,   // never use shell: true (injection risk)
      });

      child.unref();   // don't keep main process alive waiting for child

      // On Windows, spawn() with a bare exe name can fail synchronously
      // if the exe is not found — catch that via 'error' event.
      child.on('error', (err) => {
        resolve({
          ok:    false,
          label: entry.label || exe,
          error: `Could not launch '${entry.label || exe}': ${err.message}. ` +
                 `Make sure the app is installed.`,
        });
      });

      // If no error fires within 400 ms, consider launch successful.
      // (spawn itself is synchronous for the fork; we just wait for the error event.)
      setTimeout(() => {
        resolve({
          ok:    true,
          label: entry.label || exe,
          icon:  entry.icon || '🖥️',
        });
      }, 400);

    } catch (err) {
      resolve({
        ok:    false,
        label: entry.label || exe,
        error: `Launch failed: ${err.message}`,
      });
    }
  });
}

module.exports = { getAllowlistInfo };
