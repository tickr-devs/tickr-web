// tickr.bot account tour (specs p-tour, p-tipctl, p-tourbar; board TourSpec). Eight tips over the
// example day on Overview: the user's own cards are hidden and the example shows with a Demo badge
// in the page header; the example has no controls, so no command reaches the bot. The bar at the bottom holds the controls: hold ✕ (or Esc) to
// end, ‹ and › (or ← and →) to move, ✓ Done on the last tip. Ending in any way brings the user's own
// page back at once with a 3 s toast.
// It starts by itself once, and again from the account menu (Overview?tour=1). Where the Overview
// reads the bot (data-bot-api), "once" is per account: overview.js reads the account's mark and
// sends tickr:tour-mark, and this file sends tickr:tour-seen when a tour ends, which records on the
// account that it was seen. There the browser flag is never written: it is only read once, for a
// browser that saw the tour before the mark existed (it sets the mark without showing the tour
// again), and cleared then so it cannot speak for another account. Elsewhere it is once per browser. Without this file the Overview is the user's own and nothing else.
(function () {
  const bar = document.querySelector('[data-tour]');
  const demo = document.querySelector('[data-demo]');
  const own = document.querySelector('[data-own]');
  const head = document.querySelector('[data-demo-head]'); // the Demo badge in the page header
  if (!bar || !demo || !own) return;

  const SEEN_KEY = 'tickr.tour_seen'; // this browser has seen or ended the tour
  const TOAST_MS = 3000; // the end toast stays this long (p-tipctl)
  const GAP = 12; // between the lit card, its tip and the bar (p-tourbar)
  const EDGE = 16; // the tip keeps this far from the window's sides
  const root = document.documentElement;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const steps = Array.from(document.querySelectorAll('[data-tour-steps] > li'));
  const scrim = document.querySelector('[data-tour-scrim]');
  const tip = document.querySelector('[data-tour-tip]');
  const toast = document.querySelector('[data-tour-toast]');
  const end = bar.querySelector('[data-tour-end]');
  const back = bar.querySelector('[data-tour-back]');
  const next = bar.querySelector('[data-tour-next]');
  const dotsBox = bar.querySelector('.tdots');
  const count = bar.querySelector('.tcount');
  const left = bar.querySelector('.tlab span');
  const heading = document.querySelector('.ph h1');
  const header = document.querySelector('.mtop');
  const label = bar.querySelector('.tlab');

  const total = steps.length;
  const dots = steps.map(() => dotsBox.appendChild(document.createElement('i')));
  const fill = (text, n) => text.replace('{n}', n).replace('{total}', total);
  let at = -1; // the tip shown, -1 when the tour is not running
  let target = null;

  const perAccount = document.querySelector('[data-bot-api]') !== null;
  // The browser flag: true set, false not set, null when site storage cannot be read.
  const flag = () => { try { return localStorage.getItem(SEEN_KEY) !== null; } catch (e) { return null; } };
  // The account's mark is the record; the old browser flag must not speak for another account.
  const forget = () => { try { localStorage.removeItem(SEEN_KEY); } catch (e) { /* blocked: nothing to clear */ } };
  const markSeen = () => {
    if (perAccount) {
      forget();
      document.dispatchEvent(new Event('tickr:tour-seen'));
      return;
    }
    try { localStorage.setItem(SEEN_KEY, '1'); } catch (e) { /* private window: shows again */ }
  };

  // The free band for the tip and the lit card: below the phone's top bar, above ✕'s hold label
  // (it rises over the bar; a tip never covers it).
  const band = () => {
    const top = (header && header.offsetParent ? header.getBoundingClientRect().bottom : 0) + GAP;
    const bottom = label.getBoundingClientRect().top - GAP;
    return { top, bottom };
  };

  // Light the card (it rises above the scrim) and put its tip in the page next to it: below the
  // card if both fit in the band, else above it; a card too tall for both keeps its tip at the
  // band's bottom. The page then scrolls (natively, smoothly) so the card and tip sit in the band;
  // the tip lives in page coordinates, so it rides along with no script running during the scroll.
  // Only opacity and transform change, so a step costs one small paint, never a frame per move.
  const place = (scroll, first) => {
    const r = target.getBoundingClientRect();
    const { top: bandTop, bottom: bandBottom } = band();
    const h = tip.offsetHeight;
    const w = tip.offsetWidth;
    let dy = 0;
    if (scroll) {
      const need = r.height + GAP + h;
      const room = bandBottom - bandTop;
      const want = need <= room ? bandTop + (room - need) / 2 : bandTop;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      dy = Math.min(Math.max(0, window.scrollY + r.top - want), Math.max(0, max)) - window.scrollY;
      // The first tip explains the Demo badge: keep the header with the badge in view.
      if (first && head) dy = Math.min(dy, Math.max(0, head.parentElement.getBoundingClientRect().top - (bandTop - GAP)));
    }
    const top = r.top - dy;
    const bottom = r.bottom - dy;
    let below = bottom + GAP + h <= bandBottom;
    let y;
    if (below) y = bottom + GAP;
    // Above the card only below the Demo badge: a tip never covers it (it scrolls with the page).
    else if (top - GAP - h >= Math.max(bandTop, head ? head.getBoundingClientRect().bottom - dy + GAP : bandTop)) y = top - GAP - h;
    else { below = true; y = bandBottom - h; }
    const x = Math.min(Math.max(EDGE, r.left), window.innerWidth - EDGE - w);
    const arrow = Math.min(Math.max(GAP * 2, r.left + Math.min(r.width / 2, w / 2) - x), w - GAP * 2);
    tip.classList.toggle('below', below);
    tip.classList.toggle('above', !below);
    tip.style.setProperty('--ax', arrow + 'px');
    tip.style.transform = `translate(${x + window.scrollX}px, ${y + window.scrollY + dy}px)`;
    if (dy) window.scrollBy({ top: dy, behavior: reduce ? 'auto' : 'smooth' });
  };

  const show = (n) => {
    at = n;
    const step = steps[n];
    if (target) target.classList.remove('tlit');
    target = demo.querySelector(`[data-step="${step.dataset.for}"]`);
    target.classList.add('tlit');
    tip.classList.add('out');
    tip.querySelector('b').textContent = step.querySelector('b').textContent;
    tip.querySelector('p').innerHTML = step.querySelector('p').innerHTML;
    dots.forEach((d, i) => {
      d.className = i < n ? 'done' : i === n ? 'cur' : 'rest';
    });
    dotsBox.setAttribute('aria-label', fill(dotsBox.dataset.of, n + 1));
    count.textContent = fill(count.dataset.of, n + 1);
    const remaining = total - 1 - n;
    left.textContent = remaining === 0 ? '' : remaining === 1 ? left.dataset.leftOne : left.dataset.leftMany.replace('{n}', remaining);
    back.setAttribute('aria-disabled', n === 0 ? 'true' : 'false');
    const last = n === total - 1;
    next.classList.toggle('last', last);
    next.setAttribute('aria-label', last ? next.dataset.done : next.dataset.next);
    place(true, n === 0);
    requestAnimationFrame(() => requestAnimationFrame(() => tip.classList.remove('out')));
  };

  const start = () => {
    if (at >= 0) return;
    own.hidden = true;
    demo.hidden = false;
    if (head) head.hidden = false;
    scrim.hidden = tip.hidden = bar.hidden = false;
    toast.hidden = true;
    root.classList.add('touring');
    show(0);
    next.focus({ preventScroll: true });
  };

  const stop = () => {
    if (at < 0) return;
    at = -1;
    if (target) target.classList.remove('tlit');
    target = null;
    markSeen();
    scrim.hidden = tip.hidden = bar.hidden = true;
    demo.hidden = true;
    if (head) head.hidden = true;
    own.hidden = false;
    root.classList.remove('touring');
    delete end.dataset.held;
    end.style.setProperty('--p', '0');
    end.classList.remove('on');
    window.scrollTo({ top: 0 });
    if (heading) heading.focus({ preventScroll: true });
    toast.hidden = false;
    setTimeout(() => { toast.hidden = true; }, TOAST_MS);
  };

  back.addEventListener('click', () => { if (at > 0) show(at - 1); });
  next.addEventListener('click', () => { if (at === total - 1) stop(); else if (at >= 0) show(at + 1); });
  end.addEventListener('b-held', stop);
  // A new window width moves the cards: put the tip back by its card (the toolbar of a phone's
  // browser growing or shrinking changes only the height, and needs nothing).
  let width = window.innerWidth;
  window.addEventListener('resize', () => {
    if (at < 0 || window.innerWidth === width) return;
    width = window.innerWidth;
    place(false);
  });

  // Keys: ← and → move; Esc held for the same time as ✕ ends the tour, filling ✕'s ring.
  const holdMs = Number(end.dataset.hold);
  let escStart = null;
  let escFrame = 0;
  const escTick = (now) => {
    if (escStart === null) return;
    const p = Math.min(1, (now - escStart) / holdMs);
    end.style.setProperty('--p', String(p));
    if (p >= 1) { escStart = null; bar.classList.remove('esc'); end.classList.remove('on'); stop(); return; }
    escFrame = requestAnimationFrame(escTick);
  };
  document.addEventListener('keydown', (e) => {
    if (at < 0) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); next.click(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); back.click(); }
    else if (e.key === 'Escape' && !e.repeat && escStart === null) {
      e.preventDefault();
      escStart = performance.now();
      bar.classList.add('esc');
      end.classList.add('on');
      escFrame = requestAnimationFrame(escTick);
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.key !== 'Escape' || escStart === null) return;
    escStart = null;
    cancelAnimationFrame(escFrame);
    bar.classList.remove('esc');
    end.classList.remove('on');
    end.style.setProperty('--p', '0');
  });

  const params = new URLSearchParams(location.search);
  if (params.has('tour')) {
    params.delete('tour');
    const rest = params.toString();
    history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
    start();
  } else if (perAccount) {
    // Once per account: wait for the account's mark (the first readable answer decides).
    document.addEventListener('tickr:tour-mark', (e) => {
      const carried = flag() === true; // seen here before the mark existed
      forget(); // read once, on the first readable mark, whatever it says
      if (e.detail.seen) return;
      if (carried) markSeen(); // record it, do not show again
      else start(); // not set, or storage unreadable: the account's mark decides
    }, { once: true });
  } else if (flag() === false) { // storage unreadable: do not start a tour that would show every time
    start();
  }
})();
