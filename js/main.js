// ============ Event listeners ============
startBtn.addEventListener('click', startSession);
resetBtn.addEventListener('click', resetSession);
downloadBtn.addEventListener('click', () => {
  if (state.currentDelivery) saveDeliveryBlob(state.currentDelivery.blobs.strip, `${EVENT.filenamePrefix}-strip.jpg`);
  else state.photos.forEach((photo, i) => { const a = document.createElement('a'); a.href = photo; a.download = `photo-${i + 1}.jpg`; a.click(); });
});
downloadGifBtn.addEventListener('click', downloadGif);
doneBtn.addEventListener('click', resetSession);

// Warn only for capture, encoding, or files not yet persisted. Saved upload
// jobs recover after reload. Safari may ignore beforeunload.
window.addEventListener('beforeunload', (e) => {
  if (state.isCapturing || state.isFinalizing || deliveryOutbox?.hasUnsavedFiles() || replayEncoding || replayQueue.length) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ============ Init ============
// The event config has to land before anything reads branding or layout.
// The camera and GIF worker don't depend on it, so they start in parallel.
async function init() {
  initGallery();
  refreshStartBtn();
  initCameraLifecycle();
  startCamera('init');
  preloadGifWorker();
  try {
    applyEvent(await loadEvent());
  } catch (err) {
    startBtn.hidden = true;
    if (err.status === 401) {
      location.replace('/booth/login');
      return;
    }
    console.error('event config failed to load:', err);
    statusText.textContent = 'Event config failed to load — reload the page';
    return;
  }
  await initDelivery();
  syncPreview();
  initWall();
}

init();
