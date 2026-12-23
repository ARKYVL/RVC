# chat — Random & Private WebRTC Video Calls

One-to-one peer-to-peer video calls with **random matchmaking**, **private room invites**, a minimal **black & brown (obsidian/espresso)** interface, and layered **CORS + origin protection**.

## What was added

* **Random video call matchmaking (`client/src/signaling.js`, `functions/index.js`, `firestore.rules`)**
  * Uses a separate `randomQueue` collection (single-field `createdAt` index—no composite index required) while keeping private `rooms` un-listable.
  * Transactional claiming prevents double-matching, deterministic ID tie-breaking resolves simultaneous clicks, heartbeats keep active peers fresh, and stale tickets (>90s) are skipped and cleaned up.
  * Per-tab `sessionId` stored in `sessionStorage` so two tabs in the same browser can match each other during local testing.
  * Temporary partner avoidance (8s) when hitting **Next** so you rotate to someone else when more peers are online.
* **Minimal black & brown UI (`client/src/App.css`, `client/src/App.jsx`, `client/src/icons.jsx`)**
  * Obsidian matte background (`#0c0a09`), espresso cards (`#14100d` / `#1b1511`), warm leather/bronze accent (`#a47551`), inline SVG icons (zero extra icon dependencies), and system fonts (CSP-safe).
  * **Stage** (full remote + clickable corner PiP self-view with swap) and **Split** (50/50 side-by-side) layouts.
* **Essential call tweaks**
  * Reuses your local camera stream across skips/matches while creating a clean `RTCPeerConnection` per call (fixes React 19 StrictMode & second-call issues).
  * Early ICE-candidate buffering until `setRemoteDescription` finishes.
  * Peer-to-peer **WebRTC DataChannel text chat** drawer (zero Firestore writes, clears between calls).
  * Controls: Mute/Unmute, Camera on/off, Switch camera (when multiple cameras exist), Mirror self-view toggle, Auto-next toggle, Web Audio match/message chime toggle, live call timer, live waiting count, Private invite links (`?room=<id>`), `Audio only` fallback, and keyboard shortcuts (`Space`/`N` next, `M` mute, `V` cam, `C` chat, `Esc` stop/close).
  * `pagehide` best-effort cleanup + optional `REACT_APP_ICE_SERVERS_JSON` for TURN servers.
  * Included `client/vercel.json` with SPA rewrite and matching cross-origin/security headers.

## Firebase setup

1. In the [Firebase console](https://console.firebase.google.com), create a project and add a **Web app**.
2. Build > **Firestore Database** > Create database.
3. Copy `client/.env.example` to `client/.env` and fill in the four Firebase values.
4. *(Recommended)* Enable **Anonymous** sign-in under Authentication > Sign-in method, set `REACT_APP_ENABLE_ANON_AUTH=true` in `client/.env`, and deploy `firestore.rules`:
   ```bash
   firebase deploy --only firestore:rules
   ```
5. *(Recommended)* Enable **App Check** (reCAPTCHA v3), set `REACT_APP_RECAPTCHA_SITE_KEY` in `client/.env` (and `REACT_APP_APPCHECK_DEBUG_TOKEN=true` for local testing), and restrict your Firebase Web API key by **HTTP referrers** in Google Cloud Console.

## Optional: CORS-protected Cloud Functions signaling mode

*(Requires Firebase Blaze plan to deploy, or test locally with the emulator.)*

1. Copy `functions/.env.example` to `functions/.env` and set `ALLOWED_ORIGINS` to your exact frontend origins (no trailing slashes, no `*`).
2. Install and deploy:
   ```bash
   cd functions && npm install && cd ..
   firebase deploy --only functions
   ```
   New endpoints: `matchRandom`, `pollRandom`, `leaveRoom` (plus `createRoom`, `joinRoom`, `addCandidate`, `getRoom`).
3. Set `REACT_APP_SIGNALING_API_URL` in `client/.env` (e.g. `https://us-central1-YOUR_PROJECT_ID.cloudfunctions.net`).
4. Once all traffic uses Cloud Functions, lock `firestore.rules` down to `allow read, write: if false;`.

## Run locally

```bash
cd client
npm install
npm start
```

Open `http://localhost:3000` in two tabs. Stay in **Random** mode and click **Start** in both tabs to test instant matchmaking (or switch to **Private** to create/share a room ID).

## Deploy on Vercel

1. Push the `Chat` folder to Git (keep `.env` ignored).
2. If updating an existing repo, delete any old `src/App.js`, `src/icons.js`, and `src/index.js` files so only the `.jsx` versions remain (Create React App resolves `.js` before `.jsx`).
3. In Vercel, set **Root Directory** to `client` (or `Chat/client` if the outer folder is committed).
4. Confirm **Framework Preset:** `Create React App`, **Build Command:** `npm run build`, **Output Directory:** `build`.
5. Add your `REACT_APP_*` environment variables in Vercel (leave `REACT_APP_APPCHECK_DEBUG_TOKEN` unset in production). `client/vercel.json` handles SPA routing and security headers automatically.
6. Add your `https://your-app.vercel.app` URL to Firebase **Authorized domains**, Google Cloud **API key HTTP referrers**, reCAPTCHA domains (if enabled), and `functions/.env` `ALLOWED_ORIGINS` (if using API mode).

*Note before wide public launch:* add a TURN server (`REACT_APP_ICE_SERVERS_JSON`) for users on strict NATs/mobile data, configure a Firestore TTL policy on `rooms.createdAt` to auto-expire old rooms, and consider abuse reporting/moderation if opening random calls to the public.
