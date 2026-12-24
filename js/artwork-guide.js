// A design guide for strip artwork: a transparent PNG at the export size that
// marks where the booth puts photos and text. Same look as the Canva guides from
// scripts/story-templates.py. Positions come from photoRects() and the layout.

const GUIDE_COLOURS = ['#c2185b', '#1565c0', '#2e7d32', '#8a5a00'];
const GUIDE_SAFE = 60; // keep anything important this far from the edges

// Where strip.js prints: the header and the band under the photos, plus the
// label area when the event uses strip.text. `strip` is the event's config.strip.
function guideTextAreas(layout, strip = {}) {
  const rects = photoRects(layout);
  const footerTop = Math.max(...rects.map((r) => r.y + r.h));
  const top = footerTop + Math.min(layout.captionY ?? 210, layout.dateY ?? 260) - 34;
  const bottom = footerTop + Math.max(layout.captionY ?? 210, layout.dateY ?? 260) + 14;
  const inset = { x: GUIDE_SAFE, w: layout.W - GUIDE_SAFE * 2 };
  const showName = strip.showName !== false;
  const header = { label: 'EVENT NAME', ...inset, y: 80, h: 122 };
  const footer = { label: 'DATE', ...inset, y: top, h: bottom - top, green: true };
  // Without the name, the header band still prints any tag or subtitle.
  const otherHeader = { ...header, label: 'HEADER TEXT', green: true };
  const settings = strip.text;
  if (!settings) {
    if (showName) return [header, footer];
    return strip.tag || strip.subtitle ? [otherHeader, footer] : [footer];
  }
  const placement = stripTextPlacement(settings);
  const area = stripTextArea(layout, placement, rects);
  return [
    { label: showName ? 'EVENT NAME AND DATE' : 'DATE', ...area, atBottom: true },
    ...(placement === 'top' ? [] : [otherHeader]),
    ...(placement === 'bottom' ? [] : [{ ...footer, label: 'CAPTION' }]),
  ];
}

// One style marks its windows solid; several share one guide as outlines.
function drawArtworkGuide(styles, strip) {
  const { W, H } = styles[0].layout;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  const single = styles.length === 1;
  const text = (value, x, y, size, colour) => {
    g.font = `700 ${size}px "Space Grotesk", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = size / 4;
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.strokeText(value, x, y);
    g.fillStyle = colour;
    g.fillText(value, x, y);
  };

  for (const [index, { layout, label }] of styles.entries()) {
    const colour = GUIDE_COLOURS[index % GUIDE_COLOURS.length];
    for (const [i, r] of photoRects(layout).entries()) {
      g.strokeStyle = colour;
      g.lineWidth = 4;
      g.setLineDash(single ? [] : [24, 8 + index * 12]);
      if (single) {
        g.fillStyle = 'rgba(150,150,150,0.55)';
        g.fillRect(r.x, r.y, r.w, r.h);
        g.beginPath();
        g.moveTo(r.x, r.y);
        g.lineTo(r.x + r.w, r.y + r.h);
        g.moveTo(r.x + r.w, r.y);
        g.lineTo(r.x, r.y + r.h);
        g.stroke();
      }
      g.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
      g.setLineDash([]);
      if (single) {
        text(`PHOTO ${i + 1}`, r.x + r.w / 2, r.y + r.h / 2 - 26, 40, '#222');
        text(`${Math.round(r.w)} × ${Math.round(r.h)} at ${Math.round(r.x)}, ${Math.round(r.y)}`,
          r.x + r.w / 2, r.y + r.h / 2 + 22, 26, '#222');
      }
    }
    if (!single) text(`— ${label}`, W * (index + 1) / (styles.length + 1), H - 100, 30, colour);
  }

  const areas = styles.map(({ layout }) => guideTextAreas(layout, strip));
  for (const [band, { label, atBottom, green }] of areas[0].entries()) {
    const x = Math.min(...areas.map((a) => a[band].x));
    const w = Math.max(...areas.map((a) => a[band].x + a[band].w)) - x;
    const y = Math.min(...areas.map((a) => a[band].y));
    const h = Math.max(...areas.map((a) => a[band].y + a[band].h)) - y;
    g.fillStyle = green ? 'rgba(60,170,90,0.35)' : 'rgba(60,110,210,0.35)';
    g.fillRect(x, y, w, h);
    text(`${label} PRINTS HERE`, W / 2, atBottom ? y + h - 40 : y + h / 2, 26, '#111');
  }

  g.strokeStyle = '#d32f2f';
  g.lineWidth = 3;
  g.setLineDash([14, 10]);
  g.strokeRect(GUIDE_SAFE, GUIDE_SAFE, W - GUIDE_SAFE * 2, H - GUIDE_SAFE * 2);
  g.setLineDash([]);
  text(`${W} × ${H} · keep detail inside the red line`, W / 2, 30, 26, '#d32f2f');
  return canvas;
}
