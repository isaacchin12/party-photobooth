(async () => {
  const status = document.getElementById('localPrintStatus');
  const list = document.getElementById('localPrintList');
  try {
    const jobs = await new BoothDelivery.IndexedDBStore().list();
    const prints = jobs.filter(BoothDelivery.pendingPrint).sort((a, b) => b.createdAt - a.createdAt);
    for (const job of prints) {
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.className = 'touch-link';
      link.href = URL.createObjectURL(job.blobs.print);
      link.download = `${job.eventSlug}-${job.key}-print.jpg`;
      link.textContent = `Save print · ${job.eventSlug} · ${new Date(job.createdAt).toLocaleString()}`;
      row.append(link);
      list.append(row);
    }
    status.textContent = prints.length ? '' : 'No pending print files are saved in this browser.';
  } catch {
    status.textContent = 'Could not read local photo storage. Keep the booth tab open and retry delivery.';
  }
})();
