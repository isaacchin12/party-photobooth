// ============ State ============
const state = {
  activeTab: 'booth',
  photos: [],
  isCapturing: false,
  stream: null,
  logoDataUrl: null,
  // Set from the event config by applyEvent() — bg sits behind photos, fg
  // (title + stickers) is drawn on top of them. Either can be swapped via upload.
  bgDataUrl: null,
  fgDataUrl: null,
  capturedFrames: [],
  gifRecording: false,
  gifFrameInterval: null,
  gifBlobUrl: null,
  gifBlob: null,
  gifWorkerUrl: null,
  sessionToken: null,
  sessionStyle: null,        // strip style frozen at Start — see sessionStyle() in branding.js
  photoFilter: 'none',
  sessionPhotoFilter: null,
  isFinalizing: false,
  canDismiss: true,
  currentDelivery: null,
};

// ============ DOM refs ============
const video = document.getElementById('video');
const canvas = document.getElementById('canvas');
const stripCanvas = document.getElementById('stripCanvas');
const gifCanvas = document.getElementById('gifCanvas');
const ctx = canvas.getContext('2d');
const stripCtx = stripCanvas.getContext('2d');
const gifCtx = gifCanvas.getContext('2d');

const startBtn = document.getElementById('startBtn');
const resetBtn = document.getElementById('resetBtn');
const downloadBtn = document.getElementById('downloadBtn');
const statusText = document.getElementById('statusText');
const countdown = document.getElementById('countdown');
const flash = document.getElementById('flash');
const loadingState = document.getElementById('loadingState');
const recIndicator = document.getElementById('recIndicator');
const dots = document.querySelectorAll('.dot');
const slots = document.querySelectorAll('#stripPreview .photo-slot');
const stylePicker = document.getElementById('stylePicker');

// Customization inputs
const logoUpload = document.getElementById('logoUpload');
const bgUpload = document.getElementById('bgUpload');
const fgUpload = document.getElementById('fgUpload');
const bgScrimToggle = document.getElementById('bgScrimToggle');
const inputTag = document.getElementById('inputTag');
const inputTitle = document.getElementById('inputTitle');
const inputSubtitle = document.getElementById('inputSubtitle');
const inputFooter = document.getElementById('inputFooter');
const inputDate = document.getElementById('inputDate');
const frameStyle = document.getElementById('frameStyle');
const accentColor = document.getElementById('accentColor');
const accentHex = document.getElementById('accentHex');
const delayTime = document.getElementById('delayTime');
const gifMode = document.getElementById('gifMode');
const gifQuality = document.getElementById('gifQuality');

// GIF output refs
const gifOutput = document.getElementById('gifOutput');
const gifPreview = document.getElementById('gifPreview');
const encodingState = document.getElementById('encodingState');
const encodingText = document.getElementById('encodingText');
const progressFill = document.getElementById('progressFill');
const downloadGifBtn = document.getElementById('downloadGifBtn');

// Handoff / QR refs
const handoffSection = document.getElementById('handoffSection');
const qrCanvas = document.getElementById('qrCanvas');
const handoffStatus = document.getElementById('handoffStatus');
const handoffUrlText = document.getElementById('handoffUrlText');
const handoffAutoReset = document.getElementById('handoffAutoReset');
const resultStripImg = document.getElementById('resultStripImg');
const resultFallback = document.getElementById('resultFallback');
const resultTitle = document.getElementById('resultTitle');
const resultNote = document.getElementById('resultNote');
const autoresetWrap = document.getElementById('autoresetWrap');
const autoresetFill = document.getElementById('autoresetFill');
const doneBtn = document.getElementById('doneBtn');

// Gallery and app navigation
const boothTab = document.getElementById('boothTab');
const galleryTab = document.getElementById('galleryTab');
const boothPanel = document.getElementById('boothPanel');
const galleryPanel = document.getElementById('galleryPanel');
const galleryBoard = document.getElementById('galleryBoard');
const galleryScroll = document.getElementById('galleryScroll');
const galleryCount = document.getElementById('galleryCount');
const galleryStatus = document.getElementById('galleryStatus');
const galleryRetention = document.getElementById('galleryRetention');
const galleryRefresh = document.getElementById('galleryRefresh');
const galleryViewer = document.getElementById('galleryViewer');
const galleryViewerPosition = document.getElementById('galleryViewerPosition');
const galleryStripMedia = document.getElementById('galleryStripMedia');
const galleryGifMedia = document.getElementById('galleryGifMedia');
const galleryQr = document.getElementById('galleryQr');
const galleryDownloadLink = document.getElementById('galleryDownloadLink');
const gallerySaveNote = document.getElementById('gallerySaveNote');
const galleryPrevious = document.getElementById('galleryPrevious');
const galleryNext = document.getElementById('galleryNext');
const galleryClose = document.getElementById('galleryClose');

// Preview elements
const stripPreview = document.getElementById('stripPreview');
const stripBgLayer = document.getElementById('stripBgLayer');
const logoImg = document.getElementById('logoImg');
const fgOverlayImg = document.getElementById('fgOverlayImg');
const stripTag = document.getElementById('stripTag');
const stripTitle = document.getElementById('stripTitle');
const stripSubtitle = document.getElementById('stripSubtitle');
const stripFooter = document.getElementById('stripFooter');
const stripDate = document.getElementById('stripDate');
