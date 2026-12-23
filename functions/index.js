const { onRequest } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAppCheck } = require('firebase-admin/app-check');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');

initializeApp();
const db = getFirestore();

const REGION = process.env.FUNCTION_REGION || 'us-central1';
const MAX_SDP_BYTES = 200_000;
const MAX_CANDIDATE_BYTES = 4_096;
const STALE_TICKET_MS = 90_000;
const CROSS_MATCH_GRACE_MS = 5_000;
const VALID_ID = /^[A-Za-z0-9_-]{4,128}$/;
const VALID_SESSION = /^[A-Za-z0-9_-]{8,128}$/;

const normalizeOrigin = (origin) => origin.trim().replace(/\/+$/, '');

const getAllowedOrigins = () => {
  const raw = process.env.ALLOWED_ORIGINS || '';
  const origins = raw
    .split(',')
    .map(normalizeOrigin)
    // Reject wildcards so CORS cannot accidentally be opened to every domain.
    .filter((o) => o && o !== '*' && /^https?:\/\//.test(o));

  if (origins.length === 0 && process.env.FUNCTIONS_EMULATOR === 'true') {
    return ['http://localhost:3000'];
  }
  return origins;
};

const isOriginAllowed = (origin, allowedOrigins) =>
  Boolean(origin) && allowedOrigins.includes(normalizeOrigin(origin));

const applyCors = (req, res, allowedMethods) => {
  const allowedOrigins = getAllowedOrigins();
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const requireOrigin = process.env.REQUIRE_ORIGIN === 'true';

  res.set('Vary', 'Origin');

  if (origin) {
    if (!isOriginAllowed(origin, allowedOrigins)) {
      res.status(403).json({ error: 'Origin not allowed by CORS policy' });
      return false;
    }

    res.set('Access-Control-Allow-Origin', normalizeOrigin(origin));
    res.set('Access-Control-Allow-Methods', `${allowedMethods.join(', ')}, OPTIONS`);
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Firebase-AppCheck');
    res.set('Access-Control-Max-Age', '600');
  } else if (requireOrigin) {
    res.status(403).json({ error: 'Origin header required' });
    return false;
  }

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return false;
  }

  if (!allowedMethods.includes(req.method)) {
    res.set('Allow', `${allowedMethods.join(', ')}, OPTIONS`);
    res.status(405).json({ error: 'Method not allowed' });
    return false;
  }

  return true;
};

const verifyAppCheck = async (req, res) => {
  if (process.env.ENFORCE_APP_CHECK !== 'true') return true;
  const token = req.header('X-Firebase-AppCheck');
  if (!token) {
    res.status(401).json({ error: 'Missing App Check token' });
    return false;
  }
  try {
    await getAppCheck().verifyToken(token);
    return true;
  } catch (err) {
    console.warn('App Check verification failed:', err.message);
    res.status(401).json({ error: 'Invalid App Check token' });
    return false;
  }
};

const withCors = (allowedMethods, handler) =>
  onRequest({ region: REGION, cors: false }, async (req, res) => {
    if (!applyCors(req, res, allowedMethods)) return;
    if (!(await verifyAppCheck(req, res))) return;

    try {
      await handler(req, res);
    } catch (err) {
      console.error('Signaling handler error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

const isValidSdp = (sdpObj, expectedType) =>
  Boolean(
    sdpObj &&
      typeof sdpObj === 'object' &&
      sdpObj.type === expectedType &&
      typeof sdpObj.sdp === 'string' &&
      sdpObj.sdp.length > 0 &&
      Buffer.byteLength(sdpObj.sdp, 'utf8') <= MAX_SDP_BYTES
  );

const isValidCandidate = (candidate) => {
  if (!candidate || typeof candidate !== 'object' || typeof candidate.candidate !== 'string') {
    return false;
  }
  return (
    candidate.candidate.length > 0 &&
    Buffer.byteLength(candidate.candidate, 'utf8') <= MAX_CANDIDATE_BYTES
  );
};

const shuffle = (arr) => {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const sanitizeAvoidList = (raw) => {
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((x) => typeof x === 'string' && VALID_SESSION.test(x)).slice(0, 20));
};

const toMillis = (ts) => {
  if (!ts) return Date.now();
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  return Date.now();
};

const fetchQueueCandidates = async (sessionId, avoidSet, excludeRoomId = null) => {
  const snap = await db.collection('randomQueue').orderBy('createdAt', 'desc').limit(20).get();
  const now = Date.now();
  const fresh = [];
  const staleRefs = [];

  snap.forEach((doc) => {
    const data = doc.data();
    if (now - toMillis(data.createdAt) > STALE_TICKET_MS) {
      staleRefs.push(doc.ref);
      return;
    }
    fresh.push({ id: doc.id, ...data });
  });

  // Best-effort cleanup of abandoned entries without delaying matchmaking.
  staleRefs.slice(0, 5).forEach((ref) => ref.delete().catch(() => {}));

  const eligible = shuffle(
    fresh.filter(
      (t) =>
        t.id !== excludeRoomId &&
        t.sessionId !== sessionId &&
        !avoidSet.has(t.sessionId)
    )
  );

  return { eligible, queueCount: fresh.length };
};

const claimRandomTicket = async (targetRoomId, sessionId, myRoomIdToCancel = null) => {
  const targetTicketRef = db.collection('randomQueue').doc(targetRoomId);
  const targetRoomRef = db.collection('rooms').doc(targetRoomId);
  const myTicketRef = myRoomIdToCancel ? db.collection('randomQueue').doc(myRoomIdToCancel) : null;
  const myRoomRef = myRoomIdToCancel ? db.collection('rooms').doc(myRoomIdToCancel) : null;

  return db.runTransaction(async (tx) => {
    if (myRoomRef) {
      const myRoomSnap = await tx.get(myRoomRef);
      if (!myRoomSnap.exists || myRoomSnap.data().status !== 'waiting') return null;
    }

    const ticketSnap = await tx.get(targetTicketRef);
    const roomSnap = await tx.get(targetRoomRef);
    if (!ticketSnap.exists || !roomSnap.exists) return null;

    const roomData = roomSnap.data();
    if (roomData.status !== 'waiting' || roomData.answer || !roomData.offer) return null;

    if (myTicketRef && myRoomRef) {
      tx.delete(myTicketRef);
      tx.update(myRoomRef, {
        status: 'ended',
        endedAt: FieldValue.serverTimestamp(),
        endedBy: sessionId,
      });
    }

    tx.delete(targetTicketRef);
    tx.update(targetRoomRef, {
      status: 'matched',
      calleeSessionId: sessionId,
      matchedAt: FieldValue.serverTimestamp(),
    });

    return {
      roomId: targetRoomId,
      offer: roomData.offer,
      partnerSessionId: roomData.callerSessionId || ticketSnap.data().sessionId || null,
    };
  });
};

// POST /createRoom  { offer: { type: 'offer', sdp }, mode?, callerSessionId? }
exports.createRoom = withCors(['POST'], async (req, res) => {
  const { offer, mode = 'direct', callerSessionId } = req.body || {};
  if (!isValidSdp(offer, 'offer')) {
    res.status(400).json({ error: 'Invalid SDP offer' });
    return;
  }

  const safeMode = mode === 'random' ? 'random' : 'direct';
  const safeCallerSession =
    typeof callerSessionId === 'string' && VALID_SESSION.test(callerSessionId)
      ? callerSessionId
      : 'direct-caller';

  const roomRef = db.collection('rooms').doc();
  await roomRef.set({
    offer: { type: offer.type, sdp: offer.sdp },
    mode: safeMode,
    status: 'waiting',
    callerSessionId: safeCallerSession,
    createdAt: FieldValue.serverTimestamp(),
  });

  res.status(201).json({ roomId: roomRef.id });
});

// POST /joinRoom  { roomId, answer: { type: 'answer', sdp }, calleeSessionId? }
exports.joinRoom = withCors(['POST'], async (req, res) => {
  const { roomId, answer, calleeSessionId } = req.body || {};
  if (typeof roomId !== 'string' || !VALID_ID.test(roomId)) {
    res.status(400).json({ error: 'Invalid roomId' });
    return;
  }
  if (!isValidSdp(answer, 'answer')) {
    res.status(400).json({ error: 'Invalid SDP answer' });
    return;
  }

  const safeCalleeSession =
    typeof calleeSessionId === 'string' && VALID_SESSION.test(calleeSessionId)
      ? calleeSessionId
      : 'direct-callee';

  const roomRef = db.collection('rooms').doc(roomId);
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists) return 'not_found';
    const data = snap.data();
    if (data.status === 'ended') return 'ended';
    if (data.answer) return 'already_answered';

    const update = {
      answer: { type: answer.type, sdp: answer.sdp },
      status: 'matched',
      answeredAt: FieldValue.serverTimestamp(),
    };
    if (!data.calleeSessionId) update.calleeSessionId = safeCalleeSession;
    if (!data.matchedAt) update.matchedAt = FieldValue.serverTimestamp();

    tx.update(roomRef, update);
    return 'ok';
  });

  if (outcome === 'not_found') {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (outcome === 'ended') {
    res.status(410).json({ error: 'Room has ended' });
    return;
  }
  if (outcome === 'already_answered') {
    res.status(409).json({ error: 'Room already has an answer' });
    return;
  }

  res.status(200).json({ ok: true });
});

// POST /leaveRoom  { roomId, sessionId }
exports.leaveRoom = withCors(['POST'], async (req, res) => {
  const { roomId, sessionId } = req.body || {};
  if (typeof roomId !== 'string' || !VALID_ID.test(roomId)) {
    res.status(400).json({ error: 'Invalid roomId' });
    return;
  }

  const safeSession =
    typeof sessionId === 'string' && VALID_SESSION.test(sessionId) ? sessionId : 'unknown';

  await db.collection('randomQueue').doc(roomId).delete().catch(() => {});

  const roomRef = db.collection('rooms').doc(roomId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists || snap.data().status === 'ended') return;
    tx.update(roomRef, {
      status: 'ended',
      endedAt: FieldValue.serverTimestamp(),
      endedBy: safeSession,
    });
  });

  res.status(200).json({ ok: true });
});

// POST /matchRandom  { sessionId, offer, avoidSessionIds?: string[] }
exports.matchRandom = withCors(['POST'], async (req, res) => {
  const { sessionId, offer, avoidSessionIds } = req.body || {};
  if (typeof sessionId !== 'string' || !VALID_SESSION.test(sessionId)) {
    res.status(400).json({ error: 'Invalid sessionId' });
    return;
  }
  if (!isValidSdp(offer, 'offer')) {
    res.status(400).json({ error: 'Invalid SDP offer' });
    return;
  }

  const avoidSet = sanitizeAvoidList(avoidSessionIds);
  const { eligible, queueCount } = await fetchQueueCandidates(sessionId, avoidSet);

  for (const candidate of eligible) {
    const claim = await claimRandomTicket(candidate.id, sessionId, null);
    if (claim) {
      res.status(200).json({ role: 'callee', ...claim });
      return;
    }
  }

  const roomRef = db.collection('rooms').doc();
  const batch = db.batch();
  batch.set(roomRef, {
    offer: { type: offer.type, sdp: offer.sdp },
    mode: 'random',
    status: 'waiting',
    callerSessionId: sessionId,
    createdAt: FieldValue.serverTimestamp(),
  });
  batch.set(db.collection('randomQueue').doc(roomRef.id), {
    roomId: roomRef.id,
    sessionId,
    createdAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();

  res.status(201).json({ role: 'caller', roomId: roomRef.id, queueCount: queueCount + 1 });
});

// POST /pollRandom  { roomId, sessionId, avoidSessionIds?, refreshHeartbeat? }
exports.pollRandom = withCors(['POST'], async (req, res) => {
  const { roomId, sessionId, avoidSessionIds, refreshHeartbeat } = req.body || {};
  if (typeof roomId !== 'string' || !VALID_ID.test(roomId)) {
    res.status(400).json({ error: 'Invalid roomId' });
    return;
  }
  if (typeof sessionId !== 'string' || !VALID_SESSION.test(sessionId)) {
    res.status(400).json({ error: 'Invalid sessionId' });
    return;
  }

  const roomRef = db.collection('rooms').doc(roomId);
  const roomSnap = await roomRef.get();
  if (!roomSnap.exists) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }

  const data = roomSnap.data();
  if (data.status === 'ended') {
    res.status(200).json({ status: 'ended' });
    return;
  }

  if (data.status === 'matched' || data.answer) {
    res.status(200).json({
      status: 'matched',
      answer: data.answer || null,
      partnerSessionId: data.calleeSessionId || null,
    });
    return;
  }

  if (refreshHeartbeat) {
    await db
      .collection('randomQueue')
      .doc(roomId)
      .update({ createdAt: FieldValue.serverTimestamp() })
      .catch(() => {});
  }

  // Cross-match tie-breaker when two callers queued simultaneously.
  const avoidSet = sanitizeAvoidList(avoidSessionIds);
  const { eligible, queueCount } = await fetchQueueCandidates(sessionId, avoidSet, roomId);
  const canForceClaim = Date.now() - toMillis(data.createdAt) >= CROSS_MATCH_GRACE_MS;

  for (const candidate of eligible) {
    if (roomId > candidate.id || canForceClaim) {
      const claim = await claimRandomTicket(candidate.id, sessionId, roomId);
      if (claim) {
        res.status(200).json({ status: 'switch', ...claim });
        return;
      }
    }
  }

  res.status(200).json({ status: 'waiting', queueCount });
});

// POST /addCandidate  { roomId, role: 'caller' | 'callee', candidate }
exports.addCandidate = withCors(['POST'], async (req, res) => {
  const { roomId, role, candidate } = req.body || {};
  if (typeof roomId !== 'string' || !VALID_ID.test(roomId)) {
    res.status(400).json({ error: 'Invalid roomId' });
    return;
  }
  if (role !== 'caller' && role !== 'callee') {
    res.status(400).json({ error: 'Invalid role' });
    return;
  }
  if (!isValidCandidate(candidate)) {
    res.status(400).json({ error: 'Invalid ICE candidate' });
    return;
  }

  const roomRef = db.collection('rooms').doc(roomId);
  const snap = await roomRef.get();
  if (!snap.exists) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (snap.data().status === 'ended') {
    res.status(410).json({ error: 'Room has ended' });
    return;
  }

  const subcollection = role === 'caller' ? 'callerCandidates' : 'calleeCandidates';
  const safeCandidate = {
    candidate: candidate.candidate,
    sdpMid: typeof candidate.sdpMid === 'string' ? candidate.sdpMid : null,
    sdpMLineIndex:
      typeof candidate.sdpMLineIndex === 'number' ? candidate.sdpMLineIndex : null,
    ...(typeof candidate.usernameFragment === 'string'
      ? { usernameFragment: candidate.usernameFragment }
      : {}),
  };

  const docRef = await roomRef.collection(subcollection).add(safeCandidate);
  res.status(201).json({ id: docRef.id });
});

// GET /getRoom?roomId=<id>[&include=callerCandidates|calleeCandidates]
exports.getRoom = withCors(['GET'], async (req, res) => {
  const roomId = req.query.roomId;
  const include = req.query.include;

  if (typeof roomId !== 'string' || !VALID_ID.test(roomId)) {
    res.status(400).json({ error: 'Invalid roomId' });
    return;
  }

  const roomRef = db.collection('rooms').doc(roomId);
  const snap = await roomRef.get();
  if (!snap.exists) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }

  const data = snap.data();
  const response = {
    offer: data.offer || null,
    answer: data.answer || null,
    status: data.status || 'waiting',
    mode: data.mode || 'direct',
    endedBy: data.endedBy || null,
  };

  if (include === 'callerCandidates' || include === 'calleeCandidates') {
    const candidateSnap = await roomRef.collection(include).get();
    response.candidates = candidateSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  res.status(200).json(response);
});
