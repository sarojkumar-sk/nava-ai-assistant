# Nova Companion — Android App

## Architecture Overview

```
User (voice/text)
      │
      ▼
Nova Web UI (browser)
      │  POST /chat
      ▼
FastAPI Backend
      │  type=android_tool_call
      ├─► Tool validation (android_tools.py)
      │       │  POST /device/command  (X-Admin-Key)
      │       ▼
      │  Device Session Registry
      │       │  GET /device/poll  (X-Device-Token)
      ▼       ▼
Android Companion App  ──────────────────────────────┐
  NovaService (foreground)                            │
      │                                               │
      ├─► CommandReceiver (receives poll response)    │
      │         │                                     │
      │         ▼                                     │
      │   ActionDispatcher                            │
      │    ├── CALL_CONTACT → ContactSearcher         │
      │    │      └──────────► Intent.ACTION_DIAL     │
      │    ├── SEND_SMS     → Intent (SMS app)        │
      │    ├── SET_ALARM    → AlarmClock.ACTION_SET_ALARM
      │    ├── PLAY_YOUTUBE → Intent (YouTube app)    │
      │    └── OPEN_APP     → Intent.ACTION_MAIN      │
      │                                               │
      └─► ResultReporter ──── POST /device/result ───┘
                                    │
                                    ▼
                            Backend stores result
                                    │
                            Web UI polls /device/result/{id}
                                    │
                            Nova responds honestly to user
```

## Security Model

| Who calls what | Auth required |
|---|---|
| Android app → `/device/register` | `X-Admin-Key` header |
| Android app → `/device/poll` | `X-Device-Id` + `X-Device-Token` headers |
| Android app → `/device/result` | `X-Device-Id` + `X-Device-Token` headers |
| Web UI → `/android/dispatch` | `Authorization: Bearer <user-JWT>` |
| Web UI → `/device/status` | Public (no auth) |
| Web UI → `/device/devices` | `Authorization: Bearer <user-JWT>` |

`NOVA_ADMIN_KEY` is a random secret set in `backend/.env`. It is used only by
the Android app when calling `/device/register`. It is **never** sent to or
stored in the browser.

The web UI dispatches Android commands through `POST /android/dispatch` using
the user's existing login JWT — no admin key is needed in the browser.

## Real-Device Setup Guide

### 1. Prerequisites
- Android Studio Hedgehog (2023.1) or later
- Android SDK API 26+ (target API 34)
- Kotlin 1.9+
- A running Nova backend accessible from the phone's network
  (use a public URL, Render deployment, or LAN IP if on the same Wi-Fi)

### 2. Set `NOVA_ADMIN_KEY` on the backend

In `backend/.env`, add a random secret:
```
NOVA_ADMIN_KEY=mysecretrandomstring123
```
This is required for the Android app to register. Never put this value in any
frontend or Android code — only in the server's `.env` file.

### 3. Configure the Android app

Edit `android/nova_companion/app/src/main/res/values/config.xml`:
```xml
<string name="nova_base_url">https://your-server.com</string>
```
Replace `https://your-server.com` with your actual backend URL.

Alternatively, set it at runtime from the app's Settings screen after first launch.

### 4. Build and install the APK

From Android Studio:
1. Open `android/nova_companion/` as a project.
2. Connect your Android device via USB with USB Debugging enabled.
3. Build → Run (▶) or Build → Build Bundle(s)/APK(s) → Build APK(s).
4. Install the generated APK on the device.

> There is currently no pre-built APK in the repo. Build from source.

### 5. Register the device

On first launch, the app:
1. Calls `POST /device/register` with `X-Admin-Key: <your NOVA_ADMIN_KEY>`.
2. Receives a session `token` and stores it in `EncryptedSharedPreferences`.
3. The backend logs the device as registered.

The app shows "Connected" in its main screen when registration succeeds.

### 6. Grant permissions

- **Notification permission** (Android 13+) — accept when prompted to allow the foreground service notification.
- **READ_CONTACTS** — required for `CALL_CONTACT` and `GET_CONTACTS`. Grant when prompted.
- **CALL_PHONE** (optional) — only needed for `use_action_call=true` (auto-dial). The default is `ACTION_DIAL` (open dialer, user presses button), which does not require this permission.

### 7. Verify the connection

In the Nova Command Center (web or desktop):
- The **Services** card should show the device name in green under "Android Device".
- The **Last seen** row should update every few seconds while the app is polling.

### 8. Available tools (via Android companion)

| Tool | What it does | Confirmation |
|---|---|---|
| `CALL_CONTACT` | Search contacts by name or dial a number directly; opens dialer | ✅ Required |
| `SEND_SMS` / `SEND_MESSAGE` | Opens SMS app pre-filled; user must press Send | ✅ Required |
| `SET_ALARM` | Sets alarm via AlarmClock Intent | No |
| `GET_CONTACTS` | Searches device contacts, returns matches | No |
| `PLAY_YOUTUBE` | Opens YouTube search in the YouTube app or browser | No |
| `OPEN_APP` | Launches any installed app by package name | ✅ Required |

### 9. Honest limitations

- **ACTION_DIAL only by default** — the dialer opens pre-filled; the user must press the green call button.
- **SMS pre-filled only** — the SMS app opens; the user must press Send. Nova never claims "message sent."
- **Poll latency** — commands reach the device within ~3–5 seconds (poll interval).
- **One device at a time** — the backend routes to the first online device.
- **No WhatsApp Intent** — WhatsApp opening is handled by the browser `wa.me` link, not the companion app.
- **App must be foreground-compatible** — Android battery optimisation may kill the background service on some devices. Keep the app open or exclude it from battery optimisation in Settings.

## Android Project Package Layout

```
android/nova_companion/
├── app/
│   ├── build.gradle.kts
│   └── src/main/
│       ├── AndroidManifest.xml
│       └── java/com/nova/companion/
│           ├── NovaService.kt          — Foreground service, polling loop
│           ├── CommandReceiver.kt      — Parses poll response, queues commands
│           ├── ActionDispatcher.kt     — Routes intents to correct Android API
│           ├── ContactSearcher.kt      — ContentResolver query, multiple-match handling
│           └── ResultReporter.kt       — POST /device/result with real status
├── build.gradle.kts
└── settings.gradle.kts
```

## Key Classes

### `NovaService`
- Runs as a **foreground service** (shows persistent notification)
- Polls `/device/poll` every 3 seconds using OkHttp
- Passes received commands to `CommandReceiver`
- Starts on device boot (via `RECEIVE_BOOT_COMPLETED` receiver)

### `CommandReceiver`
- Deserialises the JSON command envelope
- Validates `command_id`, `intent`, `parameters`, `timeout_s`
- Hands command to `ActionDispatcher`
- Ensures result is always submitted (success OR failure)

### `ActionDispatcher`
- `CALL_CONTACT` → calls `ContactSearcher`, then `Intent.ACTION_DIAL`
- `SEND_SMS`     → builds `Intent(Intent.ACTION_SENDTO, "smsto:...")` 
- `SET_ALARM`    → `AlarmClock.ACTION_SET_ALARM` Intent
- `PLAY_YOUTUBE` → deep-link Intent to YouTube app (falls back to browser)
- `OPEN_APP`     → `packageManager.getLaunchIntentForPackage()`
- All use `startActivity()` — no silent background execution

### `ContactSearcher`
- Queries `ContactsContract.CommonDataKinds.Phone` via `ContentResolver`
- Returns list of `{name, phoneNumbers[]}` matches
- Multiple matches → sends `GET_CONTACTS` result back so web UI can prompt user

### `ResultReporter`
- POST to `/device/result` with `X-Device-Id` + `X-Device-Token`
- Reports `success`, `cancelled`, `failed`, or `permission_denied`
- Uses `ActivityResultLauncher` to detect user cancellation
- Never reports success unless Android confirmed the action

## Required Permissions

See `AndroidManifest.xml` for the full list. Summary:

| Permission | Used for |
|---|---|
| `READ_CONTACTS` | Contact search (CALL_CONTACT, GET_CONTACTS) |
| `CALL_PHONE` | `ACTION_CALL` auto-dial (user must grant explicitly) |
| `FOREGROUND_SERVICE` | Keeping NovaService alive |
| `RECEIVE_BOOT_COMPLETED` | Auto-start after reboot |
| `INTERNET` | Polling backend, submitting results |
| `POST_NOTIFICATIONS` | Foreground service notification (Android 13+) |

**`CALL_PHONE` is a dangerous permission.** By default `ActionDispatcher` uses
`ACTION_DIAL` (opens dialer, user presses call). `ACTION_CALL` (auto-dials)
requires this permission AND user must explicitly grant it AND the
`use_action_call=true` parameter must be sent.

## Setup Guide

### 1. Prerequisites
- Android Studio Hedgehog (2023.1) or later
- Android SDK API 26+ (target API 34)
- Kotlin 1.9+
- A running Nova backend (`uvicorn main:app`)

### 2. Configure the app
Edit `app/src/main/res/values/config.xml`:
```xml
<string name="nova_base_url">https://your-server.com</string>
```
Or set it at runtime via the app's Settings screen.

### 3. Register the device
On first launch, the app calls:
```
POST /device/register
X-Admin-Key: <your NOVA_ADMIN_KEY>
Body: {"device_id": "<UUID>", "device_name": "My Phone"}
```
The server returns a `token`. The app stores this in EncryptedSharedPreferences.

### 4. Grant permissions
- Accept the notification permission on Android 13+
- Accept READ_CONTACTS when prompted
- Optionally grant CALL_PHONE for auto-dial

### 5. Start the service
`NovaService` starts automatically on registration and on boot.
You can also start/stop it from the app's main screen.

## Testing Without a Real Phone

Use `backend/mock_device.py`:
```bash
cd backend
# In one terminal — run the server
uvicorn main:app --reload

# In another terminal — run the mock device
NOVA_ADMIN_KEY=your_key python mock_device.py
```

The mock device polls the backend, simulates commands, and submits realistic
results. The web UI behaves identically to having a real phone connected.

## Known Limitations

1. **`ACTION_DIAL` vs `ACTION_CALL`**: Nova defaults to `ACTION_DIAL` which opens
   the dialer pre-filled but requires the user to press the green button.
   We cannot confirm the call was placed — only that the dialer was opened.

2. **SMS requires user confirmation**: The SMS Intent opens the Messages app
   pre-filled. Nova reports `success` when the Intent was dispatched, but
   cannot confirm the user actually pressed Send.

3. **YouTube deep-link**: If the YouTube app is not installed, Nova falls back
   to opening the search URL in the browser.

4. **Contact search is approximate**: Android's `ContentResolver` uses a
   LIKE query which may return more results than expected on large contact lists.

5. **No notification response tracking**: Nova can open a notification for an
   alarm, but cannot confirm the user interacted with it.

6. **One device at a time**: The current backend routes commands to the first
   online device. Multi-device support requires a device selector UI.

7. **Polling latency**: There is a 3-5 second delay between a command being
   dispatched and the device receiving it (poll-based, not push).
   WebSocket-based push would reduce this to <100ms but adds complexity.
