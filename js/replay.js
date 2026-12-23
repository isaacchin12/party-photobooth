// ============ GIF worker preload ============
// Fetched once at page load (not per-session) so a network drop mid-party
// can't kill GIF encoding — see CLAUDE.md "Offline resilience".
async function preloadGifWorker() {
  try {
    const r = await fetch('vendor/gif.worker.js');
    if (!r.ok) throw new Error('worker fetch failed');
    const blob = await r.blob();
    state.gifWorkerUrl = URL.createObjectURL(blob);
  } catch (err) {
    console.error('GIF worker preload failed — GIF encoding will be unavailable this session:', err);
    state.gifWorkerUrl = null;
  }
}

// ============ GIF frame recording ============
function getGifDims() {
  const q = gifQuality.value;
  if (q === 'low') return { w: 480, fps: 10 };
  if (q === 'high') return { w: 800, fps: 15 };
  return { w: 640, fps: 12 };
}

function startFrameRecording() {
  if (state.gifRecording) return;
  state.gifRecording = true;
  recIndicator.classList.add('on');

  // Frames are center-cropped to the session's photo shape, like the photos
  // and the live camera box. The quality width is the frame's long side.
  const { w: longSide, fps } = getGifDims();
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 960;
  const { PHOTO_W, PHOTO_H } = sessionStyle().layout;
  const ratio = PHOTO_W / PHOTO_H;
  const targetW = ratio >= 1 ? longSide : Math.round(longSide * ratio);
  const targetH = ratio >= 1 ? Math.round(longSide / ratio) : longSide;
  let sw = vw, sh = vh;
  if (vw / vh > ratio) sw = vh * ratio; else sh = vw / ratio;
  const sx = (vw - sw) / 2, sy = (vh - sh) / 2;

  gifCanvas.width = targetW;
  gifCanvas.height = targetH;

  const interval = 1000 / fps;
  const filter = state.sessionPhotoFilter;

  state.gifFrameInterval = setInterval(() => {
    if (!state.gifRecording) return;
    // Skip frames while the camera is reconnecting — they'd be black.
    if (!isCameraLive()) return;
    // Mirror to match preview
    gifCtx.save();
    gifCtx.translate(targetW, 0);
    gifCtx.scale(-1, 1);
    gifCtx.drawImage(video, sx, sy, sw, sh, 0, 0, targetW, targetH);
    gifCtx.restore();

    // Check if flash is firing — if so, paint white overlay
    if (flash.classList.contains('fire')) {
      const cs = getComputedStyle(flash);
      const op = parseFloat(cs.opacity) || 0;
      if (op > 0.05) {
        gifCtx.fillStyle = `rgba(255,255,255,${op})`;
        gifCtx.fillRect(0, 0, targetW, targetH);
      }
    }

    // Grab pixel data
    const imageData = gifCtx.getImageData(0, 0, targetW, targetH);
    if (filter !== 'none') filterPhotoPixels(imageData, filter);
    state.capturedFrames.push({
      data: imageData,
      delay: interval,
    });

    // Safety cap: 300 frames max (~25-30s)
    if (state.capturedFrames.length >= 300) {
      stopFrameRecording();
    }
  }, interval);
}

function stopFrameRecording() {
  if (!state.gifRecording) return;
  state.gifRecording = false;
  recIndicator.classList.remove('on');
  if (state.gifFrameInterval) {
    clearInterval(state.gifFrameInterval);
    state.gifFrameInterval = null;
  }
}

// Encoding owns a snapshot of frames, never the next guest's global buffers.
const replayQueue = [];
let replayEncoding = false;
function replayCapacityAvailable() { return replayQueue.length + Number(replayEncoding) < 2; }
function encodeGif(frames, token) {
  return new Promise((resolve) => {
    if (!frames.length || !state.gifWorkerUrl) { resolve(null); return; }
    replayQueue.push({ frames, token, resolve });
    runReplayQueue();
    refreshStartBtn();
  });
}
function runReplayQueue() {
  if (replayEncoding || !replayQueue.length) return;
  const task = replayQueue.shift();
  replayEncoding = true;
  let gif, timer, settled = false;
  const finish = (blob) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    // gif.js retains free workers after success; release those too.
    for (const worker of [...(gif?.activeWorkers || []), ...(gif?.freeWorkers || [])]) worker.terminate();
    task.frames.length = 0;
    task.resolve(blob);
    replayEncoding = false;
    runReplayQueue();
    refreshStartBtn();
  };
  try {
    const { width, height } = task.frames[0].data;
    gif = new GIF({ workers: 2, quality: 10, width, height, workerScript: state.gifWorkerUrl });
    for (const frame of task.frames) gif.addFrame(frame.data, { delay: frame.delay, copy: true });
    gif.on('progress', (p) => {
      if (task.token !== state.sessionToken) return;
      progressFill.style.width = `${Math.round(p * 100)}%`;
      encodingText.textContent = `Preparing GIF · ${Math.round(p * 100)}%`;
    });
    gif.on('finished', finish);
    gif.on('abort', () => finish(null));
    timer = setTimeout(() => { gif.abort(); finish(null); }, 60000);
    gif.render();
  } catch (err) { console.error('GIF encoding failed:', err); finish(null); }
}

function downloadGif() {
  if (!state.gifBlob) return;
  const link = document.createElement('a');
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  link.download = `${EVENT.filenamePrefix}-replay-${ts}.gif`;
  link.href = state.gifBlobUrl;
  link.click();
}
