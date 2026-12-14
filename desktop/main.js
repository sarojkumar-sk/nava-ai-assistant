/**
 * Nova Command Center — Electron main process
 *
 * Loads the existing frontend/command_center.html directly via file://
 * (no separate HTTP server required).
 *
 * The backend (FastAPI, port 8000) must be running separately.
 * See LOCAL_TESTING.md for startup instructions.
 *
 * Security model:
 *   - contextIsolation: true  (renderer cannot access Node.js directly)
 *   - nodeIntegration: false  (standard safe Electron practice)
 *   - sandbox: true           (renderer process is sandboxed)
 *   - preload.js exposes only a small, safe API via contextBridge
 *
 * API_BASE_URL override:
 *   The web frontend reads window.API_BASE_URL from config.js.
 *   config.js currently points to the production Render URL.
 *   The desktop app injects a local override via the preload so
 *   the Electron window always talks to 127.0.0.1:8000.
 *   Change BACKEND_URL below if your local backend uses a different port.
 */

'use strict';

const { app, BrowserWindow, shell } = require('electron');
const path = require('path');

// Register all IPC handlers (open-external-url, open-local-app, get-app-allowlist)
// Must be required before app.whenReady() so handlers are in place when the
// renderer calls them.
require('./app-actions');

// ── Backend URL for the desktop app ──────────────────────────────────────────
// The preload injects this into window.API_BASE_URL before config.js runs,
// overriding the production URL in config.js.
// Change this if your FastAPI backend runs on a different port.
const BACKEND_URL = process.env.NOVA_BACKEND_URL || 'http://127.0.0.1:8000';

// ── Path to the frontend folder ───────────────────────────────────────────────
// desktop/ is one level below the repo root, so:
//   __dirname          → …/desktop
//   path.join(…, '..')  → …/nava-ai-assistant
//   path.join(…, 'frontend') → …/nava-ai-assistant/frontend
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const ENTRY_FILE   = path.join(FRONTEND_DIR, 'command_center.html');

// ── Window creation ───────────────────────────────────────────────────────────
function createWindow() {
  const win = new BrowserWindow({
    width:  1280,
    height: 820,
    minWidth:  900,
    minHeight: 600,
    title: 'Nova Command Center',
    backgroundColor: '#04050d',   // matches --cc-bg so there's no white flash on load
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
      sandbox:          true,
      // Allow loading local files AND fetching http://127.0.0.1 (backend)
      // webSecurity is true by default — we keep it on; CORS on the backend
      // allows localhost origins already.
    },
  });

  // Load the HTML file directly — no HTTP server needed for the UI itself
  win.loadFile(ENTRY_FILE);

  // Open external links (e.g. YouTube tabs opened by the YouTube tool) in
  // the system browser, not inside a new Electron window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Let the system browser handle anything that isn't the local frontend
    if (!url.startsWith('file://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  // Dev-only: open DevTools automatically when launched with --inspect flag
  if (process.argv.includes('--inspect')) {
    win.webContents.openDevTools({ mode: 'detach' });
  }
}

// ── App lifecycle ─────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  createWindow();

  // macOS: re-create window when dock icon is clicked and no windows exist
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Quit when all windows are closed (except on macOS)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ── Export BACKEND_URL so preload.js can read it ──────────────────────────────
// (preload.js runs in the renderer process and cannot require() this file, so
//  we pass the value via a named pipe using ipcMain instead — see preload.js)
const { ipcMain } = require('electron');
ipcMain.handle('get-backend-url', () => BACKEND_URL);
