// tickr.bot account tour (specs p-tour, p-tipctl, p-tourbar; board TourSpec). Eight tips over the
// example day on Overview: the user's own cards are hidden and the example shows with the Demo data
// pill; nothing here sends anything. The bar at the bottom holds the controls: hold ✕ (or Esc) to
// end, ‹ and › (or ← and →) to move, ✓ Done on the last tip. Ending in any way brings the user's own
// page back at once with a 3 s toast.
// It starts by itself once, on the first Overview after sign-in in this browser, and again from the
// account menu (Overview?tour=1). Without this file the Overview is the user's own and nothing else.
(function () {
  const bar = document.querySelector('[data-tour]');
  const demo = document.querySelector('[data-demo]');
  const own = document.querySelector('[data-own]');
  if (!bar || !demo || !own) return;

  const SEEN_KEY = 'tickr.tour_seen'; // this browser has seen or ended the tour
  const TOAST_MS = 3000; // the end toast stays this long (p-tipctl)
  const GAP = 12; // between the lit card, its tip and the bar (p-tourbar)
  const EDGE = 16; // the tip keeps this far from the window's sides
  const root = document.documentElement;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const steps = Array.from(document.querySelectorAll('[data-tour-steps] > li'));
  const pill = document.querySelector('[data-demo-pill]');
  const scrim = document.querySelector('[data-tour-scrim]');
  const spot = scrim.querySelector('.tspot');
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
  let frame = 0;

  const seen = () => { try { return localStorage.getItem(SEEN_KEY) !== null; } catch (e) { return true; } };
  const markSeen = () => { try { localStorage.setItem(SEEN_KEY, '1'); } catch (e) { /* private window: shows again */ } };

  // The free band for the tip and the lit card: below the top bar and the Demo data pill (both
  // above the scrim), above ✕'s hold label (it rises over the bar and never covers the tip).
  const band = () => {
    const top = Math.max(header && header.offsetParent ? header.getBoundingClientRect().bottom : 0,
      pill ? pill.getBoundingClientRect().bottom : 0) + GAP;
    const bottom = bar.getBoundingClientRect().top - label.offsetHeight - GAP * 2;
    return { top, bottom };
  };

  // Light the target and put the tip below it if it fits above the bar, else above it; a card too
  // tall for both keeps its tip just above the bar.
  const place = () => {
    frame = 0;
    if (!target) return;
    const r = target.getBoundingClientRect();
    spot.style.width = r.width + 'px';
    spot.style.height = r.height + 'px';
    spot.style.transform = `translate(${r.left}px, ${r.top}px)`;
    const { top: bandTop, bottom: bandBottom } = band();
    const h = tip.offsetHeight;
    const w = tip.offsetWidth;
    let below = r.bottom + GAP + h <= bandBottom;
    let y;
    if (below) y = r.bottom + GAP;
    else if (r.top - GAP - h >= bandTop) y = r.top - GAP - h;
    else { below = true; y = bandBottom - h; }
    const x = Math.min(Math.max(EDGE, r.left), window.innerWidth - EDGE - w);
    const arrow = Math.min(Math.max(GAP * 2, r.left + Math.min(r.width / 2, w / 2) - x), w - GAP * 2);
    tip.classList.toggle('below', below);
    tip.classList.toggle('above', !below);
    tip.style.setProperty('--ax', arrow + 'px');
    tip.style.transform = `translate(${x}px, ${y}px)`;
  };

  // Scroll so the card and its tip fit in the band together, else the card's top at the band's top.
  const bring = () => {
    const r = target.getBoundingClientRect();
    const { top: bandTop, bottom: bandBottom } = band();
    const need = r.height + GAP + tip.offsetHeight;
    const room = bandBottom - bandTop;
    const want = need <= room ? bandTop + (room - need) / 2 : bandTop;
    window.scrollBy({ top: r.top - want, behavior: reduce ? 'auto' : 'smooth' });
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };

  // The light and the tip glide to a new card (CSS .tmove); while the page scrolls they follow it.
  const MOVE_MS = 320;
  let moveTimer = 0;
  const show = (n) => {
    const glide = at >= 0;
    at = n;
    root.classList.toggle('tmove', glide);
    clearTimeout(moveTimer);
    if (glide) moveTimer = setTimeout(() => root.classList.remove('tmove'), MOVE_MS);
    const step = steps[n];
    target = demo.querySelector(`[data-step="${step.dataset.for}"]`);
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
    bring();
    schedule();
  };

  const start = () => {
    if (at >= 0) return;
    own.hidden = true;
    demo.hidden = false;
    if (pill) pill.hidden = false;
    scrim.hidden = tip.hidden = bar.hidden = false;
    toast.hidden = true;
    root.classList.add('touring');
    show(0);
    next.focus({ preventScroll: true });
  };

  const stop = () => {
    if (at < 0) return;
    at = -1;
    target = null;
    markSeen();
    scrim.hidden = tip.hidden = bar.hidden = true;
    demo.hidden = true;
    own.hidden = false;
    if (pill) pill.hidden = true;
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
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);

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
  } else if (!seen()) {
    start();
  }
})();
