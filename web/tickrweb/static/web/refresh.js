// tickr.bot account area: pull to refresh on touch screens (spec p-webptr, board Site2Refresh), with
// the apps' ring instead of the browser's own pull. At the top of the page a downward pull moves the
// page with iOS-style resistance while the ring's arc fills; the arc is full at FULL_PX of offset.
// Released full, the page holds HOLD_PX down, the ring turns (at least one turn), the page's data is
// read again in place (no reload: the scroll position and open sections stay), and the page settles.
// Released early, it springs back and nothing is read. Only transform and opacity move. Without this
// file, or with a mouse, nothing changes. Only read-only pages load it (app/pull.html).
(function () {
  const shell = document.querySelector('.shell');
  if (!shell || !window.matchMedia('(pointer: coarse)').matches) return;
  const root = document.documentElement;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const FULL_PX = 174; // page offset at which the arc is full and a release refreshes
  const HOLD_PX = 60; // the page holds this far down while the data is read
  const TURN_MS = 900; // one turn of the ring; the refresh shows at least one
  const SETTLE_MS = 1000; // the page settles back after a refresh
  const SPRING_MS = 450; // an early release springs back
  const RESIST = 0.55; // rubber-band constant, as UIScrollView's
  const RING = 28; // ring size in px

  root.classList.add('ptr');
  const ring = document.createElement('div');
  ring.className = 'ptr-ring';
  ring.setAttribute('aria-hidden', 'true');
  ring.innerHTML = '<svg viewBox="0 0 28 28"><circle class="tr" cx="14" cy="14" r="11.75"/>'
    + '<circle class="fg" cx="14" cy="14" r="11.75" pathLength="100"/></svg>';
  document.body.append(ring);

  // Rubber band: the page follows the finger less and less, never past the screen's height.
  const rubber = (dy) => {
    const d = window.innerHeight;
    return (1 - 1 / ((dy * RESIST) / d + 1)) * d;
  };

  const show = (offset, fill) => {
    shell.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : '';
    ring.style.transform = `translate3d(-50%, ${Math.max(0, offset / 2 - RING / 2)}px, 0)`;
    ring.style.opacity = offset ? String(Math.min(1, offset / HOLD_PX)) : '0';
    ring.style.setProperty('--p', String(fill));
  };

  const glide = (ms, ease) => {
    const t = reduce ? 'none' : `transform ${ms}ms ${ease}`;
    shell.style.transition = t;
    ring.style.transition = reduce ? 'none' : `transform ${ms}ms ${ease}, opacity ${ms}ms ease`;
  };
  const still = () => { shell.style.transition = ''; ring.style.transition = ''; };

  // Read the page again and swap its own data in place. A page that is not the same page any more
  // (signed out, an error) shows as a normal load would.
  const reread = async () => {
    const res = await fetch(location.href, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
    const same = new URL(res.url).pathname === location.pathname;
    if (!res.ok || !same) { location.assign(res.url); return; }
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const pick = (d) => d.querySelector('[data-own]') || d.querySelector('.shell .inner');
    const now = pick(document);
    const fresh = pick(doc);
    if (!now || !fresh) { location.reload(); return; }
    const open = Array.from(now.querySelectorAll('details')).map((d) => d.open);
    now.replaceChildren(...Array.from(fresh.childNodes).map((n) => document.importNode(n, true)));
    now.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; });
    root.classList.add('ptr-swapped'); // the new cards are already here: no rise-in again
    now.dispatchEvent(new CustomEvent('tickr:swap', { bubbles: true }));
  };

  let startY = null;
  let startX = 0;
  let decided = false; // the first move decides: mostly sideways (a wide table) is not a pull
  let offset = 0;
  let busy = false;

  const allowed = () => window.scrollY <= 0 && !busy && !root.classList.contains('touring')
    && !document.querySelector('.mtop details[open], dialog[open]');

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || !allowed()) { startY = null; return; }
    startY = e.touches[0].clientY;
    startX = e.touches[0].clientX;
    decided = false;
    offset = 0;
    still();
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    if (!decided) {
      const dx = Math.abs(e.touches[0].clientX - startX);
      if (dx === 0 && dy === 0) return;
      decided = true;
      if (dx > dy) { startY = null; return; }
    }
    if (dy <= 0 || window.scrollY > 0) {
      if (offset) { offset = 0; show(0, 0); }
      return;
    }
    e.preventDefault();
    offset = rubber(dy);
    show(offset, Math.min(1, offset / FULL_PX));
  }, { passive: false });

  const release = async () => {
    if (startY === null) return;
    startY = null;
    if (offset < FULL_PX) {
      glide(SPRING_MS, 'cubic-bezier(.2,.9,.25,1)');
      offset = 0;
      show(0, 0);
      return;
    }
    busy = true;
    glide(SPRING_MS, 'cubic-bezier(.2,.9,.25,1)');
    show(HOLD_PX, 1);
    ring.classList.add('spin');
    const turned = new Promise((r) => setTimeout(r, TURN_MS));
    try {
      await reread();
    } catch (err) {
      location.reload();
      return;
    }
    await turned;
    ring.classList.remove('spin');
    glide(SETTLE_MS, 'cubic-bezier(.2,.8,.2,1)');
    offset = 0;
    show(0, 1);
    setTimeout(() => {
      still();
      ring.style.setProperty('--p', '0');
      busy = false;
    }, reduce ? 0 : SETTLE_MS);
  };
  document.addEventListener('touchend', release);
  document.addEventListener('touchcancel', release);
})();
