// import { useCallback, useEffect, useRef, useState } from 'react';
// import {
//   CheckIcon,
//   ChatIcon,
//   CloseIcon,
//   CopyIcon,
//   LayoutSplitIcon,
//   LayoutStageIcon,
//   LinkIcon,
//   MicIcon,
//   MicOffIcon,
//   NextIcon,
//   PlayIcon,
//   RefreshIcon,
//   SendIcon,
//   SlidersIcon,
//   StopIcon,
//   SwapIcon,
//   SwitchCamIcon,
//   VideoIcon,
//   VideoOffIcon,
// } from './icons';
// import {
//   createRoom,
//   getIceConfig,
//   getSessionId,
//   isApiMode,
//   joinRoom,
//   leaveRoom,
//   startRandomMatch,
// } from './signaling';
// import {
//   copyText,
//   formatDuration,
//   getMediaErrorMessage,
//   playChime,
//   safeReadBool,
//   safeWriteBool,
// } from './utils';
// import './App.css';

// const PREF_KEYS = {
//   mirror: 'chat_pref_mirror',
//   autoNext: 'chat_pref_auto_next',
//   sound: 'chat_pref_sound',
//   split: 'chat_pref_split',
// };

// const AVOID_PARTNER_MS = 8000;
// const DISCONNECT_GRACE_MS = 5000;
// const AUTO_NEXT_DELAY_MS = 950;

// const stopTracks = (stream) => stream?.getTracks().forEach((track) => track.stop());

// const getInitialModeAndRoom = () => {
//   try {
//     const params = new URLSearchParams(window.location.search);
//     const room = (params.get('room') || '').trim();
//     if (room) return { mode: 'private', room };
//   } catch {
//     // Ignore URL parsing errors.
//   }
//   return { mode: 'random', room: '' };
// };

// const STATUS_LABELS = {
//   idle: 'Ready',
//   searching: 'Searching',
//   connecting: 'Connecting',
//   connected: 'Live',
//   waiting_room: 'Waiting',
//   ended: 'Ended',
// };

// function App() {
//   const initial = useRef(getInitialModeAndRoom()).current;
//   const sessionIdRef = useRef(getSessionId());
//   const localVideoRef = useRef(null);
//   const remoteVideoRef = useRef(null);
//   const localStreamRef = useRef(null);
//   const remoteStreamRef = useRef(null);
//   const pcRef = useRef(null);
//   const dataChannelRef = useRef(null);
//   const activeCallRef = useRef(null); // { stop(notifyRemote), getRoomId? }
//   const activeRoomIdRef = useRef(null);
//   const callGenRef = useRef(0);
//   const disconnectTimerRef = useRef(null);
//   const autoNextTimerRef = useRef(null);
//   const toastTimerRef = useRef(null);
//   const avoidSessionsRef = useRef(new Map());
//   const currentPartnerRef = useRef(null);
//   const chatEndRef = useRef(null);
//   const chatInputRef = useRef(null);

//   const [mode, setMode] = useState(initial.mode); // 'random' | 'private'
//   const [phase, setPhase] = useState('idle'); // 'idle' | 'searching' | 'waiting_room' | 'connecting' | 'connected' | 'ended'
//   const [statusNote, setStatusNote] = useState('');
//   const [roomInput, setRoomInput] = useState(initial.room);
//   const [activeRoomId, setActiveRoomId] = useState('');
//   const [queueCount, setQueueCount] = useState(0);
//   const [elapsed, setElapsed] = useState(0);

//   // Media states
//   const [mediaReady, setMediaReady] = useState(false);
//   const [mediaError, setMediaError] = useState('');
//   const [audioOnly, setAudioOnly] = useState(false);
//   const [micEnabled, setMicEnabled] = useState(true);
//   const [camEnabled, setCamEnabled] = useState(true);
//   const [videoDevices, setVideoDevices] = useState([]);
//   const [activeVideoId, setActiveVideoId] = useState('');

//   // UI & preference states
//   const [mirrorLocal, setMirrorLocal] = useState(() => safeReadBool(PREF_KEYS.mirror, true));
//   const [autoNext, setAutoNext] = useState(() => safeReadBool(PREF_KEYS.autoNext, true));
//   const [soundOn, setSoundOn] = useState(() => safeReadBool(PREF_KEYS.sound, true));
//   const [splitView, setSplitView] = useState(() => safeReadBool(PREF_KEYS.split, false));
//   const [swapped, setSwapped] = useState(false);
//   const [settingsOpen, setSettingsOpen] = useState(false);
//   const [chatOpen, setChatOpen] = useState(false);
//   const [chatDraft, setChatDraft] = useState('');
//   const [messages, setMessages] = useState([]);
//   const [unreadCount, setUnreadCount] = useState(0);
//   const [dcOpen, setDcOpen] = useState(false);
//   const [copiedType, setCopiedType] = useState('');
//   const [toast, setToast] = useState('');

//   // Latest-value refs for async callbacks
//   const autoNextRef = useRef(autoNext);
//   const soundOnRef = useRef(soundOn);
//   const chatOpenRef = useRef(chatOpen);
//   const modeRef = useRef(mode);
//   const micEnabledRef = useRef(micEnabled);
//   const camEnabledRef = useRef(camEnabled);

//   useEffect(() => { autoNextRef.current = autoNext; safeWriteBool(PREF_KEYS.autoNext, autoNext); }, [autoNext]);
//   useEffect(() => { soundOnRef.current = soundOn; safeWriteBool(PREF_KEYS.sound, soundOn); }, [soundOn]);
//   useEffect(() => { safeWriteBool(PREF_KEYS.mirror, mirrorLocal); }, [mirrorLocal]);
//   useEffect(() => { safeWriteBool(PREF_KEYS.split, splitView); }, [splitView]);
//   useEffect(() => {
//     chatOpenRef.current = chatOpen;
//     if (chatOpen) setUnreadCount(0);
//   }, [chatOpen]);
//   useEffect(() => { modeRef.current = mode; }, [mode]);
//   useEffect(() => { micEnabledRef.current = micEnabled; }, [micEnabled]);
//   useEffect(() => { camEnabledRef.current = camEnabled; }, [camEnabled]);

//   const showToast = useCallback((text, ms = 2600) => {
//     setToast(text);
//     if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
//     toastTimerRef.current = setTimeout(() => setToast(''), ms);
//   }, []);

//   const refreshVideoDevices = useCallback(async () => {
//     if (!navigator.mediaDevices?.enumerateDevices) return;
//     try {
//       const devices = await navigator.mediaDevices.enumerateDevices();
//       const cams = devices.filter((d) => d.kind === 'videoinput');
//       setVideoDevices(cams);
//     } catch {
//       // Ignore device enumeration errors.
//     }
//   }, []);

//   const attachLocalStream = useCallback((stream) => {
//     localStreamRef.current = stream;
//     if (localVideoRef.current) {
//       localVideoRef.current.srcObject = stream;
//     }
//     const videoTrack = stream.getVideoTracks()[0];
//     if (videoTrack) {
//       const settings = videoTrack.getSettings?.();
//       if (settings?.deviceId) setActiveVideoId(settings.deviceId);
//     }
//   }, []);

//   const initMedia = useCallback(async ({ preferAudioOnly = false } = {}) => {
//     setMediaError('');
//     if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
//       setMediaError('Camera and microphone require HTTPS or localhost.');
//       return;
//     }

//     stopTracks(localStreamRef.current);
//     localStreamRef.current = null;

//     const constraints = preferAudioOnly
//       ? { audio: { echoCancellation: true, noiseSuppression: true }, video: false }
//       : {
//           audio: { echoCancellation: true, noiseSuppression: true },
//           video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
//         };

//     try {
//       const stream = await navigator.mediaDevices.getUserMedia(constraints);
//       stream.getAudioTracks().forEach((t) => { t.enabled = micEnabledRef.current; });
//       stream.getVideoTracks().forEach((t) => { t.enabled = camEnabledRef.current; });
//       attachLocalStream(stream);
//       setAudioOnly(preferAudioOnly || stream.getVideoTracks().length === 0);
//       setMediaReady(true);
//       await refreshVideoDevices();
//     } catch (err) {
//       setMediaReady(false);
//       setMediaError(getMediaErrorMessage(err));
//     }
//   }, [attachLocalStream, refreshVideoDevices]);

//   // Initial media acquisition (React 19 StrictMode safe)
//   useEffect(() => {
//     let active = true;
//     const boot = async () => {
//       if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
//         if (active) setMediaError('Camera and microphone require HTTPS or localhost.');
//         return;
//       }
//       try {
//         const stream = await navigator.mediaDevices.getUserMedia({
//           audio: { echoCancellation: true, noiseSuppression: true },
//           video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
//         });
//         if (!active) {
//           stopTracks(stream);
//           return;
//         }
//         attachLocalStream(stream);
//         setAudioOnly(stream.getVideoTracks().length === 0);
//         setMediaReady(true);
//         refreshVideoDevices();
//       } catch (err) {
//         if (active) setMediaError(getMediaErrorMessage(err));
//       }
//     };
//     boot();

//     return () => {
//       active = false;
//       callGenRef.current += 1;
//       if (disconnectTimerRef.current) clearTimeout(disconnectTimerRef.current);
//       if (autoNextTimerRef.current) clearTimeout(autoNextTimerRef.current);
//       if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
//       if (activeCallRef.current?.stop) activeCallRef.current.stop(true);
//       dataChannelRef.current?.close?.();
//       pcRef.current?.close?.();
//       stopTracks(localStreamRef.current);
//     };
//   }, [attachLocalStream, refreshVideoDevices]);

//   // Keep local/remote streams bound cleanly
//   useEffect(() => {
//     if (localVideoRef.current && localStreamRef.current && localVideoRef.current.srcObject !== localStreamRef.current) {
//       localVideoRef.current.srcObject = localStreamRef.current;
//     }
//   }, [mediaReady]);

//   // Best-effort cleanup when tab closes or refreshes
//   useEffect(() => {
//     const handlePageHide = () => {
//       const rid = activeRoomIdRef.current || activeCallRef.current?.getRoomId?.();
//       if (rid) leaveRoom(rid, sessionIdRef.current, { keepalive: true });
//     };
//     window.addEventListener('pagehide', handlePageHide);
//     return () => window.removeEventListener('pagehide', handlePageHide);
//   }, []);

//   // Call timer
//   useEffect(() => {
//     if (phase !== 'connected') {
//       setElapsed(0);
//       return;
//     }
//     const startMs = Date.now();
//     const id = setInterval(() => setElapsed(Math.floor((Date.now() - startMs) / 1000)), 1000);
//     return () => clearInterval(id);
//   }, [phase]);

//   // Auto-scroll chat drawer
//   useEffect(() => {
//     if (chatOpen) chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
//   }, [messages, chatOpen]);

//   const teardownPeerOnly = useCallback(() => {
//     if (disconnectTimerRef.current) {
//       clearTimeout(disconnectTimerRef.current);
//       disconnectTimerRef.current = null;
//     }
//     if (dataChannelRef.current) {
//       try {
//         dataChannelRef.current.onopen = null;
//         dataChannelRef.current.onclose = null;
//         dataChannelRef.current.onmessage = null;
//         dataChannelRef.current.close();
//       } catch {
//         // Ignore close errors.
//       }
//       dataChannelRef.current = null;
//     }
//     if (pcRef.current) {
//       try {
//         pcRef.current.onconnectionstatechange = null;
//         pcRef.current.oniceconnectionstatechange = null;
//         pcRef.current.ontrack = null;
//         pcRef.current.ondatachannel = null;
//         pcRef.current.onicecandidate = null;
//         pcRef.current.close();
//       } catch {
//         // Ignore close errors.
//       }
//       pcRef.current = null;
//     }
//     remoteStreamRef.current = null;
//     if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
//     setDcOpen(false);
//   }, []);

//   const stopActiveSession = useCallback(({ notifyRemote = true, nextPhase = 'idle', note = '' } = {}) => {
//     callGenRef.current += 1;
//     if (autoNextTimerRef.current) {
//       clearTimeout(autoNextTimerRef.current);
//       autoNextTimerRef.current = null;
//     }
//     if (activeCallRef.current?.stop) {
//       activeCallRef.current.stop(notifyRemote);
//     }
//     activeCallRef.current = null;
//     activeRoomIdRef.current = null;
//     currentPartnerRef.current = null;
//     teardownPeerOnly();
//     setActiveRoomId('');
//     setSwapped(false);
//     setMessages([]);
//     setUnreadCount(0);
//     setPhase(nextPhase);
//     setStatusNote(note);
//   }, [teardownPeerOnly]);

//   const bindDataChannel = useCallback((channel, gen) => {
//     dataChannelRef.current = channel;
//     channel.onopen = () => {
//       if (callGenRef.current === gen) setDcOpen(true);
//     };
//     channel.onclose = () => {
//       if (callGenRef.current === gen) setDcOpen(false);
//     };
//     channel.onmessage = (event) => {
//       if (callGenRef.current !== gen) return;
//       try {
//         const parsed = JSON.parse(event.data);
//         if (typeof parsed?.text === 'string' && parsed.text.trim()) {
//           setMessages((prev) => [
//             ...prev.slice(-199),
//             { id: `${Date.now()}-${Math.random()}`, from: 'peer', text: parsed.text.slice(0, 600), ts: Date.now() },
//           ]);
//           if (!chatOpenRef.current) {
//             setUnreadCount((c) => c + 1);
//             playChime(soundOnRef.current, 'message');
//           }
//         }
//       } catch {
//         // Ignore malformed payloads.
//       }
//     };
//   }, []);

//   const startRandomSearchRef = useRef(null);

//   const handleRemoteDisconnect = useCallback((gen, reason) => {
//     if (callGenRef.current !== gen) return;

//     if (currentPartnerRef.current) {
//       avoidSessionsRef.current.set(currentPartnerRef.current, Date.now() + AVOID_PARTNER_MS);
//     }

//     const shouldAutoNext = modeRef.current === 'random' && autoNextRef.current;
//     stopActiveSession({
//       notifyRemote: true,
//       nextPhase: shouldAutoNext ? 'searching' : 'ended',
//       note: shouldAutoNext ? 'Partner left — finding next…' : reason || 'Partner left the call',
//     });

//     if (shouldAutoNext) {
//       showToast('Partner left — finding next match');
//       autoNextTimerRef.current = setTimeout(() => {
//         if (modeRef.current === 'random') startRandomSearchRef.current?.();
//       }, AUTO_NEXT_DELAY_MS);
//     } else if (reason) {
//       showToast(reason);
//     }
//   }, [showToast, stopActiveSession]);

//   const buildPeerConnection = useCallback((gen, isCaller) => {
//     teardownPeerOnly();
//     const pc = new RTCPeerConnection(getIceConfig());
//     pcRef.current = pc;

//     const stream = localStreamRef.current;
//     if (stream) {
//       stream.getTracks().forEach((track) => pc.addTrack(track, stream));
//     }

//     if (isCaller) {
//       bindDataChannel(pc.createDataChannel('chat'), gen);
//     } else {
//       pc.ondatachannel = (event) => {
//         if (event.channel?.label === 'chat') bindDataChannel(event.channel, gen);
//       };
//     }

//     pc.ontrack = (event) => {
//       if (callGenRef.current !== gen) return;
//       const incoming = event.streams?.[0] || new MediaStream([event.track]);
//       remoteStreamRef.current = incoming;
//       if (remoteVideoRef.current) remoteVideoRef.current.srcObject = incoming;
//     };

//     const handleState = (state) => {
//       if (callGenRef.current !== gen) return;
//       if (state === 'connected') {
//         if (disconnectTimerRef.current) {
//           clearTimeout(disconnectTimerRef.current);
//           disconnectTimerRef.current = null;
//         }
//         setPhase('connected');
//         setStatusNote('');
//       } else if (state === 'disconnected') {
//         setStatusNote('Connection interrupted…');
//         if (!disconnectTimerRef.current) {
//           disconnectTimerRef.current = setTimeout(() => {
//             if (callGenRef.current === gen) {
//               handleRemoteDisconnect(gen, 'Connection lost');
//             }
//           }, DISCONNECT_GRACE_MS);
//         }
//       } else if (state === 'failed') {
//         handleRemoteDisconnect(gen, 'Connection failed (strict NAT may need a TURN server)');
//       }
//     };

//     pc.onconnectionstatechange = () => handleState(pc.connectionState);
//     pc.oniceconnectionstatechange = () => {
//       if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
//         handleState('connected');
//       }
//     };

//     return pc;
//   }, [bindDataChannel, handleRemoteDisconnect, teardownPeerOnly]);

//   const startRandomSearch = useCallback(async ({ skipCurrent = false } = {}) => {
//     if (!mediaReady) {
//       showToast('Allow camera or microphone access first');
//       return;
//     }

//     if (skipCurrent && currentPartnerRef.current) {
//       avoidSessionsRef.current.set(currentPartnerRef.current, Date.now() + AVOID_PARTNER_MS);
//     }

//     stopActiveSession({ notifyRemote: true, nextPhase: 'searching', note: 'Looking for someone…' });
//     const gen = callGenRef.current;

//     try {
//       const handle = await startRandomMatch({
//         createPc: (isCaller) => buildPeerConnection(gen, isCaller),
//         sessionId: sessionIdRef.current,
//         avoidSessions: avoidSessionsRef.current,
//         onStatus: (next) => {
//           if (callGenRef.current !== gen) return;
//           if (next === 'searching') {
//             setPhase('searching');
//             setStatusNote('Looking for someone…');
//           } else if (next === 'connecting') {
//             setPhase('connecting');
//             setStatusNote('Match found · connecting…');
//           }
//         },
//         onMatch: ({ roomId, partnerSessionId }) => {
//           if (callGenRef.current !== gen) return;
//           activeRoomIdRef.current = roomId;
//           currentPartnerRef.current = partnerSessionId || null;
//           setActiveRoomId(roomId);
//           playChime(soundOnRef.current, 'match');
//         },
//         onQueueCount: (count) => {
//           if (callGenRef.current === gen) setQueueCount(count);
//         },
//         onRemoteEnd: (reason) => handleRemoteDisconnect(gen, reason),
//       });

//       if (callGenRef.current !== gen) {
//         handle.stop(true);
//         return;
//       }
//       activeCallRef.current = handle;
//       const rid = handle.getRoomId?.();
//       if (rid) activeRoomIdRef.current = rid;
//     } catch (err) {
//       if (callGenRef.current !== gen) return;
//       stopActiveSession({ notifyRemote: false, nextPhase: 'ended', note: err.message });
//       showToast(err.message || 'Matchmaking error');
//     }
//   }, [buildPeerConnection, handleRemoteDisconnect, mediaReady, showToast, stopActiveSession]);

//   useEffect(() => {
//     startRandomSearchRef.current = startRandomSearch;
//   }, [startRandomSearch]);

//   const handleCreatePrivate = useCallback(async () => {
//     if (!mediaReady) {
//       showToast('Allow camera or microphone access first');
//       return;
//     }
//     stopActiveSession({ notifyRemote: true, nextPhase: 'waiting_room', note: 'Creating room…' });
//     const gen = callGenRef.current;

//     try {
//       const pc = buildPeerConnection(gen, true);
//       const handle = await createRoom(pc, {
//         sessionId: sessionIdRef.current,
//         onRemoteEnd: (msg) => {
//           if (callGenRef.current === gen) {
//             stopActiveSession({ notifyRemote: false, nextPhase: 'ended', note: msg });
//             showToast(msg);
//           }
//         },
//       });
//       if (callGenRef.current !== gen) {
//         handle.stop(true);
//         return;
//       }
//       activeCallRef.current = handle;
//       activeRoomIdRef.current = handle.roomId;
//       setActiveRoomId(handle.roomId);
//       setRoomInput(handle.roomId);
//       setStatusNote('Share this code or invite link');
//     } catch (err) {
//       if (callGenRef.current !== gen) return;
//       stopActiveSession({ notifyRemote: false, nextPhase: 'idle', note: '' });
//       showToast(err.message || 'Could not create room');
//     }
//   }, [buildPeerConnection, mediaReady, showToast, stopActiveSession]);

//   const handleJoinPrivate = useCallback(async (explicitId) => {
//     const targetId = (typeof explicitId === 'string' ? explicitId : roomInput).trim();
//     if (!targetId) {
//       showToast('Enter a room ID first');
//       return;
//     }
//     if (!mediaReady) {
//       showToast('Allow camera or microphone access first');
//       return;
//     }

//     stopActiveSession({ notifyRemote: true, nextPhase: 'connecting', note: 'Joining room…' });
//     const gen = callGenRef.current;

//     try {
//       const pc = buildPeerConnection(gen, false);
//       const handle = await joinRoom(pc, targetId, {
//         sessionId: sessionIdRef.current,
//         onRemoteEnd: (msg) => {
//           if (callGenRef.current === gen) {
//             stopActiveSession({ notifyRemote: false, nextPhase: 'ended', note: msg });
//             showToast(msg);
//           }
//         },
//       });
//       if (callGenRef.current !== gen) {
//         handle.stop(true);
//         return;
//       }
//       activeCallRef.current = handle;
//       activeRoomIdRef.current = targetId;
//       setActiveRoomId(targetId);
//       playChime(soundOnRef.current, 'match');
//     } catch (err) {
//       if (callGenRef.current !== gen) return;
//       stopActiveSession({ notifyRemote: false, nextPhase: 'idle', note: '' });
//       showToast(err.message || 'Could not join room');
//     }
//   }, [buildPeerConnection, mediaReady, roomInput, showToast, stopActiveSession]);

//   const toggleMic = useCallback(() => {
//     const next = !micEnabledRef.current;
//     setMicEnabled(next);
//     localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = next; });
//   }, []);

//   const toggleCam = useCallback(() => {
//     if (audioOnly) {
//       showToast('No video camera active');
//       return;
//     }
//     const next = !camEnabledRef.current;
//     setCamEnabled(next);
//     localStreamRef.current?.getVideoTracks().forEach((t) => { t.enabled = next; });
//   }, [audioOnly, showToast]);

//   const switchCamera = useCallback(async () => {
//     if (videoDevices.length < 2) return;
//     const idx = videoDevices.findIndex((d) => d.deviceId === activeVideoId);
//     const nextDevice = videoDevices[(idx + 1) % videoDevices.length];
//     if (!nextDevice) return;

//     try {
//       const stream = await navigator.mediaDevices.getUserMedia({
//         video: { deviceId: { exact: nextDevice.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
//         audio: false,
//       });
//       const newTrack = stream.getVideoTracks()[0];
//       if (!newTrack) return;
//       newTrack.enabled = camEnabledRef.current;

//       const localStream = localStreamRef.current;
//       if (localStream) {
//         const oldTracks = localStream.getVideoTracks();
//         oldTracks.forEach((t) => {
//           localStream.removeTrack(t);
//           t.stop();
//         });
//         localStream.addTrack(newTrack);
//       }

//       if (pcRef.current) {
//         const sender = pcRef.current.getSenders().find((s) => s.track?.kind === 'video');
//         if (sender) await sender.replaceTrack(newTrack);
//       }

//       setActiveVideoId(nextDevice.deviceId);
//       setAudioOnly(false);
//     } catch (err) {
//       showToast(getMediaErrorMessage(err));
//     }
//   }, [activeVideoId, showToast, videoDevices]);

//   const switchMode = useCallback((nextMode) => {
//     if (nextMode === mode) return;
//     stopActiveSession({ notifyRemote: true, nextPhase: 'idle', note: '' });
//     setSettingsOpen(false);
//     setMode(nextMode);
//   }, [mode, stopActiveSession]);

//   const handleCopy = useCallback(async (type) => {
//     if (!activeRoomId) return;
//     const text =
//       type === 'link'
//         ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(activeRoomId)}`
//         : activeRoomId;
//     const ok = await copyText(text);
//     if (ok) {
//       setCopiedType(type);
//       showToast(type === 'link' ? 'Invite link copied' : 'Room ID copied');
//       setTimeout(() => setCopiedType(''), 1800);
//     }
//   }, [activeRoomId, showToast]);

//   const sendChatMessage = useCallback((e) => {
//     e?.preventDefault();
//     const text = chatDraft.trim();
//     if (!text) return;
//     const channel = dataChannelRef.current;
//     if (!channel || channel.readyState !== 'open') {
//       showToast('Chat opens once connected to a partner');
//       return;
//     }
//     const payload = { text: text.slice(0, 600), ts: Date.now() };
//     channel.send(JSON.stringify(payload));
//     setMessages((prev) => [...prev.slice(-199), { id: `${Date.now()}-${Math.random()}`, from: 'me', ...payload }]);
//     setChatDraft('');
//   }, [chatDraft, showToast]);

//   // Keyboard shortcuts
//   useEffect(() => {
//     const onKeyDown = (e) => {
//       const tag = e.target?.tagName;
//       const inField = tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable;

//       if (e.key === 'Escape') {
//         if (settingsOpen) {
//           setSettingsOpen(false);
//         } else if (chatOpen) {
//           setChatOpen(false);
//         } else if (phase !== 'idle' && phase !== 'ended') {
//           stopActiveSession({ notifyRemote: true, nextPhase: 'idle', note: '' });
//         }
//         return;
//       }

//       if (inField || e.metaKey || e.ctrlKey || e.altKey) return;

//       const key = e.key.toLowerCase();
//       if (key === 'm') {
//         toggleMic();
//       } else if (key === 'v') {
//         toggleCam();
//       } else if (key === 'c') {
//         setChatOpen((o) => {
//           const next = !o;
//           if (next) setTimeout(() => chatInputRef.current?.focus(), 60);
//           return next;
//         });
//       } else if (mode === 'random' && (e.code === 'Space' || key === 'n')) {
//         e.preventDefault();
//         startRandomSearch({ skipCurrent: phase === 'connected' || phase === 'connecting' });
//       }
//     };

//     window.addEventListener('keydown', onKeyDown);
//     return () => window.removeEventListener('keydown', onKeyDown);
//   }, [chatOpen, mode, phase, settingsOpen, startRandomSearch, stopActiveSession, toggleCam, toggleMic]);

//   const isActive = phase === 'searching' || phase === 'waiting_room' || phase === 'connecting' || phase === 'connected';
//   const showSplit = splitView || (phase !== 'connected' && phase !== 'connecting');
//   const localIsHero = !showSplit && swapped;

//   return (
//     <div className="shell">
//       <header className="topbar">
//         <div className="brand">
//           <span className="brand-mark" aria-hidden="true" />
//           <span className="brand-name">chat</span>
//         </div>

//         <nav className="mode-switch" aria-label="Call mode">
//           <button
//             type="button"
//             className={`mode-btn ${mode === 'random' ? 'is-active' : ''}`}
//             onClick={() => switchMode('random')}
//           >
//             Random
//           </button>
//           <button
//             type="button"
//             className={`mode-btn ${mode === 'private' ? 'is-active' : ''}`}
//             onClick={() => switchMode('private')}
//           >
//             Private
//           </button>
//         </nav>

//         <div className="status-wrap">
//           <div className={`status-pill is-${phase}`}>
//             <span className="status-dot" />
//             <span>{STATUS_LABELS[phase] || 'Ready'}</span>
//             {phase === 'connected' && (
//               <span className="status-meta">{formatDuration(elapsed)}</span>
//             )}
//             {phase === 'searching' && queueCount > 0 && (
//               <span className="status-meta">{queueCount} waiting</span>
//             )}
//           </div>
//         </div>
//       </header>

//       <main className={`workspace ${chatOpen ? 'has-chat' : ''}`}>
//         <section
//           className={`stage ${showSplit ? 'layout-split' : 'layout-stage'} ${localIsHero ? 'is-swapped' : ''}`}
//           aria-label="Video call stage"
//         >
//           {/* Remote peer tile */}
//           <div
//             className={`tile tile-remote ${!showSplit && localIsHero ? 'is-pip' : 'is-hero'}`}
//             onClick={() => {
//               if (!showSplit && localIsHero) setSwapped(false);
//             }}
//           >
//             <video
//               ref={remoteVideoRef}
//               autoPlay
//               playsInline
//               className={`video-el ${phase === 'connected' ? 'is-visible' : ''}`}
//             />

//             {phase !== 'connected' && (
//               <div className="tile-overlay">
//                 {phase === 'searching' || phase === 'connecting' ? (
//                   <div className="radar-wrap">
//                     <span className="radar-ring r1" />
//                     <span className="radar-ring r2" />
//                     <span className="radar-core" />
//                   </div>
//                 ) : (
//                   <div className="idle-monogram" aria-hidden="true">
//                     {mode === 'random' ? '∅' : '◈'}
//                   </div>
//                 )}

//                 {mode === 'random' ? (
//                   <div className="overlay-copy">
//                     <h2>
//                       {phase === 'searching'
//                         ? 'Finding someone…'
//                         : phase === 'connecting'
//                         ? 'Connecting…'
//                         : phase === 'ended'
//                         ? 'Call ended'
//                         : 'Random video'}
//                     </h2>
//                     <p>
//                       {statusNote ||
//                         (phase === 'idle'
//                           ? 'One-to-one peer-to-peer calls. Press Start or Space.'
//                           : 'Warm connection ready.')}
//                     </p>
//                     {(phase === 'idle' || phase === 'ended') && (
//                       <button
//                         type="button"
//                         className="btn-primary overlay-cta"
//                         onClick={() => startRandomSearch({ skipCurrent: false })}
//                         disabled={!mediaReady}
//                       >
//                         <PlayIcon width={14} height={14} />
//                         <span>{phase === 'ended' ? 'Find another' : 'Start matching'}</span>
//                       </button>
//                     )}
//                   </div>
//                 ) : phase === 'waiting_room' && activeRoomId ? (
//                   <div className="private-card">
//                     <span className="card-kicker">Waiting for partner</span>
//                     <div className="room-code">{activeRoomId}</div>
//                     <div className="room-actions">
//                       <button type="button" className="btn-soft" onClick={() => handleCopy('id')}>
//                         {copiedType === 'id' ? <CheckIcon width={15} height={15} /> : <CopyIcon width={15} height={15} />}
//                         <span>{copiedType === 'id' ? 'Copied' : 'Copy ID'}</span>
//                       </button>
//                       <button type="button" className="btn-primary" onClick={() => handleCopy('link')}>
//                         {copiedType === 'link' ? <CheckIcon width={15} height={15} /> : <LinkIcon width={15} height={15} />}
//                         <span>{copiedType === 'link' ? 'Copied link' : 'Copy link'}</span>
//                       </button>
//                     </div>
//                   </div>
//                 ) : (
//                   <div className="private-card">
//                     <span className="card-kicker">Private room</span>
//                     <p className="card-sub">
//                       {statusNote || 'Create a room code to invite someone, or paste one to join.'}
//                     </p>
//                     <button
//                       type="button"
//                       className="btn-primary full"
//                       onClick={handleCreatePrivate}
//                       disabled={!mediaReady}
//                     >
//                       Create room
//                     </button>
//                     <div className="card-divider"><span>or</span></div>
//                     <form
//                       className="join-row"
//                       onSubmit={(e) => {
//                         e.preventDefault();
//                         handleJoinPrivate();
//                       }}
//                     >
//                       <input
//                         type="text"
//                         className="text-input"
//                         placeholder="Paste room ID"
//                         value={roomInput}
//                         onChange={(e) => setRoomInput(e.target.value)}
//                         spellCheck={false}
//                         autoComplete="off"
//                       />
//                       <button
//                         type="submit"
//                         className="btn-soft"
//                         disabled={!mediaReady || !roomInput.trim()}
//                       >
//                         Join
//                       </button>
//                     </form>
//                   </div>
//                 )}
//               </div>
//             )}

//             <span className="tile-label">
//               {phase === 'connected' ? 'Partner' : mode === 'random' ? 'Stranger' : 'Room'}
//             </span>
//           </div>

//           {/* Local preview tile */}
//           <div
//             className={`tile tile-local ${!showSplit && !localIsHero ? 'is-pip' : 'is-hero'}`}
//             onClick={() => {
//               if (!showSplit && !localIsHero) setSwapped(true);
//             }}
//           >
//             <video
//               ref={localVideoRef}
//               autoPlay
//               playsInline
//               muted
//               className={`video-el ${mediaReady && camEnabled && !audioOnly ? 'is-visible' : ''} ${mirrorLocal ? 'is-mirrored' : ''}`}
//             />

//             {!mediaReady ? (
//               <div className="tile-overlay">
//                 <div className="overlay-copy">
//                   <h2>{mediaError ? 'Media unavailable' : 'Requesting camera…'}</h2>
//                   <p>{mediaError || 'Allow access in your browser prompt.'}</p>
//                   {mediaError && (
//                     <div className="overlay-btn-row">
//                       <button type="button" className="btn-primary" onClick={() => initMedia({ preferAudioOnly: false })}>
//                         <RefreshIcon width={14} height={14} />
//                         <span>Retry</span>
//                       </button>
//                       <button type="button" className="btn-soft" onClick={() => initMedia({ preferAudioOnly: true })}>
//                         Audio only
//                       </button>
//                     </div>
//                   )}
//                 </div>
//               </div>
//             ) : (!camEnabled || audioOnly) && (
//               <div className="tile-overlay subtle">
//                 <div className="cam-off-badge">
//                   <VideoOffIcon width={20} height={20} />
//                   <span>{audioOnly ? 'Audio only' : 'Camera off'}</span>
//                 </div>
//               </div>
//             )}

//             <span className="tile-label">
//               You{!micEnabled ? ' · Muted' : ''}
//             </span>

//             {!showSplit && phase === 'connected' && (
//               <button
//                 type="button"
//                 className="swap-chip"
//                 onClick={(e) => {
//                   e.stopPropagation();
//                   setSwapped((s) => !s);
//                 }}
//                 aria-label="Swap video views"
//                 title="Swap view"
//               >
//                 <SwapIcon width={13} height={13} />
//               </button>
//             )}
//           </div>
//         </section>

//         {/* Collapsible P2P Chat Drawer */}
//         <aside className={`chat-drawer ${chatOpen ? 'is-open' : ''}`} aria-label="Peer-to-peer text chat">
//           <div className="chat-header">
//             <div>
//               <h3>Chat</h3>
//               <span className="chat-sub">{dcOpen ? 'Direct · encrypted' : 'Waiting for match'}</span>
//             </div>
//             <button
//               type="button"
//               className="icon-btn-sm"
//               onClick={() => setChatOpen(false)}
//               aria-label="Close chat"
//             >
//               <CloseIcon width={16} height={16} />
//             </button>
//           </div>

//           <div className="chat-body">
//             {messages.length === 0 ? (
//               <p className="chat-empty">
//                 Messages go peer-to-peer over WebRTC and clear automatically when the call ends.
//               </p>
//             ) : (
//               messages.map((msg) => (
//                 <div key={msg.id} className={`bubble ${msg.from === 'me' ? 'is-me' : 'is-peer'}`}>
//                   <p>{msg.text}</p>
//                 </div>
//               ))
//             )}
//             <div ref={chatEndRef} />
//           </div>

//           <form className="chat-form" onSubmit={sendChatMessage}>
//             <input
//               ref={chatInputRef}
//               type="text"
//               className="text-input"
//               placeholder={dcOpen ? 'Write a message…' : 'Connect to chat'}
//               value={chatDraft}
//               onChange={(e) => setChatDraft(e.target.value)}
//               disabled={!dcOpen}
//               maxLength={600}
//             />
//             <button
//               type="submit"
//               className="send-btn"
//               disabled={!dcOpen || !chatDraft.trim()}
//               aria-label="Send message"
//             >
//               <SendIcon width={15} height={15} />
//             </button>
//           </form>
//         </aside>
//       </main>

//       {toast && <div className="toast" role="status">{toast}</div>}

//       {/* Floating Bottom Control Dock */}
//       <footer className="dock-wrap">
//         {settingsOpen && (
//           <div className="popover" role="dialog" aria-label="Preferences">
//             <label className="pref-row">
//               <span>Auto-next when partner leaves</span>
//               <input type="checkbox" checked={autoNext} onChange={(e) => setAutoNext(e.target.checked)} />
//             </label>
//             <label className="pref-row">
//               <span>Mirror self-view</span>
//               <input type="checkbox" checked={mirrorLocal} onChange={(e) => setMirrorLocal(e.target.checked)} />
//             </label>
//             <label className="pref-row">
//               <span>Match &amp; message chime</span>
//               <input type="checkbox" checked={soundOn} onChange={(e) => setSoundOn(e.target.checked)} />
//             </label>
//             <div className="pref-meta">
//               <span>Signaling</span>
//               <code>{isApiMode ? 'CORS API' : 'Firestore'}</code>
//             </div>
//             <div className="pref-hints">
//               <span><kbd>Space</kbd> next</span>
//               <span><kbd>M</kbd> mute</span>
//               <span><kbd>V</kbd> cam</span>
//               <span><kbd>C</kbd> chat</span>
//               <span><kbd>Esc</kbd> stop</span>
//             </div>
//           </div>
//         )}

//         <div className="dock">
//           <button
//             type="button"
//             className={`dock-icon ${!micEnabled ? 'is-off' : ''}`}
//             onClick={toggleMic}
//             title="Mute / Unmute (M)"
//             aria-label={micEnabled ? 'Mute microphone' : 'Unmute microphone'}
//           >
//             {micEnabled ? <MicIcon /> : <MicOffIcon />}
//           </button>

//           <button
//             type="button"
//             className={`dock-icon ${!camEnabled || audioOnly ? 'is-off' : ''}`}
//             onClick={toggleCam}
//             title="Camera on / off (V)"
//             aria-label={camEnabled ? 'Turn camera off' : 'Turn camera on'}
//             disabled={audioOnly}
//           >
//             {camEnabled && !audioOnly ? <VideoIcon /> : <VideoOffIcon />}
//           </button>

//           {videoDevices.length > 1 && (
//             <button
//               type="button"
//               className="dock-icon"
//               onClick={switchCamera}
//               title="Switch camera"
//               aria-label="Switch camera"
//             >
//               <SwitchCamIcon />
//             </button>
//           )}

//           <button
//             type="button"
//             className={`dock-icon ${splitView ? 'is-selected' : ''}`}
//             onClick={() => setSplitView((v) => !v)}
//             title={splitView ? 'Stage view' : 'Split view'}
//             aria-label="Toggle video layout"
//           >
//             {splitView ? <LayoutStageIcon /> : <LayoutSplitIcon />}
//           </button>

//           <button
//             type="button"
//             className={`dock-icon has-badge ${chatOpen ? 'is-selected' : ''}`}
//             onClick={() => {
//               setChatOpen((o) => {
//                 const next = !o;
//                 if (next) setTimeout(() => chatInputRef.current?.focus(), 60);
//                 return next;
//               });
//             }}
//             title="Text chat (C)"
//             aria-label="Toggle text chat"
//           >
//             <ChatIcon />
//             {unreadCount > 0 && <span className="unread-dot" />}
//           </button>

//           <button
//             type="button"
//             className={`dock-icon ${settingsOpen ? 'is-selected' : ''}`}
//             onClick={() => setSettingsOpen((o) => !o)}
//             title="Preferences"
//             aria-label="Preferences"
//           >
//             <SlidersIcon />
//           </button>

//           <span className="dock-sep" aria-hidden="true" />

//           {mode === 'random' ? (
//             isActive ? (
//               <>
//                 <button
//                   type="button"
//                   className="dock-btn btn-danger"
//                   onClick={() => stopActiveSession({ notifyRemote: true, nextPhase: 'idle', note: '' })}
//                   title="Stop (Esc)"
//                 >
//                   <StopIcon width={14} height={14} />
//                   <span>Stop</span>
//                 </button>
//                 <button
//                   type="button"
//                   className="dock-btn btn-primary"
//                   onClick={() => startRandomSearch({ skipCurrent: true })}
//                   disabled={!mediaReady}
//                   title="Next stranger (Space)"
//                 >
//                   <NextIcon width={14} height={14} />
//                   <span>Next</span>
//                 </button>
//               </>
//             ) : (
//               <button
//                 type="button"
//                 className="dock-btn btn-primary"
//                 onClick={() => startRandomSearch({ skipCurrent: false })}
//                 disabled={!mediaReady}
//                 title="Start random match (Space)"
//               >
//                 <PlayIcon width={14} height={14} />
//                 <span>Start</span>
//               </button>
//             )
//           ) : isActive ? (
//             <button
//               type="button"
//               className="dock-btn btn-danger"
//               onClick={() => stopActiveSession({ notifyRemote: true, nextPhase: 'idle', note: '' })}
//               title="Leave room (Esc)"
//             >
//               <StopIcon width={14} height={14} />
//               <span>Leave</span>
//             </button>
//           ) : (
//             <button
//               type="button"
//               className="dock-btn btn-primary"
//               onClick={handleCreatePrivate}
//               disabled={!mediaReady}
//             >
//               <span>Create</span>
//             </button>
//           )}
//         </div>
//       </footer>
//     </div>
//   );
// }


import React from 'react'

const App = () => {
  return (
    <div>Apple</div>
  )
}
export default App;