export const formatDuration = (totalSeconds) => {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
};

export const copyText = async (text) => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for restricted clipboard contexts.
  }

  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
};

export const safeReadBool = (key, fallback) => {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === 'true';
  } catch {
    return fallback;
  }
};

export const safeWriteBool = (key, value) => {
  try {
    window.localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private-mode errors.
  }
};

export const getMediaErrorMessage = (err) => {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return 'Camera and microphone require HTTPS or localhost.';
  }
  switch (err?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera or microphone permission was denied. Allow access in your browser settings and retry.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera or microphone was detected on this device.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Camera or microphone is currently busy in another app or tab.';
    case 'OverconstrainedError':
      return 'The requested camera could not be opened. Try switching cameras or retrying.';
    default:
      return err?.message || 'Could not start camera and microphone.';
  }
};

let audioCtx = null;

const getAudioContext = () => {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
};

// Soft warm chime synthesized via Web Audio API (no external sound files needed).
export const playChime = (enabled, kind = 'match') => {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const notes = kind === 'message' ? [523.25] : [392.0, 523.25];
    const spacing = kind === 'message' ? 0 : 0.085;

    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * spacing);

      gain.gain.setValueAtTime(0.0001, now + i * spacing);
      gain.gain.exponentialRampToValueAtTime(kind === 'message' ? 0.035 : 0.055, now + i * spacing + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * spacing + 0.34);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * spacing);
      osc.stop(now + i * spacing + 0.38);
    });
  } catch {
    // Audio feedback is strictly best-effort.
  }
};
