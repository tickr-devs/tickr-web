// tickr.bot Apps page, the devices signed in to the bot (views.apps sets data-bot-api only for an
// admin when the site knows the bot's API origin). Sign-in and the socket are the shared live.js;
// this file watches /devices (devices-v1: the account's sign-ins, the caller first) and fills the
// list. A row opens to its details and a hold to sign that device out (DELETE /devices?id=); below
// the list a hold signs every other device out (DELETE /devices?others=1). Each is sent once, never
// retried; the list then shows what the bot says. Rows are kept by id, so an answer that only moves
// a time leaves an opened row, its focus and a waiting sign-out as they are. Words come from the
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
  const icon = (d) => {
    if (d.kind === 'web') return icons.globe;
    const fam = family(d);
    return fam ? icons[fam[2]] : icons.devices;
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

  // A row's words, written again on every answer into the same element.
  const fill = (el, d) => {
    const k = (key) => el.querySelector(`[data-k="${key}"]`);
    k('icon').innerHTML = icon(d);
    k('name').textContent = name(d);
    if (d.this_device) {
      el.dataset.this = '1';
      k('this').textContent = words[d.kind === 'web' ? 'this-web' : 'this-app'];
      k('this').hidden = false;
    }
    k('line').textContent = [app(d), d.os].filter(Boolean).join(' · ') || words.unknown;
    const active = d.last_active_at ? `${words.active} ${ago(d.last_active_at)}` : words.never;
    k('when').textContent = d.signed_in_at ? `${active} · ${words.signed} ${date(d.signed_in_at)}` : active;
    k('app').textContent = app(d) || words.unknown;
    k('os').textContent = d.os || words.unknown;
    k('signed').textContent = d.signed_in_at ? date(d.signed_in_at) : words.unknown;
    k('active').textContent = d.last_active_at ? date(d.last_active_at) : words.never;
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
    // keep their focus and a hold in progress. Anything else in the list (the first answer's
    // placeholder) is removed after them.
    order.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null); });
    while (list.children.length > order.length) list.lastElementChild.remove();
    // buttons.js binds the holds of new rows only (binding one twice would double its events).
    added.forEach((el) => el.dispatchEvent(new CustomEvent('tickr:swap', { bubbles: true })));
    if (changed || added.length) failed.hidden = true;
    f('count-word').textContent = `${words.count} · ${doc.devices.length}`;
    f('others-box').hidden = !doc.devices.some((d) => !d.this_device);
    return true;
  };

  live = window.TickrLive.start(box, { watches: ['devices'], render });
  ({ words } = live);
  box.addEventListener('tickr:signin', () => { failed.hidden = true; });
  const others = f('others-box').querySelector('button');
  others.addEventListener('b-held', async (e) => {
    if (await signOut(e.currentTarget, '/devices?others=1')) {
      rows.forEach((el, id) => { if (!el.dataset.this) { el.remove(); rows.delete(id); } });
      f('others-box').hidden = true;
    }
  });
})();
