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
    const ch = await A.call(api, '/passkey/challenge', { purpose: PURPOSE[kind] });
    let cred = null;
    try {
      cred = await navigator.credentials.get({
        publicKey: { challenge: A.bytes(ch.challenge), rpId: ch.rp_id, timeout: ch.timeout_ms, userVerification: ch.user_verification },
      });
    } catch (e) { cred = null; }
    if (!cred) throw failure(0, 'cancel');
    return A.credentialJSON(cred);
  };
  const site = async (url, body) => {
    const r = await fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf }, body: JSON.stringify(body),
    });
    if (r.status === 204) return;
    let doc = null;
    try { doc = await r.json(); } catch (e) { doc = null; }
    throw failure(r.status, doc && doc.error === 'mail_failed' ? 'mail_failed' : 'site');
  };
  // One change for one person: tickr-auth first, then this site.
  const change = async (kind, email, url, lang) => {
    const done = await A.call(api, ROUTE[kind], { proof: await proof(kind), email });
    await site(url, kind === 'remove' ? {} : { email, invite: done.invite, lang });
  };
  const say = (e) => {
    const key = e && e.code && banner.words[e.code] ? e.code
      : e && e.status === 429 ? 'busy' : e && (e.status === 401 || e.status === 403) ? 'refused' : 'down';
    banner.show(key);
  };
  const busy = (on) => box.querySelectorAll('form button, form input, [data-lang] button').forEach((b) => { b.disabled = on; });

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
        .map((c) => ({ email: c.dataset.email, lang: c.dataset.lang }));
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
      }
      window.location.reload();
    });
  }
  // The hold buttons' b-held event bubbles to the wrapper that names the change and the person.
  box.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('b-held', async () => {
    banner.hide();
    busy(true);
    try {
      await change(b.dataset.member, b.dataset.email, b.dataset.url);
      window.location.reload();
    } catch (e) {
      busy(false);
      say(e);
    }
  }));
})();
