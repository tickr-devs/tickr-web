// The sign-in page while the site grant is on (account/login_auth.html): one sign-in at tickr-auth
// opens both sessions (web/tickrauth.js). Passkey, or email and password and then an authenticator
// code. A passkey sign-in of an account that lacks a backup factor (an invited one that stopped half
// way, or one made before setups existed) answers a setup token instead, and the setup goes on
// here (web/setup.js). Every request is sent once; a failure shows one reason from the page's
// <template data-words> and the page stays as it was.
(function () {
  const box = document.getElementById('si');
  if (!box) return;
  const A = window.TickrAuth;
  const api = box.dataset.botApi;
  const csrf = box.dataset.csrf;
  const banner = A.banner(box);
  const first = box.querySelector('[data-step="first"]');
  const code = box.querySelector('[data-step="code"]');
  let pending = null;
  const busy = (on) => box.querySelectorAll('button').forEach((b) => { b.disabled = on; });
  const show = (key) => { banner.show(key); busy(false); };
  const open = async (done) => {
    if (done.setup) {
      // An account still in setup (invited, or lacking a backup factor): the rest of it on this
      // page, the sign-in cards gone.
      box.querySelectorAll('[data-signin]').forEach((el) => { el.hidden = true; });
      window.TickrSetup.start({ api, csrf, box, banner, answer: done });
      return;
    }
    const opened = await A.openSessions(api, csrf, done);
    if (opened !== 'ok') { show(opened); return; }
    // The server already kept only a path on this site (views.safe_next); checked again here.
    window.location.assign(A.sameSite(box.dataset.next) || '/app');
  };
  const reason = (e, fallback) => {
    if (e && e.status === 429) return 'busy';
    if (e && e.code === 'setup_required') return 'setup';
    if (e && (e.status === 401 || e.status === 403)) return fallback;
    return 'down';
  };

  // Sent here to finish a setup (views.login_page ?setup): say so before the sign-in.
  if (new URLSearchParams(window.location.search).has('setup')) banner.show('setup');

  // Links to a way back that tickr-auth lists now (methods); the rest stay hidden.
  A.call(api, '/methods', {}).then((r) => {
    const listed = Array.isArray(r.methods) ? r.methods : [];
    box.querySelectorAll('[data-method]').forEach((el) => { el.hidden = !listed.includes(el.dataset.method); });
  }, () => { /* hidden is the safe default */ });

  box.querySelector('[data-passkey]').addEventListener('click', async () => {
    banner.hide();
    busy(true);
    try {
      const done = await A.passkeySignIn(api);
      if (!done) { show('cancel'); return; }
      await open(done);
    } catch (e) {
      show(reason(e, 'refused'));
    }
  });

  box.querySelector('[data-password]').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    banner.hide();
    busy(true);
    const f = ev.currentTarget;
    try {
      const r = await A.call(api, '/password/sign-in', { email: f.email.value, password: f.password.value, client: A.CLIENT });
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
    banner.hide();
    busy(true);
    const input = ev.currentTarget.code;
    try {
      await open(await A.call(api, '/totp/sign-in', { pending, code: input.value }));
    } catch (e) {
      input.value = '';
      show(reason(e, 'wrongcode'));
    }
  });

  box.querySelector('[data-back]').addEventListener('click', () => {
    pending = null;
    banner.hide();
    code.hidden = true;
    first.hidden = false;
  });
})();
