import { getToken as getAppCheckToken } from 'firebase/app-check';
import { addDoc, collection, doc, getDoc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { appCheck, db, ensureAuth } from './firebase';

// Firestore layout:
//   rooms/{roomId}                      -> { offer, answer }
//   rooms/{roomId}/callerCandidates/*   -> ICE candidates from the caller
//   rooms/{roomId}/calleeCandidates/*   -> ICE candidates from the callee
//
// Two signaling modes:
//   1. Default (direct Firestore): used when REACT_APP_SIGNALING_API_URL is empty.
//      Protect with App Check, HTTP referrer API key restrictions, and firestore.rules.
//   2. CORS-protected API mode: used when REACT_APP_SIGNALING_API_URL is set to your
//      deployed Cloud Functions base URL (e.g. https://us-central1-<project>.cloudfunctions.net).

const API_BASE = (process.env.REACT_APP_SIGNALING_API_URL || '').trim().replace(/\/+$/, '');
const POLL_INTERVAL_MS = 1500;

const toPlain = ({ type, sdp }) => ({ type, sdp });

// ---------------------------------------------------------------------------
// API mode (routes signaling through CORS-protected Cloud Functions)
// ---------------------------------------------------------------------------

const buildHeaders = async (hasBody = false) => {
  const headers = {};
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (appCheck) {
    const { token } = await getAppCheckToken(appCheck, false);
    headers['X-Firebase-AppCheck'] = token;
  }
  return headers;
};

const apiRequest = async (path, { method = 'GET', body } = {}) => {
  const hasBody = body !== undefined;
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    mode: 'cors',
    credentials: 'omit',
    headers: await buildHeaders(hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error || `Signaling request failed (${res.status})`);
  }
  return payload;
};

const postCandidateViaApi = (roomId, role, candidate) =>
  apiRequest('/addCandidate', {
    method: 'POST',
    body: { roomId, role, candidate },
  }).catch(console.error);

const createCandidateBuffer = (role) => {
  let activeRoomId = null;
  const pending = [];

  return {
    send: (candidate) => {
      if (activeRoomId) {
        postCandidateViaApi(activeRoomId, role, candidate);
      } else {
        pending.push(candidate);
      }
    },
    attachRoom: (roomId) => {
      activeRoomId = roomId;
      while (pending.length) {
        postCandidateViaApi(activeRoomId, role, pending.shift());
      }
    },
  };
};

const pollCandidatesViaApi = (pc, roomId, collectionName) => {
  const seen = new Set();
  let stopped = false;

  const poll = async () => {
    if (stopped) return;
    try {
      const params = new URLSearchParams({ roomId, include: collectionName });
      const data = await apiRequest(`/getRoom?${params.toString()}`);
      for (const item of data.candidates || []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const { id, ...candidate } = item;
        pc.addIceCandidate(candidate).catch(console.error);
      }
    } catch (error) {
      console.error(error);
    }
  };

  poll();
  const timer = setInterval(poll, POLL_INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
};

const createRoomViaApi = async (pc) => {
  const buffer = createCandidateBuffer('caller');
  pc.onicecandidate = (event) => {
    if (event.candidate) buffer.send(event.candidate.toJSON());
  };

  await pc.setLocalDescription();
  const { roomId } = await apiRequest('/createRoom', {
    method: 'POST',
    body: { offer: toPlain(pc.localDescription) },
  });
  buffer.attachRoom(roomId);

  let stopCandidatePoll = () => {};
  let stopped = false;

  const answerTimer = setInterval(async () => {
    if (stopped) return;
    try {
      const params = new URLSearchParams({ roomId });
      const data = await apiRequest(`/getRoom?${params.toString()}`);
      if (!data.answer) return;

      clearInterval(answerTimer);
      await pc.setRemoteDescription(data.answer);
      if (!stopped) {
        stopCandidatePoll = pollCandidatesViaApi(pc, roomId, 'calleeCandidates');
      }
    } catch (error) {
      console.error(error);
    }
  }, POLL_INTERVAL_MS);

  return {
    roomId,
    stop: () => {
      stopped = true;
      clearInterval(answerTimer);
      stopCandidatePoll();
    },
  };
};

const joinRoomViaApi = async (pc, roomId) => {
  const params = new URLSearchParams({ roomId });
  const room = await apiRequest(`/getRoom?${params.toString()}`);
  if (!room.offer) throw new Error('Room not found');

  pc.onicecandidate = (event) => {
    if (event.candidate) postCandidateViaApi(roomId, 'callee', event.candidate.toJSON());
  };

  await pc.setRemoteDescription(room.offer);
  const stopListening = pollCandidatesViaApi(pc, roomId, 'callerCandidates');

  await pc.setLocalDescription();
  await apiRequest('/joinRoom', {
    method: 'POST',
    body: { roomId, answer: toPlain(pc.localDescription) },
  });

  return stopListening;
};

// ---------------------------------------------------------------------------
// Direct Firestore mode (default, zero custom server)
// ---------------------------------------------------------------------------

const shareCandidates = (pc, roomRef, name) => {
  pc.onicecandidate = (event) => {
    if (event.candidate) addDoc(collection(roomRef, name), event.candidate.toJSON());
  };
};

const listenForCandidates = (pc, roomRef, name) =>
  onSnapshot(collection(roomRef, name), (snapshot) => {
    snapshot.docChanges().forEach((change) => {
      if (change.type === 'added') pc.addIceCandidate(change.doc.data()).catch(console.error);
    });
  });

const createRoomDirect = async (pc) => {
  await ensureAuth();
  const roomRef = doc(collection(db, 'rooms'));
  const listeners = [];

  shareCandidates(pc, roomRef, 'callerCandidates');
  await pc.setLocalDescription(); // creates the offer
  await setDoc(roomRef, { offer: toPlain(pc.localDescription) });

  const stopWaiting = onSnapshot(roomRef, async (snapshot) => {
    const answer = snapshot.data()?.answer;
    if (!answer) return;

    stopWaiting();
    await pc.setRemoteDescription(answer);
    listeners.push(listenForCandidates(pc, roomRef, 'calleeCandidates'));
  });
  listeners.push(stopWaiting);

  return { roomId: roomRef.id, stop: () => listeners.forEach((stop) => stop()) };
};

const joinRoomDirect = async (pc, roomId) => {
  await ensureAuth();
  const roomRef = doc(db, 'rooms', roomId);
  const room = await getDoc(roomRef);
  if (!room.exists()) throw new Error('Room not found');

  shareCandidates(pc, roomRef, 'calleeCandidates');
  await pc.setRemoteDescription(room.data().offer);
  const stopListening = listenForCandidates(pc, roomRef, 'callerCandidates');

  await pc.setLocalDescription(); // creates the answer
  await updateDoc(roomRef, { answer: toPlain(pc.localDescription) });

  return stopListening;
};

// Caller: publishes the offer and waits for an answer. Returns the room ID to share.
export const createRoom = (pc) => (API_BASE ? createRoomViaApi(pc) : createRoomDirect(pc));

// Callee: reads the offer, publishes the answer. Returns a function that stops listening.
export const joinRoom = (pc, roomId) =>
  API_BASE ? joinRoomViaApi(pc, roomId) : joinRoomDirect(pc, roomId);
