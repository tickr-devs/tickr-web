// The sign-in page while the site grant is on (account/login_auth.html): one sign-in at tickr-auth
// (the API's /auth/v1, client "tickr-web", no cookie) opens both sessions. Its answer carries the
// bot's web grant, which the API trades at POST /web/session for its own cookie, and the site grant,
// which this site trades at POST /api/site/session for its own session (tickrweb/sitegrant.py).
// Passkey, or email and password and then an authenticator code. Every request is sent once; a
// failure shows one reason from the page's <template data-words> and the page stays as it was.
(function () {
  const box = document.getElementById('si');
  if (!box) return;
  const CLIENT = 'tickr-web'; // tickr-auth [grant] web_clients: the site's client id
  const SITE_HEADER = { 'X-Tickr-Web': '1' }; // the API's CSRF header for POST /web/session
  const api = box.dataset.botApi;
  // Each reason: <p data-k> with its title in <b> and its text in <span>, read as text.
  const words = {};
  box.querySelector('template[data-words]').content.querySelectorAll('[data-k]').forEach((el) => {
    words[el.dataset.k] = [el.querySelector('b').textContent, el.querySelector('span').textContent];
  });
  const err = box.querySelector('[data-err]');
  const first = box.querySelector('[data-step="first"]');
  const code = box.querySelector('[data-step="code"]');
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const json = (cred) => {
    if (typeof cred.toJSON === 'function') return cred.toJSON();
    const r = cred.response;
    return {
      id: cred.id, rawId: b64u(cred.rawId), type: cred.type,
      response: {
        clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.authenticatorData),
        signature: b64u(r.signature), userHandle: r.userHandle ? b64u(r.userHandle) : null,
      },
    };
  };
  let pending = null;
  const busy = (on) => box.querySelectorAll('button').forEach((b) => { b.disabled = on; });
  const show = (key) => {
    const [title, text] = words[key];
    err.querySelector('[data-err-title]').textContent = title;
    err.querySelector('[data-err-text]').textContent = text;
    err.hidden = false;
    busy(false);
  };
  const fail = (status) => Object.assign(new Error(String(status)), { status });
  const auth = async (path, body) => {
    const r = await fetch(`${api}/auth/v1${path}`, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    let doc = null;
    try { doc = await r.json(); } catch (e) { doc = null; }
    if (!r.ok) throw Object.assign(fail(r.status), { code: doc && doc.error });
    return doc;
  };
  // Both sessions from one answer: the site's first (it is where the page goes next), then the bot's.
  const open = async (done) => {
    if (done.setup) { show('setup'); return; }
    if (!done.site_grant) { show('refused'); return; }
    const site = await fetch('/api/site/session', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRFToken': box.dataset.csrf },
      body: JSON.stringify({ site_grant: done.site_grant }),
    });
    if (!site.ok) { show(site.status === 403 ? 'refused' : 'down'); return; }
    if (done.grant) {
      // The bot's own session; the site works without it, and its pages ask again if it is missing.
      try {
        await fetch(`${api}/web/session`, {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json', ...SITE_HEADER },
          body: JSON.stringify({ grant: done.grant }),
        });
      } catch (e) { /* the bot's pages show their own sign-in */ }
    }
    window.location.assign(sameSite(box.dataset.next) || '/app');
  };
  // The server already kept only a path on this site (views.safe_next); checked again here.
  const sameSite = (next) => {
    if (!next) return null;
    try {
      const u = new URL(next, window.location.origin);
      return u.origin === window.location.origin ? u.pathname + u.search + u.hash : null;
    } catch (e) { return null; }
  };
  const reason = (e, fallback) => {
    if (e && e.status === 429) return 'busy';
    if (e && e.code === 'setup_required') return 'setup';
    if (e && (e.status === 401 || e.status === 403)) return fallback;
    return 'down';
  };

  box.querySelector('[data-passkey]').addEventListener('click', async () => {
    err.hidden = true;
    busy(true);
    let ch;
    try {
      ch = await auth('/passkey/challenge', { client: CLIENT });
    } catch (e) {
      show(reason(e, 'refused')); // no passkey sheet was shown
      return;
    }
    let cred;
    try {
      cred = await navigator.credentials.get({
        publicKey: { challenge: bytes(ch.challenge), rpId: ch.rp_id, timeout: ch.timeout_ms, userVerification: ch.user_verification },
      });
    } catch (e) {
      show(e && (e.name === 'NotAllowedError' || e.name === 'AbortError') ? 'cancel' : 'down');
      return;
    }
    if (!cred) { show('cancel'); return; }
    try {
      await open(await auth('/passkey/sign-in', { credential: json(cred) }));
    } catch (e) {
      show(reason(e, 'refused'));
    }
  });

  box.querySelector('[data-password]').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.hidden = true;
    busy(true);
    const f = ev.currentTarget;
    try {
      const r = await auth('/password/sign-in', { email: f.email.value, password: f.password.value, client: CLIENT });
      if (r.setup) { show('setup'); return; }
      if (typeof r.pending !== 'string' || !r.pending) { show('down'); return; }
      pending = r.pending;
      f.password.value = '';
      first.hidden = true;
      code.hidden = false;
      busy(false);
      code.querySelector('input').focus();
    } catch (e) {
      show(reason(e, 'wrongpw'));
    }
  });

  box.querySelector('[data-code]').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.hidden = true;
    busy(true);
    const input = ev.currentTarget.code;
    try {
      await open(await auth('/totp/sign-in', { pending, code: input.value }));
    } catch (e) {
      input.value = '';
      show(reason(e, 'wrongcode'));
    }
  });

  box.querySelector('[data-back]').addEventListener('click', () => {
    pending = null;
    err.hidden = true;
    code.hidden = true;
    first.hidden = false;
  });
})();
