// tickr.bot home page (site 2.0, board Site2Main): plays the example journal line by line and puts
// the "now" line on the trading day at the real New York time. Without this file the journal shows
// all its lines and the day has no "now" line.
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
})();
