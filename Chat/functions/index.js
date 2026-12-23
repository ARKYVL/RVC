const { onRequest } = require('firebase-functions/v2/https');
const { initializeApp } = require('firebase-admin/app');
const { getAppCheck } = require('firebase-admin/app-check');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');

initializeApp();
const db = getFirestore();

const REGION = process.env.FUNCTION_REGION || 'us-central1';
const MAX_SDP_BYTES = 200_000;
const MAX_CANDIDATE_BYTES = 4_096;
const VALID_ID = /^[A-Za-z0-9_-]{4,128}$/;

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
  const origin = req.headers.origin;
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

// POST /createRoom  { offer: { type: 'offer', sdp } }
exports.createRoom = withCors(['POST'], async (req, res) => {
  const { offer } = req.body || {};
  if (!isValidSdp(offer, 'offer')) {
    res.status(400).json({ error: 'Invalid SDP offer' });
    return;
  }

  const roomRef = db.collection('rooms').doc();
  await roomRef.set({
    offer: { type: offer.type, sdp: offer.sdp },
    createdAt: FieldValue.serverTimestamp(),
  });

  res.status(201).json({ roomId: roomRef.id });
});

// POST /joinRoom  { roomId, answer: { type: 'answer', sdp } }
exports.joinRoom = withCors(['POST'], async (req, res) => {
  const { roomId, answer } = req.body || {};
  if (typeof roomId !== 'string' || !VALID_ID.test(roomId)) {
    res.status(400).json({ error: 'Invalid roomId' });
    return;
  }
  if (!isValidSdp(answer, 'answer')) {
    res.status(400).json({ error: 'Invalid SDP answer' });
    return;
  }

  const roomRef = db.collection('rooms').doc(roomId);
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists) return 'not_found';
    if (snap.data().answer) return 'already_answered';

    tx.update(roomRef, {
      answer: { type: answer.type, sdp: answer.sdp },
      answeredAt: FieldValue.serverTimestamp(),
    });
    return 'ok';
  });

  if (outcome === 'not_found') {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (outcome === 'already_answered') {
    res.status(409).json({ error: 'Room already has an answer' });
    return;
  }

  res.status(200).json({ ok: true });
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
  };

  if (include === 'callerCandidates' || include === 'calleeCandidates') {
    const candidateSnap = await roomRef.collection(include).get();
    response.candidates = candidateSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  res.status(200).json(response);
});
