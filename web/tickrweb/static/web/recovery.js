// The ways back in at tickr-auth (account/forgot.html, reset.html, recover.html,
// recover_cancel.html; mockup row ideas-signup-recovery). A link's token is taken from the fragment
// and off the address at once, and kept only in this page's memory. A start or cancel link acts
// only from here, after the page loaded: a mail scanner that opens the link changes nothing.
// Every request is sent once, except the reset's sign-in, which is sent again while the trading
// API takes the password change (revocation_pending); a failure shows one reason from the page's
// words.
(function () {
  const box = document.getElementById('ra');
  if (!box) return;
  const A = window.TickrAuth;
  const api = box.dataset.botApi;
  const banner = A.banner(box);
  const page = box.dataset.page;
  const MINUTE_MS = 60000;
  const raw = window.location.hash.slice(1);
  if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
  let token = '';
  try { token = decodeURIComponent(raw); } catch (e) { token = ''; }

  const busy = (on) => box.querySelectorAll('button, input').forEach((b) => { b.disabled = on; });
  const state = (name) => {
    banner.hide();
    busy(false);
    box.querySelectorAll('[data-state]').forEach((el) => { el.hidden = el.dataset.state !== name; });
    const first = box.querySelector(`[data-state="${name}"] input:not([type=hidden]):not([hidden]), [data-state="${name}"] .b-pri`);
    if (first) first.focus();
  };
  const fail = (e, refused) => {
    busy(false);
    if (e && refused && e.code === refused) return state('gone');
    if (e && e.code && banner.words[e.code]) return banner.show(e.code);
    if (e && e.status === 429) return banner.show('busy');
    return banner.show('down');
  };
  // A way back that tickr-auth does not list yet: say so, and offer nothing that would fail.
  const offered = async () => {
    if (!box.dataset.method) return true;
    try {
      const r = await A.call(api, '/methods', {});
      if (Array.isArray(r.methods) && r.methods.includes(box.dataset.method)) return true;
    } catch (e) { return true; /* the request below says what is wrong */ }
    box.querySelector('[data-unavailable]').hidden = false;
    box.querySelectorAll('form button, form input').forEach((b) => { b.disabled = true; });
    return false;
  };
  // Asking for a link: the same answer for every address, so the page says the same too.
  const ask = (route) => {
    const form = box.querySelector('form[data-ask]');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      banner.hide();
      busy(true);
      const email = form.email.value.trim();
      try {
        await A.call(api, route, { email, client: A.CLIENT, language: box.dataset.lang === 'es' ? 'es' : 'en' });
        box.querySelectorAll('[data-sent-to]').forEach((el) => { el.textContent = email; });
        state('sent');
      } catch (e) {
        fail(e);
      }
    });
  };

  if (page === 'forgot') {
    offered();
    ask('/password/reset/request');
  }

  if (page === 'reset') {
    if (!token) { state('gone'); return; }
    let step = token; // the link's token, then the token of the next step
    const code = box.querySelector('form[data-code]');
    code.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      banner.hide();
      busy(true);
      try {
        const r = await A.call(api, '/password/reset/code', { reset: step, code: code.code.value });
        step = r.reset;
        box.querySelectorAll('[data-email]').forEach((el) => { el.textContent = r.email; });
        box.querySelectorAll('[data-email-field]').forEach((el) => { el.value = r.email; });
        state('newpw');
      } catch (e) {
        code.code.value = '';
        fail(e, 'reset_refused');
      }
    });
    const pw = box.querySelector('form[data-newpw]');
    // The sign-in waits for the trading API to take the password change: 503 revocation_pending
    // leaves the token, and the same token is sent again a moment later.
    const RETRY_MS = 2000;
    const RETRIES = 15;
    const signIn = async (signInToken) => {
      for (let i = 0; ; i += 1) {
        try {
          return await A.call(api, '/password/reset/sign-in', { sign_in: signInToken });
        } catch (e) {
          if (!(e && e.code === 'revocation_pending') || i >= RETRIES) throw e;
          await new Promise((ok) => { setTimeout(ok, RETRY_MS); });
        }
      }
    };
    pw.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      banner.hide();
      if (pw.password.value !== pw.repeat.value) { banner.show('mismatch'); return; }
      busy(true);
      let r;
      try {
        r = await A.call(api, '/password/reset/finish', { reset: step, password: pw.password.value });
      } catch (e) {
        fail(e, 'reset_refused');
        return;
      }
      pw.password.value = ''; pw.repeat.value = '';
      try {
        const opened = await A.openSessions(api, box.dataset.csrf, await signIn(r.sign_in));
        // The password is changed: if the site's session did not open, signing in is the way on.
        if (opened !== 'ok') { window.location.assign('/login'); return; }
        state('done');
      } catch (e) {
        // The password is changed either way; signing in again is the way on.
        window.location.assign('/login');
      }
    });
  }

  if (page === 'recover') {
    const cancelling = (cancelToken) => box.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
      banner.hide();
      busy(true);
      try {
        await A.call(api, '/recovery/cancel', { cancel: cancelToken });
        state('cancelled');
      } catch (e) {
        fail(e, 'recovery_refused');
      }
    }));
    if (!token) {
      offered();
      ask('/recovery/link');
    } else {
      cancelling(token);
      const opens = box.querySelector('[data-opens]');
      const left = box.querySelector('[data-left]');
      let until = 0;
      const tick = () => {
        const s = Math.max(0, Math.round((until - Date.now()) / 1000));
        left.textContent = left.dataset.hm.replace('{h}', String(Math.floor(s / 3600))).replace('{m}', String(Math.floor((s % 3600) / 60)));
      };
      // The start link: a state of its own from the first moment (never the request form), and
      // a retry that sends the start again with the token kept here.
      const start = () => {
        state('working');
        busy(true);
        A.call(api, '/recovery/start', { recovery: token }).then((r) => {
          if (r.state === 'ready') { state('ready'); return; }
          until = Date.now() + r.seconds_left * 1000;
          const when = new Date(r.opens_at).toLocaleString(document.documentElement.lang || undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
          opens.textContent = opens.dataset.text.replace('{when}', when);
          tick();
          setInterval(tick, MINUTE_MS);
          state('waiting');
        }, (e) => {
          if (e && e.code === 'recovery_refused') { state('gone'); return; }
          state('retry');
          fail(e);
        });
      };
      box.querySelector('[data-retry]').addEventListener('click', start);
      start();
    }
  }

  if (page === 'cancel') {
    const cancel = async () => {
      busy(true);
      try {
        await A.call(api, '/recovery/cancel', { cancel: token });
        state('cancelled');
      } catch (e) {
        if (e && e.code === 'recovery_refused') { state('gone'); return; }
        state('retry');
        fail(e);
      }
    };
    box.querySelector('[data-cancel]').addEventListener('click', cancel);
    if (!token) state('gone'); else cancel();
  }
})();
