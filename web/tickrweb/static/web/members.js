// People through tickr-auth (cabinet/people.html, cabinet/early_access.html while the site grant is
// on): each change is made at tickr-auth with a fresh passkey proof of the owner made for that one
// change, then this site does its part (tickrweb/members.py): mails the invite link, ends the
// person's sessions, closes the account. One passkey per person; every request is sent once.
// A person with a bot of their own is removed in steps: tickr-auth empties the bot first and closes
// the account last. Its answer then holds a token that reads how far it is (member/removal), kept in
// this browser; the page shows the steps, and at the end the site does its part with the receipt.
// Without the token (another browser) Remove goes on with the same removal and gets a new one, or
// the receipt when tickr-auth has closed the account already.
(function () {
  const box = document.getElementById('mb');
  if (!box) return;
  const A = window.TickrAuth;
  const api = box.dataset.botApi;
  const csrf = box.dataset.csrf;
  const banner = A.banner(box);
  const PURPOSE = { invite: 'member-invite', again: 'member-invite-again', remove: 'member-remove' };
  const ROUTE = { invite: '/invite/create', again: '/invite/again', remove: '/member/remove' };
  const failure = (status, code) => Object.assign(new Error(String(status)), { status, code });
  const proof = async (kind) => {
    const cred = await A.assertion(await A.call(api, '/passkey/challenge', { purpose: PURPOSE[kind] }));
    if (!cred) throw failure(0, 'cancel');
    return cred;
  };
  // The site's part comes after tickr-auth made the change: any failure here says so.
  const site = async (url, body) => {
    let r;
    try {
      r = await fetch(url, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf }, body: JSON.stringify(body),
      });
    } catch (e) {
      throw failure(0, 'site');
    }
    if (r.status === 204) return;
    let doc = null;
    try { doc = await r.json(); } catch (e) { doc = null; }
    throw failure(r.status, doc && doc.error === 'mail_failed' ? 'mail_failed' : 'site');
  };
  const WATCH_MS = 10000; // between two looks at a removal: the bot reports every few seconds
  const STEPS = ['waiting', 'closing_positions', 'deleting_key', 'closed'];
  const locale = `${(document.documentElement.lang || 'en').split('-')[0]}-US`; // as the other pages
  const day = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' });
  const keyOf = (card) => `tickr-removal-${card.dataset.person}`;
  const stored = (card) => { try { return localStorage.getItem(keyOf(card)); } catch (e) { return null; } };
  const store = (card, token) => { try { localStorage.setItem(keyOf(card), token); } catch (e) { /* blocked: shown until the page is left */ } };
  const forget = (card) => { try { localStorage.removeItem(keyOf(card)); } catch (e) { /* blocked: nothing to clear */ } };
  // What tickr-auth said, or a refusal: a page that guesses would tell the site, or the owner, of a
  // change nobody made. {closing, at, stopped} while the bot is emptied, {receipt} once it is made.
  const answer = (kind, told) => {
    const text = (v) => typeof v === 'string' && v !== '';
    if (kind === 'remove' && told && told.status === 'closing') {
      const at = STEPS.indexOf(told.state);
      const stopped = told.buys_stopped_at === null ? null : new Date(text(told.buys_stopped_at) ? told.buys_stopped_at : NaN);
      if (at >= 0 && !(stopped && Number.isNaN(stopped.getTime()))) return { closing: true, at, stopped };
    } else if (told && text(told.receipt) && (kind === 'remove' ? told.status === 'ok' : text(told.invite))) {
      return { receipt: told.receipt };
    }
    throw failure(0, 'unreadable');
  };
  const buttons = (card) => card.querySelector('[data-changes]');
  const showSteps = (card, { at, stopped }) => {
    const list = card.querySelector('[data-removing]');
    list.querySelectorAll('[data-step]').forEach((li, i) => {
      li.className = i < at ? 'done' : i === at ? 'now' : '';
      if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
    list.querySelector('[data-stopped]').textContent = stopped ? `${day.format(stopped)} ET` : '';
    buttons(card).hidden = true;
    list.hidden = false;
  };
  // The buttons again, each ready for a new hold.
  const showButtons = (card) => {
    card.querySelector('[data-removing]').hidden = true;
    buttons(card).hidden = false;
    buttons(card).querySelectorAll('button').forEach((b) => {
      b.disabled = false;
      b.dispatchEvent(new CustomEvent('b-reset', { bubbles: true }));
    });
  };
  // No answer (a lost network, too many tries, an error there) is asked again; a refusal is not.
  const noAnswer = (e) => e.code !== 'unreadable' && (!e.status || e.status === 429 || e.status >= 500);
  const watching = new Map(); // each card's token now looked at: a newer one ends the older's looks
  // Whose message the banner shows: a card whose buttons are off while tickr-auth does not answer,
  // 'change' for any other, null for none. A look takes down only its own card's.
  let says = null;
  const quiet = () => { says = null; banner.hide(); };
  const follow = (card, token, wait) => {
    watching.set(card, token);
    if (wait) setTimeout(look, WATCH_MS, card, token); else look(card, token);
  };
  // One look at a removal, and the next, until it is over. Its end reloads the page or shows a
  // banner, so while a change runs it waits for the next look: the change's receipt is not lost.
  const look = async (card, token) => {
    if (watching.get(card) !== token) return;
    let told = null;
    let failed = null;
    try {
      told = answer('remove', await A.call(api, '/member/removal', { watch: token }));
    } catch (e) {
      failed = e;
    }
    if (watching.get(card) !== token) return;
    if (told && told.closing) {
      showSteps(card, told);
      if (says === card) quiet();
    }
    if (running || (told ? told.closing : noAnswer(failed))) {
      // Loaded with a removal under way and no answer yet: the card's buttons are off, so say why,
      // unless the banner holds a change's refusal, which is to be read first.
      if (failed && !running && !buttons(card).hidden && says === null) {
        say(failed);
        says = card;
      }
      follow(card, token, true);
      return;
    }
    if (failed) {
      const newer = stored(card); // another tab may have asked again
      if (newer && newer !== token) { follow(card, newer); return; }
      watching.delete(card);
      if (failed.status === 401) forget(card);
      showButtons(card);
      say(failed.code === 'unreadable' ? failed : failure(failed.status, 'watch_ended'));
      return;
    }
    busy(true);
    try {
      await site(card.querySelector('[data-removing]').dataset.url, { receipt: told.receipt });
    } catch (e) {
      busy(false);
      say(e); // the token stays: the next load asks for a new receipt
      return;
    }
    forget(card);
    window.location.replace(window.location.href.split('#')[0]);
  };
  // One change for one person: tickr-auth first, then this site with tickr-auth's receipt. True when
  // it is made; false for a removal that only started, whose card shows the steps.
  const change = async (kind, email, url, lang) => {
    let done;
    try {
      done = await A.call(api, ROUTE[kind], { proof: await proof(kind), email });
    } catch (e) {
      // An earlier invite whose answer was lost: tickr-auth has the person, this site does not
      // (People lists every account here), so the invite is made again at tickr-auth.
      const known = box.querySelector(`tr[data-email="${CSS.escape(email.toLowerCase())}"]`);
      if (!(kind === 'invite' && e && e.code === 'account_exists' && box.dataset.page === 'people' && !known)) throw e;
      done = await A.call(api, ROUTE.again, { proof: await proof('again'), email });
    }
    const made = answer(kind, done);
    if (made.closing) {
      if (typeof done.watch !== 'string' || !done.watch) throw failure(0, 'unreadable');
      const card = box.querySelector(`[data-person]:has([data-member="remove"][data-email="${CSS.escape(email)}"])`);
      store(card, done.watch);
      showSteps(card, made);
      follow(card, done.watch, true);
      return false;
    }
    const body = { receipt: made.receipt };
    if (kind !== 'remove') Object.assign(body, { email, invite: done.invite });
    if (lang) body.lang = lang;
    await site(url, body);
    return true;
  };
  const say = (e) => {
    const key = e && e.code && banner.words[e.code] ? e.code
      : e && e.status === 429 ? 'busy' : e && (e.status === 401 || e.status === 403) ? 'refused' : 'down';
    says = 'change';
    banner.show(key);
  };
  // One change at a time: every control is off while one runs, and comes back as it was.
  const before = new Map();
  let running = false;
  const busy = (on) => {
    running = on;
    if (on) {
      box.querySelectorAll('button, input').forEach((b) => { before.set(b, b.disabled); b.disabled = true; });
    } else {
      before.forEach((was, b) => { b.disabled = was; });
      before.clear();
    }
  };

  const form = box.querySelector('form[data-invite]');
  box.querySelectorAll('[data-lang] button').forEach((b) => b.addEventListener('click', () => {
    const seg = b.closest('[data-lang]');
    seg.querySelector('input').value = b.dataset.v;
    seg.querySelectorAll('button').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
  }));
  if (form) {
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      quiet();
      // Early access: the ticked rows; People: the typed address.
      const picked = Array.from(form.querySelectorAll('input[name="invite"]:checked'))
        .map((c) => ({ email: c.dataset.email, lang: c.dataset.lang, row: c }));
      if (form.email) picked.push({ email: form.email.value.trim(), lang: form.lang.value });
      busy(true);
      for (const p of picked) {
        try {
          await change('invite', p.email, form.dataset.invite, p.lang);
        } catch (e) {
          busy(false);
          say(e);
          return;
        }
        // Invited: the row is done, so a retry after a later failure starts with the next one.
        if (p.row) { p.row.checked = false; before.set(p.row, true); }
      }
      window.location.replace(window.location.href.split('#')[0]);
    });
  }
  // A new load, never reload() (it may bring back the controls this script disabled), and
  // without the fragment (a same-address navigation with one only scrolls).
  // The hold buttons' b-held event bubbles to the wrapper that names the change and the person.
  box.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('b-held', async (ev) => {
    quiet();
    busy(true);
    try {
      if (await change(b.dataset.member, b.dataset.email, b.dataset.url)) {
        window.location.replace(window.location.href.split('#')[0]);
      } else {
        busy(false);
      }
    } catch (e) {
      busy(false);
      say(e);
      // Nothing changed here, so the button can be held again.
      ev.target.dispatchEvent(new CustomEvent('b-reset', { bubbles: true }));
    }
  }));
  box.querySelectorAll('[data-person]').forEach((card) => {
    const token = stored(card);
    if (!token) return;
    // Removed already, perhaps from another browser: the token must not outlive the account.
    if (!card.querySelector('[data-removing]')) { forget(card); return; }
    buttons(card).querySelectorAll('button').forEach((b) => { b.disabled = true; });
    follow(card, token);
  });
})();
