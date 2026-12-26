// ============ Camera ============
// The booth runs on an iPad in Safari, where the camera is fragile in ways a
// single getUserMedia() call doesn't survive:
//   - right after a reload the previous page may still hold the camera, so
//     the first attempt throws NotReadableError/AbortError — just retry;
//   - backgrounding the tab, Control Center, or auto-lock stops or mutes the
//     track and leaves a frozen black preview with no event we'd otherwise see;
//   - a permission denial needs a human, with instructions, not a "refresh".
// So the camera is a small state machine that retries, watches the live
// track, and restarts itself — but only ever auto-restarts a camera that was
// working. From an error (e.g. permission denied) only the Retry button
// restarts it, so a focus change can't loop the permission prompt.
const camera = {
  status: 'idle',        // idle | starting | live | lost | error
  startPromise: null,     // single-flight guard: one start at a time
  frames: 0,              // bumped per decoded video frame (watchdog input)
  frameCallback: null,    // requestVideoFrameCallback handle
  lastFrames: -1,
  lastTime: -1,
  stallTicks: 0,
  muteTimer: null,
  wakeLock: null,
  suspended: false,      // browsing the gallery intentionally releases camera
  generation: 0,         // invalidates an in-flight getUserMedia on suspension
};

// Tried in order; only OverconstrainedError moves down the ladder.
const CAMERA_CONSTRAINTS = [
  { video: { width: { ideal: 1920 }, height: { ideal: 1440 }, facingMode: 'user' }, audio: false },
  { video: { facingMode: 'user' }, audio: false },
  { video: true, audio: false },
];
// Transient failures worth retrying with backoff. Anything else (denied, no
// camera, insecure origin) goes straight to the error screen.
const CAMERA_RETRYABLE = new Set(['NotReadableError', 'TrackStartError', 'AbortError', 'CameraTimeout']);
const CAMERA_RETRY_DELAYS = [0, 500, 1000, 2000, 4000];
const CAMERA_FIRST_FRAME_TIMEOUT = 6000;
const CAMERA_MUTE_GRACE = 1500;
const CAMERA_WATCHDOG_MS = 2000;
const CAMERA_STALL_TICKS = 3; // ~6s without a new frame = frozen

function startCamera(reason = 'init') {
  if (camera.suspended) return Promise.resolve(false);
  if (!camera.startPromise) {
    camera.startPromise = runCameraStart(reason).finally(() => { camera.startPromise = null; });
  }
  return camera.startPromise;
}

async function runCameraStart(reason) {
  const generation = camera.generation;
  const cancelled = () => camera.suspended || generation !== camera.generation;
  setCameraStatus('starting');
  showCameraMessage({ spinner: true, title: reason === 'recover' ? 'Reconnecting camera' : 'Initializing camera' });

  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return cameraFailed({ name: 'InsecureContext' });
  }

  let lastErr;
  for (const delay of CAMERA_RETRY_DELAYS) {
    if (delay) await wait(delay);
    if (cancelled()) return false;
    // iOS won't hand a hidden tab the camera. Park as "lost"; the
    // visibilitychange handler resumes when the booth is on screen again.
    if (document.visibilityState === 'hidden') {
      setCameraStatus('lost');
      return false;
    }
    stopCameraTracks();
    try {
      const stream = await openCameraStream(cancelled);
      if (cancelled()) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      await attachCameraStream(stream);
      if (cancelled()) return false;
      setCameraStatus('live');
      hideCameraMessage();
      if (!state.isCapturing) statusText.textContent = 'Camera ready';
      acquireWakeLock();
      return true;
    } catch (err) {
      if (cancelled()) return false;
      lastErr = err;
      console.warn(`camera start failed (${reason}):`, err.name, err.message);
      stopCameraTracks();
      if (!CAMERA_RETRYABLE.has(err.name)) break;
    }
  }
  return cameraFailed(lastErr);
}

async function openCameraStream(cancelled = () => false) {
  let lastErr;
  for (const constraints of CAMERA_CONSTRAINTS) {
    if (cancelled()) throw Object.assign(new Error('superseded'), { name: 'AbortError' });
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastErr = err;
      if (err.name !== 'OverconstrainedError' && err.name !== 'ConstraintNotSatisfiedError') throw err;
    }
  }
  throw lastErr;
}

async function attachCameraStream(stream) {
  state.stream = stream;
  const [track] = stream.getVideoTracks();
  if (track) {
    // stop() on our own tracks doesn't fire 'ended', so these only fire for
    // losses we didn't cause. isCurrentTrack() drops events from old streams.
    track.addEventListener('ended', () => { if (isCurrentTrack(track)) cameraLost('track ended'); });
    track.addEventListener('mute', () => {
      if (!isCurrentTrack(track)) return;
      clearTimeout(camera.muteTimer);
      // iOS mutes rather than ends on some interruptions and may unmute on
      // its own — only treat it as lost if it stays muted.
      camera.muteTimer = setTimeout(() => {
        if (isCurrentTrack(track) && track.muted) cameraLost('track muted');
      }, CAMERA_MUTE_GRACE);
    });
    track.addEventListener('unmute', () => clearTimeout(camera.muteTimer));
  }

  video.srcObject = stream;
  armFrameCounter();
  try {
    await video.play();
  } catch (err) {
    // A newer srcObject assignment interrupts play() with AbortError — the
    // first-frame wait below is the real success check either way.
    if (err.name !== 'AbortError') console.warn('video.play() rejected:', err);
  }
  await waitForFirstFrame(stream);
}

function waitForFirstFrame(stream) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const check = () => {
      if (state.stream !== stream) return reject(Object.assign(new Error('superseded'), { name: 'AbortError' }));
      if (video.videoWidth > 0 && video.readyState >= 2) return resolve();
      if (performance.now() - started > CAMERA_FIRST_FRAME_TIMEOUT) {
        return reject(Object.assign(new Error('no frames from camera'), { name: 'CameraTimeout' }));
      }
      setTimeout(check, 100);
    };
    check();
  });
}

function isCurrentTrack(track) {
  return !!state.stream && state.stream.getVideoTracks().includes(track);
}

function stopCameraTracks() {
  clearTimeout(camera.muteTimer);
  if (camera.frameCallback !== null && video.cancelVideoFrameCallback) {
    video.cancelVideoFrameCallback(camera.frameCallback);
    camera.frameCallback = null;
  }
  if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
  state.stream = null;
  video.srcObject = null;
}

function suspendCamera() {
  camera.suspended = true;
  camera.generation += 1;
  stopCameraTracks();
  // Preserve permission errors: returning to Booth must not prompt again.
  if (camera.status !== 'error') setCameraStatus('idle');
}

async function resumeCamera() {
  camera.suspended = false;
  // Wait for a superseded permission request to settle before opening a
  // fresh stream; late results are stopped by the generation guard above.
  if (camera.startPromise) await camera.startPromise;
  if (!camera.suspended && camera.status !== 'error' && camera.status !== 'live') {
    return startCamera('resume');
  }
}

// A working camera went away. Recover automatically — this is the only path
// into an auto-restart, and it's only reachable from 'live'.
function cameraLost(why) {
  if (camera.suspended || camera.status !== 'live') return;
  console.warn(`camera lost: ${why} — restarting`);
  setCameraStatus('lost');
  startCamera('recover');
}

function setCameraStatus(status) {
  camera.status = status;
  camera.stallTicks = 0;
  refreshStartBtn();
  refreshStripResolutionWarning();
  if (status !== 'live' && status !== 'idle' && state.isCapturing) {
    statusText.textContent = 'Camera reconnecting — hold that pose';
  }
}

function isCameraLive() {
  return camera.status === 'live' && video.videoWidth > 0;
}

// Start is only clickable with a live camera, the event config loaded
// (composeStrip() needs the strip style — on slow Wi-Fi the camera can beat
// the config), and no session running.
function refreshStartBtn() {
  startBtn.disabled = camera.suspended || state.isCapturing || state.isFinalizing || camera.status !== 'live' || !EVENT
    || (typeof replayCapacityAvailable === 'function' && !replayCapacityAvailable());
  if (typeof replayCapacityAvailable === 'function' && !replayCapacityAvailable() && !state.isCapturing) {
    statusText.textContent = 'Finishing replays…';
  }
}

// Resolves once the camera is live again. Used by the capture loop to pause
// a countdown through a reconnect instead of capturing black frames.
async function waitForCamera() {
  while (!isCameraLive()) {
    if (camera.status === 'error') throw new Error('camera unavailable');
    await wait(200);
  }
}

// ---- On-screen messages (the overlay over the camera preview) ----
const CAMERA_ERRORS = {
  NotAllowedError: {
    title: 'Camera blocked',
    body: 'Allow camera access in your browser’s site settings, then choose Retry camera.',
    ipadHelp: 'In Safari, open the page menu in the address bar, then choose Website Settings → Camera → Allow. Or go to Settings → Apps → Safari → Camera → Allow.',
  },
  NotFoundError: {
    title: 'No camera found',
    body: 'Check that your camera is connected and enabled, then choose Retry camera.',
  },
  OverconstrainedError: {
    title: 'No camera found',
    body: 'No camera matched. Tap Retry camera.',
  },
  NotReadableError: {
    title: 'Camera busy',
    body: 'Close any other app or tab using the camera, then choose Retry camera.',
  },
  InsecureContext: {
    title: 'Camera needs https',
    body: 'Open the booth from its https:// address (or http://localhost for testing).',
  },
};
CAMERA_ERRORS.SecurityError = CAMERA_ERRORS.NotAllowedError;
CAMERA_ERRORS.TrackStartError = CAMERA_ERRORS.NotReadableError;
CAMERA_ERRORS.AbortError = CAMERA_ERRORS.NotReadableError;
CAMERA_ERRORS.CameraTimeout = { title: 'Camera not sending video', body: 'The camera started but no picture arrived. Tap Retry camera; if it keeps happening, close other camera apps or reload the page.' };

function cameraFailed(err) {
  setCameraStatus('error');
  stopCameraTracks();
  const info = CAMERA_ERRORS[err?.name] || {
    title: 'Camera unavailable',
    body: `${err?.name || 'Error'}${err?.message ? `: ${err.message}` : ''}. Tap Retry camera.`,
  };
  showCameraMessage({ ...info, retry: true });
  statusText.textContent = 'Camera unavailable';
  return false;
}

function showCameraMessage({ spinner = false, title, body = '', retry = false, ipadHelp }) {
  loadingState.replaceChildren();
  if (spinner) {
    const s = document.createElement('div');
    s.className = 'spinner';
    loadingState.appendChild(s);
  } else {
    const icon = document.createElement('div');
    icon.className = 'camera-msg-icon';
    icon.textContent = '⚠';
    loadingState.appendChild(icon);
  }
  const t = document.createElement('div');
  t.textContent = title;
  loadingState.appendChild(t);
  if (body) {
    const b = document.createElement('div');
    b.className = 'camera-msg-body';
    b.textContent = body;
    loadingState.appendChild(b);
  }
  if (retry) {
    const btn = document.createElement('button');
    btn.className = 'camera-retry';
    btn.textContent = 'Retry camera';
    btn.addEventListener('click', () => startCamera('retry'));
    loadingState.appendChild(btn);
  }
  if (ipadHelp) {
    const help = document.createElement('details');
    help.className = 'camera-msg-body';
    const summary = document.createElement('summary');
    summary.textContent = 'iPad help';
    const instructions = document.createElement('p');
    instructions.textContent = ipadHelp;
    help.append(summary, instructions);
    loadingState.appendChild(help);
  }
  loadingState.style.display = 'flex';
}

function hideCameraMessage() {
  loadingState.style.display = 'none';
}

// ---- Screen wake lock ----
// Auto-lock is the most common way the iPad loses the camera mid-party.
// iPadOS 16.4+ supports this; the lock is dropped whenever the page is
// hidden, so it's re-requested on every return to visible.
async function acquireWakeLock() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  if (camera.wakeLock && !camera.wakeLock.released) return;
  try {
    camera.wakeLock = await navigator.wakeLock.request('screen');
  } catch (err) {
    console.warn('wake lock unavailable:', err.name);
  }
}

// ---- Watchdog ----
// Catches the silent failure: the track still says 'live' but no frames
// arrive (frozen/black preview). Counts decoded frames where the browser
// supports requestVideoFrameCallback, falls back to video.currentTime.
function countVideoFrames() {
  camera.frames += 1;
  camera.frameCallback = video.requestVideoFrameCallback(countVideoFrames);
}

// Re-armed on every new stream: not every engine keeps a pending frame
// callback alive across a srcObject swap, and a dead chain would read as a
// permanent stall — a reconnect every ~6s forever.
function armFrameCounter() {
  if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return;
  if (camera.frameCallback !== null) video.cancelVideoFrameCallback(camera.frameCallback);
  camera.frameCallback = video.requestVideoFrameCallback(countVideoFrames);
}

function cameraWatchdogTick() {
  if (camera.suspended || camera.status !== 'live' || document.visibilityState !== 'visible') return;
  const track = state.stream?.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') return cameraLost('track not live');
  if (video.paused) video.play().catch(() => {});

  const hasRvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  const progressed = hasRvfc ? camera.frames !== camera.lastFrames : video.currentTime !== camera.lastTime;
  camera.lastFrames = camera.frames;
  camera.lastTime = video.currentTime;
  camera.stallTicks = progressed ? 0 : camera.stallTicks + 1;
  if (camera.stallTicks >= CAMERA_STALL_TICKS) cameraLost('no new frames');
}

// ---- Lifecycle wiring ----
function initCameraLifecycle() {
  setInterval(cameraWatchdogTick, CAMERA_WATCHDOG_MS);
  video.addEventListener('resize', refreshStripResolutionWarning);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    acquireWakeLock();
    if (camera.suspended) return;
    if (camera.status === 'lost') {
      startCamera('recover');
    } else if (camera.status === 'live') {
      camera.stallTicks = 0;
      if (video.paused) video.play().catch(() => {});
    }
  });

  // Release the camera as the page goes away so the next load (a refresh)
  // doesn't find it still held and fail with NotReadableError.
  window.addEventListener('pagehide', () => {
    camera.generation += 1;
    if (camera.status === 'live' || camera.status === 'starting') {
      camera.status = 'lost';
    }
    stopCameraTracks();
  });

  // Restored from the back/forward cache: the tracks were stopped on
  // pagehide, so bring the camera back if it had been working.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted && !camera.suspended && camera.status === 'lost') resumeCamera();
  });
}
