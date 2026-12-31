// The setup of an invited account after its first passkey (account/_setup.html; mockup row
// ideas-signup, boards site/password, site/authenticator, site/done): the backup password, then an
// authenticator app, then a passkey sign-in that opens the account on the tour. tickr-auth's setup
// token is kept in this page's memory only; it stands for the passkey that was just used, so a
// reload or a timed-out token means signing in with the passkey again (the sign-in answers a new one).
// The authenticator's key and QR are made here and never sent to this site's server (web/qr.js).
(function () {
  const A = window.TickrAuth;
  const STEP_OF = { password: 2, totp: 3, done: 4 }; // the step list's numbers (passkey is 1)
  const KEY_GROUP = 4; // characters per group of the shown key
  // box: the page's element holding the step list, the headings and the cards (account/_setup*.html).
  const start = ({ api, csrf, box, banner, answer }) => {
    let token = answer.setup;
    let missing = answer.missing.slice();
    let enrollment = null;
    const busy = (on) => box.querySelectorAll('button, input').forEach((b) => { b.disabled = on; });
    const heads = box.querySelectorAll('[data-head]');
    const parts = box.querySelectorAll('[data-part]');
    const steps = box.querySelectorAll('[data-steps] > li');
    box.querySelectorAll('[data-email]').forEach((el) => { el.textContent = answer.email; });
    box.querySelectorAll('[data-email-field]').forEach((el) => { el.value = answer.email; }); // for password managers
    const fail = (e, fallback) => {
      busy(false);
      if (e && e.status === 429) return banner.show('busy');
      if (e && e.code === 'setup_refused') return banner.show('setupgone');
      if (e && e.code && banner.words[e.code]) return banner.show(e.code);
      if (e && (e.status === 401 || e.status === 400)) return banner.show(fallback);
      return banner.show('down');
    };
    const go = (name) => {
      banner.hide();
      busy(false);
      const at = STEP_OF[name];
      heads.forEach((h) => { h.hidden = h.dataset.head !== name; });
      parts.forEach((p) => { p.hidden = p.dataset.part !== name; });
      steps.forEach((li, i) => {
        const n = i + 1;
        li.classList.toggle('done', n < at);
        li.classList.toggle('now', n === at);
      });
      box.querySelector('[data-steps]').hidden = false;
      if (name === 'totp') enroll();
      const first = box.querySelector(`[data-part="${name}"] input:not([readonly]), [data-part="${name}"] .b-pri`);
      if (first) first.focus();
    };
    const next = () => go(missing.length ? missing[0] : 'done');

    const pw = box.querySelector('[data-part="password"] form');
    pw.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      banner.hide();
      if (pw.password.value !== pw.repeat.value) { banner.show('mismatch'); return; }
      busy(true);
      try {
        const r = await A.call(api, '/setup/password', { setup: token, password: pw.password.value });
        pw.password.value = ''; pw.repeat.value = '';
        missing = r.missing.slice();
        next();
      } catch (e) {
        fail(e, 'password_invalid');
      }
    });

    const totp = box.querySelector('[data-part="totp"]');
    const enroll = async () => {
      enrollment = null;
      busy(true);
      try {
        const r = await A.call(api, '/setup/totp/enroll', { setup: token });
        enrollment = r.enrollment;
        const key = r.secret.replace(/\s+/g, '').match(new RegExp(`.{1,${KEY_GROUP}}`, 'g')).join(' ');
        totp.querySelectorAll('[data-key]').forEach((el) => { el.value = key; });
        totp.querySelectorAll('[data-otpauth]').forEach((el) => { el.href = r.uri; });
        totp.querySelectorAll('[data-qr]').forEach((el) => {
          el.replaceChildren();
          try {
            const svg = window.TickrQR.svg(r.uri);
            svg.setAttribute('aria-label', el.dataset.qr);
            el.append(svg);
          } catch (e) { el.hidden = true; /* the key stays: it is the same secret */ }
        });
        busy(false);
      } catch (e) {
        fail(e, 'down');
      }
    };
    totp.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
      const v = totp.querySelector('[data-key]').value.replace(/\s+/g, '');
      try { await navigator.clipboard.writeText(v); b.textContent = b.dataset.copied; } catch (e) { /* the field stays selectable */ }
    }));
    totp.querySelector('[data-again]').addEventListener('click', () => enroll());
    const confirm = totp.querySelector('form');
    confirm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      banner.hide();
      if (!enrollment) return;
      busy(true);
      try {
        await A.call(api, '/totp/enroll/confirm', { enrollment, code: confirm.code.value });
        token = null; enrollment = null; missing = missing.filter((m) => m !== 'totp');
        next();
      } catch (e) {
        confirm.code.value = '';
        fail(e, 'code_refused');
      }
    });

    box.querySelector('[data-part="done"] [data-tour]').addEventListener('click', async () => {
      banner.hide();
      busy(true);
      try {
        const done = await A.passkeySignIn(api);
        if (!done) { busy(false); banner.show('cancel'); return; }
        if (done.setup) { token = done.setup; missing = done.missing.slice(); next(); return; }
        const opened = await A.openSessions(api, csrf, done);
        if (opened !== 'ok') { busy(false); banner.show(opened); return; }
        window.location.assign('/app?tour=1');
      } catch (e) {
        fail(e, 'refused');
      }
    });
    next();
  };
  window.TickrSetup = { start };
})();
