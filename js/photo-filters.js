// The RGB matrices match the CSS filters in sRGB. Apply them to captured
// pixels so exports also work in Safari versions without canvas filters.
const GRAYSCALE = [0.2126, 0.7152, 0.0722, 0];
const CONTRAST = 1.4;
const CONTRAST_OFFSET = (1 - CONTRAST) * 127.5;
const PHOTO_FILTERS = {
  none: { css: 'none' },
  'black-and-white': {
    css: 'grayscale(1)',
    matrix: [GRAYSCALE, GRAYSCALE, GRAYSCALE],
  },
  'warm-film': {
    css: 'sepia(0.5)',
    matrix: [
      [0.6965, 0.3845, 0.0945, 0],
      [0.1745, 0.843, 0.084, 0],
      [0.136, 0.267, 0.5655, 0],
    ],
  },
  'high-contrast': {
    css: `contrast(${CONTRAST})`,
    matrix: [
      [CONTRAST, 0, 0, CONTRAST_OFFSET],
      [0, CONTRAST, 0, CONTRAST_OFFSET],
      [0, 0, CONTRAST, CONTRAST_OFFSET],
    ],
  },
};

function syncCameraPhotoFilter() {
  video.style.filter = PHOTO_FILTERS[state.sessionPhotoFilter ?? state.photoFilter].css;
}

function filterPhotoPixels({ data }, filter) {
  const [[rr, rg, rb, ro], [gr, gg, gb, go], [br, bg, bb, bo]] = PHOTO_FILTERS[filter].matrix;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    data[i] = rr * r + rg * g + rb * b + ro;
    data[i + 1] = gr * r + gg * g + gb * b + go;
    data[i + 2] = br * r + bg * g + bb * b + bo;
  }
}
