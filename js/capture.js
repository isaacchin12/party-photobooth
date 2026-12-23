// ============ Capture session ============
async function startSession() {
  if (state.activeTab !== 'booth' || state.isCapturing || state.isFinalizing || !replayCapacityAvailable() || !isCameraLive()) return;
  if (state.photos.length >= sessionStyle().layout.COUNT) resetSession();
  // Freeze the picked style for this session (kept on a resume after a
  // camera error, cleared by resetSession()).
  state.sessionStyle = sessionStyle();
  state.sessionPhotoFilter ??= state.photoFilter;
  const count = state.sessionStyle.layout.COUNT;

  state.sessionToken = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const myToken = state.sessionToken;

  state.isCapturing = true;
  refreshStylePicker();
  setSessionFocus(true);
  startBtn.disabled = true;
  resetBtn.disabled = true;
  downloadBtn.disabled = true;

  // Hide previous session's outputs
  gifOutput.classList.remove('visible');
  handoffSection.classList.remove('visible');
  if (qrCanvas) {
    qrCanvas.innerHTML = '';
    qrCanvas.classList.remove('qr-ready');
  }
  clearAutoReset();
  if (state.gifBlobUrl) {
    URL.revokeObjectURL(state.gifBlobUrl);
    state.gifBlobUrl = null;
  }
  state.capturedFrames = [];

  const delay = parseInt(delayTime.value);
  const recordMode = gifMode.value;

  // Start recording immediately if "full session"
  if (recordMode === 'full') {
    startFrameRecording();
  }

  try {
    for (let i = state.photos.length; i < count; i++) {
      await waitForCamera();
      statusText.textContent = `Photo ${i + 1} of ${count}`;
      await wait(800);

      // For "moments" mode, record only during last 2s of countdown + flash
      if (recordMode === 'moments') {
        // Pre-roll: count down without recording
        for (let n = delay; n > 2; n--) {
          await countdownTick(n, i);
        }
        // Start recording during final 2-1-flash
        startFrameRecording();
        for (let n = Math.min(delay, 2); n > 0; n--) {
          await countdownTick(n, i);
        }
      } else {
        for (let n = delay; n > 0; n--) {
          await countdownTick(n, i);
        }
      }

      await waitForCamera();
      fireFlash();
      await wait(150);
      capturePhoto(i);
      await wait(600);

      // Stop recording between shots in "moments" mode
      if (recordMode === 'moments') {
        stopFrameRecording();
      }
    }
  } catch (err) {
    // The camera went to its error screen mid-session (not a blip — those
    // just pause the countdown above). Keep the photos taken so far; the
    // next Start resumes from the missing one once the camera is back.
    console.error('session aborted:', err);
    stopFrameRecording();
    state.isCapturing = false;
    if (!state.photos.length) state.sessionPhotoFilter = null;
    refreshStartBtn();
    refreshStylePicker();
    resetBtn.disabled = false;
    statusText.textContent = 'Camera lost. Retry the camera, then continue.';
    if (state.photos.length) startBtn.textContent = 'Continue photos';
    setSessionFocus(false);
    return;
  }

  // Stop full recording at end
  if (recordMode === 'full') {
    stopFrameRecording();
  }

  statusText.textContent = 'Session complete';
  state.isCapturing = false;
  refreshStartBtn();
  resetBtn.disabled = false;
  downloadBtn.disabled = false;
  startBtn.textContent = 'Take more photos';

  const frames = state.capturedFrames;
  state.capturedFrames = [];
  const gifExpected = recordMode !== 'off' && frames.length > 0;
  const gifPromise = gifExpected ? encodeGif(frames, myToken) : Promise.resolve(null);
  finalizeSession(gifPromise, myToken, gifExpected);
}

// One countdown second. Waits out a camera reconnect first, so a blip
// mid-countdown pauses the count instead of flashing at a black frame.
async function countdownTick(n, i) {
  if (!isCameraLive()) {
    await waitForCamera();
    statusText.textContent = `Photo ${i + 1} of ${sessionStyle().layout.COUNT}`;
  }
  showCountdown(n);
  await wait(1000);
}

function showCountdown(n) {
  countdown.textContent = n;
  countdown.classList.remove('active');
  void countdown.offsetWidth; // restart animation
  countdown.classList.add('active');
}

function fireFlash() {
  flash.classList.remove('fire');
  void flash.offsetWidth;
  flash.classList.add('fire');
}

function capturePhoto(idx) {
  // waitForCamera() ran just before this, but guard anyway: a 0x0 canvas
  // would produce a blank photo and a broken strip.
  if (!video.videoWidth) throw new Error('camera not ready at capture');
  const w = video.videoWidth;
  const h = video.videoHeight;
  canvas.width = w;
  canvas.height = h;

  // Mirror to match preview
  ctx.save();
  ctx.translate(w, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, w, h);
  ctx.restore();

  if (state.sessionPhotoFilter !== 'none') {
    const imageData = ctx.getImageData(0, 0, w, h);
    filterPhotoPixels(imageData, state.sessionPhotoFilter);
    ctx.putImageData(imageData, 0, 0);
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  state.photos[idx] = dataUrl;

  // Update slot
  const slot = slots[idx];
  slot.classList.remove('empty');
  slot.innerHTML = '';
  const img = document.createElement('img');
  img.src = dataUrl;
  slot.appendChild(img);

  // Update dot: it doubles as a mini photo slot while the strip preview is
  // hidden in focus mode
  dots[idx].style.backgroundImage = `url(${dataUrl})`;
  dots[idx].classList.add('filled');
}

function resetSession() {
  if (state.isFinalizing || (handoffSection.classList.contains('visible') && !state.canDismiss)) return;
  document.querySelector('.app').inert = false;
  state.currentDelivery = null;
  state.canDismiss = true;
  state.gifBlob = null;
  const savedLocally = document.getElementById('savedLocallyBtn');
  if (savedLocally) savedLocally.hidden = true;
  state.photos = [];
  state.capturedFrames = [];
  state.sessionToken = null; // invalidate any in-flight finalizeSession
  state.sessionStyle = null;
  state.sessionPhotoFilter = null;
  syncCameraPhotoFilter();
  stopFrameRecording();
  slots.forEach((slot, i) => {
    slot.classList.add('empty');
    slot.innerHTML = '';
    slot.setAttribute('data-num', String(i + 1).padStart(2, '0'));
  });
  dots.forEach(d => { d.classList.remove('filled'); d.style.backgroundImage = ''; });
  setSessionFocus(false);
  refreshStylePicker();
  if (isCameraLive()) statusText.textContent = 'Camera ready';
  startBtn.textContent = 'Take photos';
  downloadBtn.disabled = true;
  gifOutput.classList.remove('visible');
  handoffSection.classList.remove('visible');
  if (qrCanvas) {
    qrCanvas.innerHTML = '';
    qrCanvas.classList.remove('qr-ready');
  }
  clearAutoReset();
  clearResultStrip();
  if (state.gifBlobUrl) {
    URL.revokeObjectURL(state.gifBlobUrl);
    state.gifBlobUrl = null;
    state.gifBlob = null;
  }
  refreshAppTabs();
  refreshStartBtn();
  startBtn.focus({ preventScroll: true });
}

function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}
