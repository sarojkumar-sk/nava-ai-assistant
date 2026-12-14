# Nova Command Center — Desktop App (Electron)

> Phase 10A foundation. The desktop app is a thin Electron wrapper around the
> existing `frontend/command_center.html`. All AI, auth, memory, and tool logic
> stays in the existing FastAPI backend and browser-based frontend — nothing
> is duplicated here.

---

## How it works

```
desktop/main.js          ← Electron main process (window, IPC)
desktop/preload.js       ← Secure bridge: injects local backend URL
frontend/command_center.html  ← UI loaded via file:// (no HTTP server needed)
backend/main.py          ← FastAPI backend (must run separately on port 8000)
```

The Electron window loads `command_center.html` directly from the `frontend/`
folder. It does not start the backend — you run that separately.

---

## Prerequisites

- **Node.js 18+** — `node --version`
- **The FastAPI backend running** on `http://127.0.0.1:8000`
  (see [LOCAL_TESTING.md](../LOCAL_TESTING.md) for backend setup)

---

## Install dependencies

```powershell
cd desktop
npm install
```

This installs Electron locally into `desktop/node_modules/`. It does not
affect the web frontend or the Python backend.

> First install downloads the Electron binary (~100 MB). Subsequent installs
> are fast (cached).

---

## Run in dev

```powershell
# Terminal 1 — start the backend first
cd backend
.\venv\Scripts\activate
uvicorn main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 2 — start the desktop app
cd desktop
npm start
```

The Nova Command Center window opens immediately. If the backend is not
running, the app still opens but shows "Server offline" in the status bar.

### Open DevTools

```powershell
npm run dev    # starts with --inspect flag; DevTools opens detached
```

Or press `Ctrl+Shift+I` inside the window (standard Electron shortcut).

---

## Configuration

| What | How |
|---|---|
| **Backend URL** | Set `NOVA_BACKEND_URL` environment variable before running: `$env:NOVA_BACKEND_URL="http://192.168.1.10:8000"` |
| **Default backend URL** | `http://127.0.0.1:8000` (hardcoded fallback in `main.js`) |
| **Frontend entry file** | `../frontend/command_center.html` (relative to `desktop/`) |

---

## What works in the desktop app

Everything that works in the browser version works here:

- Login / logout (Supabase Auth)
- Chat with Nova (text + voice)
- All tools (weather, YouTube, website, WhatsApp draft, etc.)
- Conversation history and memory panels
- Voice input / output / Ready Mode
- Android companion dispatch
- Route badge, theme toggle, settings

**New in desktop:**
- YouTube and website links opened by Nova open in your **system browser**
  (not a new Electron window). This is safer and more natural.
- `window.electronNova.isDesktop === true` — detectable by the page if
  needed for future desktop-specific features.

---

## What is NOT yet implemented (future phases)

- Packaging / installer (`.exe`, `.dmg`, `.AppImage`)
- System tray icon and notifications
- Auto-launch on login
- Native file open/save dialogs
- Any system-level permissions (microphone via system API, etc.)

The mic for voice input uses the **browser Web Speech API** (Chrome-based
renderer inside Electron), exactly as in the browser. No extra permissions
are needed.

---

## Security notes

- `nodeIntegration: false` and `contextIsolation: true` — the renderer
  (HTML page) cannot access Node.js APIs.
- The preload only exposes `appVersion`, `platform`, and `isDesktop` to
  the page — nothing dangerous.
- No secrets in `main.js` or `preload.js`. The backend URL is just
  `http://127.0.0.1:8000` — not a secret.
- Supabase anon key and other credentials stay in `frontend/config.js`
  exactly as in the browser version.

---

## Folder structure

```
desktop/
├── main.js        ← Electron main process
├── preload.js     ← Context bridge (safe IPC)
├── package.json   ← npm config, start scripts
├── README.md      ← This file
└── node_modules/  ← Installed by npm install (gitignored)
```

---

## Phase 10B — Open actions + local app launching

### How website / YouTube opens work in Electron

In a regular browser, `window.open()` can be blocked by the browser's popup
blocker. In the desktop app, all URL opens go through Electron's
`shell.openExternal()` via a secure IPC call — no popup blocker, always works.

The renderer calls `window.electronNova.openUrl(url)` (exposed by preload.js).
The main process validates that the URL starts with `http://` or `https://`
before passing it to `shell.openExternal()`. Invalid URLs are refused.

### Local app launching (allowlist)

The desktop app can open a small set of pre-approved local applications.

**How it works:**
1. The agent calls the `OPEN_APP` tool with an `app_id` (e.g. `"calculator"`).
2. The renderer shows a confirmation modal — the user must approve.
3. The renderer calls `window.electronNova.openApp(appId)` via IPC.
4. The main process (`app-actions.js`) checks the `APP_ALLOWLIST`:
   - If the `appId` is not on the list → rejected with an error.
   - If it is on the list → `child_process.spawn()` with `shell: false` (no injection).
5. Result is shown in the chat card: success or failure with explanation.

**Default allowlist** (`desktop/app-actions.js` → `APP_ALLOWLIST`):

| App ID | Windows | macOS | Linux |
|---|---|---|---|
| `calculator` | `calc.exe` | Calculator.app | `gnome-calculator` |
| `notepad` | `notepad.exe` | _(disabled)_ | `gedit` |
| `explorer` | `explorer.exe` | _(disabled)_ | `nautilus` |

**To add a new app**, edit `APP_ALLOWLIST` in `desktop/app-actions.js`:
```js
myapp: {
  win32:  'myapp.exe',          // or null to disable on Windows
  darwin: '/Applications/MyApp.app',
  linux:  'myapp',
  label:  'My App',
  icon:   '🚀',
},
```
Then restart the desktop app. No other files need changing.

**To disable an app on a platform**, set its value to `null`.

### What is NOT supported (by design)

| Feature | Reason |
|---|---|
| Opening arbitrary executables by path | Allowlist only — no injection vector |
| Passing arguments to launched apps | No argument injection |
| Running scripts, batch files, shell commands | `shell: false` enforced |
| UAC elevation / admin actions | Not implemented |
| Silent software installs | Not implemented |
| Registry or filesystem writes | Not implemented |
| Clipboard access beyond what the browser provides | Not implemented |
| Screen capture or screenshot | Not implemented |
| Full OS automation / macro playback | Not in scope |

The goal is a safe, predictable set of launchers — not full system control.
