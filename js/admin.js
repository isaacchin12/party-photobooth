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
  const savedStatus = document.getElementById('savedStatus');
  const reauth = document.getElementById('setupReauth');
  const checkSignIn = document.getElementById('setupCheckSignIn');
  const retry = document.getElementById('setupRetry');
  const heading = document.getElementById('eventName');
  const boothLogin = document.getElementById('boothLogin');
  if (boothLogin?.textContent?.startsWith('/')) boothLogin.textContent = boothLogin.href;
  const reloadAdvice = 'Reload to check the current event.';
  const styles = document.getElementById('colourStyles');
  const swatches = document.getElementById('accentChoices');
  const hint = document.getElementById('setupHint');
  let draft;
  let locked = false;
  let retrySave;
  let pendingAction;
  let savedSettings;
  const { base, baseSlug, artwork: savedArtwork, maxDesigns, size } = JSON.parse(document.getElementById('setupData').textContent);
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
  const sizeGroups = [...form.querySelectorAll('.art-group')];
  const templateButtons = [...form.querySelectorAll('.art-template')];
  let saved = { ...savedArtwork };
  const removedDesigns = new Map();
  const reading = {};
  const copies = new Map();
  const demoCache = new Map();
  const demoSize = document.getElementById('artDemoSize');
  const demoImgs = {
    bg: document.getElementById('demoBg'),
    photos: document.getElementById('demoPhotos'),
    fg: document.getElementById('demoFg'),
    strip: document.getElementById('demoStrip'),
  };

  const rowSize = (row) => row.dataset.size || 'all';
  const rowKey = (row) => `${rowSize(row)}:${row.dataset.design || 'd1'}:${row.dataset.role}`;
  const savedDesign = (sizeId, designId) => saved.sizes?.[sizeId]?.find((d) => d.id === designId);
  const savedFile = (sizeId, role, designId) => (sizeId === 'all' ? saved[role] : savedDesign(sizeId, designId)?.[role]);
  function setSavedFile(sizeId, role, designId, filename) {
    let pair = saved;
    if (sizeId !== 'all') {
      saved.sizes ??= {};
      saved.sizes[sizeId] ??= [];
      pair = savedDesign(sizeId, designId);
      if (!pair) {
        if (!filename) return;
        pair = { id: designId };
        saved.sizes[sizeId].push(pair);
      }
    }
    if (filename) pair[role] = filename;
    else delete pair[role];
    if (sizeId !== 'all' && !pair.bg && !pair.fg) forgetSavedDesign(sizeId, designId);
  }

  function forgetSavedDesign(sizeId, designId) {
    saved.sizes[sizeId] = saved.sizes[sizeId].filter((d) => d.id !== designId);
  }

  async function savedCopy(url) {
    if (!copies.has(url)) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`artwork fetch failed: ${response.status}`);
      copies.set(url, URL.createObjectURL(await response.blob()));
    }
    return copies.get(url);
  }

  function slotUrl(row) {
    const key = rowKey(row);
    if (chosen[key]) return chosen[key].url;
    const { role, design } = row.dataset;
    const file = savedFile(rowSize(row), role, design);
    if (chosen[key] === undefined && !draft && file) return `/admin/artwork/${form.dataset.current}/${file}`;
    return undefined;
  }

  function artworkUrls() {
    const urls = { sizes: {} };
    for (const row of artRows) {
      const url = slotUrl(row);
      if (!url) continue;
      const sizeId = rowSize(row);
      const { role, design } = row.dataset;
      if (sizeId === 'all') {
        urls[role] = url;
      } else {
        const list = urls.sizes[sizeId] ??= [];
        let pair = list.find((d) => d.id === design);
        if (!pair) {
          pair = { id: design };
          list.push(pair);
        }
        pair[role] = url;
      }
    }
    return urls;
  }

  function showArtwork() {
    const urls = artworkUrls();
    const hasAll = Boolean(urls.bg || urls.fg);
    for (const row of artRows) {
      const { design, role } = row.dataset;
      const remove = row.querySelector('button');
      const extra = design && design !== 'd1'
        && artRows.some((other) => rowSize(other) === rowSize(row) && other.dataset.design !== design);
      const pair = urls.sizes[rowSize(row)]?.find((d) => d.id === design);
      if (design && role === 'fg') row.querySelector('input').disabled = locked || Boolean(extra && !pair);
      remove.hidden = !slotUrl(row) || Boolean(extra && role === 'bg' && pair?.fg);
    }
    for (const group of sizeGroups) {
      const { size: sizeId } = group.dataset;
      const using = group.querySelector('.art-using');
      const count = urls.sizes[sizeId]?.length || 0;
      const cards = group.querySelector('.art-designs')?.children;
      if (cards) {
        const add = group.querySelector('.art-add-design');
        add.hidden = count === 0;
        add.disabled = locked || cards.length >= maxDesigns;
        Array.from(cards).forEach((card, index) => {
          card.querySelector('.art-design-head').hidden = cards.length === 1;
          card.querySelector('.art-design-title').textContent = `Design ${index + 1}`;
        });
      }
      if (!using) continue;
      if (sizeId === 'all') {
        using.textContent = art.value === 'own' && hasAll ? 'Active' : hasAll ? 'Saved' : 'None';
      } else if (art.value === 'folder') {
        using.textContent = 'Using event artwork';
      } else if (art.value !== 'own') {
        using.textContent = 'Using plain paper';
      } else if (count) {
        using.textContent = count > 1 ? `Using ${count} designs` : 'Using own artwork';
      } else {
        using.textContent = hasAll ? 'Using all-sizes artwork' : 'Using plain paper';
      }
    }
  }

  function shapeNote(role, width, height) {
    const small = width < size.W || height < size.H
      ? ` Smaller than ${size.W} × ${size.H} px, so it will look soft.` : '';
    if (width * size.H === height * size.W) return `${width} × ${height} px.${small || ' Fits exactly.'}`;
    return `${width} × ${height} px, a different shape: ${role === 'bg' ? 'the edges are cropped' : 'it is stretched'}.${small} Check the preview.`;
  }

  function pendingNote(key) {
    if (chosen[key] === null) return 'Removed when you save.';
    return chosen[key]?.note ?? '';
  }

  function showNote(row) {
    const note = row.querySelector('.art-note');
    note.className = 'art-note';
    note.textContent = pendingNote(rowKey(row));
  }

  function clearStatus() {
    savedStatus.textContent = '';
    if (!locked && document.title !== 'Admin') status.textContent = '';
  }

  function forgetChoices() {
    for (const row of artRows) {
      clearRow(row);
    }
    removedDesigns.clear();
    previewDesigns.clear();
    for (const group of sizeGroups) resetDesigns(group);
    showArtwork();
  }

  function clearRow(row) {
    const key = rowKey(row);
    URL.revokeObjectURL(chosen[key]?.url);
    delete chosen[key];
    delete reading[key];
    row.querySelector('input').value = '';
    showNote(row);
  }

  let previewStyle = base.defaultStyle || base.styles?.[0]?.id || 'default';
  const previewDesigns = new Map();
  const activeDesign = (sizeId) => previewDesigns.get(sizeId)
    || artRows.find((row) => rowSize(row) === sizeId)?.dataset.design;

  function syncActiveGroup() {
    for (const group of sizeGroups) {
      const sizeId = group.dataset.size;
      group.classList?.toggle?.('is-active', sizeId === previewStyle);
      for (const card of group.querySelector('.art-designs')?.children || []) {
        card.classList.toggle('is-active', sizeId === previewStyle && card.dataset.design === activeDesign(sizeId));
      }
    }
  }

  function focusPreviewForSize(sizeId, designId) {
    if (sizeId !== 'all') {
      previewStyle = sizeId;
      if (designId) previewDesigns.set(sizeId, designId);
      return;
    }
    const urls = artworkUrls();
    if (urls.sizes[previewStyle]) {
      const fallbackUser = sizeGroups.find((g) => g.dataset.size !== 'all' && !urls.sizes[g.dataset.size]);
      if (fallbackUser) previewStyle = fallbackUser.dataset.size;
    }
  }

  for (const group of sizeGroups) {
    const { size: sizeId } = group.dataset;
    if (!sizeId || sizeId === 'all') continue;
    const selectGroup = (event) => {
      const designId = event?.target?.closest?.('.art-design')?.dataset.design;
      if (previewStyle === sizeId && (!designId || activeDesign(sizeId) === designId)) return;
      focusPreviewForSize(sizeId, designId);
      syncActiveGroup();
      drawPreview();
    };
    group.addEventListener('focusin', selectGroup);
    group.addEventListener('click', selectGroup);
    group.querySelector('.art-add-design')?.addEventListener('click', () => {
      const cards = group.querySelector('.art-designs');
      if (locked || cards.children.length >= maxDesigns) return;
      const used = new Set([...cards.children].map((card) => card.dataset.design));
      let number = 2;
      while (used.has(`d${number}`) || removedDesigns.has(`${sizeId}:d${number}`)) number++;
      const id = `d${number}`;
      const card = addDesignCard(group, id);
      focusPreviewForSize(sizeId, id);
      preview();
      card.querySelector('input').focus();
    });
    for (const card of group.querySelector('.art-designs')?.children || []) bindRemoveDesign(group, card);
  }

  function addDesignCard(group, id) {
    const { size: sizeId } = group.dataset;
    const card = group.querySelector('template').content.firstElementChild.cloneNode(true);
    card.dataset.design = id;
    for (const row of card.querySelectorAll('.art-row')) {
      row.dataset.design = id;
      const inputId = `art-${sizeId}-${id}-${row.dataset.role}`;
      row.querySelector('input').id = inputId;
      row.querySelector('label').htmlFor = inputId;
      artRows.push(row);
      bindArtworkRow(row);
    }
    group.querySelector('.art-designs').append(card);
    bindRemoveDesign(group, card);
    return card;
  }

  function removeCard(card) {
    for (const row of card.querySelectorAll('.art-row')) {
      clearRow(row);
      artRows.splice(artRows.indexOf(row), 1);
    }
    card.remove();
  }

  function resetDesigns(group) {
    const cards = group.querySelector('.art-designs');
    if (!cards) return;
    for (const card of [...cards.children]) removeCard(card);
    const ids = draft ? [] : (saved.sizes?.[group.dataset.size] || []).map((d) => d.id);
    for (const id of ids.length ? ids : ['d1']) addDesignCard(group, id);
    group.querySelector('.art-group-note').textContent = '';
  }

  function bindRemoveDesign(group, card) {
    card.querySelector('.art-remove-design').addEventListener('click', (event) => {
      event.stopPropagation();
      if (locked) return;
      const sizeId = group.dataset.size;
      const id = card.dataset.design;
      if (!draft && savedDesign(sizeId, id)) {
        removedDesigns.set(`${sizeId}:${id}`, { sizeId, id });
        group.querySelector('.art-group-note').textContent = 'Design removed when you save.';
      }
      removeCard(card);
      previewDesigns.delete(sizeId);
      focusPreviewForSize(sizeId);
      preview();
      const next = group.querySelector('.art-add-design');
      (next.hidden || next.disabled ? group.querySelector('input') : next).focus();
    });
  }

  for (const row of artRows) bindArtworkRow(row);

  function bindArtworkRow(row) {
    const { role, design } = row.dataset;
    const sizeId = rowSize(row);
    const key = rowKey(row);
    const input = row.querySelector('input');
    const note = row.querySelector('.art-note');
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) {
        delete reading[key];
        showNote(row);
        return;
      }
      reading[key] = file;
      note.className = 'art-note';
      note.textContent = 'Reading image…';
      try {
        const frame = await rendererReady;
        const blob = await frame.prepareArtwork(file, role, size);
        const bitmap = await createImageBitmap(file);
        const { width, height } = bitmap;
        bitmap.close?.();
        if (reading[key] !== file) return;
        URL.revokeObjectURL(chosen[key]?.url);
        chosen[key] = { blob, url: URL.createObjectURL(blob), note: `${file.name}: ${shapeNote(role, width, height)} Not saved yet.` };
        showNote(row);
        if (sizeId === 'all') sizeGroups.find((g) => g.dataset.size === 'all').open = true;
        art.value = 'own';
        focusPreviewForSize(sizeId, design);
        preview();
      } catch (err) {
        if (reading[key] !== file) return;
        input.value = '';
        clearStatus();
        note.className = 'art-note warning';
        note.textContent = [err.message, pendingNote(key)].filter(Boolean).join(' Still pending: ');
      } finally { if (reading[key] === file) delete reading[key]; }
    });
    row.querySelector('button').addEventListener('click', () => {
      delete reading[key];
      URL.revokeObjectURL(chosen[key]?.url);
      chosen[key] = !draft && savedFile(sizeId, role, design) ? null : undefined;
      input.value = '';
      showNote(row);
      focusPreviewForSize(sizeId, design);
      preview();
      input.focus();
    });
  }

  // Runs after the settings are saved, so a new event has somewhere to put it.
  async function saveArtwork(slug) {
    for (const [key, { sizeId, id }] of removedDesigns) {
      const response = await fetch(`/admin/artwork/${slug}/${sizeId}/${id}`, { method: 'DELETE' });
      if (!response.ok) throw Object.assign(new Error((await response.json()).error), { status: response.status });
      const pair = savedDesign(sizeId, id);
      releaseCopy(slug, pair?.bg);
      releaseCopy(slug, pair?.fg);
      forgetSavedDesign(sizeId, id);
      removedDesigns.delete(key);
    }
    // Delete first to free space. For a layer swap, upload first so the design keeps its position.
    const swapping = (row) => {
      const choices = artRows.filter((other) => rowSize(other) === rowSize(row) && other.dataset.design === row.dataset.design)
        .map((other) => chosen[rowKey(other)]);
      return Boolean(row.dataset.design) && choices.includes(null) && choices.some(Boolean);
    };
    const writeOrder = (row) => {
      const removing = chosen[rowKey(row)] === null;
      if (swapping(row)) return removing ? 3 : 2;
      return removing ? Number(row.dataset.role === 'bg') : 4;
    };
    const writes = [...artRows].sort((a, b) => writeOrder(a) - writeOrder(b));
    for (const row of writes) {
      const { role, design } = row.dataset;
      const sizeId = rowSize(row);
      const key = rowKey(row);
      const choice = chosen[key];
      if (choice === undefined || (choice && art.value !== 'own')) continue;
      const route = sizeId === 'all'
        ? `/admin/artwork/${slug}/${role}`
        : `/admin/artwork/${slug}/${sizeId}/${design}/${role}`;
      const response = await fetch(route, choice
        ? { method: 'PUT', headers: { 'Content-Type': choice.blob.type }, body: choice.blob }
        : { method: 'DELETE' });
      if (!response.ok) throw Object.assign(new Error((await response.json()).error), { status: response.status });
      releaseCopy(slug, savedFile(sizeId, role, design));
      setSavedFile(sizeId, role, design, (await response.json()).name);
      URL.revokeObjectURL(choice?.url);
      delete chosen[key];
      row.querySelector('input').value = '';
      showNote(row);
    }
  }

  function releaseCopy(slug, filename) {
    if (!filename) return;
    const url = `/admin/artwork/${slug}/${filename}`;
    URL.revokeObjectURL(copies.get(url));
    copies.delete(url);
  }

  let drawing = false;
  let stale = false;
  let shownDemoStyle = '';

  function previewInput(styleId, designId) {
    const settings = formSettings();
    const artwork = artworkUrls();
    if (styleId) {
      const list = artwork.sizes[styleId] || [];
      const selected = designId ? list.find((d) => d.id === designId) : list[0];
      artwork.sizes = selected ? { [styleId]: [selected] } : {};
    }
    return {
      base,
      baseSlug,
      settings: {
        ...settings,
        slug: draft || !form.dataset.current ? 'new-event' : form.dataset.current,
        name: settings.name.trim() || 'Event name',
        artwork,
      },
    };
  }

  async function resolveArtworkCopies(artwork) {
    const resolvePair = async (pair) => {
      await Promise.all(Object.entries(pair).map(async ([role, url]) => {
        if (typeof url === 'string' && url.startsWith('/admin/')) pair[role] = await savedCopy(url);
      }));
    };
    await resolvePair(artwork);
    await Promise.all(Object.values(artwork.sizes).flat().map(resolvePair));
  }

  async function updateDemo(frame, styleId, layouts) {
    if (!demoImgs.bg || typeof frame.renderArtworkDemo !== 'function') return;
    if (!demoCache.has(styleId)) {
      const rendered = await frame.renderArtworkDemo(base, styleId);
      demoCache.set(styleId, {
        bg: URL.createObjectURL(rendered.bg),
        photos: URL.createObjectURL(rendered.photos),
        fg: URL.createObjectURL(rendered.fg),
        strip: URL.createObjectURL(rendered.strip),
      });
    }
    if (shownDemoStyle === styleId) return;
    shownDemoStyle = styleId;
    const urls = demoCache.get(styleId);
    const label = layouts.find((l) => l.id === styleId)?.label || '';
    if (demoSize) demoSize.textContent = label ? `${label} · ${size.W} × ${size.H} px` : `${size.W} × ${size.H} px`;
    for (const [layer, img] of Object.entries(demoImgs)) {
      if (!img) continue;
      img.src = urls[layer];
      img.hidden = false;
    }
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
          const input = previewInput(previewStyle, activeDesign(previewStyle));
          await resolveArtworkCopies(input.settings.artwork);
          const { jpg, styleId, overlayHasName, styles: layouts } = await frame.renderStripPreview(input, previewStyle);
          if (!stale) {
            previewStyle = styleId;
            syncActiveGroup();
            showNameSwitch(overlayHasName);
          }
          URL.revokeObjectURL(previewImage.src);
          previewImage.src = URL.createObjectURL(jpg);
          previewImage.alt = `Strip preview: ${name.value.trim() || 'Event name'}, ${layouts.find((l) => l.id === styleId).label || 'one layout'}`;
          previewImage.hidden = false;
          showLayouts(layouts);
          if (art.value !== 'plain') await updateDemo(frame, styleId, layouts);
          previewStatus.textContent = '';
        } catch (err) {
          if (stale) continue;
          console.error('preview failed:', err);
          previewStatus.textContent = 'Couldn’t draw the preview. Reload this page.';
        }
      } while (stale);
    } finally { drawing = false; }
  }

  for (const button of templateButtons) {
    button.addEventListener('click', () => downloadTemplate(button.dataset.template));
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
        button.addEventListener('click', () => { previewStyle = button.value; syncActiveGroup(); drawPreview(); });
        previewLayouts.append(button);
      }
    }
    for (const button of previewLayouts.children) button.setAttribute('aria-pressed', String(button.value === previewStyle));
  }

  function formSettings() {
    // FormData skips disabled fields; adding these two last keeps the order the sign-out check compares.
    const { showName: _box, paperColor: _paper, ...fields } = Object.fromEntries(new FormData(form));
    return { ...fields, paperColor: paperColor.value, showName: printName };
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
    const plain = art.value === 'plain';
    paperColor.disabled = art.value === 'folder' || plain;
    for (const id of ['ownArt', 'ownArtLink', 'colourStyleField']) document.getElementById(id).hidden = plain;
    showArtwork();
    syncActiveGroup();
    clearStatus();
    hint.hidden = false;
    hint.textContent = draft
      ? 'Creating an event starts a separate gallery. You can switch back later.'
      : art.value === 'folder' ? 'Choose a colour style to replace the strip artwork with solid paper.'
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
    if (locked) return;
    // An unconfirmed create leaves the old event hidden, so ask the server which one is open.
    if (draft && document.title !== 'New event') return location.replace('/admin');
    const creating = !draft;
    if (switchEvent) switchEvent.hidden = creating;
    document.getElementById('setupTitle').textContent = creating ? 'New event' : 'Event setup';
    newEvent.textContent = creating ? 'Cancel' : 'New event';
    form.querySelector('button[type="submit"]').textContent = creating ? 'Create event' : 'Save changes';
    if (creating) {
      draft = { settings: formSettings(), restore: hideEvent('New event') };
      forgetChoices();
      art.value = 'paper';
      theme.value = 'dark';
      setPrintName(true);
      name.value = '';
      const now = new Date();
      date.value = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      useStyle(PublicBooth.PRESETS[0]);
      draft.blank = snapshot();
      name.focus();
    } else {
      const { showName: printed, ...fields } = draft.settings;
      for (const [key, value] of Object.entries(fields)) form.elements[key].value = value;
      setPrintName(printed);
      draft.restore();
      draft = null;
      forgetChoices();
      preview();
    }
  });

  const access = 'organiser' in form.dataset ? document.getElementById('eventAccess') : null;
  const linkStatus = access && document.getElementById('linkStatus');
  const replaceLink = access && document.getElementById('replaceLink');
  const records = document.getElementById('eventRecords');
  const recordsEvent = form.dataset.current;

  function hideEvent(title) {
    const previousTitle = document.title;
    const panels = [heading, records, access].filter(Boolean);
    const visibility = panels.map(panel => panel.hidden);
    for (const panel of panels) panel.hidden = true;
    document.title = title;
    return () => {
      document.title = previousTitle;
      panels.forEach((panel, i) => { panel.hidden = visibility[i]; });
    };
  }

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

  const createdWarning = 'Your new event may already have been created. Before creating it again, check whether it is the one now open in the other tab, or is listed under Saved events.';
  const eventChanged = (action) => `A different event is now open. ${action === 'create'
    ? createdWarning : 'These changes weren’t saved to it.'}`;

  function requireSignIn(data, restoreEvent, message = 'Your changes haven’t been saved.') {
    status.className = 'warning';
    status.textContent = message;
    reauth.hidden = false;
    retry.hidden = true;
    pendingAction = data.action;
    retrySave = () => {
      if (['edit', 'create'].includes(data.action)) {
        if (!form.reportValidity()) return;
        Object.assign(data, formSettings());
      }
      reauth.hidden = true;
      retrySave = undefined;
      locked = false;
      restoreEvent();
      return save(data);
    };
    reauth.scrollIntoView({ block: 'nearest' });
  }

  checkSignIn.addEventListener('click', async () => {
    retry.hidden = true;
    checkSignIn.disabled = true;
    try {
      const response = await fetch(form.action);
      if (response.status === 401) {
        status.textContent = 'Sign in again in the other tab, then check here.';
        return;
      }
      if (!response.ok) throw new Error();
      const { account, current } = await response.json();
      if (account !== form.dataset.account) {
        status.textContent = 'To retry, sign in with the original account and open the same event in the other tab.';
        return;
      }
      if (current !== form.dataset.current) {
        const lead = pendingAction !== 'create' ? ' To retry,'
          : form.dataset.current ? ' If it isn’t in either place,' : '';
        status.textContent = eventChanged(pendingAction) + (lead && `${lead} open the original event in the other tab, then check here.`);
        return;
      }
      status.textContent = pendingAction === 'create' && current
        ? 'You’re signed in. Check Saved events before you retry, so the event isn’t created twice.'
        : 'You’re signed in. You can retry now.';
      retry.hidden = false;
    } catch {
      status.textContent = 'Couldn’t check sign-in. Try again.';
    } finally {
      checkSignIn.disabled = false;
    }
  });
  retry.addEventListener('click', () => {
    if (!retry.hidden) return retrySave?.();
  });

  async function save(data) {
    if (locked) return;
    const { action } = data;
    const replacing = action === 'replaceLink';
    if (!replacing && Object.keys(reading).length) {
      status.className = 'warning';
      status.textContent = 'Still reading your image. Try again in a moment.';
      if (document.title === 'Admin') status.textContent += ` ${reloadAdvice}`;
      return;
    }
    data.current = form.dataset.current;
    data.account = form.dataset.account;
    const sent = snapshot();
    locked = true;
    savedStatus.textContent = '';
    const controls = [...document.querySelectorAll('.event-setup button, .event-setup input[type="file"]')]
      .filter(control => control !== checkSignIn && control !== retry);
    controls.forEach(control => { control.disabled = true; });
    const reloadHint = document.title === 'Admin' ? ` ${reloadAdvice}` : '';
    const unconfirmedCreate = action === 'create' && reloadHint ? createdWarning : undefined;
    const restoreEvent = hideEvent('Admin');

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
        requireSignIn(data, restoreEvent, unconfirmedCreate);
        return;
      }
      if (!response.ok) {
        if (result.stale) {
          requireSignIn(data, restoreEvent, result.stale === 'event' ? eventChanged(action) : unconfirmedCreate);
          return;
        }
        restoreEvent();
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
        savedSettings = sent;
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
          if (err.status === 401) {
            requireSignIn({ action: 'edit' }, hideEvent('Admin'), 'Changes saved, but the remaining artwork hasn’t uploaded.');
            return;
          }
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
      if (!locked) {
        controls.forEach(control => { control.disabled = false; });
        showArtwork();
      }
    }
  }

  const snapshot = () => JSON.stringify(formSettings());

  function hasUnsavedChanges() {
    const edited = draft
      ? snapshot() !== draft.blank || JSON.stringify(draft.settings) !== savedSettings
      : snapshot() !== savedSettings;
    return edited || removedDesigns.size > 0 || Object.keys(reading).length > 0
      || Object.values(chosen).some((choice) => choice !== undefined);
  }

  const signOutButton = document.getElementById('signOutButton');
  const signOutNote = document.getElementById('signOutNote');
  let signOutTimer = null;
  document.getElementById('signOut').addEventListener('submit', (event) => {
    if (signOutTimer !== null || !hasUnsavedChanges()) return;
    event.preventDefault();
    const label = signOutButton.textContent;
    const note = signOutNote.textContent;
    signOutButton.textContent = 'Tap again to sign out';
    signOutNote.textContent = 'Your changes aren’t saved. The booth stays signed in.';
    signOutTimer = setTimeout(() => {
      signOutTimer = null;
      signOutButton.textContent = label;
      signOutNote.textContent = note;
    }, 4000);
  });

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
  preview();
  savedSettings = snapshot();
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
    else if (done === 'edit') savedStatus.textContent = 'Changes saved. Reload the booth to apply them.';
    else status.textContent = !('organiser' in form.dataset) ? 'Event is live. Sign in again on the booth device to start taking photos.'
      : done === 'switch' ? 'Showing this event. Booths already signed in keep running.'
      : 'Event created. Share the event link or QR code with your guests.';
    history.replaceState(null, '', '/admin');
  }
})();
