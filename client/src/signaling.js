import { getToken as getAppCheckToken } from 'firebase/app-check';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { appCheck, db, ensureAuth } from './firebase';

// Firestore layout:
//   rooms/{roomId}                      -> { offer, answer?, mode, status, callerSessionId, calleeSessionId?, createdAt, matchedAt?, answeredAt?, endedAt?, endedBy? }
//   rooms/{roomId}/callerCandidates/*   -> ICE candidates from the caller
//   rooms/{roomId}/calleeCandidates/*   -> ICE candidates from the callee
//   randomQueue/{roomId}                -> { roomId, sessionId, ownerUid, createdAt } (waiting random-match pointers only)
//
// Two signaling modes:
//   1. Direct Firestore mode (default): used when REACT_APP_SIGNALING_API_URL is empty.
//   2. CORS-protected API mode: used when REACT_APP_SIGNALING_API_URL points to Cloud Functions.

const API_BASE = (process.env.REACT_APP_SIGNALING_API_URL || '').trim().replace(/\/+$/, '');
const POLL_INTERVAL_MS = 1500;
const RANDOM_POLL_MS = 2000;
const HEARTBEAT_MS = 25000;
const STALE_TICKET_MS = 90000;
const CROSS_MATCH_GRACE_MS = 5000;
const ANSWER_TIMEOUT_MS = 12000;
const SESSION_KEY = 'chat_tab_session_id';

export const isApiMode = Boolean(API_BASE);

const DEFAULT_ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

export const getIceConfig = () => {
  const raw = process.env.REACT_APP_ICE_SERVERS_JSON;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return { iceServers: parsed };
      }
    } catch (err) {
      console.warn('Invalid REACT_APP_ICE_SERVERS_JSON, falling back to default STUN:', err.message);
    }
  }
  return { iceServers: DEFAULT_ICE_SERVERS };
};

const createRandomId = () => {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
};

// Stored in sessionStorage so two tabs in the same browser get distinct session IDs
// and can match each other while testing locally.
export const getSessionId = () => {
  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY);
    if (existing && existing.length >= 8) return existing;
    const next = createRandomId();
    window.sessionStorage.setItem(SESSION_KEY, next);
    return next;
  } catch {
    return createRandomId();
  }
};

const toPlain = ({ type, sdp }) => ({ type, sdp });

const shuffle = (arr) => {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const toMillis = (ts) => {
  if (!ts) return Date.now();
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts === 'number') return ts;
  return Date.now();
};

const createIceQueue = (pc) => {
  const queue = [];
  let ready = false;

  const add = (candidate) => {
    if (!candidate || pc.signalingState === 'closed') return;
    if (!ready) {
      queue.push(candidate);
      return;
    }
    pc.addIceCandidate(candidate).catch((err) => {
      if (pc.signalingState !== 'closed') console.warn('ICE add warning:', err.message);
    });
  };

  const flush = () => {
    ready = true;
    while (queue.length) add(queue.shift());
  };

  return { add, flush };
};

const isSessionAvoided = (avoidMap, sessionId) => {
  if (!avoidMap || !sessionId) return false;
  const until = avoidMap.get(sessionId);
  if (!until) return false;
  if (Date.now() > until) {
    avoidMap.delete(sessionId);
    return false;
  }
  return true;
};

// ---------------------------------------------------------------------------
// API mode helpers (CORS-protected Cloud Functions)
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

const apiRequest = async (path, { method = 'GET', body, keepalive = false } = {}) => {
  const hasBody = body !== undefined;
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    mode: 'cors',
    credentials: 'omit',
    keepalive,
    headers: await buildHeaders(hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(payload.error || `Signaling request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return payload;
};

const postCandidateViaApi = (roomId, role, candidate) =>
  apiRequest('/addCandidate', {
    method: 'POST',
    body: { roomId, role, candidate },
  }).catch((err) => {
    if (err.status !== 410 && err.status !== 404) console.error(err);
  });

const createCandidateBuffer = (roomIdOrNull, role) => {
  let activeRoomId = roomIdOrNull;
  let closed = false;
  const pending = [];

  return {
    send: (candidate) => {
      if (closed) return;
      if (activeRoomId) {
        postCandidateViaApi(activeRoomId, role, candidate);
      } else {
        pending.push(candidate);
      }
    },
    attachRoom: (roomId) => {
      if (closed) return;
      activeRoomId = roomId;
      while (pending.length) {
        postCandidateViaApi(activeRoomId, role, pending.shift());
      }
    },
    close: () => {
      closed = true;
      pending.length = 0;
    },
  };
};

const pollCandidatesViaApi = (iceQueue, roomId, collectionName, onRemoteEnd) => {
  const seen = new Set();
  let stopped = false;

  const poll = async () => {
    if (stopped) return;
    try {
      const params = new URLSearchParams({ roomId, include: collectionName });
      const data = await apiRequest(`/getRoom?${params.toString()}`);
      if (stopped) return;
      if (data.status === 'ended') {
        stopped = true;
        onRemoteEnd?.('Partner left the call');
        return;
      }
      for (const item of data.candidates || []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const { id, ...candidate } = item;
        iceQueue.add(candidate);
      }
    } catch (error) {
      if (error.status === 404 && !stopped) {
        stopped = true;
        onRemoteEnd?.('Room closed');
      } else if (!stopped) {
        console.error(error);
      }
    }
  };

  poll();
  const timer = setInterval(poll, POLL_INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
};

// ---------------------------------------------------------------------------
// Direct Firestore mode helpers
// ---------------------------------------------------------------------------

const shareCandidatesDirect = (pc, roomRef, name, isStopped) => {
  pc.onicecandidate = (event) => {
    if (!event.candidate || !event.candidate.candidate || isStopped()) return;
    addDoc(collection(roomRef, name), event.candidate.toJSON()).catch(() => {});
  };
};

const listenForCandidatesDirect = (iceQueue, roomRef, name) =>
  onSnapshot(
    collection(roomRef, name),
    (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === 'added') iceQueue.add(change.doc.data());
      });
    },
    (err) => console.warn('Candidate listener error:', err.message)
  );

const watchRoomEndDirect = (roomRef, mySessionId, onRemoteEnd) =>
  onSnapshot(
    roomRef,
    (snapshot) => {
      const data = snapshot.data();
      if (data?.status === 'ended' && data.endedBy !== mySessionId) {
        onRemoteEnd?.('Partner left the call');
      }
    },
    () => {}
  );

// ---------------------------------------------------------------------------
// Clean hangup / skip
// ---------------------------------------------------------------------------

export const leaveRoom = async (roomId, sessionId, { keepalive = false } = {}) => {
  if (!roomId) return;
  const safeSessionId = typeof sessionId === 'string' && sessionId.length >= 8 ? sessionId : getSessionId();
  if (isApiMode) {
    try {
      await apiRequest('/leaveRoom', {
        method: 'POST',
        keepalive,
        body: { roomId, sessionId: safeSessionId },
      });
    } catch {
      // Best-effort cleanup.
    }
    return;
  }

  try {
    await ensureAuth();
    await deleteDoc(doc(db, 'randomQueue', roomId)).catch(() => {});
    await updateDoc(doc(db, 'rooms', roomId), {
      status: 'ended',
      endedAt: serverTimestamp(),
      endedBy: safeSessionId,
    }).catch(() => {});
  } catch {
    // Room may already be ended or deleted.
  }
};

// ---------------------------------------------------------------------------
// Private room signaling (Create / Join by Room ID)
// ---------------------------------------------------------------------------

export const createRoom = async (pc, { sessionId, onRemoteEnd } = {}) => {
  const mySessionId = sessionId || getSessionId();

  if (isApiMode) {
    const buffer = createCandidateBuffer(null, 'caller');
    const iceQueue = createIceQueue(pc);
    let stopped = false;
    let stopCandidatePoll = () => {};

    pc.onicecandidate = (event) => {
      if (event.candidate?.candidate && !stopped) buffer.send(event.candidate.toJSON());
    };

    await pc.setLocalDescription();
    const { roomId } = await apiRequest('/createRoom', {
      method: 'POST',
      body: { offer: toPlain(pc.localDescription), mode: 'direct', callerSessionId: mySessionId },
    });
    buffer.attachRoom(roomId);

    const answerTimer = setInterval(async () => {
      if (stopped) return;
      try {
        const params = new URLSearchParams({ roomId });
        const data = await apiRequest(`/getRoom?${params.toString()}`);
        if (stopped) return;
        if (data.status === 'ended') {
          clearInterval(answerTimer);
          onRemoteEnd?.('Room closed');
          return;
        }
        if (!data.answer) return;

        clearInterval(answerTimer);
        await pc.setRemoteDescription(data.answer);
        iceQueue.flush();
        if (!stopped) {
          stopCandidatePoll = pollCandidatesViaApi(iceQueue, roomId, 'calleeCandidates', onRemoteEnd);
        }
      } catch (error) {
        if (!stopped) console.error(error);
      }
    }, POLL_INTERVAL_MS);

    return {
      roomId,
      stop: (notifyRemote = true) => {
        if (stopped) return;
        stopped = true;
        clearInterval(answerTimer);
        buffer.close();
        stopCandidatePoll();
        if (notifyRemote) leaveRoom(roomId, mySessionId);
      },
    };
  }

  await ensureAuth();
  const roomRef = doc(collection(db, 'rooms'));
  const iceQueue = createIceQueue(pc);
  const listeners = [];
  let stopped = false;
  let answerHandled = false;

  shareCandidatesDirect(pc, roomRef, 'callerCandidates', () => stopped);
  await pc.setLocalDescription();
  await setDoc(roomRef, {
    offer: toPlain(pc.localDescription),
    mode: 'direct',
    status: 'waiting',
    callerSessionId: mySessionId,
    createdAt: serverTimestamp(),
  });

  const stopRoomWatch = onSnapshot(roomRef, async (snapshot) => {
    if (stopped) return;
    const data = snapshot.data();
    if (!data) return;

    if (data.status === 'ended' && data.endedBy !== mySessionId) {
      onRemoteEnd?.('Partner left the call');
      return;
    }

    if (data.answer && !answerHandled && pc.signalingState !== 'closed') {
      answerHandled = true;
      try {
        await pc.setRemoteDescription(data.answer);
      } catch (err) {
        if (!stopped) onRemoteEnd?.(err?.message || 'Failed to finalize connection');
        return;
      }
      if (stopped || pc.signalingState === 'closed') return;
      iceQueue.flush();
      listeners.push(listenForCandidatesDirect(iceQueue, roomRef, 'calleeCandidates'));
    }
  });
  listeners.push(stopRoomWatch);

  return {
    roomId: roomRef.id,
    stop: (notifyRemote = true) => {
      if (stopped) return;
      stopped = true;
      listeners.forEach((fn) => fn());
      if (notifyRemote) leaveRoom(roomRef.id, mySessionId);
    },
  };
};

export const joinRoom = async (pc, roomId, { sessionId, onRemoteEnd } = {}) => {
  const mySessionId = sessionId || getSessionId();

  if (isApiMode) {
    const params = new URLSearchParams({ roomId });
    const room = await apiRequest(`/getRoom?${params.toString()}`);
    if (!room.offer) throw new Error('Room not found');
    if (room.status === 'ended') throw new Error('This room has already ended');
    if (room.answer) throw new Error('Room is already full');

    const iceQueue = createIceQueue(pc);
    const buffer = createCandidateBuffer(roomId, 'callee');
    let stopped = false;

    pc.onicecandidate = (event) => {
      if (event.candidate?.candidate && !stopped) buffer.send(event.candidate.toJSON());
    };

    await pc.setRemoteDescription(room.offer);
    iceQueue.flush();
    const stopListening = pollCandidatesViaApi(iceQueue, roomId, 'callerCandidates', onRemoteEnd);

    await pc.setLocalDescription();
    await apiRequest('/joinRoom', {
      method: 'POST',
      body: { roomId, answer: toPlain(pc.localDescription), calleeSessionId: mySessionId },
    });

    return {
      roomId,
      stop: (notifyRemote = true) => {
        if (stopped) return;
        stopped = true;
        buffer.close();
        stopListening();
        if (notifyRemote) leaveRoom(roomId, mySessionId);
      },
    };
  }

  await ensureAuth();
  const roomRef = doc(db, 'rooms', roomId);
  const roomSnap = await getDoc(roomRef);
  if (!roomSnap.exists()) throw new Error('Room not found');
  const roomData = roomSnap.data();
  if (roomData.status === 'ended') throw new Error('This room has already ended');
  if (roomData.answer) throw new Error('Room is already full');

  const iceQueue = createIceQueue(pc);
  let stopped = false;

  shareCandidatesDirect(pc, roomRef, 'calleeCandidates', () => stopped);
  await pc.setRemoteDescription(roomData.offer);
  iceQueue.flush();
  const stopCandidates = listenForCandidatesDirect(iceQueue, roomRef, 'callerCandidates');

  await pc.setLocalDescription();
  const answer = toPlain(pc.localDescription);

  await runTransaction(db, async (tx) => {
    const fresh = await tx.get(roomRef);
    if (!fresh.exists()) throw new Error('Room not found');
    const data = fresh.data();
    if (data.status === 'ended') throw new Error('This room has already ended');
    if (data.answer) throw new Error('Room is already full');

    tx.update(roomRef, {
      answer,
      status: 'matched',
      calleeSessionId: mySessionId,
      matchedAt: serverTimestamp(),
      answeredAt: serverTimestamp(),
    });
  });

  const stopEndWatch = watchRoomEndDirect(roomRef, mySessionId, (msg) => {
    if (!stopped) onRemoteEnd?.(msg);
  });

  return {
    roomId,
    stop: (notifyRemote = true) => {
      if (stopped) return;
      stopped = true;
      stopCandidates();
      stopEndWatch();
      if (notifyRemote) leaveRoom(roomId, mySessionId);
    },
  };
};

// ---------------------------------------------------------------------------
// Random Video Call Matchmaking
// ---------------------------------------------------------------------------

const startRandomMatchApi = async ({
  createPc,
  sessionId,
  avoidSessions,
  onStatus,
  onMatch,
  onRemoteEnd,
  onQueueCount,
}) => {
  let stopped = false;
  let activeRoomId = null;
  let pollTimer = null;
  let answerTimeout = null;
  let stopCandidatePoll = () => {};
  let candidateBuffer = null;
  let lastHeartbeatAt = Date.now();
  let matchedNotified = false;
  let currentPc = null;

  const stopTimers = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (answerTimeout) {
      clearTimeout(answerTimeout);
      answerTimeout = null;
    }
  };

  const getAvoidList = () => {
    const out = [];
    if (avoidSessions) {
      for (const [sid, until] of avoidSessions.entries()) {
        if (Date.now() <= until) out.push(sid);
        else avoidSessions.delete(sid);
      }
    }
    return out;
  };

  const becomeCallee = async (roomId, offer, partnerSessionId) => {
    if (stopped) return;
    stopTimers();
    if (candidateBuffer) candidateBuffer.close();

    activeRoomId = roomId;
    onStatus?.('connecting');
    if (!matchedNotified) {
      matchedNotified = true;
      onMatch?.({ roomId, role: 'callee', partnerSessionId });
    }

    const pc = createPc(false);
    currentPc = pc;
    const iceQueue = createIceQueue(pc);
    candidateBuffer = createCandidateBuffer(roomId, 'callee');

    pc.onicecandidate = (event) => {
      if (event.candidate?.candidate && !stopped) candidateBuffer.send(event.candidate.toJSON());
    };

    await pc.setRemoteDescription(offer);
    iceQueue.flush();
    if (stopped || pc.signalingState === 'closed') return;

    stopCandidatePoll = pollCandidatesViaApi(iceQueue, roomId, 'callerCandidates', (msg) => {
      if (!stopped) onRemoteEnd?.(msg);
    });

    await pc.setLocalDescription();
    if (stopped || pc.signalingState === 'closed') return;

    await apiRequest('/joinRoom', {
      method: 'POST',
      body: { roomId, answer: toPlain(pc.localDescription), calleeSessionId: sessionId },
    });
  };

  onStatus?.('searching');

  // Create initial caller offer; if matchRandom immediately pairs us as callee,
  // becomeCallee() cleanly resets to a fresh callee PC with zero SDP rollback issues.
  const initialPc = createPc(true);
  currentPc = initialPc;
  candidateBuffer = createCandidateBuffer(null, 'caller');
  initialPc.onicecandidate = (event) => {
    if (event.candidate?.candidate && !stopped) candidateBuffer.send(event.candidate.toJSON());
  };

  await initialPc.setLocalDescription();
  if (stopped) return { getRoomId: () => null, stop: () => {} };

  const matchRes = await apiRequest('/matchRandom', {
    method: 'POST',
    body: {
      sessionId,
      offer: toPlain(initialPc.localDescription),
      avoidSessionIds: getAvoidList(),
    },
  });

  if (stopped) {
    leaveRoom(matchRes.roomId, sessionId);
    return { getRoomId: () => null, stop: () => {} };
  }

  if (matchRes.role === 'callee') {
    await becomeCallee(matchRes.roomId, matchRes.offer, matchRes.partnerSessionId);
  } else {
    activeRoomId = matchRes.roomId;
    candidateBuffer.attachRoom(activeRoomId);
    if (typeof matchRes.queueCount === 'number') onQueueCount?.(matchRes.queueCount);

    const iceQueue = createIceQueue(initialPc);
    let answerHandled = false;

    const poll = async () => {
      if (stopped || answerHandled) return;
      const shouldRefresh = Date.now() - lastHeartbeatAt >= HEARTBEAT_MS;
      try {
        const res = await apiRequest('/pollRandom', {
          method: 'POST',
          body: {
            roomId: activeRoomId,
            sessionId,
            avoidSessionIds: getAvoidList(),
            refreshHeartbeat: shouldRefresh,
          },
        });
        if (stopped) return;
        if (shouldRefresh) lastHeartbeatAt = Date.now();
        if (typeof res.queueCount === 'number') onQueueCount?.(res.queueCount);

        if (res.status === 'switch') {
          await becomeCallee(res.roomId, res.offer, res.partnerSessionId);
          return;
        }

        if (res.status === 'ended') {
          stopTimers();
          onRemoteEnd?.('Partner left before connecting');
          return;
        }

        if (res.status === 'matched' && !matchedNotified) {
          matchedNotified = true;
          onStatus?.('connecting');
          onMatch?.({ roomId: activeRoomId, role: 'caller', partnerSessionId: res.partnerSessionId });
          answerTimeout = setTimeout(() => {
            if (!stopped && !answerHandled) {
              onRemoteEnd?.('Partner timed out while connecting');
            }
          }, ANSWER_TIMEOUT_MS);
        }

        if (res.answer && !answerHandled) {
          answerHandled = true;
          stopTimers();
          if (currentPc && currentPc.signalingState !== 'closed') {
            await currentPc.setRemoteDescription(res.answer);
            if (stopped || currentPc.signalingState === 'closed') return;
            iceQueue.flush();
            stopCandidatePoll = pollCandidatesViaApi(iceQueue, activeRoomId, 'calleeCandidates', (msg) => {
              if (!stopped) onRemoteEnd?.(msg);
            });
          }
        }
      } catch (err) {
        if (err.status === 404 && !stopped) {
          stopTimers();
          onRemoteEnd?.('Match expired — trying again');
        } else if (!stopped) {
          console.warn('pollRandom error:', err.message);
        }
      }
    };

    pollTimer = setInterval(poll, RANDOM_POLL_MS);
  }

  return {
    getRoomId: () => activeRoomId,
    stop: (notifyRemote = true) => {
      if (stopped) return;
      stopped = true;
      stopTimers();
      if (candidateBuffer) candidateBuffer.close();
      stopCandidatePoll();
      if (notifyRemote && activeRoomId) leaveRoom(activeRoomId, sessionId);
    },
  };
};

const startRandomMatchDirect = async ({
  createPc,
  sessionId,
  avoidSessions,
  onStatus,
  onMatch,
  onRemoteEnd,
  onQueueCount,
}) => {
  const user = await ensureAuth();
  const ownerUid = user?.uid || 'anon';

  let stopped = false;
  let activeRoomId = null;
  let switchingOrMatched = false;
  let matchedNotified = false;
  let heartbeatTimer = null;
  let answerTimeout = null;
  const listeners = [];

  const cleanupListeners = () => {
    while (listeners.length) {
      const fn = listeners.pop();
      try {
        fn();
      } catch {
        // Ignore unsubscribe error.
      }
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (answerTimeout) {
      clearTimeout(answerTimeout);
      answerTimeout = null;
    }
  };

  const fetchEligibleTickets = async (excludeRoomId = null) => {
    const q = query(collection(db, 'randomQueue'), orderBy('createdAt', 'desc'), limit(20));
    const snap = await getDocs(q);
    const now = Date.now();
    const fresh = [];
    const staleRefs = [];

    snap.forEach((d) => {
      const data = d.data();
      if (now - toMillis(data.createdAt) > STALE_TICKET_MS) {
        staleRefs.push(d.ref);
        return;
      }
      fresh.push({ id: d.id, ref: d.ref, ...data });
    });

    // Best-effort cleanup of abandoned queue entries.
    staleRefs.slice(0, 5).forEach((ref) => deleteDoc(ref).catch(() => {}));

    const others = fresh.filter((t) => t.id !== excludeRoomId && t.sessionId !== sessionId);
    onQueueCount?.(fresh.length);

    const preferred = others.filter((t) => !isSessionAvoided(avoidSessions, t.sessionId));
    return shuffle(preferred);
  };

  const claimTicket = async (ticket, myRoomIdToCancel = null) => {
    const targetTicketRef = doc(db, 'randomQueue', ticket.id);
    const targetRoomRef = doc(db, 'rooms', ticket.id);
    const myTicketRef = myRoomIdToCancel ? doc(db, 'randomQueue', myRoomIdToCancel) : null;
    const myRoomRef = myRoomIdToCancel ? doc(db, 'rooms', myRoomIdToCancel) : null;

    return runTransaction(db, async (tx) => {
      if (myRoomRef) {
        const myRoomSnap = await tx.get(myRoomRef);
        if (!myRoomSnap.exists() || myRoomSnap.data().status !== 'waiting') {
          return null;
        }
      }

      const ticketSnap = await tx.get(targetTicketRef);
      const roomSnap = await tx.get(targetRoomRef);
      if (!ticketSnap.exists() || !roomSnap.exists()) return null;

      const roomData = roomSnap.data();
      if (roomData.status !== 'waiting' || roomData.answer || !roomData.offer) return null;

      if (myTicketRef && myRoomRef) {
        tx.delete(myTicketRef);
        tx.update(myRoomRef, {
          status: 'ended',
          endedAt: serverTimestamp(),
          endedBy: sessionId,
        });
      }

      tx.delete(targetTicketRef);
      tx.update(targetRoomRef, {
        status: 'matched',
        calleeSessionId: sessionId,
        matchedAt: serverTimestamp(),
      });

      return {
        roomId: ticket.id,
        offer: roomData.offer,
        partnerSessionId: roomData.callerSessionId || ticket.sessionId,
      };
    });
  };

  const finalizeCallee = async (claim) => {
    if (stopped) return;
    cleanupListeners();
    activeRoomId = claim.roomId;
    const roomRef = doc(db, 'rooms', claim.roomId);

    onStatus?.('connecting');
    if (!matchedNotified) {
      matchedNotified = true;
      onMatch?.({ roomId: claim.roomId, role: 'callee', partnerSessionId: claim.partnerSessionId });
    }

    const pc = createPc(false);
    const iceQueue = createIceQueue(pc);
    shareCandidatesDirect(pc, roomRef, 'calleeCandidates', () => stopped);

    await pc.setRemoteDescription(claim.offer);
    iceQueue.flush();
    if (stopped || pc.signalingState === 'closed') return;

    listeners.push(listenForCandidatesDirect(iceQueue, roomRef, 'callerCandidates'));

    await pc.setLocalDescription();
    if (stopped || pc.signalingState === 'closed') return;

    await updateDoc(roomRef, {
      answer: toPlain(pc.localDescription),
      answeredAt: serverTimestamp(),
    });

    listeners.push(
      watchRoomEndDirect(roomRef, sessionId, (msg) => {
        if (!stopped) onRemoteEnd?.(msg);
      })
    );
  };

  onStatus?.('searching');

  const emptyHandle = () => ({ getRoomId: () => null, stop: () => {} });
  const activeHandle = () => ({
    getRoomId: () => activeRoomId,
    stop: (notifyRemote = true) => {
      if (stopped) return;
      stopped = true;
      cleanupListeners();
      if (notifyRemote && activeRoomId) leaveRoom(activeRoomId, sessionId);
    },
  });

  // Step 1: Look for an already-waiting peer BEFORE creating an offer.
  const candidates = await fetchEligibleTickets();
  let initialClaim = null;
  for (const ticket of candidates) {
    if (stopped) return emptyHandle();
    try {
      const claim = await claimTicket(ticket, null);
      if (claim) {
        initialClaim = claim;
        break;
      }
    } catch (err) {
      console.warn('Claim retry:', err.message);
    }
  }

  if (stopped) return emptyHandle();
  if (initialClaim) {
    switchingOrMatched = true;
    await finalizeCallee(initialClaim);
    return activeHandle();
  }

  // Step 2: Nobody eligible was waiting — create a room and join the queue.
  const pc = createPc(true);
  const iceQueue = createIceQueue(pc);
  const roomRef = doc(collection(db, 'rooms'));
  const ticketRef = doc(db, 'randomQueue', roomRef.id);
  activeRoomId = roomRef.id;
  const createdAtMs = Date.now();
  let answerHandled = false;

  shareCandidatesDirect(pc, roomRef, 'callerCandidates', () => stopped || switchingOrMatched);
  await pc.setLocalDescription();
  if (stopped) return emptyHandle();

  await setDoc(roomRef, {
    offer: toPlain(pc.localDescription),
    mode: 'random',
    status: 'waiting',
    callerSessionId: sessionId,
    createdAt: serverTimestamp(),
  });

  if (stopped) {
    leaveRoom(activeRoomId, sessionId);
    return emptyHandle();
  }

  await setDoc(ticketRef, {
    roomId: roomRef.id,
    sessionId,
    ownerUid,
    createdAt: serverTimestamp(),
  });

  // Heartbeat keeps our active ticket near the top of orderBy('createdAt', 'desc').
  heartbeatTimer = setInterval(() => {
    if (stopped || switchingOrMatched) return;
    updateDoc(ticketRef, { createdAt: serverTimestamp() }).catch(() => {});
  }, HEARTBEAT_MS);

  // Watch our own room for a match, SDP answer, or remote hangup.
  listeners.push(
    onSnapshot(
      roomRef,
      async (snapshot) => {
        if (stopped) return;
        const data = snapshot.data();
        if (!data) return;

        if (data.status === 'ended' && !switchingOrMatched) {
          if (data.endedBy !== sessionId) {
            cleanupListeners();
            onRemoteEnd?.('Partner left the call');
          }
          return;
        }

        if (data.status === 'matched' && !matchedNotified && !switchingOrMatched) {
          switchingOrMatched = true;
          matchedNotified = true;
          if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
          onStatus?.('connecting');
          onMatch?.({
            roomId: activeRoomId,
            role: 'caller',
            partnerSessionId: data.calleeSessionId,
          });
          answerTimeout = setTimeout(() => {
            if (!stopped && !answerHandled) {
              cleanupListeners();
              onRemoteEnd?.('Partner timed out while connecting');
            }
          }, ANSWER_TIMEOUT_MS);
        }

        if (data.answer && !answerHandled && pc.signalingState !== 'closed') {
          answerHandled = true;
          if (answerTimeout) {
            clearTimeout(answerTimeout);
            answerTimeout = null;
          }
          try {
            await pc.setRemoteDescription(data.answer);
          } catch (err) {
            if (!stopped) {
              cleanupListeners();
              onRemoteEnd?.(err?.message || 'Failed to finalize connection');
            }
            return;
          }
          if (stopped || pc.signalingState === 'closed') return;
          iceQueue.flush();
          listeners.push(listenForCandidatesDirect(iceQueue, roomRef, 'calleeCandidates'));
        }
      },
      (err) => console.warn('Room watch error:', err.message)
    )
  );

  // Step 3: Cross-match watcher — handles simultaneous Start clicks and re-evaluates
  // cached queue entries once any temporary Next-skip avoidance window expires.
  let latestFresh = [];
  let recheckTimer = null;

  const tryClaimFromFresh = async () => {
    if (stopped || switchingOrMatched) return;
    const now = Date.now();
    const activeFresh = latestFresh.filter((t) => now - toMillis(t.createdAt) <= STALE_TICKET_MS);
    onQueueCount?.(activeFresh.length);

    const canForceClaim = now - createdAtMs >= CROSS_MATCH_GRACE_MS;
    const others = shuffle(
      activeFresh.filter(
        (t) =>
          t.id !== activeRoomId &&
          t.sessionId !== sessionId &&
          !isSessionAvoided(avoidSessions, t.sessionId) &&
          (activeRoomId > t.id || canForceClaim)
      )
    );

    for (const candidate of others) {
      if (stopped || switchingOrMatched) return;
      try {
        const claim = await claimTicket(candidate, activeRoomId);
        if (claim && !stopped) {
          switchingOrMatched = true;
          await finalizeCallee(claim);
          return;
        }
      } catch {
        // Lost race or already matched — let room listener handle it.
      }
    }
  };

  recheckTimer = setInterval(() => {
    if (!stopped && !switchingOrMatched) tryClaimFromFresh();
  }, 3000);
  listeners.push(() => {
    if (recheckTimer) {
      clearInterval(recheckTimer);
      recheckTimer = null;
    }
  });

  const queueQuery = query(collection(db, 'randomQueue'), orderBy('createdAt', 'desc'), limit(20));
  listeners.push(
    onSnapshot(
      queueQuery,
      (snapshot) => {
        if (stopped || switchingOrMatched) return;
        const now = Date.now();
        const fresh = [];
        snapshot.forEach((d) => {
          const data = d.data();
          if (now - toMillis(data.createdAt) <= STALE_TICKET_MS) {
            fresh.push({ id: d.id, ...data });
          }
        });
        latestFresh = fresh;
        tryClaimFromFresh();
      },
      (err) => console.warn('Queue watch error:', err.message)
    )
  );

  return activeHandle();
};

export const startRandomMatch = (options) =>
  isApiMode ? startRandomMatchApi(options) : startRandomMatchDirect(options);
