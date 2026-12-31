// What the site's tickr-auth pages share (web/signin.js, web/setup.js, web/welcome.js): one call to
// tickr-auth (the API's /auth/v1, no cookie), WebAuthn in and out as JSON, the passkey sign-in, and
// opening both sessions from a sign-in's answer: this site's (POST /api/site/session, from the site
// grant) and the bot's (POST /web/session, from the web grant). Every request is sent once.
(function () {
  const CLIENT = 'tickr-web'; // tickr-auth [grant] web_clients: the site's client id
  const SITE_HEADER = { 'X-Tickr-Web': '1' }; // the API's CSRF header for POST /web/session
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const credentialJSON = (cred) => {
    if (typeof cred.toJSON === 'function') return cred.toJSON();
    const r = cred.response;
    const response = { clientDataJSON: b64u(r.clientDataJSON) };
    if (r.attestationObject) {
      response.attestationObject = b64u(r.attestationObject);
      if (typeof r.getTransports === 'function') response.transports = r.getTransports();
    } else {
      Object.assign(response, {
        authenticatorData: b64u(r.authenticatorData), signature: b64u(r.signature),
        userHandle: r.userHandle ? b64u(r.userHandle) : null,
      });
    }
    return { id: cred.id, rawId: b64u(cred.rawId), type: cred.type, response };
  };
  // tickr-auth's creation options (py_webauthn's JSON) as the browser takes them.
  const creationOptions = (o) => {
    if (window.PublicKeyCredential && typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function') {
      return PublicKeyCredential.parseCreationOptionsFromJSON(o);
    }
    return {
      ...o,
      challenge: bytes(o.challenge),
      user: { ...o.user, id: bytes(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: bytes(c.id) })),
    };
  };
  const failure = (status, code) => Object.assign(new Error(String(status)), { status, code });
  const call = async (api, path, body) => {
    const r = await fetch(`${api}/auth/v1${path}`, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    let doc = null;
    try { doc = await r.json(); } catch (e) { doc = null; }
    if (!r.ok) throw failure(r.status, doc && doc.error);
    return doc;
  };
  const canPasskey = () => !!(window.PublicKeyCredential && navigator.credentials);
  // A passkey sign-in: tickr-auth's answer, or null when the person closed the passkey sheet.
  const passkeySignIn = async (api) => {
    const ch = await call(api, '/passkey/challenge', { client: CLIENT });
    let cred;
    try {
      cred = await navigator.credentials.get({
        publicKey: { challenge: bytes(ch.challenge), rpId: ch.rp_id, timeout: ch.timeout_ms, userVerification: ch.user_verification },
      });
    } catch (e) {
      return null;
    }
    if (!cred) return null;
    return call(api, '/passkey/sign-in', { credential: credentialJSON(cred) });
  };
  // Both sessions from a sign-in's grants. Answers 'ok', or the word key of what went wrong.
  const openSessions = async (api, csrf, done) => {
    if (!done.site_grant) return 'refused';
    const site = await fetch('/api/site/session', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf },
      body: JSON.stringify({ site_grant: done.site_grant }),
    });
    if (!site.ok) return site.status === 403 ? 'refused' : 'down';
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
    return 'ok';
  };
  const safeNext = (next, fallback) => (next && next.startsWith('/') && !next.startsWith('//') ? next : fallback);
  // One banner [data-err] with [data-err-title] and [data-err-text], words from a <template data-words>.
  const banner = (box) => {
    const words = JSON.parse(box.querySelector('template[data-words]').innerHTML);
    const err = box.querySelector('[data-err]');
    return {
      words,
      show(key) {
        const [title, text] = words[key];
        err.querySelector('[data-err-title]').textContent = title;
        err.querySelector('[data-err-text]').textContent = text;
        err.hidden = false;
      },
      hide() { err.hidden = true; },
    };
  };
  window.TickrAuth = {
    CLIENT, bytes, credentialJSON, creationOptions, call, canPasskey, passkeySignIn, openSessions, safeNext, banner,
  };
})();
