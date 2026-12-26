// ============ App tabs and the event photo board ============
const gallery = {
  items: [],
  loaded: false,
  request: null,
  deferredItems: null,
  index: -1,
  opener: null,
  scrollTop: 0,
};
const GALLERY_POLL_MS = 30 * 1000;
const galleryDate = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

function appTabsLocked() {
  return state.isCapturing || state.isFinalizing
    || document.body.classList.contains('in-session')
    || handoffSection.classList.contains('visible');
}

function refreshAppTabs() {
  const locked = appTabsLocked();
  boothTab.disabled = locked;
  galleryTab.disabled = locked;
}

function selectAppTab(tab) {
  if (appTabsLocked() || tab === state.activeTab) return;
  state.activeTab = tab;
  const showGallery = tab === 'gallery';
  boothPanel.hidden = showGallery;
  galleryPanel.hidden = !showGallery;
  document.body.classList.toggle('viewing-gallery', showGallery);
  for (const button of [boothTab, galleryTab]) {
    const selected = button === (showGallery ? galleryTab : boothTab);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  if (showGallery) {
    // Hiding and showing the panel restarts CSS animations. Discard old
    // countdown/flash classes so returning doesn't replay the last shot.
    countdown.classList.remove('active');
    flash.classList.remove('fire');
    suspendCamera();
    refreshGallery();
  } else {
    if (galleryViewer.open) galleryViewer.close();
    resumeCamera();
    // A wall fetch can complete while its panel has no measurable height.
    renderWall();
    refreshWall();
  }
}

function setGalleryStatus(message) {
  galleryStatus.textContent = message;
  galleryStatus.hidden = !message;
}

// A device can lose access or join another event in a different tab.
function clearEventPhotos() {
  gallery.items = [];
  gallery.deferredItems = null;
  gallery.loaded = false;
  galleryBoard.replaceChildren();
  galleryCount.textContent = '';
  if (galleryViewer.open) galleryViewer.close();
  wallItems = [];
  wallBoard.replaceChildren();
  wallCount.textContent = '';
  showBoothSignIn();
}

async function refreshGallery() {
  if (!EVENT || state.activeTab !== 'gallery' || document.hidden) return;
  if (gallery.request) return gallery.request;
  galleryRefresh.disabled = true;
  if (!gallery.loaded) setGalleryStatus('Loading the photo board…');
  gallery.request = (async () => {
    try {
      const response = await fetch('/api/gallery', { cache: 'no-store', headers: { 'X-Event-Slug': EVENT.slug } });
      if (response.status === 401) {
        clearEventPhotos();
        setGalleryStatus('Booth signed out. Open your event link again, or sign in on the booth device.');
        return;
      }
      if (!response.ok) throw new Error(`Gallery request failed: ${response.status}`);
      if (boothSignedOut) void checkBoothSession();
      const { items, retentionDays } = await response.json();
      galleryRetention.hidden = !retentionDays;
      galleryRetention.textContent = retentionDays
        ? `Photos are deleted from the booth server ${retentionDays} day${retentionDays === 1 ? '' : 's'} after the last upload.` : '';
      // Keep the viewer's order and QR stable if opened during this request.
      if (galleryViewer.open) gallery.deferredItems = items;
      else renderGallery(items);
    } catch (err) {
      console.warn('gallery refresh failed:', err);
      setGalleryStatus(gallery.loaded
        ? 'Couldn’t refresh the board. Your photos are still here. Tap Refresh to try again.'
        : 'Couldn’t load the photos. Check your connection and tap Refresh to try again.');
    } finally {
      galleryRefresh.disabled = false;
      gallery.request = null;
    }
  })();
  return gallery.request;
}

function galleryCard(item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gallery-card';
  button.dataset.id = item.id;
  const print = document.createElement('span');
  print.className = 'gallery-print';
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  const unavailable = document.createElement('span');
  unavailable.className = 'gallery-thumbnail-error';
  unavailable.textContent = 'Preview unavailable — tap to open';
  unavailable.hidden = true;
  img.addEventListener('error', () => { img.hidden = true; unavailable.hidden = false; });
  img.addEventListener('load', () => { img.hidden = false; unavailable.hidden = true; });
  print.append(img, unavailable);
  const caption = document.createElement('span');
  caption.className = 'gallery-card-caption';
  const date = document.createElement('span');
  date.className = 'gallery-card-date';
  const badge = document.createElement('span');
  badge.className = 'gallery-gif-badge';
  badge.textContent = 'GIF';
  caption.append(date, badge);
  button.append(print, caption);
  button.addEventListener('click', () => openGalleryItem(item.id, button));
  return button;
}

function renderGallery(items) {
  const oldTop = galleryScroll.scrollTop;
  const scrollTopEdge = galleryScroll.getBoundingClientRect().top;
  const cards = new Map([...galleryBoard.children].map((card) => [card.dataset.id, card]));
  const incomingIds = new Set(items.map((item) => item.id));
  // Anchor the first still-present visible card so new photos don't move
  // somebody's place down the board. At the very top, show new photos.
  const anchor = oldTop > 0 ? [...cards.values()].find((card) =>
    incomingIds.has(card.dataset.id) && card.getBoundingClientRect().bottom > scrollTopEdge) : null;
  const anchorY = anchor?.getBoundingClientRect().top;
  gallery.items = items;
  gallery.loaded = true;
  items.forEach((item, index) => {
    const card = cards.get(item.id) || galleryCard(item);
    const date = galleryDate.format(new Date(item.uploadedAt));
    card.setAttribute('aria-label', `View photo strip from ${date}${item.gifUrl ? ' and GIF replay' : ''}`);
    card.querySelector('.gallery-card-date').textContent = date;
    card.querySelector('.gallery-gif-badge').hidden = !item.gifUrl;
    const img = card.querySelector('img');
    const src = `${item.thumbnailUrl}?v=${encodeURIComponent(item.uploadedAt)}`;
    if (img.getAttribute('src') !== src || img.hidden) img.src = src;
    if (galleryBoard.children[index] !== card) galleryBoard.insertBefore(card, galleryBoard.children[index] || null);
  });
  for (const [id, card] of cards) if (!incomingIds.has(id)) card.remove();
  galleryCount.textContent = `${items.length} ${items.length === 1 ? 'strip' : 'strips'}`;
  setGalleryStatus(items.length ? '' : 'No photos yet. Open Booth to take the first strip.');
  galleryScroll.scrollTop = anchor
    ? oldTop + anchor.getBoundingClientRect().top - anchorY : oldTop;
}

// A fresh image per selection prevents a late load/error event for the
// previous photo from changing the current viewer. Only this GIF is loaded.
function showGalleryMedia(container, url, alt, missing) {
  container.querySelectorAll('img').forEach((img) => img.removeAttribute('src'));
  container.replaceChildren();
  const message = document.createElement('p');
  message.className = 'gallery-media-message';
  message.textContent = url ? 'Loading…' : missing;
  container.append(message);
  if (!url) return;
  const img = document.createElement('img');
  img.alt = alt;
  img.hidden = true;
  img.addEventListener('load', () => { message.hidden = true; img.hidden = false; });
  img.addEventListener('error', () => {
    img.hidden = true;
    message.hidden = false;
    message.textContent = 'This image is unavailable. Close the viewer and refresh the board to try again.';
  });
  container.append(img);
  img.src = url;
}

function openGalleryItem(id, opener) {
  const index = gallery.items.findIndex((item) => item.id === id);
  if (index < 0) return;
  gallery.opener = opener;
  gallery.scrollTop = galleryScroll.scrollTop;
  galleryViewer.showModal();
  showGalleryItem(index);
}

function showGalleryItem(index) {
  const item = gallery.items[index];
  if (!item) return;
  gallery.index = index;
  galleryViewerPosition.textContent = `${index + 1} of ${gallery.items.length} · ${galleryDate.format(new Date(item.uploadedAt))}`;
  const focused = document.activeElement;
  galleryPrevious.disabled = index === 0;
  galleryNext.disabled = index === gallery.items.length - 1;
  if (focused === galleryPrevious && galleryPrevious.disabled) (galleryNext.disabled ? galleryClose : galleryNext).focus();
  if (focused === galleryNext && galleryNext.disabled) (galleryPrevious.disabled ? galleryClose : galleryPrevious).focus();
  showGalleryMedia(galleryStripMedia, item.stripUrl, 'Full photo strip', 'Photo unavailable');
  showGalleryMedia(galleryGifMedia, item.gifUrl, 'Animated replay of this session', 'No GIF available for this session.');
  const url = new URL(item.guestUrl, location.origin).href;
  galleryDownloadLink.href = url;
  gallerySaveNote.textContent = item.gifUrl
    ? 'Scan to save the photo strip and GIF on your phone.'
    : 'Scan to save the photo strip on your phone.';
  galleryQr.setAttribute('aria-label', item.gifUrl
    ? 'Scan to save this photo strip and GIF' : 'Scan to save this photo strip');
  galleryQr.replaceChildren();
  new QRCode(galleryQr, {
    text: url, width: 480, height: 480,
    colorDark: '#15111f', colorLight: '#ffffff',
    correctLevel: QRCode.CorrectLevel.Q,
  });
  // The viewer header links to the same page, and the QR has an accessible
  // label. Suppress qrcode.js's tooltip containing the raw URL.
  galleryQr.removeAttribute('title');
}

function initGallery() {
  boothTab.addEventListener('click', () => selectAppTab('booth'));
  galleryTab.addEventListener('click', () => selectAppTab('gallery'));
  document.querySelector('.app-tabs').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || appTabsLocked()) return;
    event.preventDefault();
    const tab = event.key === 'Home' ? 'booth' : event.key === 'End' ? 'gallery'
      : state.activeTab === 'booth' ? 'gallery' : 'booth';
    selectAppTab(tab);
    (tab === 'booth' ? boothTab : galleryTab).focus();
  });
  galleryRefresh.addEventListener('click', refreshGallery);
  galleryClose.addEventListener('click', () => galleryViewer.close());
  galleryPrevious.addEventListener('click', () => showGalleryItem(gallery.index - 1));
  galleryNext.addEventListener('click', () => showGalleryItem(gallery.index + 1));
  galleryViewer.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      const controls = [...galleryViewer.querySelectorAll('button:not(:disabled), a[href]')];
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      showGalleryItem(gallery.index + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  galleryViewer.addEventListener('click', (event) => {
    if (event.target !== galleryViewer) return;
    const rect = galleryViewer.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
      galleryViewer.close();
    }
  });
  galleryViewer.addEventListener('close', () => {
    for (const container of [galleryStripMedia, galleryGifMedia]) {
      container.querySelectorAll('img').forEach((img) => img.removeAttribute('src'));
      container.replaceChildren();
    }
    galleryQr.replaceChildren();
    galleryScroll.scrollTop = gallery.scrollTop;
    if (gallery.deferredItems) {
      renderGallery(gallery.deferredItems);
      gallery.deferredItems = null;
    }
    if (state.activeTab === 'gallery') {
      (gallery.opener?.isConnected ? gallery.opener : galleryRefresh).focus({ preventScroll: true });
      refreshGallery();
    }
    gallery.index = -1;
  });
  setInterval(refreshGallery, GALLERY_POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshGallery(); });
  refreshAppTabs();
}
