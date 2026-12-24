function drawEventQr() {
  const qr = document.getElementById('eventQr');
  qr.replaceChildren();
  const text = document.getElementById('eventLink').value;
  if (!text) return;
  new QRCode(qr, { text, width: 360, height: 360, correctLevel: QRCode.CorrectLevel.M });
  qr.removeAttribute('title');
}

(() => {
  const panel = document.getElementById('eventAccess');
  const link = document.getElementById('eventLink');
  const status = document.getElementById('linkStatus');
  document.getElementById('copyLink').addEventListener('click', async () => {
    if (panel.hidden) return;
    try {
      await navigator.clipboard.writeText(link.value);
      status.textContent = 'Link copied.';
    } catch {
      link.select();
      status.textContent = 'Copy the selected link.';
    }
  });
  drawEventQr();
})();
