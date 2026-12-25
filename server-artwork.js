// An organiser's own strip artwork. The setup page re-encodes every upload
// (prepareArtwork), but nothing here trusts that: type and size come from the
// bytes, and the stored name is generated.
import crypto from 'node:crypto';

export const ART_ROLES = ['bg', 'fg']; // behind the photos, on top of them
export const ART_DIR = '.art';
export const ART_FILE_RE = /^art-(?:bg|fg)-[a-f0-9]{24}\.(?:png|jpg)$/;
// Above a 2048 x 2048 or 1436 x 3600 RGBA PNG (16.8 and 20.7 MB raw).
export const MAX_ART_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_ART_EDGE = 2048; // longest edge, unless the event layout is larger
export const MAX_ART_DESIGNS = 4;
export const DESIGN_ID_RE = /^d[1-9]\d?$/;

export const artName = (role, ext) => `art-${role}-${crypto.randomBytes(12).toString('hex')}.${ext}`;

export function usedArtworkFiles(artwork) {
  const used = new Set();
  if (!artwork || typeof artwork !== 'object') return used;
  const addPair = (pair) => {
    if (!pair || typeof pair !== 'object') return;
    for (const role of ART_ROLES) if (typeof pair[role] === 'string') used.add(pair[role]);
  };
  addPair(artwork);
  for (const entry of Object.values(artwork.sizes || {})) {
    for (const design of entry) addPair(design);
  }
  return used;
}

function pngSize(data) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (data.length < 45 || !data.subarray(0, 8).equals(signature) || data.toString('latin1', 12, 16) !== 'IHDR'
    || data.toString('latin1', data.length - 8, data.length - 4) !== 'IEND') return null;
  return { ext: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function jpegSize(data) {
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) return null;
  // Step over segments until a start-of-frame, which holds the dimensions.
  for (let i = 2; i + 9 < data.length && data[i] === 0xff;) {
    const marker = data[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { ext: 'jpg', width: data.readUInt16BE(i + 7), height: data.readUInt16BE(i + 5) };
    }
    i += 2 + data.readUInt16BE(i + 2);
  }
  return null;
}

// Returns { ext, width, height }, or a string saying why the image is refused.
export function inspectArtwork(data, role, layoutEdge = 0) {
  const image = pngSize(data) || (role === 'bg' ? jpegSize(data) : null);
  if (!image) return role === 'bg' ? 'Choose a JPEG, PNG or WebP image.' : 'Choose a transparent PNG or WebP image.';
  const { width, height } = image;
  const limit = Math.max(MAX_ART_EDGE, layoutEdge);
  if (!width || !height || width > limit || height > limit) {
    return `Artwork can be up to ${limit} px on its longer side.`;
  }
  return image;
}
