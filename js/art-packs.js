// Each pack pairs an opaque background with transparent stickers.
const ART_PACKS = [
  { id: 'birthday', name: 'Birthday', ink: '#541a3a', scrimTone: 'light' },
  { id: 'film-strip', name: 'Film Strip', ink: '#f9de9d', scrimTone: 'dark' },
  { id: 'retro-80s', name: 'Retro 80s', ink: '#fff0ae', scrimTone: 'dark' },
  { id: 'minimal-white', name: 'Minimal White', ink: '#292828', scrimTone: 'light' },
  { id: 'christmas', name: 'Christmas', ink: '#fff0d1', scrimTone: 'dark' },
  { id: 'graduation', name: 'Graduation', ink: '#f8e4b3', scrimTone: 'dark' },
  { id: 'floral', name: 'Floral', ink: '#263d2a', scrimTone: 'light' },
  { id: 'neon', name: 'Neon', ink: '#aefff7', scrimTone: 'dark' },
  { id: 'y2k', name: 'Y2K', ink: '#34205c', scrimTone: 'light' },
].map((pack) => ({
  ...pack,
  bg: `./art-packs/${pack.id}/background.svg`,
  fg: `./art-packs/${pack.id}/stickers.svg`,
}));

function findArtPack(id) {
  return ART_PACKS.find((pack) => pack.id === id);
}
