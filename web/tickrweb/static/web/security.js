// Security through tickr-auth (account/security.html): what the account signs in with, read at
// /auth/v1/account/factors with the session's account read, and the changes, each proved with a
// passkey asked for that one change (purposes passkey-remove, passkey-register, password-set,
// totp-enroll). A change that ends the account's other sign-ins answers a new account read, which
// the site keeps (POST /api/site/account-read). A read that has ended asks for a passkey sign-in.
// The authenticator's key and QR are made here and never sent to this site's server (web/qr.js).
(function () {
  const A = window.TickrAuth;
  const box = document.getElementById('sec');
  if (!A || !box) return;
  const KEY_GROUP = 4; // characters per group of the shown key
  const api = box.dataset.botApi;
  const csrf = box.dataset.csrf;
  let read = box.dataset.read;
  const banner = A.banner(box);
  const says = {};
  box.querySelector('template[data-says]').content.querySelectorAll('[data-k]').forEach((p) => { says[p.dataset.k] = p.textContent; });
  const fill = (text, vars) => text.replace(/%\((\w+)\)s/g, (m, k) => vars[k]);
  const f = (name) => box.querySelector(`[data-f="${name}"]`);
  const okBox = box.querySelector('[data-ok]');
  const dateOf = (iso) => new Intl.DateTimeFormat(box.dataset.lang, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso));
  const busy = (on) => box.querySelectorAll('button, input:not([readonly])').forEach((b) => { b.disabled = on; });

  const hideNotes = () => { banner.hide(); okBox.hidden = true; };
  // A change's success note; an error the read after it raised stays beside it (hideNotes ran
  // before the change), so a list that could not be read again is never shown as current.
  const ok = (key) => {
    const [title, text] = banner.words[key];
    okBox.querySelector('[data-ok-title]').textContent = title;
    okBox.querySelector('[data-ok-text]').textContent = text;
    okBox.hidden = false;
  };
  const again = () => {
    box.querySelector('[data-again]').hidden = false;
    box.querySelector('[data-cards]').hidden = true;
    box.querySelector('[data-summary]').hidden = true;
  };
  // One failure, said once: a closed passkey sheet, a refusal tickr-auth names, or no answer.
  const fail = (e, fallback) => {
    busy(false);
    okBox.hidden = true;
    if (e && e.cancelled) return banner.show('cancel');
    if (e && e.code === 'read_refused') { again(); return undefined; }
    if (e && e.status === 429) return banner.show('busy');
    if (e && e.code && banner.words[e.code]) return banner.show(e.code);
    if (e && (e.status === 400 || e.status === 401 || e.status === 403)) return banner.show(fallback || 'refused');
    return banner.show('down');
  };

  // A passkey assertion over a challenge for one change: the `proof` of its route.
  const proof = async (purpose) => {
    if (!A.canPasskey()) throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
    const cred = await A.assertion(await A.call(api, '/passkey/challenge', { purpose }));
    if (!cred) throw Object.assign(new Error('passkey'), { cancelled: true });
    return cred;
  };

  const render = (s) => {
    const n = s.passkeys.length;
    f('count').textContent = String(n);
    const list = box.querySelector('[data-passkeys]');
    const row = box.querySelector('template[data-passkey]');
    list.replaceChildren(...s.passkeys.map((p) => {
      const el = row.content.firstElementChild.cloneNode(true);
      el.querySelector('[data-f="name"]').textContent = p.system || says.passkey;
      const used = p.last_used_at ? fill(says['used-on'], { date: dateOf(p.last_used_at) }) : says['never-used'];
      el.querySelector('[data-f="when"]').textContent = `${fill(says['added-on'], { date: dateOf(p.created_at) })} · ${used}`;
      const remove = el.querySelector('[data-remove]');
      remove.dataset.id = p.id;
      remove.hidden = n < 2; // the last passkey always stays (tickr-auth answers 409 last_passkey)
      return el;
    }));
    f('last').hidden = n !== 1;
    const pw = f('password');
    pw.textContent = s.password ? says.set : says.notset;
    pw.classList.toggle('dim', !s.password);
    f('password-act').textContent = s.password ? says['change-password'] : says['set-password'];
    const totp = f('totp');
    totp.replaceChildren();
    const pill = document.createElement('span');
    pill.className = `pill ${s.totp ? 'on' : 'off'}`;
    const dot = document.createElement('span');
    dot.className = 'dot';
    pill.append(dot, s.totp ? says.on : says.off);
    totp.append(pill);
    f('totp-act').textContent = s.totp ? says['again-totp'] : says['set-totp'];
    const all = n > 0 && s.password && s.totp;
    const sum = box.querySelector('[data-summary]');
    sum.classList.toggle('weak', !all);
    f('title').textContent = all ? says.all : says.some;
    f('line').textContent = [
      n === 1 ? says['passkeys-one'] : fill(says['passkeys-other'], { n }),
      s.password ? says['password-on'] : says['password-off'],
      s.totp ? says['totp-on'] : says['totp-off'],
    ].join(' · ');
    sum.querySelector('[data-step="passkey"]').classList.toggle('on', n > 0);
    sum.querySelector('[data-step="password"]').classList.toggle('on', !!s.password);
    sum.querySelector('[data-step="totp"]').classList.toggle('on', !!s.totp);
    sum.setAttribute('aria-busy', 'false');
  };

  const load = async () => {
    try {
      render(await A.call(api, '/account/factors', { read }));
    } catch (e) {
      fail(e, 'down');
    }
  };

  // A change that ended the other sign-ins answers a new account read; the site keeps it so the
  // next visit reads with it. If the site refuses it, the next read asks for a sign-in.
  const keep = async (answer) => {
    if (!answer || typeof answer.account_read !== 'string') return;
    read = answer.account_read;
    try {
      await fetch('/api/site/account-read', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf },
        body: JSON.stringify({ account_read: read }),
      });
    } catch (e) { /* this page goes on with the new read */ }
  };

  // Remove a passkey (never the last one).
  box.querySelector('[data-passkeys]').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-remove]');
    if (!b) return;
    hideNotes();
    busy(true);
    try {
      const answer = await A.call(api, '/passkey/remove', { proof: await proof('passkey-remove'), id: b.dataset.id });
      await keep(answer);
      await load();
      busy(false);
      ok('removed');
    } catch (e) {
      fail(e);
      if (e && e.code === 'no_passkey') load();
    }
  });

  // Add a passkey: proved with one the account has, then created on this device.
  box.querySelector('[data-act="passkey-register"]').addEventListener('click', async () => {
    hideNotes();
    busy(true);
    try {
      const start = await A.call(api, '/passkey/register/start', { proof: await proof('passkey-register') });
      let cred;
      try {
        cred = await navigator.credentials.create({ publicKey: A.creationOptions(start.options) });
      } catch (e) { cred = null; }
      if (!cred) throw Object.assign(new Error('passkey'), { cancelled: true });
      await A.call(api, '/passkey/register/finish', { registration: start.registration, credential: A.credentialJSON(cred) });
      await load();
      busy(false);
      ok('added');
    } catch (e) {
      fail(e);
    }
  });

  // A new password: typed first, then proved.
  const pwForm = box.querySelector('[data-part="password"]');
  const pwAct = box.querySelector('[data-act="password-set"]');
  const closePw = () => { pwForm.reset(); pwForm.hidden = true; pwAct.hidden = false; };
  pwAct.addEventListener('click', () => {
    hideNotes();
    pwForm.hidden = false;
    pwAct.hidden = true;
    pwForm.password.focus();
  });
  pwForm.querySelector('[data-cancel]').addEventListener('click', () => { hideNotes(); closePw(); });
  pwForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    hideNotes();
    if (pwForm.password.value !== pwForm.repeat.value) { banner.show('mismatch'); return; }
    busy(true);
    try {
      const answer = await A.call(api, '/password/set', { proof: await proof('password-set'), password: pwForm.password.value });
      closePw();
      await keep(answer);
      await load();
      busy(false);
      ok('password_saved');
    } catch (e) {
      fail(e, 'password_invalid');
    }
  });

  // A new authenticator: proved, then the new key, then its first code, which replaces the old one.
  const totp = box.querySelector('[data-part="totp"]');
  const totpAct = box.querySelector('[data-act="totp-enroll"]');
  let enrollment = null;
  const closeTotp = () => {
    enrollment = null;
    totp.querySelector('form').reset();
    totp.querySelectorAll('[data-key]').forEach((el) => { el.value = ''; });
    totp.querySelectorAll('[data-qr]').forEach((el) => el.replaceChildren());
    totp.querySelectorAll('[data-otpauth]').forEach((el) => { el.href = '#'; }); // it holds the secret
    totp.hidden = true;
    totpAct.hidden = false;
  };
  totp.querySelectorAll('[data-copy]').forEach((b) => { b.dataset.label = b.textContent; });
  totp.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const v = totp.querySelector('[data-key]').value.replace(/\s+/g, '');
    try { await navigator.clipboard.writeText(v); b.textContent = b.dataset.copied; } catch (e) { /* the field stays selectable */ }
  }));
  totpAct.addEventListener('click', async () => {
    hideNotes();
    busy(true);
    try {
      const r = await A.call(api, '/totp/enroll', { proof: await proof('totp-enroll') });
      enrollment = r.enrollment;
      const key = r.secret.replace(/\s+/g, '').match(new RegExp(`.{1,${KEY_GROUP}}`, 'g')).join(' ');
      totp.querySelectorAll('[data-key]').forEach((el) => { el.value = key; });
      totp.querySelectorAll('[data-copy]').forEach((b) => { b.textContent = b.dataset.label; });
      totp.querySelectorAll('[data-otpauth]').forEach((el) => { el.href = r.uri; });
      totp.querySelectorAll('[data-qr]').forEach((el) => {
        el.replaceChildren();
        try {
          const svg = window.TickrQR.svg(r.uri);
          svg.setAttribute('aria-label', el.dataset.qr);
          el.append(svg);
        } catch (e) { el.hidden = true; /* the key stays: it is the same secret */ }
      });
      totp.hidden = false;
      totpAct.hidden = true;
      busy(false);
      totp.querySelector('[name="code"]').focus();
    } catch (e) {
      fail(e);
    }
  });
  totp.querySelector('[data-cancel]').addEventListener('click', () => { hideNotes(); closeTotp(); });
  const confirm = totp.querySelector('form');
  confirm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    hideNotes();
    if (!enrollment) return;
    busy(true);
    try {
      const answer = await A.call(api, '/totp/enroll/confirm', { enrollment, code: confirm.code.value });
      closeTotp();
      await keep(answer);
      await load();
      busy(false);
      ok('totp_saved');
    } catch (e) {
      confirm.code.value = '';
      fail(e, 'code_refused');
    }
  });

  // The read ended: a passkey sign-in answers a new one with the sessions, then the page reads again.
  box.querySelector('[data-signin]').addEventListener('click', async () => {
    hideNotes();
    busy(true);
    try {
      const done = await A.passkeySignIn(api);
      if (!done) throw Object.assign(new Error('passkey'), { cancelled: true });
      if (typeof done.setup === 'string') { window.location.assign('/login?setup=1'); return; }
      const opened = await A.openSessions(api, csrf, done);
      if (opened !== 'ok') { busy(false); banner.show(opened === 'refused' ? 'refused' : 'down'); return; }
      window.location.assign(typeof done.account_read === 'string' ? '/account/2fa/' : '/account/2fa/?old=1');
    } catch (e) {
      fail(e);
    }
  });

  // Opened from the old page's notice without a read: the sign-in first. A sign-in that answers no
  // read (tickr-auth before its Security routes) goes back to the old page.
  if (read) load(); else again();
})();
