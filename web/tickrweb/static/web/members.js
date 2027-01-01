// People through tickr-auth (cabinet/people.html, cabinet/early_access.html while the site grant is
// on): each change is made at tickr-auth with a fresh passkey proof of the owner made for that one
// change, then this site does its part (tickrweb/members.py): mails the invite link, ends the
// person's sessions, closes the account. One passkey per person; every request is sent once.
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
  // One change for one person: tickr-auth first, then this site with tickr-auth's receipt.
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
    const body = { receipt: done.receipt };
    if (kind !== 'remove') Object.assign(body, { email, invite: done.invite });
    if (lang) body.lang = lang;
    await site(url, body);
  };
  const say = (e) => {
    const key = e && e.code && banner.words[e.code] ? e.code
      : e && e.status === 429 ? 'busy' : e && (e.status === 401 || e.status === 403) ? 'refused' : 'down';
    banner.show(key);
  };
  // One change at a time: every control is off while one runs, and comes back as it was.
  const before = new Map();
  const busy = (on) => {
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
      banner.hide();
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
    banner.hide();
    busy(true);
    try {
      await change(b.dataset.member, b.dataset.email, b.dataset.url);
      window.location.replace(window.location.href.split('#')[0]);
    } catch (e) {
      busy(false);
      say(e);
      // Nothing changed here, so the button can be held again.
      ev.target.dispatchEvent(new CustomEvent('b-reset', { bubbles: true }));
    }
  }));
})();
