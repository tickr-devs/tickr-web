// tickr.bot home page (site 2.0, board Site2Main): plays the example journal line by line and puts
// the "now" line on the trading day at the real New York time. Without this file the journal shows
// all its lines, the day has no "now" line and the seven checks stay still.
(function () {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LINE_MS = 1600; // one journal line after another (board Site2Main)
  const REST_MS = 4000; // the full journal stays this long before it plays again
  const FIRST = 3; // lines shown at once when it starts

  const journal = document.querySelector('[data-journal]');
  const pnl = document.querySelector('[data-pnl-now]');
  if (journal && !reduce) {
    const lines = Array.from(journal.children);
    let n = FIRST;
    const show = () => {
      lines.forEach((li, i) => {
        li.classList.toggle('on', i < n);
        li.classList.toggle('last', i === n - 1);
      });
      if (pnl) pnl.textContent = lines[n - 1].dataset.pnl;
    };
    const step = () => {
      const full = n >= lines.length;
      n = full ? FIRST : n + 1;
      show();
      setTimeout(step, n >= lines.length ? REST_MS : LINE_MS);
    };
    journal.classList.add('run');
    show();
    setTimeout(step, LINE_MS);
  }

  // The trading day runs 4:00 to 20:00 New York time. The line shows only on a weekday inside it;
  // it does not know market holidays, so the label says "now", never "open".
  const DAY_START_MIN = 4 * 60;
  const DAY_END_MIN = 20 * 60;
  const MINUTE_MS = 60 * 1000;
  const now = document.querySelector('[data-now]');
  const label = document.querySelector('[data-now-label]');
  if (now && label) {
    const place = () => {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23'
      }).formatToParts(new Date()).map(p => [p.type, p.value]));
      const minute = Number(parts.hour) * 60 + Number(parts.minute);
      const weekday = parts.weekday !== 'Sat' && parts.weekday !== 'Sun';
      const inside = weekday && minute >= DAY_START_MIN && minute <= DAY_END_MIN;
      now.hidden = label.hidden = !inside;
      if (inside) now.style.left = ((minute - DAY_START_MIN) / (DAY_END_MIN - DAY_START_MIN) * 100) + '%';
    };
    place();
    setInterval(place, MINUTE_MS);
  }
  // Funnel motion (p-funnelmotion A). The stage values arrive once, when the stages come into view:
  // a stage's ring sends one wave, then a dot in the next stage's colour runs along the rail to it,
  // which waves when the dot arrives, down to the last stage. Nothing moves after that. Where the
  // stages wrap (no rail), there is no dot. Reduce Motion: no dot, each wave is a short flash.
  const WAVE_MS = 800; // one ring wave
  const WAVE_SCALE = 1.85; // the wave grows to this size of the ring as it fades
  const DOT_MS = 500; // the dot's run between two stages
  const FLASH_MS = 300; // the Reduce Motion flash
  const pipe = document.querySelector('.hm-pipe');
  const rail = pipe && pipe.querySelector('.hm-rail');
  if (pipe && rail && 'IntersectionObserver' in window && Element.prototype.animate) {
    const rings = Array.from(pipe.querySelectorAll('.hm-nb'));
    const waves = rings.map((nb) => {
      const w = document.createElement('span');
      w.className = 'hm-wv';
      w.setAttribute('aria-hidden', 'true');
      nb.append(w);
      return w;
    });
    const dot = document.createElement('span');
    dot.className = 'hm-dot';
    dot.setAttribute('aria-hidden', 'true');
    pipe.append(dot);
    const wave = (i) => (reduce
      ? waves[i].animate([{ opacity: 0 }, { opacity: 0.9 }, { opacity: 0 }], { duration: FLASH_MS })
      : waves[i].animate([{ opacity: 0.9, transform: 'scale(1)' }, { opacity: 0, transform: `scale(${WAVE_SCALE})` }],
        { duration: WAVE_MS, easing: 'cubic-bezier(.2,.8,.2,1)' }));
    const centre = (el) => {
      const a = el.getBoundingClientRect();
      const b = pipe.getBoundingClientRect();
      return a.left + a.width / 2 - b.left;
    };
    const run = async (i) => {
      const ring = wave(i);
      if (i + 1 >= rings.length) return;
      const half = dot.offsetWidth / 2;
      if (reduce || getComputedStyle(rail).display === 'none') {
        await ring.finished.catch(() => {});
      } else {
        dot.style.background = getComputedStyle(rings[i + 1].parentElement).getPropertyValue('--c');
        await dot.animate([
          { opacity: 1, transform: `translateX(${centre(rings[i]) - half}px)` },
          { opacity: 1, transform: `translateX(${centre(rings[i + 1]) - half}px)` }
        ], { duration: DOT_MS, easing: 'cubic-bezier(.45,0,.25,1)' }).finished.catch(() => {});
      }
      run(i + 1);
    };
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      run(0);
    }, { threshold: 0.5 });
    seen.observe(pipe);
  }
})();
