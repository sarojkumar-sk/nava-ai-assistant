# Nova AI Assistant — Local Testing Guide

> This guide covers running Nova locally from scratch after Phases 1–8.
> Nothing in this guide requires a production deployment.

---

## Prerequisites

| Requirement | Notes |
|---|---|
| Python 3.11+ | `py --version` or `python3 --version` |
| A [Groq API key](https://console.groq.com) | Free tier — get one in 2 minutes |
| A [Supabase project](https://supabase.com) | Free tier — needed for auth and memory |
| Chrome or Edge | Required for voice input (Web Speech API) |

---

## 1. Backend setup

```powershell
# Clone (if not already done)
git clone <repo-url>
cd nava-ai-assistant/backend

# Create and activate virtualenv (recommended)
py -m venv venv
.\venv\Scripts\activate        # Windows PowerShell
# source venv/bin/activate     # macOS / Linux

# Install dependencies
pip install -r requirements.txt

# Configure environment
copy .env.example .env
# → Open .env and fill in:
#     GROQ_API_KEY       = your Groq key from console.groq.com
#     SUPABASE_URL       = https://xxxx.supabase.co
#     SUPABASE_KEY       = anon key from Supabase → Settings → API
#     SUPABASE_JWT_SECRET= JWT secret from Supabase → Settings → API
#     NOVA_ADMIN_KEY     = any random secret (e.g. "localdev123")
#       ↑ required for Android mock device; can be any string locally

# Apply the latest DB schema in Supabase SQL editor
# Run the contents of: backend/schema_v4.sql
# (Supabase Dashboard → SQL Editor → paste → Run)

# Start the backend
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

Health check: open `http://127.0.0.1:8000/` — you should see:
```json
{"status": "Nova AI Assistant is running", "version": "4.0.0", ...}
```

---

## 2. Frontend setup

The frontend is plain HTML/CSS/JS — no build step.

### ⚠️ Critical: set the local API URL

Open `frontend/config.js` and set:
```js
window.API_BASE_URL = "http://127.0.0.1:8000";
```
If this is set to the Render production URL (`https://nava-ai-assistant-1.onrender.com`),
your local frontend will silently hit production instead of your local backend.

### Serve the frontend

```powershell
cd frontend
py -m http.server 5500
```

Then open `http://localhost:5500` in Chrome or Edge.

> **Why not open `index.html` directly as a file?**
> Some browsers restrict `fetch()` calls on `file://` URLs. Using a local server avoids this.

---

## 3. Classic UI vs Command Center

| URL | File | Description |
|---|---|---|
| `http://localhost:5500/` | `index.html` | Original chat UI (chat + voice + history) |
| `http://localhost:5500/index.html` | `index.html` | Same as above |
| `http://localhost:5500/command_center.html` | `command_center.html` | JARVIS-style Command Center (Phases 1–8) |

Navigation between them:
- From Classic UI → click **Command Center** in the left sidebar
- From Command Center → click **Classic View** in the left nav (bottom)

Both pages share the same backend, same auth session, and same conversation history.

---

## 4. Authentication

1. Open either UI in the browser.
2. You'll be redirected to `login.html` if not logged in.
3. Click **Sign Up** to create an account, or **Log In** with an existing one.
4. After login you're redirected to the main chat.

> Supabase Auth handles signup/login. Email confirmation can be disabled in
> Supabase → Authentication → Email → "Confirm email" toggle (off for local dev).

---

## 5. Mock Android device

The mock device simulates a connected phone for testing Android tool calls
(CALL_CONTACT, SEND_SMS, SET_ALARM, GET_CONTACTS) without needing a real device.

```powershell
# In a separate terminal, with the backend already running:
cd nava-ai-assistant/backend
.\venv\Scripts\activate

# Windows PowerShell — set the env var then run:
$env:NOVA_ADMIN_KEY="localdev123"   # must match NOVA_ADMIN_KEY in .env
py mock_device.py
```

Expected output:
```
10:00:01 [MOCK] Mock device starting: id='mock-device-001' name='Mock Phone (Dev)' base=http://127.0.0.1:8000
10:00:01 [MOCK] Polling started. Waiting for commands…
```

**Test Android tools:**

1. Open the Command Center (or Classic UI).
2. Log in.
3. The Services card in the right rail should show **Mock Phone (Dev) — Online**.
4. Try these prompts:
   - `"Set alarm for 7:30 AM"` → confirmation → ✅ Alarm set
   - `"Call 919876543210"` → confirmation → ✅ Dialer opened
   - `"Send SMS to 919876543210: Hello"` → confirmation → ✅ SMS app opened
   - `"Find contacts named Rahul"` → no confirmation → list of mock contacts

The mock device returns realistic but simulated results. It does not interact with
a real phone.

**Stop the mock device:** `Ctrl+C` in its terminal.

---

## 6. Voice features

Voice requires Chrome or Edge (Web Speech API).

| Feature | How to test |
|---|---|
| **Voice input** | Click the 🎤 mic button in the input bar; speak; it auto-sends |
| **Voice output** | Ensure "Auto-Speak" is enabled in Settings; Nova speaks replies aloud |
| **Ready Mode** | Command Center only → click "Hey Nova" button in right rail → say "Hey Nova" |
| **Language** | Settings → Language → Hindi / Hinglish / English |

---

## 7. Memory features

```
# Save a memory:
"Remember that my favourite city is Jaipur"

# Recall all memories:
"What do you know about me?"

# Delete one memory:
"Forget my favourite_city"

# View all memories in the panel:
Command Center → click "Memory" in left nav → panel opens with real data
```

---

## 8. Running all three servers simultaneously

```
Terminal 1: uvicorn main:app --host 127.0.0.1 --port 8000 --reload    (backend)
Terminal 2: py -m http.server 5500   (from frontend/)                 (frontend)
Terminal 3: py mock_device.py        (from backend/, optional)        (Android mock)
```

---

## Known Limitations

### Browser (web frontend)

| Limitation | Notes |
|---|---|
| Voice input: Chrome/Edge only | Firefox/Safari do not support `webkitSpeechRecognition`; Nova shows a clear error |
| Popup blocker | `OPEN_WEBSITE` / `PLAY_YOUTUBE` use `window.open()`. Chrome may block popups; Nova shows a fallback link |
| WhatsApp/Phone/Email are draft-only | Nova cannot send automatically — user must press Send/Call |
| No real-time streaming | Responses are a single JSON payload; long agent loops feel slow |
| Settings are browser-local | Preferences (language, voice) are `localStorage` per device, not synced across browsers |
| Images: JPG/PNG/WEBP max 4 MB | GIF, HEIC, BMP not supported |
| Documents: PDF/TXT max 2 MB | Scanned/image-only PDFs yield no text (no OCR) |
| Ready Mode: Chrome/Edge only | Continuous SpeechRecognition not reliably available in Firefox/Safari |
| Ready Mode: tab must be open | Not a true background wake-word — the tab must be visible and focused |

### Android companion

| Limitation | Notes |
|---|---|
| `ACTION_DIAL` only | Nova opens the dialer pre-filled; user must press the green button |
| SMS pre-filled only | User must press Send in the Messages app |
| Poll latency 3–5 s | Command delivery is not instant; WebSocket push would eliminate this |
| One device at a time | Backend routes to the first online device; multi-device not implemented |
| App must be in foreground | Background service may be killed by Android battery optimisation |
| Contact search is approximate | Android `ContentResolver` LIKE query; may return unexpected matches on large contact lists |

### Backend

| Limitation | Notes |
|---|---|
| Groq free-tier rate limits | `gpt-oss-20b` ~1000 tps; fallback `gpt-oss-120b` ~500 tps; sustained load can exhaust both |
| Agent loop max 4 steps, 45 s | Complex multi-tool tasks are capped; partial results returned on timeout |
| Memory requires login | `SAVE_MEMORY`/`RECALL_MEMORY` return an error for anonymous users |
| Supabase RLS | Without `schema_v4.sql` applied, message persistence fails silently; run the SQL migration |

---

## Final Demo / Interview Checklist

| ✓ | Demo item | What to show |
|---|---|---|
| ☐ | **Login** | Sign in → redirected to chat; name shown in nav |
| ☐ | **Text chat** | "Hello, how are you?" → warm Hinglish reply |
| ☐ | **Weather tool** | "Delhi ka weather kya hai?" → real weather card |
| ☐ | **YouTube tool** | "Play Arijit Singh songs" → new tab opens |
| ☐ | **Confirmation modal** | "Open github.com" → modal → confirm → tab opens |
| ☐ | **WhatsApp draft** | "WhatsApp pe 919876543210 pe Hello bhejo" → card with Open WhatsApp button |
| ☐ | **Save memory** | "Remember my city is Jaipur" → memory saved → recall it next message |
| ☐ | **Memory panel** | Command Center → Memory nav → real panel loads from API |
| ☐ | **Conversation history** | Reload page → left sidebar shows past conversations → click one → messages load |
| ☐ | **Tools panel** | Command Center → Tools nav → real tool list from backend; click one → prompt inserted |
| ☐ | **Route badge** | "Explain what FastAPI is" → 🔍 Research badge; "Write Python code" → 💻 Coding badge |
| ☐ | **Planning response** | "Make me a 7-day React study plan" → full structured plan with ## headings |
| ☐ | **Voice input** | Mic button → speak → auto-sends |
| ☐ | **Voice output** | Auto-Speak on → Nova speaks reply aloud |
| ☐ | **Voice states** | While listening → cyan bars animate; while thinking → orbit spins; while speaking → ripples |
| ☐ | **Ready Mode** | Hey Nova button → allow mic → say "Hey Nova" → activation reply → command accepted |
| ☐ | **Android mock** | Start mock_device.py → "Set alarm for 8 AM" → dispatch → ✅ result card |
| ☐ | **System status** | Right rail → real model names from backend; session status; Android device name |
| ☐ | **Theme toggle** | Light/Dark toggle → persists on reload |
| ☐ | **Language settings** | Settings → English → "What is Python?" → English reply |
| ☐ | **Classic UI** | Switch back → index.html → all features work identically |
| ☐ | **Image upload** | Attach a JPG → "What is in this image?" → vision model answers |
| ☐ | **PDF upload** | Attach a PDF → "Summarise this" → in-memory extraction + summary |
| ☐ | **Logout** | Sign out → redirected to login.html; memory/history cleared from view |

---

## 9. Desktop app (Electron) — Phase 10A

The desktop app is a thin Electron wrapper around `command_center.html`.

### Prerequisites

- Node.js 18+ installed (run `node --version` to check)
- FastAPI backend running (see step 1 above)

### Install

```powershell
cd desktop
npm install
```

Downloads Electron (~100 MB on first run). Subsequent installs are instant.

### Run

```powershell
# Terminal 1 — backend (if not already running)
cd backend
.\venv\Scripts\activate
uvicorn main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 2 — desktop app
cd desktop
npm start
```

The Nova Command Center window opens. The preload automatically points
the app to `http://127.0.0.1:8000` regardless of what `config.js` says.

### Custom backend URL

```powershell
$env:NOVA_BACKEND_URL = "http://192.168.1.100:8000"
npm start
```

### Open DevTools

```powershell
npm run dev   # auto-opens DevTools detached
```

### What works / what does not

All browser features work identically. YouTube and website links opened by
Nova open in your system browser (not a new Electron window). Packaging and
installers are not yet implemented — this is the dev foundation only.

See `desktop/README.md` for full details.

---

## ⚠️ Critical: Never use Live Server from the repo root

**Symptom:** The page keeps auto-refreshing every few seconds. Login form resets. Chat input clears. The page appears to reload continuously.

**Cause:** VS Code's Live Server extension reloads the browser whenever **any watched file changes**. If Live Server is started from the repo root (`e:\nava-ai-assistant\`), it watches backend files too — including `backend/device_sessions.json`. The FastAPI backend rewrites this file every ~3 seconds while `mock_device.py` is running (every device poll updates `last_seen`). Each write triggers a full browser reload.

**Fix — Option A (recommended): Use `python -m http.server` instead of Live Server**

```powershell
cd E:\nava-ai-assistant\frontend
py -m http.server 5500
```

Open `http://localhost:5500`. No auto-reload. No backend file watching.

**Fix — Option B: Restrict Live Server to the frontend/ folder**

The `.vscode/settings.json` file in the repo already sets:
```json
"liveServer.settings.root": "/frontend"
```

But this only works if you open **the repo root folder** in VS Code (not a subfolder). To be safe:

1. In VS Code, open the Command Palette (`Ctrl+Shift+P`)
2. Run: **Live Server: Open with Live Server**
3. When asked, choose the `frontend/` folder
4. URL should be `http://127.0.0.1:5500` and it should NOT reload when backend files change

**Fix — Option C: Open only the `frontend/` folder in VS Code**

```powershell
code E:\nava-ai-assistant\frontend
```

Then start Live Server. It will only watch files inside `frontend/`.

**Files that trigger the reload when watched from root:**
- `backend/device_sessions.json` — rewritten every 3 s by mock_device.py
- `backend/__pycache__/` — rewritten on every uvicorn hot-reload
- `backend/*.py` — uvicorn --reload rewrites bytecode on each change
