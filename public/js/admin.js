(() => {
  const form = document.getElementById('eventSetup');
  const { name, date, theme, accent, art, paperColor, frame } = form.elements;
  const newEvent = document.getElementById('newEvent');
  const switchEvent = document.getElementById('switchEvent');
  const status = document.getElementById('setupStatus');
  const styles = document.getElementById('colourStyles');
  const swatches = document.getElementById('accentChoices');
  const root = document.documentElement;
  const hint = document.getElementById('setupHint');
  let draft;

  function formSettings() {
    return { ...Object.fromEntries(new FormData(form)), paperColor: paperColor.value };
  }

  function preview() {
    root.dataset.theme = theme.value;
    root.style.setProperty('--accent', accent.value);
    paperColor.disabled = art.value !== 'paper';
    status.textContent = '';
    hint.hidden = false;
    hint.textContent = draft
      ? 'Creating an event starts a separate gallery. You can switch back later.'
      : paperColor.disabled ? 'Choose a colour style to replace the strip artwork with solid paper.'
        : 'Reload the booth after saving to see the new colours.';
    for (const button of swatches.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.value === accent.value));
    }
    for (const button of styles.children) {
      const preset = PublicBooth.PRESETS.find(p => p.id === button.value);
      const selected = !paperColor.disabled && theme.value === preset.theme && frame.value === preset.frame
        && paperColor.value === preset.paperColor && accent.value === preset.accent;
      button.setAttribute('aria-pressed', String(selected));
    }
  }

  function useStyle(preset) {
    theme.value = preset.theme;
    accent.value = preset.accent;
    paperColor.value = preset.paperColor;
    frame.value = preset.frame;
    art.value = 'paper';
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
      name.value = '';
      const now = new Date();
      date.value = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      useStyle(PublicBooth.PRESETS[0]);
      name.focus();
    } else {
      for (const [key, value] of Object.entries(draft)) form.elements[key].value = value;
      draft = null;
      preview();
    }
  });

  async function save(event) {
    event.preventDefault();
    const switching = event.target === switchEvent;
    const data = switching
      ? { action: 'switch', target: switchEvent.elements.target.value }
      : { action: draft ? 'create' : 'edit', ...formSettings() };
    data.current = form.dataset.current;
    const buttons = document.querySelectorAll('.event-setup button');
    buttons.forEach(button => { button.disabled = true; });
    status.className = '';
    status.textContent = 'Saving…';
    try {
      const response = await fetch(form.action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      if (response.status === 401) {
        location.assign('/admin/login');
        return;
      }
      if (!response.ok) {
        status.className = 'warning';
        status.textContent = (await response.json()).error;
        return;
      }
      location.replace('/admin?saved=' + data.action);
    } catch {
      status.className = 'warning';
      status.textContent = 'Could not save. Check your connection and try again.';
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  form.addEventListener('input', preview);
  form.addEventListener('submit', save);
  switchEvent?.addEventListener('submit', save);
  preview();
  // A Google organiser with no events yet can only create one.
  if (!form.dataset.current) {
    newEvent.click();
    newEvent.hidden = true;
  }
  const saved = new URLSearchParams(location.search).get('saved');
  if (saved) {
    hint.hidden = true;
    // An organiser's events are all live; switching only changes this page.
    status.textContent = saved === 'edit' ? 'Changes saved. Reload the booth to apply them.'
      : !('organiser' in form.dataset) ? 'Event is live. Sign in again on the booth device to start taking photos.'
      : saved === 'switch' ? 'Showing this event. Booths already signed in keep running.'
      : 'Event created. Sign a booth in with its booth code to start taking photos.';
    history.replaceState(null, '', '/admin');
  }
})();
