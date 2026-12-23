import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const app = initializeApp({
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY,
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID,
  appId: process.env.REACT_APP_FIREBASE_APP_ID,
});

// Optional Firebase App Check (the real origin-attestation layer for Firestore & Functions).
// Enable by setting REACT_APP_RECAPTCHA_SITE_KEY in client/.env and enforcing in Firebase Console.
let appCheck = null;
const recaptchaSiteKey = process.env.REACT_APP_RECAPTCHA_SITE_KEY;

if (recaptchaSiteKey) {
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.REACT_APP_APPCHECK_DEBUG_TOKEN
  ) {
    // Lets localhost pass App Check verification during development.
    window.FIREBASE_APPCHECK_DEBUG_TOKEN =
      process.env.REACT_APP_APPCHECK_DEBUG_TOKEN === 'true'
        ? true
        : process.env.REACT_APP_APPCHECK_DEBUG_TOKEN;
  }

  appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaV3Provider(recaptchaSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
}

// Optional Anonymous Auth for direct Firestore mode when firestore.rules requires request.auth != null.
let authPromise = null;
export const ensureAuth = async () => {
  if (process.env.REACT_APP_ENABLE_ANON_AUTH !== 'true') return null;
  const auth = getAuth(app);
  if (auth.currentUser) return auth.currentUser;
  if (!authPromise) {
    authPromise = signInAnonymously(auth)
      .then((cred) => cred.user)
      .catch((err) => {
        authPromise = null;
        throw err;
      });
  }
  return authPromise;
};

export const db = getFirestore(app);
export { appCheck };
