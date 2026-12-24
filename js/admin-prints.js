(async () => {
  const status = document.getElementById('localPrintStatus');
  const list = document.getElementById('localPrintList');
  try {
    const jobs = await new BoothDelivery.IndexedDBStore().list();
    const slug = document.getElementById('eventSetup').dataset.current;
    const pending = jobs.filter(BoothDelivery.pendingPrint);
    const prints = pending.filter(job => job.eventSlug === slug)
      .sort((a, b) => b.createdAt - a.createdAt);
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
    status.textContent = prints.length || !pending.length ? ''
      : 'No pending print files for this event. Switch to the event that took the photos to see its prints.';
    // The section stays hidden unless there is something to recover.
    if (pending.length) document.getElementById('localPrints').hidden = false;
  } catch {
    document.getElementById('localPrints').hidden = false;
    status.textContent = 'Could not read local photo storage. Keep the booth tab open and retry delivery.';
  }
})();
