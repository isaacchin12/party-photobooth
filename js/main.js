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

// Event artwork can be deleted or become unreadable (sign-in expiry) while this
// booth is open, so keep a copy of what was loaded.
async function holdArtwork(cfg) {
  const held = new Map();
  const hold = (arts, signal) => Promise.all(arts.flatMap((art) => ['bg', 'fg'].map(async (role) => {
    const url = resolveArtUrl(art?.[role]);
    if (!url?.startsWith('/event/')) return;
    if (!held.has(url)) {
      pendingArt.add(url);
      held.set(url, fetch(url, { signal })
        .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : url))
        .catch(() => { held.delete(url); return url; })
        .finally(() => pendingArt.delete(url)));
    }
    art[role] = await held.get(url);
    if (state[`${role}DataUrl`] === url) {
      state[`${role}DataUrl`] = art[role];
      syncPreview();
    }
    paintDesignThumbs();
  })));
  const style = startingStyle(cfg);
  const design = style.designs?.find((d) => d.id === savedDesign(cfg.slug, style.id)) || style.designs?.[0];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  await hold([design || style.art], controller.signal);
  clearTimeout(timer);
  hold(cfg.styles.flatMap(({ art, designs }) => [art, ...(designs || [])]));
}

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
    const config = await loadEvent();
    await holdArtwork(config);
    applyEvent(config);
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
  if (state.activeTab === 'gallery') refreshGallery();
}

init();
