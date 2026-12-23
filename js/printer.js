// ============ Shared printer animation & kiosk auto-reset ============
// Used by both party mode (handoff.js) and public on-device mode (public-mode.js).
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const PRINT_MIN_MS = 4000;
const PRINT_HOLD = 0.97;
const printer = {
  raf: 0, shown: 0, uploaded: 0,
  minMs: PRINT_MIN_MS,
  done: false, startedAt: 0, nextStepAt: 0,
  jut: null, // { from, to, start, dur, kick } while a feed is moving
};

function printTarget() {
  if (printer.done) return 1;
  return Math.min(PRINT_HOLD, 0.08 + 0.89 * printer.uploaded);
}

function printTick(now) {
  if (!printer.startedAt) printer.startedAt = now;
  const timeCap = Math.min(1, (now - printer.startedAt) / (printer.minMs || PRINT_MIN_MS));
  const target = Math.min(printTarget(), timeCap);

  let kick = 0;
  if (printer.jut) {
    const j = printer.jut;
    const t = Math.min(1, (now - j.start) / j.dur);
    const e = 1 - (1 - t) ** 3; // ease-out: shoves then slows
    printer.shown = j.from + (j.to - j.from) * e;
    kick = j.kick * Math.sin(Math.PI * t); // out and back during the jut
    if (t >= 1) printer.jut = null;
  } else if (now >= printer.nextStepAt) {
    const gap = target - printer.shown;
    // Jut only when there's a real feed's worth to give; the last bit of
    // the print is allowed a short jut so it never hangs just short.
    const minJut = printer.done && timeCap >= 1 ? 0.001 : 0.09;
    if (gap > minJut) {
      const size = printer.done
        ? Math.min(gap, 0.16 + Math.random() * 0.06)
        : Math.min(gap, 0.13 + Math.random() * 0.06);
      printer.jut = {
        from: printer.shown,
        to: printer.shown + size,
        start: now,
        dur: 170 + Math.random() * 60,
        kick: reducedMotion.matches ? 0 : (Math.random() < 0.5 ? -1 : 1) * (3 + Math.random() * 3),
      };
      printer.nextStepAt = now + (printer.done ? 420 + Math.random() * 180 : 750 + Math.random() * 350);
    }
  }
  paintPrint(kick);

  if (printer.done && !printer.jut && printer.shown >= 0.999) {
    printer.shown = 1;
    printer.raf = 0;
    resultStripImg.style.transform = '';
    resultStripImg.style.filter = '';
    handoffSection.classList.add('is-printed');
    return;
  }
  printer.raf = requestAnimationFrame(printTick);
}

// Position + develop, both from how far it has fed.
function paintPrint(kickPx) {
  const p = printer.shown;
  resultStripImg.style.transform = `translate3d(${kickPx.toFixed(2)}px, ${(-(1 - p) * 100).toFixed(3)}%, 0)`;
  resultStripImg.style.filter = reducedMotion.matches ? ''
    : `saturate(${(0.15 + 0.85 * p).toFixed(3)}) brightness(${(1.35 - 0.35 * p).toFixed(3)}) contrast(${(0.85 + 0.15 * p).toFixed(3)})`;
}

function startPrint() {
  if (printer.raf) cancelAnimationFrame(printer.raf);
  Object.assign(printer, { raf: 0, shown: 0, done: false, startedAt: 0, nextStepAt: 0, jut: null });
  paintPrint(0);
  printer.raf = requestAnimationFrame(printTick);
}

function finishPrint() { printer.done = true; }

function stopPrint() {
  if (printer.raf) cancelAnimationFrame(printer.raf);
  Object.assign(printer, { raf: 0, shown: 0, done: false, jut: null });
  resultStripImg.style.transform = '';
  resultStripImg.style.filter = '';
}

let resultStripUrl = null;

// The strip "prints": once the image has decoded it slides down out of the
// slot and develops. Waiting for load means the animation never plays over
// an empty box.
function showResultStrip(blob) {
  clearResultStrip();
  resultStripUrl = URL.createObjectURL(blob);
  resultStripImg.onload = () => {
    handoffSection.style.setProperty('--result-strip-ratio', `${resultStripImg.naturalWidth} / ${resultStripImg.naturalHeight}`);
    resultStripImg.hidden = false;
    const finished = printer.done;
    startPrint();
    printer.done = finished;
  };
  resultStripImg.src = resultStripUrl;
}

function clearResultStrip() {
  if (resultStripUrl) URL.revokeObjectURL(resultStripUrl);
  resultStripUrl = null;
  resultStripImg.onload = null;
  stopPrint();
  handoffSection.style.removeProperty('--result-strip-ratio');
  resultStripImg.hidden = true;
  resultStripImg.removeAttribute('src');
  handoffSection.classList.remove('is-printed');
}

// ============ Kiosk auto-reset ============
let autoResetTimer = null;

function scheduleAutoReset(seconds = 90) {
  clearAutoReset();
  let remaining = seconds;
  handoffAutoReset.textContent = autoResetLabel(remaining);
  autoresetWrap.hidden = false;
  // The bar drains over the same duration the timer counts; restart the CSS
  // animation from full each time.
  autoresetFill.style.animation = 'none';
  void autoresetFill.offsetWidth;
  autoresetFill.style.animation = `autoresetDrain ${remaining}s linear forwards`;
  autoResetTimer = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearAutoReset();
      resetSession();
      return;
    }
    handoffAutoReset.textContent = autoResetLabel(remaining);
  }, 1000);
}

function autoResetLabel(s) {
  return `Resets in ${s}s · tap to stay`;
}

function clearAutoReset() {
  if (autoResetTimer) {
    clearInterval(autoResetTimer);
    autoResetTimer = null;
  }
  autoresetWrap.hidden = true;
  autoresetFill.style.animation = 'none';
}

handoffAutoReset.addEventListener('click', clearAutoReset);
