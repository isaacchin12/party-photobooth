// ============ Tonight's wall ============
// See the /api/wall handler in server.js for the thumbnail access rules.
//
// Two columns, each its own seamless loop (the column's content rendered
// twice, animated translateY 0 → -50%) at slightly different speeds. A
// column only scrolls once it's taller than the wall.
const wall = document.getElementById('wall');
const wallBoard = document.getElementById('wallBoard');
const wallCount = document.getElementById('wallCount');
const WALL_POLL_MS = 30 * 1000;
const WALL_SPEED_PX_S = 26;

let wallItems = [];
let wallDirty = false;      // fetched while hidden; render on the way back

async function refreshWall() {
  try {
    const r = await fetch('/api/wall', { cache: 'no-store', headers: { 'X-Event-Slug': EVENT.slug } });
    if (r.status === 401) clearEventPhotos();
    if (!r.ok) return;
    if (boothSignedOut) void checkBoothSession();
    const { items } = await r.json();
    const changed = items.length !== wallItems.length
      || items.some((it, i) => it.key !== wallItems[i]?.key);
    if (!changed) return;
    wallItems = items;
    if (state.activeTab === 'gallery' || document.body.classList.contains('in-session')) wallDirty = true;
    else renderWall();
  } catch (err) {
    console.warn('wall refresh failed:', err);
  }
}

function wallPrint(item) {
  const fig = document.createElement('figure');
  fig.className = 'wall-strip';
  const img = document.createElement('img');
  img.src = `/wall/${item.key}.jpg`;
  img.alt = '';
  img.decoding = 'async';
  img.loading = 'lazy';
  fig.appendChild(img);
  return fig;
}

function renderWall() {
  wallDirty = false;
  wallBoard.replaceChildren();
  wallCount.textContent = wallItems.length ? String(wallItems.length) : '';

  if (!wallItems.length) {
    const note = document.createElement('p');
    note.className = 'wall-empty';
    note.textContent = 'Your first strip will appear here.';
    wallBoard.appendChild(note);
    return;
  }

  const cols = [[], []];
  wallItems.forEach((item, i) => cols[i % 2].push(item));

  cols.forEach((items, c) => {
    const col = document.createElement('div');
    col.className = `wall-col wall-col-${c}`;
    const track = document.createElement('div');
    track.className = 'wall-track';
    items.forEach((item) => track.appendChild(wallPrint(item)));
    col.appendChild(track);
    wallBoard.appendChild(col);
  });

  // Measure after layout (thumbnails have a fixed aspect ratio in CSS, so
  // heights are known before the images load).
  requestAnimationFrame(() => startWallTicker());
}

function startWallTicker() {
  const boardH = wallBoard.clientHeight;
  wallBoard.querySelectorAll('.wall-col').forEach((col, c) => {
    const track = col.querySelector('.wall-track');
    const oneLoop = track.scrollHeight;
    if (reducedMotion.matches || oneLoop <= boardH) return;
    // Render the column twice for a seamless wrap. The copy is decorative.
    [...track.children].forEach((fig) => {
      const copy = fig.cloneNode(true);
      copy.setAttribute('aria-hidden', 'true');
      track.appendChild(copy);
    });
    const speed = WALL_SPEED_PX_S * (c ? 0.85 : 1);
    track.style.setProperty('--loop', `${(oneLoop / speed).toFixed(1)}s`);
    track.classList.add('scrolling');
  });
}

// ============ Session focus mode ============
// Start closes the wall and the strip preview so the camera is all a guest
// sees; the result screen's Done (resetSession) brings them back. Uses a
// View Transition where supported (iPadOS 18+) so the camera visibly grows,
// without animating layout properties; elsewhere it just switches.
function setSessionFocus(on) {
  refreshAppTabs();
  if (document.body.classList.contains('in-session') === on) return;
  const apply = () => {
    document.body.classList.toggle('in-session', on);
    if (!on && wallDirty) renderWall();
    refreshAppTabs();
  };
  if (document.startViewTransition && !reducedMotion.matches && !document.hidden) {
    document.startViewTransition(apply);
  } else {
    apply();
  }
}

function initWall() {
  renderWall();
  refreshWall();
  setInterval(() => {
    if (!document.hidden && state.activeTab === 'booth' && !document.body.classList.contains('in-session')) refreshWall();
  }, WALL_POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.activeTab === 'booth') refreshWall();
  });
}
