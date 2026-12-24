// Durable, session-owned delivery. No DOM or current-camera state belongs here.
// The injectable store/transport also let tests exercise failures without a camera.
(() => {
  const extraFiles = { gif: 'replay.gif', thumb: 'thumb.jpg', print: 'print.jpg' };

  function pendingPrint(job) {
    return !!job.blobs.print && !job.sent.print;
  }

  class IndexedDBStore {
    async open() {
      if (!this.opening) this.opening = new Promise((resolve, reject) => {
        const request = indexedDB.open('photobooth-delivery', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('jobs', { keyPath: 'key' });
        request.onsuccess = () => {
          request.result.onversionchange = () => request.result.close();
          resolve(request.result);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('Local photo storage is busy in another tab.'));
      });
      return this.opening;
    }
    async transaction(mode, action) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('jobs', mode);
        const request = action(tx.objectStore('jobs'));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = tx.onerror = () => reject(tx.error || new Error('Local photo storage failed.'));
      });
    }
    list() { return this.transaction('readonly', (store) => store.getAll()); }
    put(job) { return this.transaction('readwrite', (store) => store.put(job)); }
    remove(key) { return this.transaction('readwrite', (store) => store.delete(key)); }
  }

  // detail is the server's own message, shown for limits it names (507).
  function httpError(status, retryAfter, detail) {
    const messages = {
      401: 'Booth signed out. Open your event link again, or sign in on the booth device.',
      409: 'Waiting for the original event to be active.',
      410: 'This guest link expired. Save the photos from this device.',
      503: 'Booth uploads are disabled.',
      507: 'The server has reached its photo storage or pending delivery limit.',
    };
    const err = new Error((status === 507 && detail) || messages[status] || `Delivery failed (${status}).`);
    err.status = status;
    err.permanent = status >= 400 && status < 500 && ![408, 429].includes(status);
    const seconds = Number(retryAfter);
    err.retryAfter = retryAfter ? Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now()) : 0;
    return err;
  }

  const transport = {
    async json(url, method, body, slug, token) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const headers = { 'Content-Type': 'application/json', 'X-Event-Slug': slug };
      if (token) headers.Authorization = `Bearer ${token}`;
      try {
        const response = await fetch(url, {
          method, headers,
          body: JSON.stringify(body), signal: controller.signal,
        });
        if (!response.ok) {
          const detail = await response.json().then((body) => body.error, () => '');
          throw httpError(response.status, response.headers.get('Retry-After'), detail);
        }
        return await response.json();
      } finally { clearTimeout(timeout); }
    },
    create(job) {
      return this.json('/api/session', 'POST', {
        clientSessionId: job.key, eventSlug: job.eventSlug, gifExpected: job.gifExpected,
        createdAt: job.createdAt, remoteId: job.remoteId || undefined,
      }, job.eventSlug);
    },
    unavailable(job) {
      return this.json(`/api/session/${job.remoteId}/status`, 'PATCH', { gif: 'unavailable' }, job.eventSlug, job.writeToken);
    },
    upload(job, filename, blob, progress) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        let idle;
        const touch = () => {
          clearTimeout(idle);
          idle = setTimeout(() => xhr.abort(), 30000);
        };
        const finish = (err) => { clearTimeout(idle); err ? reject(err) : resolve(); };
        xhr.open('PUT', `/api/session/${job.remoteId}/${filename}`);
        xhr.timeout = 300000;
        xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
        xhr.setRequestHeader('X-Event-Slug', job.eventSlug);
        xhr.setRequestHeader('Authorization', `Bearer ${job.writeToken}`);
        xhr.upload.onprogress = (e) => { touch(); if (e.lengthComputable) progress(e.loaded / e.total); };
        xhr.onprogress = touch;
        const detail = () => { try { return JSON.parse(xhr.responseText).error; } catch { return ''; } };
        xhr.onload = () => finish(xhr.status >= 200 && xhr.status < 300 ? null : httpError(xhr.status, xhr.getResponseHeader('Retry-After'), detail()));
        xhr.onerror = xhr.ontimeout = xhr.onabort = () => finish(new Error('Connection interrupted. Retrying automatically.'));
        touch();
        xhr.send(blob);
      });
    },
  };

  class Outbox {
    constructor({ store = new IndexedDBStore(), network = transport, eventSlug, onChange = () => {},
      online = () => navigator.onLine !== false, now = () => Date.now(), currentKey = () => null } = {}) {
      Object.assign(this, { store, network, eventSlug, onChange, online, now, currentKey });
      this.jobs = new Map();
      this.writes = new Map();
      this.busy = { strip: false, extras: false };
      this.timer = null;
      this.closed = false;
      this.storageError = '';
    }
    emit(job) { this.onChange(job); }
    async init() {
      try {
        for (const job of await this.store.list()) {
          if (job.eventSlug !== this.eventSlug) continue;
          // Frames exist only in the departed tab. Completed GIF blobs survive.
          if (job.gifState === 'encoding') job.gifState = job.blobs.gif ? 'pending' : 'unavailable';
          job.durableStrip = true;
          job.durableGif = !!job.blobs.gif;
          this.clearAccessErrors(job);
          this.jobs.set(job.key, job);
          await this.save(job);
        }
      } catch (err) { this.storageError = err.message; }
      this.emit();
      this.wake();
    }
    clearAccessErrors(job) {
      const lanes = ['strip', 'extras'].filter((lane) => [401, 409].includes(job.errors[lane]?.status));
      for (const lane of lanes) { delete job.errors[lane]; job.nextAt[lane] = 0; }
      return lanes.length > 0;
    }
    async unblock() {
      for (const job of this.jobs.values()) {
        if (!this.clearAccessErrors(job)) continue;
        await this.save(job);
        this.emit(job);
      }
      this.wake();
    }
    async save(job) {
      // Serialise snapshots per job: an early strip acknowledgement must not
      // overwrite a GIF that finished while the IDB transaction was pending.
      const snapshot = structuredClone(job);
      const previous = this.writes.get(job.key) || Promise.resolve();
      const pending = previous.catch(() => {}).then(() => this.store.put(snapshot));
      this.writes.set(job.key, pending);
      try {
        await pending;
        job.durableStrip = true;
        if (snapshot.blobs.gif && snapshot.gifState === job.gifState) job.durableGif = true;
        job.storageError = '';
        return true;
      } catch (err) { job.storageError = err.message; return false; }
      finally { if (this.writes.get(job.key) === pending) this.writes.delete(job.key); }
    }
    async add({ key, eventSlug, strip, thumb, print, gifExpected }) {
      const job = {
        key, eventSlug, createdAt: this.now(), remoteId: null, gifExpected,
        gifState: gifExpected ? 'encoding' : 'not_requested',
        blobs: { strip, thumb, print, gif: null }, sent: { strip: false, thumb: !thumb, print: false, gif: false, status: false },
        attempts: { strip: 0, extras: 0 }, nextAt: { strip: 0, extras: 0 }, errors: {},
        durableStrip: false, durableGif: false, storageError: '',
      };
      this.jobs.set(key, job);
      await this.save(job);
      this.emit(job);
      this.wake();
      return job;
    }
    async setGif(job, blob) {
      job.blobs.gif = blob;
      job.gifState = blob ? 'pending' : 'unavailable';
      job.durableGif = false;
      await this.save(job);
      this.emit(job);
      this.wake();
    }
    hasUnsavedFiles() {
      return [...this.jobs.values()].some((job) => ((!job.sent.strip || pendingPrint(job)) && !job.durableStrip)
        || (job.blobs.gif && !job.sent.gif && !job.durableGif));
    }
    pending(job, lane) {
      if (lane === 'strip') return !job.sent.strip;
      return job.sent.strip && (!job.sent.thumb || (job.gifState !== 'encoding' && pendingPrint(job)) || (job.gifState === 'pending' && !job.sent.gif)
        || (job.gifState === 'unavailable' && !job.sent.status));
    }
    complete(job) {
      return job.sent.strip && job.sent.thumb && !pendingPrint(job) && (job.gifState === 'not_requested' || job.sent.gif
        || (job.gifState === 'unavailable' && job.sent.status));
    }
    async retry(includePermanent = true) {
      for (const job of this.jobs.values()) {
        if (includePermanent && job.failedGif && job.blobs.gif) { job.failedGif = false; job.gifState = 'pending'; job.sent.status = false; }
        for (const lane of ['strip', 'extras']) {
          if (!includePermanent && job.errors[lane]?.permanent) continue;
          job.nextAt[lane] = Math.max(this.now(), job.errors[lane]?.retryAfterUntil || 0);
          if (job.nextAt[lane] <= this.now()) delete job.errors[lane];
          if (includePermanent) job.attempts[lane] = 0;
        }
        await this.save(job);
        this.emit(job);
      }
      this.wake();
    }
    wake() {
      if (this.closed) return;
      clearTimeout(this.timer);
      this.timer = null;
      if (!this.online()) { this.emit(); return; }
      for (const lane of ['strip', 'extras']) {
        if (this.busy[lane]) continue;
        const candidates = [...this.jobs.values()].filter((job) => job.eventSlug === this.eventSlug
          && this.pending(job, lane) && !job.errors[lane]?.permanent);
        candidates.sort((a, b) => Number(b.key === this.currentKey()) - Number(a.key === this.currentKey()) || a.createdAt - b.createdAt);
        const job = candidates.find((candidate) => candidate.nextAt[lane] <= this.now());
        if (job) {
          this.busy[lane] = true;
          void this.run(job, lane).finally(() => { this.busy[lane] = false; this.wake(); });
        }
      }
      const next = [...this.jobs.values()].flatMap((job) => ['strip', 'extras'].filter((lane) =>
        !this.busy[lane] && job.eventSlug === this.eventSlug && this.pending(job, lane)
        && !job.errors[lane]?.permanent).map((lane) => job.nextAt[lane]));
      if (next.length) this.timer = setTimeout(() => this.wake(), Math.max(50, Math.min(...next) - this.now()));
    }
    async run(job, lane) {
      let artifact;
      try {
        if (!job.writeToken) {
          const { id, writeToken } = await this.network.create(job);
          job.remoteId = id;
          job.writeToken = writeToken;
          await this.save(job);
        }
        if (lane === 'strip') {
          artifact = 'strip';
          await this.network.upload(job, 'strip.jpg', job.blobs.strip, (progress) => { job.progress = progress; this.emit(job); });
          job.sent.strip = true;
        } else if (job.gifState === 'unavailable' && !job.sent.status) {
          await this.network.unavailable(job);
          job.sent.status = true;
        } else {
          artifact = job.gifState === 'pending' && !job.sent.gif ? 'gif' : !job.sent.thumb ? 'thumb' : 'print';
          await this.network.upload(job, extraFiles[artifact], job.blobs[artifact], () => {});
          job.sent[artifact] = true;
          if (artifact === 'gif') job.gifState = 'ready';
        }
        delete job.errors[lane];
        job.attempts[lane] = 0;
        job.nextAt[lane] = 0;
      } catch (err) {
        if (err.status === 401) {
          job.writeToken = undefined;
          err.permanent = false;
        }
        job.errors[lane] = { message: err.message, permanent: !!err.permanent, status: err.status, retryAfterUntil: this.now() + (err.retryAfter || 0) };
        const attempt = ++job.attempts[lane];
        job.nextAt[lane] = this.now() + Math.max(err.retryAfter || 0, Math.min(60000, 1000 * 2 ** Math.min(attempt - 1, 6)));
        if (err.permanent && artifact === 'gif') {
          job.gifState = 'unavailable';
          job.failedGif = true; // Keep the original blob for local recovery.
          delete job.errors[lane];
        }
        if (err.permanent && artifact === 'thumb') {
          job.sent.thumb = true; // Decorative thumbnail; the full strip is safe.
          delete job.errors[lane];
        }
      }
      await this.save(job);
      if (this.complete(job) && !job.failedGif) {
        try {
          await this.store.remove(job.key);
          this.jobs.delete(job.key);
        } catch (err) { job.storageError = err.message; }
      }
      this.emit(job);
    }
    close() { this.closed = true; clearTimeout(this.timer); }
  }
  globalThis.BoothDelivery = { Outbox, IndexedDBStore, transport, httpError, pendingPrint };
})();
