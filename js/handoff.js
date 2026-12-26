// ============ Guest handoff and durable delivery ============
let deliveryOutbox;
let boothSignedOut = false;
const PHONE_LAYOUT = '(max-width: 700px), (max-height: 500px)';
const deliveryQueueBtn = document.getElementById('deliveryQueueBtn');
const deliveryQueueDialog = document.getElementById('deliveryQueueDialog');
const deliveryQueueList = document.getElementById('deliveryQueueList');
const boothSignInLink = document.getElementById('boothSignInLink');
const captureRejoin = document.getElementById('captureRejoin');
const savedLocallyBtn = document.getElementById('savedLocallyBtn');

function showBoothSignIn() {
  boothSignedOut = true;
  renderDeliveryQueue();
}

async function checkBoothSession() {
  const privacyLink = document.querySelector('.privacy-link');
  try {
    await BoothDelivery.transport.json('/api/session', 'GET', undefined, EVENT.slug);
  } catch (err) {
    if (err.status === 401) showBoothSignIn();
    privacyLink.hidden = !boothSignedOut && err.status !== 503;
    return;
  }
  privacyLink.hidden = true;
  boothSignedOut = false;
  await deliveryOutbox.unblock();
  renderDeliveryQueue();
}

async function initDelivery() {
  deliveryOutbox = new BoothDelivery.Outbox({
    eventSlug: EVENT.slug, currentKey: () => state.sessionToken,
    onChange: (job) => { renderDeliveryQueue(); if (job) updateDeliveryResult(job); },
  });
  deliveryQueueBtn.addEventListener('click', () => { deliveryQueueDialog.showModal(); renderDeliveryQueue(); });
  document.getElementById('deliveryQueueClose').addEventListener('click', () => deliveryQueueDialog.close());
  void checkBoothSession();
  await deliveryOutbox.init();
  document.getElementById('deliveryRetryBtn').addEventListener('click', () => deliveryOutbox.retry());
  savedLocallyBtn.addEventListener('click', () => {
    state.canDismiss = true;
    resetSession();
  });
  const resume = () => {
    if (document.hidden) return;
    void deliveryOutbox.retry(false);
    void checkBoothSession();
    renderDeliveryQueue();
    if (state.currentDelivery) updateDeliveryResult(state.currentDelivery);
  };
  window.addEventListener('online', resume);
  window.addEventListener('offline', resume);
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', resume);
  matchMedia(PHONE_LAYOUT).addEventListener('change', () => {
    if (state.currentDelivery) updateDeliveryResult(state.currentDelivery);
  });
  // Persistence is best effort; quota failures still keep files in memory.
  navigator.storage?.persist?.().catch(() => {});
}

function saveDeliveryBlob(blob, filename) {
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function renderDeliveryQueue() {
  if (!deliveryOutbox) return;
  const jobs = [...deliveryOutbox.jobs.values()].filter(job => job.eventSlug === EVENT.slug);
  const needsSignIn = boothSignedOut || jobs.some(job =>
    job.errors.strip?.status === 401 || job.errors.extras?.status === 401);
  deliveryQueueBtn.hidden = !needsSignIn && !jobs.length && !deliveryOutbox.storageError;
  deliveryQueueBtn.textContent = needsSignIn ? 'Booth signed out' : jobs.length ? `${jobs.length} delivery pending` : 'Photo storage unavailable';
  boothSignInLink.hidden = !needsSignIn;
  if (captureRejoin) captureRejoin.hidden = !needsSignIn;
  let status = deliveryOutbox.storageError
    ? 'Local storage is unavailable. Keep this page open until your photos upload.'
    : needsSignIn ? 'Open your event link again, or sign in on the booth device.'
    : 'Photos stay on this device until delivery finishes. Keep the booth open to retry automatically.';
  const prints = jobs.filter(BoothDelivery.pendingPrint);
  if (prints.some((job) => job.durableStrip)) status += ' Organisers can recover saved prints from the admin page in this browser.';
  if (prints.some((job) => !job.durableStrip)) status += ' Some prints are only in this tab. Keep it open and retry delivery.';
  document.getElementById('deliveryQueueStatus').textContent = status;
  // Do not replace buttons under a finger or keyboard focus on every progress tick.
  if (!deliveryQueueDialog.open) return;
  const existing = new Map([...deliveryQueueList.children].map((row) => [row.dataset.key, row]));
  for (const job of jobs) {
    let row = existing.get(job.key);
    if (!row) {
      row = document.createElement('section'); row.dataset.key = job.key;
      row.innerHTML = '<h3></h3><p></p><div class="delivery-file-actions"></div>';
      deliveryQueueList.append(row);
    }
    row.querySelector('h3').textContent = `${new Date(job.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${job.eventSlug}`;
    row.querySelector('p').textContent = job.storageError ? 'Local storage failed. Keep this page open. You can save the guest copies here.'
      : job.failedGif ? 'The replay could not upload. Save it here.'
      : job.errors.strip?.message || job.errors.extras?.message || (job.sent.strip ? 'Photo delivered. Uploads pending.' : 'Waiting to upload.');
    const actions = row.querySelector('div');
    for (const [kind, label, filename] of [['strip', 'Save strip', 'strip.jpg'], ['gif', 'Save GIF', 'replay.gif']]) {
      if (!job.blobs[kind] || actions.querySelector(`[data-kind="${kind}"]`)) continue;
      const button = document.createElement('button'); button.className = 'ghost'; button.dataset.kind = kind;
      button.textContent = label;
      button.addEventListener('click', () => saveDeliveryBlob(job.blobs[kind], `${job.eventSlug}-${job.key}-${filename}`));
      actions.append(button);
    }
    existing.delete(job.key);
  }
  for (const row of existing.values()) row.remove();
}

function renderQr(url) {
  if (handoffUrlText.textContent === url) return;
  qrCanvas.innerHTML = '';
  new QRCode(qrCanvas, { text: url, width: 480, height: 480, colorDark: '#15111f', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.Q });
  qrCanvas.classList.add('qr-ready');
  handoffUrlText.textContent = url;
}

async function finalizeSession(gifPromise, token, gifExpected) {
  state.isFinalizing = true;
  state.canDismiss = false;
  doneBtn.disabled = true;
  refreshStartBtn(); refreshAppTabs();
  resultTitle.textContent = 'Printing your strip…';
  resultTitle.tabIndex = -1;
  resultNote.textContent = 'Your photo link will appear here as soon as it is ready.';
  handoffStatus.textContent = 'Saving your photos…';
  handoffUrlText.textContent = '';
  resultFallback.hidden = true;
  savedLocallyBtn.hidden = true;
  handoffSection.classList.add('visible');
  document.querySelector('.app').inert = true;
  resultTitle.focus();
  Object.assign(printer, { uploaded: 0, done: false });
  if (gifExpected) {
    gifOutput.classList.add('visible');
    encodingState.classList.add('active');
    gifPreview.style.display = 'none';
    encodingText.textContent = 'Preparing GIF…';
    progressFill.style.width = '0%';
  }
  try {
    const { jpg, thumb, print } = await composeStrip({ guestCopy: true });
    if (!jpg || !thumb) throw new Error('Photo composition failed.');
    showResultStrip(jpg);
    const job = await deliveryOutbox.add({ key: token, eventSlug: EVENT.slug, strip: jpg, thumb, print, gifExpected });
    state.currentDelivery = job;
    state.isFinalizing = false;
    updateDeliveryResult(job);
    // Ownership transfers to the job. Reset/Done cannot cancel this work.
    void gifPromise.then(async (blob) => {
      if (gifExpected) await deliveryOutbox.setGif(job, blob);
      updateDeliveryResult(job);
    }).catch(async (err) => {
      console.error('Replay delivery failed:', err);
      if (gifExpected) await deliveryOutbox.setGif(job, null);
    });
  } catch (err) {
    console.error('Preparing strip failed:', err);
    state.isFinalizing = false;
    resultTitle.textContent = 'Couldn’t prepare your strip.';
    resultNote.textContent = 'Your original photos are still here. Save them before continuing.';
    handoffStatus.textContent = '';
    resultFallback.hidden = false;
    downloadBtn.textContent = 'Save photos';
    downloadGifBtn.hidden = true;
    savedLocallyBtn.hidden = false;
  }
  refreshAppTabs(); refreshStartBtn();
}

function updateDeliveryResult(job) {
  if (job.key !== state.sessionToken || state.currentDelivery !== job) return;
  state.canDismiss = job.durableStrip || job.sent.strip;
  doneBtn.disabled = !state.canDismiss;
  savedLocallyBtn.hidden = state.canDismiss;
  downloadBtn.textContent = 'Save strip';
  printer.uploaded = job.sent.strip ? 1 : (job.progress || 0);
  const queued = navigator.onLine === false || !!job.errors.strip;
  if (job.sent.strip) {
    renderQr(`${location.origin}/s/${job.remoteId}`);
    const phone = matchMedia(PHONE_LAYOUT).matches;
    resultTitle.textContent = phone ? 'Save your photos' : 'Scan to save';
    handoffStatus.textContent = phone ? 'Scan to save on another device.' : 'Open your phone camera and point it at the code.';
    resultFallback.hidden = !phone && job.errors.extras?.status !== 507;
    finishPrint();
    if (!job.qrShown) { job.qrShown = true; scheduleAutoReset(); }
  } else {
    resultTitle.textContent = job.durableStrip ? (queued ? 'Saved on this device' : 'Printing your strip…') : 'Save your files';
    handoffStatus.textContent = !job.durableStrip
      ? 'Local storage is unavailable. Keep the booth open until the upload finishes. You can save your photos here.'
      : job.errors.strip?.status === 401 ? 'Booth signed out. Open your event link again, or sign in on the booth device.'
      : job.errors.strip?.permanent ? 'Delivery needs attention. Open Photo delivery to retry or save your photos.'
      : job.errors.strip?.status === 507 ? `${job.errors.strip.message} Save your photos here.`
      : queued ? 'Your photos will appear in Gallery when the connection returns.' : 'Your QR code will appear when the strip uploads.';
    resultFallback.hidden = job.durableStrip && !queued;
    if (queued && job.durableStrip) {
      finishPrint();
      if (!job.waitShown) { job.waitShown = true; scheduleAutoReset(); }
    }
  }
  if (job.blobs.gif) {
    if (state.gifBlob !== job.blobs.gif) {
      state.gifBlob = job.blobs.gif;
      if (state.gifBlobUrl) URL.revokeObjectURL(state.gifBlobUrl);
      state.gifBlobUrl = URL.createObjectURL(job.blobs.gif);
      gifPreview.src = state.gifBlobUrl;
    }
    gifPreview.style.display = 'block'; encodingState.classList.remove('active');
    downloadGifBtn.hidden = false; downloadGifBtn.disabled = false;
    resultNote.textContent = !job.sent.strip ? ''
      : job.errors.extras?.status === 507 && !job.sent.gif ? 'Storage limit reached. Save your GIF here.'
      : job.sent.gif ? 'Your GIF is ready.'
      : job.failedGif ? 'Replay upload failed. Your photo link still works.'
      : 'Your GIF will appear on the same link when its upload finishes.';
  } else {
    downloadGifBtn.hidden = true;
    resultNote.textContent = job.gifState === 'unavailable' ? 'GIF replay is unavailable.' : job.gifExpected ? 'Your GIF is still being prepared.' : '';
    if (job.gifState === 'unavailable') {
      encodingState.classList.remove('active'); gifOutput.classList.remove('visible');
    }
  }
}

handoffSection.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab') return;
  const controls = [...handoffSection.querySelectorAll('button:not(:disabled), a[href]')].filter((el) => el.getClientRects().length);
  if (!controls.length) { event.preventDefault(); return; }
  const first = controls[0], last = controls[controls.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === resultTitle)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
