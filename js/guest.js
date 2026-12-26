(() => {
  const id = document.body.dataset.session;
  const prefix = document.body.dataset.prefix;
  const title = document.getElementById('deliveryTitle');
  const status = document.getElementById('deliveryStatus');
  const saveStatus = document.getElementById('saveStatus');
  const check = document.getElementById('checkAgain');
  const assets = {
    strip: { button: document.getElementById('saveStrip'), type: 'image/jpeg', filename: `${prefix}-strip.jpg`, label: 'strip' },
    gif: { button: document.getElementById('saveGif'), type: 'image/gif', filename: `${prefix}-replay.gif`, label: 'GIF' },
  };
  let timer, controller, loading = false, started = Date.now(), terminal = false, missing = document.body.dataset.missing === 'true';
  let delivery;

  function showFallback(kind, visible) {
    document.getElementById(`${kind}Download`).hidden = !visible;
    document.getElementById('fallbackLinks').hidden = ['strip', 'gif']
      .every((type) => document.getElementById(`${type}Download`).hidden);
  }

  async function prepare(kind, url) {
    const asset = assets[kind];
    if (asset.file || asset.preparing || asset.attempted) return;
    asset.attempted = true;
    asset.url = url;
    asset.preparing = true;
    asset.button.disabled = true;
    asset.button.textContent = `Preparing ${asset.label}…`;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 60000);
    try {
      const response = await fetch(url, { signal: abort.signal });
      if (!response.ok) throw new Error('Download failed');
      const blob = await response.blob();
      if (!blob.size) throw new Error('Empty download');
      asset.file = new File([blob], asset.filename, { type: asset.type });
      asset.button.textContent = `Save ${asset.label}`;
      showFallback(kind, false);
      if (document.getElementById('fallbackLinks').hidden) saveStatus.textContent = '';
    } catch {
      asset.button.textContent = `Retry ${asset.label}`;
      showFallback(kind, true);
      saveStatus.textContent = 'Couldn’t prepare a download. Tap Retry or use the direct download link.';
    } finally {
      clearTimeout(timeout); asset.preparing = false; asset.button.disabled = false;
    }
  }

  for (const [kind, asset] of Object.entries(assets)) {
    asset.button.addEventListener('click', async () => {
      if (!asset.file) { if (asset.url) { asset.attempted = false; await prepare(kind, asset.url); } return; }
      asset.button.disabled = true;
      saveStatus.textContent = '';
      showFallback(kind, false);
      try {
        // File preparation happens earlier: sharing needs this fresh tap.
        if (navigator.canShare?.({ files: [asset.file] })) {
          await navigator.share({ files: [asset.file] });
        } else {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(asset.file); link.download = asset.filename;
          document.body.append(link); link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(link.href), 60000);
          saveStatus.textContent = 'Download opened. Check your browser’s downloads.';
        }
      } catch (err) {
        if (err.name !== 'AbortError') {
          showFallback(kind, true);
          saveStatus.textContent = 'Couldn’t open sharing. Use the direct download link or press and hold the image.';
        }
      } finally { asset.button.disabled = false; }
    });
  }

  function render(next) {
    const anchor = scrollY > 0 ? [...document.querySelectorAll('.guest-media')]
      .find((section) => !section.hidden && section.getBoundingClientRect().bottom > 0) : null;
    const anchorTop = anchor?.getBoundingClientRect().top;
    delivery = next;
    for (const kind of ['strip', 'gif']) {
      const url = next[`${kind}Url`];
      if (!url) continue;
      document.getElementById(`${kind}Section`).hidden = false;
      const image = document.getElementById(`${kind}Image`);
      if (!image.getAttribute('src')) image.src = url;
      assets[kind].button.hidden = false;
      void prepare(kind, url);
    }
    assets.gif.button.hidden = next.gif === 'not_requested';
    if (next.gif === 'unavailable') {
      assets.gif.button.textContent = 'Replay unavailable';
      assets.gif.button.disabled = true;
    }
    const heading = next.strip !== 'ready' ? 'Your photos are on their way.'
      : next.gif === 'ready' ? 'Your photo strip and GIF are ready.' : 'Your photo strip is ready.';
    if (title.textContent !== heading) title.textContent = heading;
    const message = next.gif === 'pending' ? 'Your GIF will appear here when it finishes.'
      : next.gif === 'unavailable' ? 'A replay isn’t available for this session.' : '';
    if (status.textContent !== message) status.textContent = message;
    terminal = next.strip === 'ready' && next.gif !== 'pending';
    check.hidden = true;
    if (anchor) requestAnimationFrame(() => {
      // Status copy above the photo can shrink when the GIF arrives. Keep
      // the photo being viewed in place, including native scroll anchoring.
      window.scrollBy(0, anchor.getBoundingClientRect().top - anchorTop);
    });
  }

  async function poll() {
    clearTimeout(timer);
    if (document.hidden || loading || missing) return;
    loading = true;
    controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`/api/session/${id}/status`, { cache: 'no-store', signal: controller.signal });
      if (response.status === 404 || response.status === 410) {
        missing = true;
        title.textContent = 'Photos unavailable.';
        status.textContent = 'Scan the photo QR again or ask the host to open your strip in Gallery.';
        return;
      }
      if (!response.ok) throw new Error('Status request failed');
      render(await response.json());
    } catch {
      if (!document.hidden) {
        status.textContent = 'Couldn’t check for new photos. Any ready downloads below are still available.';
        check.hidden = false;
      }
    } finally {
      clearTimeout(timeout); loading = false;
      if (missing) {
        for (const asset of Object.values(assets)) if (!asset.file) { asset.button.disabled = true; asset.button.textContent = 'Unavailable'; }
      } else if (!terminal && !document.hidden) {
        const elapsed = Date.now() - started;
        if (elapsed < 120000) timer = setTimeout(poll, elapsed < 30000 ? 2000 : 5000);
        else {
          status.textContent = delivery?.strip === 'ready'
            ? 'Your photo strip is ready. The GIF is taking longer. Check again in a moment.'
            : 'Your photos are taking longer. Check again in a moment.';
          check.hidden = false;
        }
      }
    }
  }
  check.addEventListener('click', () => { started = Date.now(); missing = false; void poll(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(timer); controller?.abort(); }
    else { started = Date.now(); void poll(); }
  });
  // Existing server-rendered photos remain useful if status polling is offline.
  for (const kind of ['strip', 'gif']) {
    const image = document.getElementById(`${kind}Image`);
    const url = image.getAttribute('src');
    if (url) void prepare(kind, url);
    image.addEventListener('error', () => { showFallback(kind, true); saveStatus.textContent = 'An image couldn’t load. Use its download link, or check your connection and reload.'; });
  }
  void poll();
})();
