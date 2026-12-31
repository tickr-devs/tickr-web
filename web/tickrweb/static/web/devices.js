// tickr.bot Apps page, the devices signed in to the bot (views.apps sets data-bot-api only for an
// admin when the site knows the bot's API origin). Sign-in and the socket are the shared live.js;
// this file watches /devices (devices-v1: the account's sign-ins, the caller first) and fills the
// list. A row opens to its details and a hold to sign that device out (DELETE /devices?id=); below
// the list a hold signs every other device out (DELETE /devices?others=1). Each is sent once, never
// retried; the list then shows what the bot says. Rows are kept by id, so an answer that only moves
// a time leaves an opened row, its focus and a waiting sign-out as they are. "Show city and IP"
// asks the bot for a binding, has the owner confirm it with a fresh passkey at tickr-auth, and
// trades the proof for one devices-places-v1 answer (POST /devices/places): each row then shows
// where it signed in from and was last used from. The places live only in this page's memory and
// are dropped when the tab is hidden; a new look needs a new passkey check. Words come from the
// page's templates.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive) return;
  const NO_CONTENT = 204;
  const SEC_MS = 1000;
  const MINUTE = 60;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`; // US formats in both languages, as the apps
  const rel = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const f = (name) => box.querySelector(`[data-f="${name}"]`);
  const rowTemplate = box.querySelector('template[data-row]');
  const icons = {};
  box.querySelector('template[data-icons]').content.querySelectorAll('[data-k]')
    .forEach((i) => { icons[i.dataset.k] = i.innerHTML; });
  const failed = box.querySelector('[data-out-failed]');
  let words = {};
  let live = null;

  // An app names its family by its system (iOS, iPadOS, macOS) or its model id (iPhone17,1).
  const FAMILIES = [['iPadOS', 'iPad', 'phone'], ['iOS', 'iPhone', 'phone'], ['macOS', 'Mac', 'laptop']];
  const family = (d) => FAMILIES.find(([os, name]) => (d.os || '').startsWith(os) || (d.model || '').startsWith(name));
  const name = (d) => {
    if (d.kind === 'web') return d.model || words.browser;
    const fam = family(d);
    return fam ? words[fam[1]] : words.device;
  };
  // The icon's name: the CSS gives each its tone (board PSiteLook).
  const iconKey = (d) => {
    if (d.kind === 'web') return 'globe';
    const fam = family(d);
    return fam ? fam[2] : 'devices';
  };
  // "ios 1.0 (42)" -> "tickr.bot 1.0 (42)": the platform word is the app's, not the person's.
  const app = (d) => (d.app ? `${words['app-name']} ${d.app.replace(/^[a-z]+ /, '')}` : null);
  const ago = (iso) => {
    const s = Math.round((new Date(iso).getTime() - Date.now()) / SEC_MS);
    const a = Math.abs(s);
    if (a < HOUR) return rel.format(Math.round(s / MINUTE), 'minute');
    if (a < DAY) return rel.format(Math.round(s / HOUR), 'hour');
    return rel.format(Math.round(s / DAY), 'day');
  };
  const date = (iso) => new Date(iso).toLocaleString(locale, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York',
  });

  // One sign-out, sent once. Whatever the answer, the button can be held again afterwards (a
  // refused one may be tried again; the others box may show again for a later sign-in).
  const signOut = async (button, path) => {
    failed.hidden = true;
    button.setAttribute('aria-busy', 'true');
    let status = 0;
    try { status = await live.send('DELETE', path); } catch { /* no answer: refused below */ }
    button.removeAttribute('aria-busy');
    button.dispatchEvent(new CustomEvent('b-reset', { bubbles: true }));
    if (status === NO_CONTENT) return true;
    // A session that ended while it waited shows the sign-in card instead: no failure line over it.
    failed.hidden = !box.querySelector('[data-signin]').hidden;
    return false;
  };

  const rows = new Map(); // row element by device id
  let places = new Map(); // devices-places-v1 rows by device id, for this showing only

  // "Brooklyn, New York, US · 203.0.113.7"; the address alone when the bot names no place.
  const where = (a) => (a && [[a.city, a.region, a.country].filter(Boolean).join(', '), a.address]
    .filter(Boolean).join(' · ')) || words.unknown;
  const city = (a) => (a && (a.city || a.region || a.country)) || null;

  // A row's words, written again on every answer into the same element.
  const fill = (el, d) => {
    const k = (key) => el.querySelector(`[data-k="${key}"]`);
    k('icon').innerHTML = icons[iconKey(d)];
    k('icon').dataset.tone = iconKey(d);
    k('name').textContent = name(d);
    if (d.this_device) {
      el.dataset.this = '1';
      k('this').textContent = words[d.kind === 'web' ? 'this-web' : 'this-app'];
      k('this').hidden = false;
    }
    k('line').textContent = [app(d), d.os].filter(Boolean).join(' · ') || words.unknown;
    const active = d.last_active_at ? `${words.active} ${ago(d.last_active_at)}` : words.never;
    // The line without a place, kept so forget() can write it back without an answer.
    el.dataset.when = d.signed_in_at ? `${active} · ${words.signed} ${date(d.signed_in_at)}` : active;
    k('when').textContent = el.dataset.when;
    k('app').textContent = app(d) || words.unknown;
    k('os').textContent = d.os || words.unknown;
    k('signed').textContent = d.signed_in_at ? date(d.signed_in_at) : words.unknown;
    k('active').textContent = d.last_active_at ? date(d.last_active_at) : words.never;
    const p = places.get(d.id);
    k('from-box').hidden = !p;
    if (p) {
      k('from').textContent = where(p.signed_in_from);
      k('last-from').textContent = where(p.last_from);
      const near = city(p.last_from) || city(p.signed_in_from);
      if (near) k('when').textContent += ` · ${near}`;
    } else {
      k('from').textContent = '';
      k('last-from').textContent = '';
    }
  };

  const row = (d) => {
    const el = rowTemplate.content.firstElementChild.cloneNode(true);
    const k = (key) => el.querySelector(`[data-k="${key}"]`);
    // Each row's line under its button gets an id of its own (the template's is shared).
    const note = el.querySelector('.b-note');
    if (note) {
      note.id = `d-note-${d.id}`;
      el.querySelector('.b-act').setAttribute('aria-describedby', note.id);
    }
    const out = k('out');
    if (d.this_device) {
      out.remove(); // this browser signs out with the site's own Sign out
    } else {
      out.querySelector('button').addEventListener('b-held', async (e) => {
        if (await signOut(e.currentTarget, `/devices?id=${encodeURIComponent(d.id)}`)) {
          el.remove();
          rows.delete(d.id);
        }
      });
    }
    return el;
  };

  const render = (docs) => {
    const doc = docs.devices;
    if (!doc || !Array.isArray(doc.devices)) return false; // off, or not this account's list
    const list = f('devices');
    const seen = new Set(doc.devices.map((d) => d.id));
    let changed = false; // a device came or went: an earlier refusal no longer describes the list
    rows.forEach((el, id) => { if (!seen.has(id)) { el.remove(); rows.delete(id); changed = true; } });
    const added = [];
    const order = doc.devices.map((d) => {
      let el = rows.get(d.id);
      if (!el) { el = row(d); rows.set(d.id, el); added.push(el); }
      fill(el, d);
      return el;
    });
    // Only a row that is new or out of place is inserted, so the others are never detached and
    // keep their focus and a hold in progress.
    order.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null); });
    // buttons.js binds the holds of new rows only (binding one twice would double its events).
    added.forEach((el) => el.dispatchEvent(new CustomEvent('tickr:swap', { bubbles: true })));
    if (changed || added.length) failed.hidden = true;
    f('count-word').textContent = `${words.count} · ${doc.devices.length}`;
    f('others-box').hidden = !doc.devices.some((d) => !d.this_device);
    return true;
  };

  let lastDocs = null;
  const shown = (docs) => { lastDocs = docs; return render(docs); };
  live = window.TickrLive.start(box, { watches: ['devices'], render: shown });
  ({ words } = live);
  // One showing of the places: a binding from the bot, a fresh passkey for it, the proof back to
  // the bot once. Any refusal says so and leaves the list as it was.
  const placesBox = f('places-box');
  const placesFailed = box.querySelector('[data-places-failed]');
  const attribution = f('attribution');
  // Drops this showing from memory and from every row itself, whatever the last answer was.
  const forget = () => {
    places = new Map();
    attribution.hidden = true;
    rows.forEach((el) => {
      const k = (key) => el.querySelector(`[data-k="${key}"]`);
      k('from-box').hidden = true;
      k('from').textContent = '';
      k('last-from').textContent = '';
      if (el.dataset.when !== undefined) k('when').textContent = el.dataset.when;
    });
  };
  // A session that ended takes the places with it: the next sign-in needs a new passkey check.
  box.addEventListener('tickr:signin', () => {
    failed.hidden = true;
    placesFailed.hidden = true;
    forget();
  });
  placesBox.querySelector('button').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    if (button.getAttribute('aria-busy')) return; // one check at a time
    placesFailed.hidden = true;
    button.setAttribute('aria-busy', 'true');
    let answer = null;
    try {
      const bound = await live.ask('POST', '/devices/places/challenge', {});
      if (bound.status !== 200 || !bound.body) throw new Error('binding');
      const { proof } = await live.placesProof(bound.body.challenge);
      const got = await live.ask('POST', '/devices/places', { proof });
      if (got.status === 200 && got.body && Array.isArray(got.body.places)) answer = got.body;
    } catch (x) {
      answer = x && x.cancelled ? false : null; // the passkey prompt was closed: no failure line
    }
    button.removeAttribute('aria-busy');
    if (!answer) {
      // A closed passkey prompt says nothing; a session that ended shows the sign-in card instead.
      placesFailed.hidden = answer === false || !box.querySelector('[data-signin]').hidden;
      return;
    }
    places = new Map(answer.places.map((p) => [p.id, p]));
    attribution.textContent = answer.attribution || '';
    attribution.hidden = !answer.attribution;
    if (lastDocs) render(lastDocs);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) forget(); });

  const others = f('others-box').querySelector('button');
  others.addEventListener('b-held', async (e) => {
    if (await signOut(e.currentTarget, '/devices?others=1')) {
      rows.forEach((el, id) => { if (!el.dataset.this) { el.remove(); rows.delete(id); } });
      f('others-box').hidden = true;
    }
  });
})();
