(() => {
  const form = document.getElementById('eventSetup');
  const { name, date, theme, accent, art, paperColor, frame, showName } = form.elements;
  const showNameNote = document.getElementById('showNameNote');
  const showNameHelp = showNameNote.textContent;
  // The saved choice, kept while an overlay makes the switch show off.
  let printName = showName.checked;
  const newEvent = document.getElementById('newEvent');
  const switchEvent = document.getElementById('switchEvent');
  const status = document.getElementById('setupStatus');
  const heading = document.getElementById('eventName');
  const reloadAdvice = 'Reload to check the current event.';
  const styles = document.getElementById('colourStyles');
  const swatches = document.getElementById('accentChoices');
  const hint = document.getElementById('setupHint');
  let draft;
  let locked = false;
  const { base, baseSlug, artwork: savedArtwork, size } = JSON.parse(document.getElementById('setupData').textContent);
  const previewImage = document.getElementById('previewImage');
  const previewLayouts = document.getElementById('previewLayouts');
  const previewStatus = document.getElementById('previewStatus');

  // The booth's own strip code, loaded off screen, draws the preview.
  const renderer = document.createElement('iframe');
  renderer.className = 'strip-renderer';
  renderer.tabIndex = -1;
  renderer.setAttribute('aria-hidden', 'true');
  const rendererReady = new Promise((resolve) => renderer.addEventListener('load', () => resolve(renderer.contentWindow), { once: true }));
  renderer.src = '/strip-preview.html';
  document.body.append(renderer);

  // What Save will do to each image: a new one, null to remove it, or nothing.
  const chosen = {};
  const artRows = [...form.querySelectorAll('.art-row')];
  let saved = { ...savedArtwork };
  const reading = {};
  const copies = new Map();

  async function savedCopy(url) {
    if (!copies.has(url)) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`artwork fetch failed: ${response.status}`);
      copies.set(url, URL.createObjectURL(await response.blob()));
    }
    return copies.get(url);
  }

  // The image each role will have after saving, as a URL the preview can load.
  function artworkUrls() {
    const urls = {};
    for (const role of ['bg', 'fg']) {
      if (chosen[role]) urls[role] = chosen[role].url;
      else if (chosen[role] === undefined && !draft && saved[role]) urls[role] = `/admin/artwork/${form.dataset.current}/${saved[role]}`;
    }
    return urls;
  }

  function showArtwork() {
    const urls = artworkUrls();
    for (const row of artRows) row.querySelector('button').hidden = !urls[row.dataset.role];
  }

  function shapeNote(role, width, height) {
    const small = width < size.W || height < size.H
      ? ` Smaller than ${size.W} × ${size.H} px, so it will look soft.` : '';
    if (width * size.H === height * size.W) return `${width} × ${height} px.${small || ' Fits exactly.'}`;
    return `${width} × ${height} px, a different shape: ${role === 'bg' ? 'the edges are cropped' : 'it is stretched'}.${small} Check the preview.`;
  }

  function pendingNote(role) {
    if (chosen[role] === null) return 'Removed when you save.';
    return chosen[role]?.note ?? '';
  }

  function showNote(row) {
    const note = row.querySelector('.art-note');
    note.className = 'art-note';
    note.textContent = pendingNote(row.dataset.role);
  }

  function clearStatus() {
    if (!locked && !heading.hidden) status.textContent = '';
  }

  function forgetChoices() {
    for (const row of artRows) {
      URL.revokeObjectURL(chosen[row.dataset.role]?.url);
      delete chosen[row.dataset.role];
      delete reading[row.dataset.role];
      row.querySelector('input').value = '';
      showNote(row);
    }
    showArtwork();
  }

  for (const row of artRows) {
    const { role } = row.dataset;
    const input = row.querySelector('input');
    const note = row.querySelector('.art-note');
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) {
        delete reading[role];
        showNote(row);
        return;
      }
      reading[role] = file;
      note.className = 'art-note';
      note.textContent = 'Reading image…';
      try {
        const frame = await rendererReady;
        const blob = await frame.prepareArtwork(file, role, size);
        const { width, height } = await createImageBitmap(file);
        if (reading[role] !== file) return;
        URL.revokeObjectURL(chosen[role]?.url);
        chosen[role] = { blob, url: URL.createObjectURL(blob), note: `${file.name}: ${shapeNote(role, width, height)} Not saved yet.` };
        showNote(row);
        art.value = 'own';
        preview();
        showArtwork();
      } catch (err) {
        if (reading[role] !== file) return;
        input.value = '';
        clearStatus();
        note.className = 'art-note warning';
        note.textContent = [err.message, pendingNote(role)].filter(Boolean).join(' Still pending: ');
      } finally { if (reading[role] === file) delete reading[role]; }
    });
    row.querySelector('button').addEventListener('click', () => {
      delete reading[role];
      URL.revokeObjectURL(chosen[role]?.url);
      chosen[role] = !draft && saved[role] ? null : undefined;
      input.value = '';
      showNote(row);
      preview();
      showArtwork();
      input.focus();
    });
  }

  // Runs after the settings are saved, so a new event has somewhere to put it.
  async function saveArtwork(slug) {
    for (const row of artRows) {
      const { role } = row.dataset;
      const choice = chosen[role];
      if (choice === undefined || (choice && art.value !== 'own')) continue;
      const response = await fetch(`/admin/artwork/${slug}/${role}`, choice
        ? { method: 'PUT', headers: { 'Content-Type': choice.blob.type }, body: choice.blob }
        : { method: 'DELETE' });
      if (!response.ok) throw new Error((await response.json()).error);
      const old = `/admin/artwork/${slug}/${saved[role]}`;
      URL.revokeObjectURL(copies.get(old));
      copies.delete(old);
      saved[role] = (await response.json()).name;
      URL.revokeObjectURL(choice?.url);
      delete chosen[role];
      row.querySelector('input').value = '';
      showNote(row);
    }
  }

  let previewStyle = base.defaultStyle;
  let drawing = false;
  let stale = false;

  function previewInput() {
    const settings = formSettings();
    return {
      base,
      baseSlug,
      settings: {
        ...settings,
        slug: draft || !form.dataset.current ? 'new-event' : form.dataset.current,
        name: settings.name.trim() || 'Event name',
        artwork: artworkUrls(),
      },
    };
  }

  // One drawing at a time; a change made meanwhile draws again afterwards.
  async function drawPreview() {
    if (drawing) { stale = true; return; }
    drawing = true;
    try {
      const frame = await rendererReady;
      do {
        stale = false;
        try {
          const input = previewInput();
          const { artwork } = input.settings;
          await Promise.all(Object.entries(artwork).map(async ([role, url]) => {
            if (url.startsWith('/admin/')) artwork[role] = await savedCopy(url);
          }));
          const { jpg, styleId, overlayHasName, styles: layouts } = await frame.renderStripPreview(input, previewStyle);
          if (!stale) {
            previewStyle = styleId;
            showNameSwitch(overlayHasName);
          }
          URL.revokeObjectURL(previewImage.src);
          previewImage.src = URL.createObjectURL(jpg);
          previewImage.alt = `Strip preview: ${name.value.trim() || 'Event name'}, ${layouts.find((l) => l.id === styleId).label || 'one layout'}`;
          previewImage.hidden = false;
          showLayouts(layouts);
          previewStatus.textContent = '';
        } catch (err) {
          if (stale) continue;
          console.error('preview failed:', err);
          previewStatus.textContent = 'Couldn’t draw the preview. Reload this page.';
        }
      } while (stale);
    } finally { drawing = false; }
  }

  // Built from the event's layouts at load, so they don't wait for the preview.
  function showTemplates() {
    const list = document.getElementById('templateButtons');
    const layouts = base.styles ?? [];
    const several = layouts.length > 1;
    // One background serves every layout, so offer a guide showing them together.
    const choices = several ? [{ id: '', label: 'all layouts' }, ...layouts] : [{ id: '' }];
    if (several) document.getElementById('templateNote').textContent = 'One background serves every layout.';
    for (const choice of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = choice.id ? 'ghost' : '';
      button.textContent = several ? `Download template: ${choice.label || choice.id}` : 'Download template';
      button.addEventListener('click', () => downloadTemplate(choice.id));
      list.append(button);
    }
  }

  async function downloadTemplate(styleId) {
    try {
      const frame = await rendererReady;
      const url = URL.createObjectURL(await frame.renderArtworkGuide(previewInput(), styleId));
      const link = document.createElement('a');
      link.href = url;
      link.download = `strip-template-${styleId || 'all'}-${size.W}x${size.H}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) { document.getElementById('templateNote').textContent = err.message; }
  }

  function showLayouts(layouts) {
    if (layouts.length > 1 && !previewLayouts.children.length) {
      for (const layout of layouts) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ghost';
        button.value = layout.id;
        button.textContent = layout.label;
        button.addEventListener('click', () => { previewStyle = button.value; drawPreview(); });
        previewLayouts.append(button);
      }
    }
    for (const button of previewLayouts.children) button.setAttribute('aria-pressed', String(button.value === previewStyle));
  }

  function formSettings() {
    return { ...Object.fromEntries(new FormData(form)), paperColor: paperColor.value, showName: printName };
  }

  function setPrintName(value) {
    printName = value;
    showName.checked = value;
  }

  function showNameSwitch(overlayHasName) {
    showName.disabled = overlayHasName;
    showName.checked = !overlayHasName && printName;
    showNameNote.textContent = overlayHasName
      ? 'The overlay draws the title, so the booth doesn’t print the name.' : showNameHelp;
  }

  function preview() {
    paperColor.disabled = art.value === 'folder';
    clearStatus();
    hint.hidden = false;
    hint.textContent = draft
      ? 'Creating an event starts a separate gallery. You can switch back later.'
      : paperColor.disabled ? 'Choose a colour style to replace the strip artwork with solid paper.'
        : 'Reload the booth after saving to see your changes.';
    for (const button of swatches.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.value === accent.value));
    }
    for (const button of styles.children) {
      const preset = PublicBooth.PRESETS.find(p => p.id === button.value);
      const selected = art.value !== 'folder' && frame.value === preset.frame
        && paperColor.value === preset.paperColor && accent.value === preset.accent;
      button.setAttribute('aria-pressed', String(selected));
    }
    drawPreview();
  }

  function useStyle(preset) {
    accent.value = preset.accent;
    paperColor.value = preset.paperColor;
    frame.value = preset.frame;
    if (art.value !== 'own') art.value = 'paper';
    preview();
  }

  for (const preset of PublicBooth.PRESETS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.value = preset.id;
    button.className = 'ghost';
    button.style.setProperty('--paper', preset.paperColor);
    button.style.setProperty('--ink', preset.accent);
    button.textContent = preset.name;
    button.addEventListener('click', () => useStyle(preset));
    styles.append(button);
  }
  for (const { hex, name } of PublicBooth.ACCENT_SWATCHES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = name;
    button.value = hex;
    button.setAttribute('aria-label', name);
    button.style.setProperty('--ink', hex);
    button.addEventListener('click', () => { accent.value = hex; preview(); });
    swatches.insertBefore(button, accent);
  }

  newEvent.addEventListener('click', () => {
    const creating = !draft;
    if (switchEvent) switchEvent.hidden = creating;
    document.getElementById('setupTitle').textContent = creating ? 'New event' : 'Event setup';
    newEvent.textContent = creating ? 'Cancel' : 'New event';
    form.querySelector('button[type="submit"]').textContent = creating ? 'Create event' : 'Save changes';
    if (creating) {
      draft = formSettings();
      forgetChoices();
      art.value = 'paper';
      theme.value = 'dark';
      setPrintName(true);
      name.value = '';
      const now = new Date();
      date.value = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      useStyle(PublicBooth.PRESETS[0]);
      name.focus();
    } else {
      const { showName: printed, ...fields } = draft;
      for (const [key, value] of Object.entries(fields)) form.elements[key].value = value;
      setPrintName(printed);
      draft = null;
      forgetChoices();
      preview();
    }
  });

  const access = 'organiser' in form.dataset ? document.getElementById('eventAccess') : null;
  const linkStatus = access && document.getElementById('linkStatus');
  const replaceLink = access && document.getElementById('replaceLink');
  const recordsEvent = form.dataset.current;

  function showSavedEvent({ slug, name, link, code }) {
    form.dataset.current = slug;
    heading.textContent = name;
    document.title = `Admin — ${name}`;
    heading.hidden = false;
    if (!access) return;
    document.getElementById('eventLink').value = link;
    linkStatus.textContent = '';
    document.getElementById('boothName').textContent = name;
    document.getElementById('boothCode').textContent = code;
    document.getElementById('eventQr').setAttribute('aria-label', `Scan to join ${name}`);
    drawEventQr();
    access.hidden = false;
  }

  async function save(data) {
    if (locked) return;
    const { action } = data;
    const replacing = action === 'replaceLink';
    if (!replacing && Object.keys(reading).length) {
      status.className = 'warning';
      status.textContent = 'Still reading your image. Try again in a moment.';
      if (heading.hidden) status.textContent += ` ${reloadAdvice}`;
      return;
    }
    data.current = form.dataset.current;
    locked = true;
    const controls = document.querySelectorAll('.event-setup button, .event-setup input[type="file"]');
    controls.forEach(control => { control.disabled = true; });
    const records = document.getElementById('eventRecords');
    const previousTitle = document.title;
    const visibility = new Map();
    for (const panel of [heading, records, access].filter(Boolean)) {
      visibility.set(panel, panel.hidden);
      panel.hidden = true;
    }
    document.title = 'Admin';
    const reloadHint = visibility.get(heading) ? ` ${reloadAdvice}` : '';

    function report(message, warning = false) {
      status.className = warning ? 'warning' : '';
      status.textContent = message;
      if (replacing) status.scrollIntoView({ block: 'nearest' });
    }

    report(replacing ? 'Replacing link…' : `Saving…${reloadHint}`);
    try {
      let response, result;
      try {
        response = await fetch(form.action, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
        });
        if (response.status >= 500) throw new Error();
        if (response.status !== 401) result = await response.json();
      } catch {
        locked = false;
        report(replacing
          ? 'Couldn’t confirm the link replacement. Reload to check the link.'
          : 'Couldn’t confirm the save. Try again or reload to check the current event.', true);
        return;
      }
      if (response.status === 401) {
        location.assign('/admin/login');
        return;
      }
      if (!response.ok) {
        if (result.stale) {
          report(result.error, true);
          return;
        }
        document.title = previousTitle;
        for (const [panel, hidden] of visibility) panel.hidden = hidden;
        locked = false;
        if (replacing) {
          status.textContent = '';
          linkStatus.textContent = `Link wasn’t replaced. ${result.error}`;
          replaceLink.focus();
        } else {
          report(result.error + reloadHint, true);
        }
        return;
      }
      if (action === 'create' || action === 'edit') {
        if (action === 'create') saved = {};
        try { await saveArtwork(result.slug); }
        catch (err) {
          if (action === 'create') {
            draft = null;
            document.getElementById('setupTitle').textContent = 'Event setup';
            form.querySelector('button[type="submit"]').textContent = 'Save changes';
            newEvent.hidden = true;
            if (switchEvent) switchEvent.hidden = true;
          } else {
            records.hidden = result.slug !== recordsEvent;
          }
          showSavedEvent(result);
          showArtwork();
          preview();
          status.className = 'warning';
          hint.hidden = true;
          const outcome = action === 'create' ? 'Event created' : 'Changes saved';
          status.textContent = `${outcome}, but the artwork didn’t upload. ${err.message} Select Save changes to retry.`;
          locked = false;
          return;
        }
      }
      location.replace('/admin?saved=' + action);
    } catch {
      report(replacing
        ? 'Couldn’t confirm the link replacement. Reload to check the link.'
        : 'Couldn’t confirm the save. Reload to check the current event.', true);
    } finally {
      if (!locked) controls.forEach(control => { control.disabled = false; });
    }
  }

  // Runs before the form's listener, so the redraw sees the new choice.
  showName.addEventListener('input', () => { printName = showName.checked; });
  // File inputs have their own handler, which redraws once the image is read.
  form.addEventListener('input', (event) => { if (event.target.type !== 'file') preview(); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    return save({ action: draft ? 'create' : 'edit', ...formSettings() });
  });
  switchEvent?.addEventListener('submit', (event) => {
    event.preventDefault();
    return save({ action: 'switch', target: switchEvent.elements.target.value });
  });
  replaceLink?.addEventListener('click', () => {
    if (access.hidden || !confirm('Replace this event link? The old link and QR code will stop working. Devices that used them will be signed out.')) return;
    return save({ action: 'replaceLink' });
  });
  showTemplates();
  preview();
  showArtwork();
  // A Google organiser with no events yet can only create one.
  if (!form.dataset.current) {
    newEvent.click();
    newEvent.hidden = true;
  }
  const done = new URLSearchParams(location.search).get('saved');
  if (done) {
    hint.hidden = true;
    // An organiser's events are all live; switching only changes this page.
    if (done === 'replaceLink' && linkStatus) linkStatus.textContent = 'Link replaced. Share the new link or QR code.';
    else status.textContent = done === 'edit' ? 'Changes saved. Reload the booth to apply them.'
      : !('organiser' in form.dataset) ? 'Event is live. Sign in again on the booth device to start taking photos.'
      : done === 'switch' ? 'Showing this event. Booths already signed in keep running.'
      : 'Event created. Share the event link or QR code with your guests.';
    history.replaceState(null, '', '/admin');
  }
})();
