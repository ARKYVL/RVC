# WebRTC Video Call (Firebase signaling + CORS & origin protection)

One-to-one video calls. Firestore stores the offer, answer, and ICE candidates (signaling); the video itself goes peer-to-peer over WebRTC.

## CORS & origin protection layers

Because the original project was a browser-only React app talking directly to Firestore, it had **no CORS policy or origin protection**. Browsers enforce CORS on *server* responses, so real protection uses the three layers added here:

1. **CORS-protected signaling API (`functions/index.js`)** *(optional server proxy)*
   - 2nd-gen Firebase Cloud Functions (`createRoom`, `joinRoom`, `addCandidate`, `getRoom`).
   - Strict origin allowlist via `ALLOWED_ORIGINS` (wildcards are rejected, disallowed origins receive `403` before hitting Firestore, `OPTIONS` preflight requests are handled, and `Vary: Origin` is always sent).
   - Validates SDP and ICE candidate payloads and prevents overwriting an existing answer (`409`).
   - Supports optional `ENFORCE_APP_CHECK=true` verification of `X-Firebase-AppCheck`.
2. **Firebase Hosting response headers (`firebase.json`)**
   - Adds `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` (camera/mic restricted to `self`), and a `Content-Security-Policy` allowing Firebase, WebRTC, and reCAPTCHA v3.
3. **Firebase App Check, Auth & Firestore Rules (`client/src/firebase.js`, `firestore.rules`)**
   - Client supports optional **Firebase App Check** (reCAPTCHA v3) and optional **Anonymous Auth** via `client/.env`.
   - `firestore.rules` replaces the open `allow read, write: if true;` snippet with auth checks, `allow list: if false;`, and SDP/ICE payload validation.

> **Important:** In Google Cloud Console (**APIs & Services > Credentials**), also restrict your Firebase Web API key using **HTTP referrers** (e.g., `https://your-project.web.app` and `https://your-project.web.app/*`). CORS alone does not block non-browser scripts that spoof the `Origin` header—App Check and Firestore Rules do.

## Setup

### 1. Client (works locally in direct Firestore mode)

1. In the [Firebase console](https://console.firebase.google.com), create a project and add a **Web app**.
2. Build > **Firestore Database** > Create database.
3. Copy `client/.env.example` to `client/.env` and fill in the four Firebase values.
4. *(Recommended)* Enable **Anonymous** sign-in under Authentication > Sign-in method, set `REACT_APP_ENABLE_ANON_AUTH=true` in `client/.env`, and deploy `firestore.rules`:
   ```bash
   firebase deploy --only firestore:rules
   ```
5. *(Recommended)* Register your web app under **App Check** (reCAPTCHA v3), set `REACT_APP_RECAPTCHA_SITE_KEY` in `client/.env` (and `REACT_APP_APPCHECK_DEBUG_TOKEN=true` for local testing), and enforce App Check on Firestore in the console.

### 2. Optional: Enable CORS-protected Cloud Functions signaling mode

*(Requires Firebase Blaze plan for Cloud Functions deployment, or run locally with the emulator.)*

1. Copy `functions/.env.example` to `functions/.env` and set `ALLOWED_ORIGINS` to your exact frontend origins (no trailing slashes, no `*`).
2. Install and deploy:
   ```bash
   cd functions
   npm install
   firebase deploy --only functions
   ```
   (`functions/package.json` targets Node.js 22; Node.js 24 is also supported for 2nd-gen functions.)
3. Set `REACT_APP_SIGNALING_API_URL` in `client/.env` to your deployed base URL (e.g. `https://us-central1-YOUR_PROJECT_ID.cloudfunctions.net`).
4. Once all traffic uses Cloud Functions, lock down `firestore.rules` to `allow read, write: if false;` so only the Admin SDK in your CORS-protected functions can touch Firestore.

### 3. Deploy Hosting headers

```bash
cd client && npm run build
cd .. && firebase deploy --only hosting
```

## Run locally

```bash
cd client
npm install
npm start
```

Open http://localhost:3000 in two tabs. In the first, press **Create room** and copy the room ID. In the second, paste it and press **Join room**.

Camera access needs `localhost` or HTTPS. Only a STUN server is configured, so calls across strict NATs would need a TURN server. Finished rooms stay in Firestore until you delete them.
