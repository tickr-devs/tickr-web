// tickr.bot pull to refresh on touch screens (spec p-webptr, board Site2Refresh), with the apps' ring
// instead of the browser's own pull, on every page: the account area, the sign-in pages and the
// public site. At the top of the page a downward pull moves the page with iOS-style resistance while
// the ring's arc fills; the arc is full at FULL_PX of offset. Released full, the page holds HOLD_PX
// down and the ring turns with a short arc until the page is read again; then the page settles.
// Released early, it springs back and nothing is read. Only transform, opacity and the arc move.
//
// How a page is read again:
// - An account page swaps its own content in place ([data-own], else .shell .inner): the scroll
//   position and open sections stay, and any field the user has typed into keeps its value.
// - A page whose content has scripts that bind at load (passkey forms), or that has no such
//   container (sign-in, public site), reloads. If one of its fields holds typed text, it does not
//   reload (a reload would lose it): the ring turns once and the page stays as it is.
// After an in-place swap a card whose rows changed glides to its new height (spec p-cardmotion,
// variant A, as the apps' Motion.standard): the card, its new rows and the cards below move
// together on one spring instead of jumping. Reduce Motion swaps at once.
// Without this file, or with a mouse, nothing changes.
(function () {
  if (!window.matchMedia('(pointer: coarse)').matches) return;
  const root = document.documentElement;
  const page = document.body;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const FULL_PX = 174; // page offset at which the arc is full and a release refreshes
  const HOLD_PX = 60; // the page holds this far down while the data is read
  const TURN_MS = 900; // the ring turns at least this long, so a fast read is still seen
  const SETTLE_MS = 1000; // the page settles back after a refresh
  const SPRING_MS = 450; // an early release springs back
  const RESIST = 0.55; // rubber-band constant, as UIScrollView's
  const RING = 28; // ring size in px
  const GLIDE_MS = 600; // a card's height glide: the apps' spring (response 0.5 s) settled
  const RESPONSE = 0.5; // spring period in seconds, as the apps' Motion.standard
  const DAMPING = 0.85; // spring damping fraction, as the apps' Motion.standard: no bounce
  const ROW_RISE_PX = 8; // a new row slides down this far as it fades in
  const SAMPLES = 40; // points of the spring curve handed to CSS linear()

  root.classList.add('ptr');
  const ring = document.createElement('div');
  ring.className = 'ptr-ring';
  ring.setAttribute('aria-hidden', 'true');
  ring.innerHTML = '<svg viewBox="0 0 28 28"><circle class="tr" cx="14" cy="14" r="11.75"/>'
    + '<circle class="fg" cx="14" cy="14" r="11.75" pathLength="100"/></svg>';
  root.append(ring); // outside the moving body, so it stays where it is put

  // Rubber band: the page follows the finger less and less, never past the screen's height.
  const rubber = (dy) => {
    const d = window.innerHeight;
    return (1 - 1 / ((dy * RESIST) / d + 1)) * d;
  };

  const show = (offset, fill) => {
    page.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : '';
    ring.style.transform = `translate3d(-50%, ${Math.max(0, offset / 2 - RING / 2)}px, 0)`;
    ring.style.opacity = offset ? String(Math.min(1, offset / HOLD_PX)) : '0';
    ring.style.setProperty('--p', String(fill));
  };

  const glide = (ms, ease) => {
    page.style.transition = reduce ? 'none' : `transform ${ms}ms ${ease}`;
    ring.style.transition = reduce ? 'none' : `transform ${ms}ms ${ease}, opacity ${ms}ms ease`;
  };
  const still = () => { page.style.transition = ''; ring.style.transition = ''; };
  const rest = () => {
    still();
    ring.classList.remove('spin');
    show(0, 0);
  };

  // Fields a person types into or picks, and whether they changed since the page loaded.
  const FIELDS = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]), textarea, select';
  const changed = (f) => {
    if (f.type === 'checkbox' || f.type === 'radio') return f.checked !== f.defaultChecked;
    if (f.tagName === 'SELECT') return Array.from(f.options).some((o) => o.selected !== o.defaultSelected);
    if (f.type === 'file') return f.files && f.files.length > 0;
    return f.value !== f.defaultValue;
  };
  const typed = (box) => Array.from(box.querySelectorAll(FIELDS)).filter(changed);
  const key = (f) => `${f.form ? f.form.getAttribute('action') : ''}|${f.tagName}|${f.type}|${f.name}`;

  const pick = (d) => d.querySelector('[data-own]') || d.querySelector('.shell .inner');

  // Read the page again. Resolves when the page was swapped or left as it is, and never resolves
  // when it reloads: the ring turns for at least `turned`, then on until the new page shows.
  // A reload is a new GET of this address, never location.reload(): a page drawn by a POST (a
  // failed sign-in, a wrong code) would send that form again. The fragment is dropped, as a
  // navigation to the same address with one only scrolls.
  const again = () => location.replace(location.href.split('#')[0]);
  const reload = async (turned, go) => {
    await turned;
    go();
    return new Promise(() => {});
  };
  const reread = async (turned) => {
    const now = pick(document);
    const dirty = typed(document);
    if (!now) {
      if (dirty.length) return;
      return reload(turned, () => again());
    }
    const res = await fetch(location.href, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
    const same = new URL(res.url).pathname === location.pathname;
    if (!res.ok || !same) return reload(turned, () => location.assign(res.url));
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const fresh = pick(doc);
    if (!fresh || fresh.querySelector('script, [data-allauth-onload]')) {
      if (dirty.length) return;
      return reload(turned, () => again());
    }
    // Typed values, by form, kind and name (several of one name keep their order).
    const kept = new Map();
    typed(now).forEach((f) => {
      const k = key(f);
      if (!kept.has(k)) kept.set(k, []);
      kept.get(k).push(f);
    });
    const open = Array.from(now.querySelectorAll('details')).map((d) => d.open);
    const focused = now.contains(document.activeElement) ? key(document.activeElement) : null;
    const before = cards(now);
    now.replaceChildren(...Array.from(fresh.childNodes).map((n) => document.importNode(n, true)));
    regrow(now, before);
    now.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; });
    const seen = new Map();
    now.querySelectorAll(FIELDS).forEach((f) => {
      const k = key(f);
      const i = seen.get(k) || 0;
      seen.set(k, i + 1);
      const was = (kept.get(k) || [])[i];
      if (!was) return;
      if (f.type === 'checkbox' || f.type === 'radio') f.checked = was.checked;
      else if (f.tagName === 'SELECT') Array.from(f.options).forEach((o, j) => { o.selected = was.options[j] ? was.options[j].selected : o.selected; });
      else if (f.type !== 'file') f.value = was.value;
      if (k === focused) f.focus({ preventScroll: true });
    });
    root.classList.add('ptr-swapped'); // the new cards are already here: no rise-in again
    now.dispatchEvent(new CustomEvent('tickr:swap', { bubbles: true }));
  };

  // The apps' spring as a CSS easing: x(t) of a damped spring sampled over GLIDE_MS.
  const spring = (() => {
    const w = 2 * Math.PI / RESPONSE;
    const wd = w * Math.sqrt(1 - DAMPING * DAMPING);
    const points = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES * GLIDE_MS / 1000;
      const x = i === SAMPLES ? 1 : 1 - Math.exp(-DAMPING * w * t) * (Math.cos(wd * t) + DAMPING * w / wd * Math.sin(wd * t));
      points.push(x.toFixed(4));
    }
    const curve = 'linear(' + points.join(',') + ')';
    return CSS.supports('animation-timing-function', curve) ? curve : 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  })();
  const ROWS = 'tr, li, .dpos';
  // Each card's key (its place and its title, never a count in its header, which changes with
  // its rows), height and row texts, before a swap.
  const cardKey = (card, i) => {
    const title = card.querySelector('.lbl');
    return i + '|' + (title ? title.textContent.trim() : '');
  };
  const cards = (box) => {
    const seen = new Map();
    box.querySelectorAll('.card').forEach((card, i) => {
      seen.set(cardKey(card, i), {
        height: card.getBoundingClientRect().height,
        rows: new Set(Array.from(card.querySelectorAll(ROWS)).map((r) => r.textContent.trim())),
      });
    });
    return seen;
  };
  // A card that changed height starts at its old one and springs to the new; rows it did not
  // have fade in sliding down. Cards whose height is the same are left alone.
  const regrow = (box, before) => {
    if (reduce) return;
    box.querySelectorAll('.card').forEach((card, i) => {
      const was = before.get(cardKey(card, i));
      if (!was) return;
      const height = card.getBoundingClientRect().height;
      if (Math.abs(height - was.height) < 1) return;
      // Heights are border-box (getBoundingClientRect), and the card hides its rows below the
      // moving edge until the glide ends.
      const done = () => { card.style.overflow = ''; card.style.boxSizing = ''; };
      card.style.overflow = 'hidden';
      card.style.boxSizing = 'border-box';
      card.animate([{ height: was.height + 'px' }, { height: height + 'px' }], { duration: GLIDE_MS, easing: spring })
        .finished.then(done, done);
      card.querySelectorAll(ROWS).forEach((row) => {
        if (was.rows.has(row.textContent.trim())) return;
        row.animate([{ opacity: 0, transform: `translateY(-${ROW_RISE_PX}px)` }, { opacity: 1, transform: 'none' }],
          { duration: GLIDE_MS, easing: spring });
      });
    });
  };

  let startY = null;
  let startX = 0;
  let decided = false; // the first move decides: mostly sideways (a wide table) is not a pull
  let offset = 0;
  let busy = false;

  const allowed = () => window.scrollY <= 0 && !busy && !root.classList.contains('touring')
    && !root.classList.contains('menu-open')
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
    ring.classList.add('spin'); // the full arc shortens and turns (CSS) until the page is read
    const turned = new Promise((r) => setTimeout(r, TURN_MS));
    try {
      await reread(turned);
    } catch (err) {
      again();
      return;
    }
    await turned;
    glide(SETTLE_MS, 'cubic-bezier(.2,.8,.2,1)');
    offset = 0;
    show(0, 1);
    setTimeout(() => {
      rest();
      busy = false;
    }, reduce ? 0 : SETTLE_MS);
  };
  document.addEventListener('touchend', release);
  document.addEventListener('touchcancel', release);
  // Back to this page from the browser's page cache: start from rest, not mid-refresh.
  window.addEventListener('pageshow', (e) => { if (e.persisted) { rest(); busy = false; } });
})();
