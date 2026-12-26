// Saved settings applied over the base event config. The server and the setup
// preview (strip-preview.js) both import this, so they cannot disagree.
function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function sizeDesigns(entry) {
  return (entry || []).map((d) => ({ id: d.id, bg: d.bg ?? null, fg: d.fg ?? null }));
}

export function eventConfig(base, baseSlug, settings) {
  const { slug, name, date, theme, accent, frame, art, paperColor, artwork, showName } = settings;
  if (!name) return base;
  const config = structuredClone(base);
  Object.assign(config, { slug, name, date, theme, accent });
  const isBaseEvent = slug === baseSlug;
  if (!isBaseEvent || name !== base.name) {
    const namePrefix = name.toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-/, '')
      .slice(0, 32)
      .replace(/-$/, '');
    config.filenamePrefix = namePrefix || slug;
    if (isBaseEvent) {
      config.page = { ...config.page, headline: [name] };
      delete config.page.tag;
      delete config.page.host;
      config.strip = { ...config.strip, title: name };
    } else {
      config.page = { headline: [name] };
      if (base.page?.background) config.page.background = base.page.background;
      config.strip = { title: name, showDate: base.strip?.showDate ?? true };
    }
  }
  if (config.page && ['paper', 'own', 'plain'].includes(art)) delete config.page.background;
  // 'own' is solid paper with the organiser's images behind and over the photos.
  if (art === 'paper' || art === 'own') {
    config.strip = { ...config.strip, frame, showDate: true };
    const paper = luminance(paperColor), ink = luminance(accent);
    const contrast = (Math.max(paper, ink) + 0.05) / (Math.min(paper, ink) + 0.05);
    const footerTextColor = paper > 0.179 ? '#000000' : '#ffffff';
    const headerTextColor = contrast >= 3 ? accent : footerTextColor;
    for (const style of [config, ...(config.styles || [])]) {
      // Per-style artwork wins over the top-level settings in normalizeEvent().
      if (style.art) {
        delete style.art.bg;
        delete style.art.fg;
        delete style.art.paperColor;
        delete style.art.preset;
        delete style.art.bgZoom;
        delete style.art.scrim;
      }
      if (style.layout) {
        delete style.layout.headerTextColor;
        delete style.layout.footerTextColor;
      }
    }
    config.art = { ...config.art, paperColor };
    config.layout = { ...config.layout, headerTextColor, footerTextColor };
  }
  if (art === 'own') {
    // What was uploaded is what prints: exact cover, no scrim, paper showing through.
    const single = !config.styles?.length ? sizeDesigns(artwork?.sizes?.default) : [];
    const allBg = single.length ? (single[0].bg ?? undefined) : artwork?.bg;
    const allFg = single.length ? (single[0].fg ?? undefined) : artwork?.fg;
    Object.assign(config.art, { bg: allBg, fg: allFg, bgZoom: 1, scrim: false, paperUnderlay: true, autoNameColor: true });
    if (single.length > 1) config.designs = single;
    if (config.styles?.length && artwork?.sizes) {
      for (const style of config.styles) {
        const designs = sizeDesigns(artwork.sizes[style.id]);
        if (!designs.length) continue;
        style.art = { ...style.art, bg: designs[0].bg, fg: designs[0].fg };
        if (designs.length > 1) style.designs = designs;
      }
    }
  }
  if (art === 'plain') {
    config.strip = { title: name, resolution: config.strip?.resolution, frame: 'none', showDate: true, text: { placement: 'bottom', plain: true } };
    config.art = { icon: config.art?.icon, emojiIcon: config.art?.emojiIcon, paperColor: '#ffffff', scrim: false };
    delete config.designs;
    for (const style of config.styles || []) {
      delete style.art;
      delete style.designs;
    }
  }
  if (showName === false) config.strip = { ...config.strip, showName };
  return config;
}
