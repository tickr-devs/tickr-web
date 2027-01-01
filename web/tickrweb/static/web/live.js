// tickr.bot pages that read the bot: the browser talks to the bot's API itself; the
// site's server never sees a token. A page loads this file, then its own script calls
// TickrLive.start(box, options) with the element that carries data-bot-api.
// - Sign-in: a passkey ceremony at the API's tickr-auth (/auth/v1, client "tickr-web", no cookie),
//   whose grant the API trades at POST /web/session for its own HttpOnly cookie session.
// - Reads: one WebSocket to the API (GET /live) while the tab is shown. The browser sends the cookie
//   with it; the page names its watches (options.watches) and gets each answer again when it
//   changes. Close code 4401 or 4403 (no session, ended, signed out) shows the sign-in card; any
//   other end shows that the bot does not answer and tries again later.
// - POST /web/session/active goes on the socket only when the owner opens the page, comes back to it
//   or signs in, never on its own, so an open tab does not keep the session alive.
// - A refused first watch set or a frame that is not JSON is a failure (a refused later set goes
//   back to the last accepted one). A page's render(docs, watch) answers
//   true once it showed the answer, false when the bot's answer is not readable (the page then says
//   the bot does not answer), anything else while it still waits for another watch.
// - send(method, path, body) sends an owner's action (DELETE /devices, the tour's mark) on the same socket, after
//   POST /web/session/active, since the owner did something; it resolves to the reply's status,
//   or 0 when there is no socket or it ends before the reply. ask() is the same and resolves to
//   {status, body} (body null without a reply), for a page that reads the answer (the Broker page).
// - brokerGrant(request) runs the fresh passkey check for one broker-key step at tickr-auth
//   (POST /passkey/challenge with purpose broker-key, then POST /broker/grant) and resolves to the
//   grant; placesProof(binding) does the same for one showing of the device list's places
//   (purpose device-places, then POST /places/proof). Nothing of either is kept.
// - rewatch(watches) replaces the page's watches while it runs; now() is the bot's time as the
//   socket's beats tell it, for a page that marks "now" on the bot's day; each beat is also a
//   "tickr:beat" event on the box.
// - The side bar's state capsule ([data-cap], app/shell.html) shows the bot's state and trading mode
//   from GET /status: from the page's own "status" watch, or a watch of its own ("cap") that the
//   page's render never sees.
// Words come from the page's <template data-words>; this file holds none.
(function () {
  const CLIENT = 'tickr-web'; // tickr-auth [grant] web_clients: the site's client id
  const SEC_MS = 1000;
  const RETRY_MS = 60 * SEC_MS; // after a failed socket: the banner says "tries again in a minute"
  const OPEN_MS = 10 * SEC_MS; // a socket with no first frame after this long has failed
  const SIGN_IN = [4401, 4403]; // the API's close codes (its docs, "Live socket") that a sign-in answers
  const OK = 200;
  const SITE_HEADER = { 'X-Tickr-Web': '1' }; // the API's CSRF header for an HTTP request from the site (POST /web/session)
  const NO_ANSWER = 0; // send()'s status when no reply came

  // base64url <-> bytes, for the WebAuthn ceremony.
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

  const CAP = 'cap'; // the capsule's own watch name, when the page does not watch /status
  const cap = document.querySelector('[data-cap]');
  const capWords = {};
  if (cap) cap.querySelector('template[data-cap-words]').content.querySelectorAll('[data-k]')
    .forEach((w) => { capWords[w.dataset.k] = w.textContent; });
  // The capsule from a /status answer (status-response-v1); hidden while it holds no status.
  const paintCap = (doc) => {
    if (!cap) return;
    const s = doc && typeof doc === 'object' ? doc.status : null;
    if (!s || typeof s !== 'object') { cap.hidden = true; return; }
    cap.querySelector('[data-cap-state]').textContent = capWords[s.bot_state] || capWords.unknown;
    cap.querySelector('[data-cap-env]').textContent = capWords[`env-${s.environment}`] || s.environment;
    cap.dataset.state = s.bot_state === 'running' ? 'on' : 'off';
    cap.hidden = false;
  };

  function start(box, options) {
    const api = box.dataset.botApi;
    const words = {};
    box.querySelector('template[data-words]').content.querySelectorAll('[data-k]')
      .forEach((w) => { words[w.dataset.k] = w.textContent; });
    const signin = box.querySelector('[data-signin]');
    const live = box.querySelector('[data-live]');
    const down = box.querySelector('[data-down]');
    const err = box.querySelector('[data-signin-err]');
    const go = box.querySelector('[data-signin-go]');

    let timer = null; // the next try
    let socket = null; // the open or opening socket; events of an older one are ignored
    let active = true; // the next socket follows the owner's own action
    const waitingOn = new WeakMap(); // per socket: send()'s requests by frame id, each waiting for its reply
    let sent = 0; // send()'s frames so far, for their ids

    const drop = () => {
      clearTimeout(timer);
      const old = socket;
      socket = null;
      if (old) old.close();
    };
    // The side bar's capsule shows only a state the page holds now: cleared when the bot stops
    // answering or the session ends, painted again by the next status.
    const fallen = () => { down.hidden = false; paintCap(null); };
    const showSignin = () => {
      drop();
      paintCap(null);
      box.dispatchEvent(new CustomEvent('tickr:signin')); // the page hides what it showed for the session
      down.hidden = true;
      live.hidden = true;
      signin.hidden = false;
    };

    // A watch is a name read at /<name>, or { watch, path } for a path a name cannot spell. The
    // set is sent whole: the bot keeps a watch whose name and path are unchanged and ends the rest.
    // Each watch frame has its own id (w1, w2, ...) and the set sent under it. Only the reply to the
    // latest frame counts: its OK makes that set the accepted one; a refusal goes back to the last
    // accepted set, so only a refused first set fails the socket (a refused minute-bars watch draws
    // no line, it does not take the page down). Replies to superseded frames are ignored.
    let accepted = null;
    let watchSeq = 0;
    let latest = null;
    const sentSets = new Map();
    const sendWatches = (ws) => {
      watchSeq += 1;
      latest = `w${watchSeq}`;
      sentSets.set(latest, options.watches);
      const watches = options.watches.map((w) => (typeof w === 'string'
        ? { watch: w, path: `/${w}`, have: null } : { watch: w.watch, path: w.path, have: null }));
      if (cap && !watches.some((w) => w.path === '/status')) watches.push({ watch: CAP, path: '/status', have: null });
      ws.send(JSON.stringify({ type: 'watch', id: latest, watches }));
    };
    let docsNow = null; // the open socket's answers, so rewatch() drops those of ended watches
    let skew = 0; // the bot's clock minus this browser's, from the socket's beats

    function open() {
      if (document.hidden || socket) return; // opened when the tab shows (visibilitychange)
      clearTimeout(timer);
      const ws = new WebSocket(`${api.replace(/^https:/, 'wss:')}/live`);
      socket = ws;
      const opened = Date.now();
      const docs = {}; // the last answer of each watch
      docsNow = docs;
      const waiting = new Map(); // this socket's requests from send(); its end answers only these
      waitingOn.set(ws, waiting);
      let heardDoc = false;
      let silence = OPEN_MS;
      let watchdog = null;
      const ended = (code) => {
        clearTimeout(watchdog);
        for (const resolve of waiting.values()) resolve(null);
        waiting.clear();
        if (socket !== ws) return;
        socket = null;
        if (SIGN_IN.includes(code)) { showSignin(); return; }
        // A socket that worked for a while (the API restarted, the network changed) is opened again
        // at once; one that ends early waits.
        const worked = heardDoc && Date.now() - opened > RETRY_MS;
        if (!worked) fallen();
        timer = setTimeout(open, worked ? SEC_MS : RETRY_MS);
      };
      const fail = () => { ended(); ws.close(); };
      // A dead connection tells the page nothing, so silence ends it. A live one is never silent:
      // the API sends a "beat" frame every few seconds (the hello's beat_seconds), whatever changes.
      // The page itself may stay silent: the browser answers the API's pings, which the API counts.
      const heard = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(fail, silence);
      };
      heard();
      ws.addEventListener('close', (e) => ended(e.code));
      ws.addEventListener('open', () => {
        sendWatches(ws);
        if (active) {
          ws.send(JSON.stringify({ type: 'request', id: 'a1', method: 'POST', path: '/web/session/active', key: null, body: null }));
        }
        active = false;
      });
      ws.addEventListener('message', (e) => {
        if (socket !== ws) return;
        let frame = null;
        try { frame = JSON.parse(e.data); } catch { /* not JSON: refused below */ }
        if (frame === null || typeof frame !== 'object') { fail(); return; }
        if (frame.type === 'hello') silence = Number(frame.silent_seconds) * SEC_MS;
        heard();
        if (frame.type === 'reply' && waiting.has(frame.id)) {
          waiting.get(frame.id)(frame);
          waiting.delete(frame.id);
          return;
        }
        if (frame.type === 'reply' && sentSets.has(frame.id)) {
          const set = sentSets.get(frame.id);
          sentSets.delete(frame.id);
          if (frame.id !== latest) return; // a superseded set: the latest frame's reply decides
          if (frame.status === OK) { accepted = set; return; }
          if (accepted && set !== accepted) { options.watches = accepted; sendWatches(ws); return; }
          fail();
          return;
        }
        if (frame.type === 'beat' && typeof frame.server_now === 'string') {
          const at = Date.parse(frame.server_now);
          if (Number.isFinite(at)) skew = at - Date.now();
          box.dispatchEvent(new CustomEvent('tickr:beat')); // a page that marks the bot's now moves it
        }
        if (frame.type !== 'doc') return;
        if (frame.watch === CAP) { paintCap(frame.status === OK ? frame.body : null); return; }
        docs[frame.watch] = frame.status === OK ? frame.body : null;
        if (frame.watch === 'status') paintCap(docs.status);
        const shown = options.render(docs, frame.watch); // true shown, false unreadable, else not yet
        if (shown === false) fallen();
        if (shown !== true) return;
        heardDoc = true;
        down.hidden = true;
        signin.hidden = true;
        live.hidden = false;
        live.removeAttribute('aria-busy');
      });
    }

    const auth = async (path, body) => {
      const r = await fetch(`${api}/auth/v1${path}`, {
        method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
      return r.json();
    };
    const failed = (key) => {
      err.textContent = words[key];
      err.hidden = false;
      go.removeAttribute('aria-busy');
      go.disabled = false;
    };
    go.addEventListener('click', async () => {
      err.hidden = true;
      go.setAttribute('aria-busy', 'true');
      go.disabled = true;
      let ch;
      try {
        ch = await auth('/passkey/challenge', { client: CLIENT });
      } catch (e) {
        failed('err-down'); // refused, or not reached at all: no passkey sheet was shown
        return;
      }
      let cred;
      try {
        cred = await navigator.credentials.get({
          publicKey: { challenge: bytes(ch.challenge), rpId: ch.rp_id, timeout: ch.timeout_ms, userVerification: ch.user_verification },
        });
      } catch (e) {
        failed(e && (e.name === 'NotAllowedError' || e.name === 'AbortError') ? 'err-cancel' : 'err-down');
        return;
      }
      if (!cred) { failed('err-cancel'); return; }
      try {
        const done = await auth('/passkey/sign-in', { credential: json(cred) });
        // An account that still lacks a backup factor gets a setup token, not a grant: the setup
        // runs on /login (web/signin.js, web/setup.js), which opens both sessions at its end. The
        // page names that address (base.html data-setup-at) only while /login is tickr-auth's.
        if (done && typeof done.setup === 'string') {
          const at = document.documentElement.dataset.setupAt;
          if (at) { window.location.assign(at); return; }
          failed('err-refused');
          return;
        }
        const r = await fetch(`${api}/web/session`, {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json', ...SITE_HEADER },
          body: JSON.stringify({ grant: done.grant }),
        });
        if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
      } catch (e) {
        failed(e && (e.status === 401 || e.status === 403) ? 'err-refused' : 'err-down');
        return;
      }
      go.removeAttribute('aria-busy');
      go.disabled = false;
      active = true;
      open();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { drop(); return; }
      if (signin.hidden) { active = true; open(); }
    });
    open();

    // An owner's action (a hold already done): one request on the open socket, never retried.
    // The socket's own close shows the sign-in when the session has ended. ask() resolves to the
    // reply ({status, body}; status 0 and body null when none came), send() to its status alone.
    const ask = (method, path, body = null) => new Promise((resolve) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) { resolve({ status: NO_ANSWER, body: null }); return; }
      sent += 1;
      const id = `s${sent}`;
      waitingOn.get(socket).set(id, (frame) => resolve(frame
        ? { status: Number(frame.status), body: frame.body === undefined ? null : frame.body }
        : { status: NO_ANSWER, body: null }));
      socket.send(JSON.stringify({ type: 'request', id: `${id}a`, method: 'POST', path: '/web/session/active', key: null, body: null }));
      socket.send(JSON.stringify({ type: 'request', id, method, path, key: null, body }));
    });
    const send = (method, path, body = null) => ask(method, path, body).then((r) => r.status);

    // A fresh passkey check at tickr-auth for one named thing: the challenge carries what it
    // covers (a broker-key request, or the bot's places binding) and the answer names exactly
    // that. Resolves to tickr-auth's answer; rejects with .cancelled only when the passkey prompt
    // itself ended without a passkey, and otherwise with .status (tickr-auth's answer, or 0 when
    // no readable answer came).
    const proved = async (challenge, route) => {
      const failed = (x) => Object.assign(new Error('passkey-proof'), { status: x && x.status ? x.status : NO_ANSWER });
      let ch;
      try {
        ch = await auth('/passkey/challenge', { client: CLIENT, ...challenge });
      } catch (x) {
        throw failed(x);
      }
      let publicKey;
      try {
        publicKey = { challenge: bytes(ch.challenge), rpId: ch.rp_id, timeout: ch.timeout_ms, userVerification: ch.user_verification };
      } catch (x) {
        throw failed(null); // a challenge answer this page cannot use: no readable answer
      }
      let cred;
      try {
        cred = await navigator.credentials.get({ publicKey });
      } catch (x) {
        throw Object.assign(new Error('passkey'), { cancelled: true });
      }
      if (!cred) throw Object.assign(new Error('passkey'), { cancelled: true });
      try {
        return await auth(route, { credential: json(cred) });
      } catch (x) {
        throw failed(x);
      }
    };
    // One broker-key step: resolves to {grant, read_grant, ...}.
    const brokerGrant = (request) => proved({ purpose: 'broker-key', request }, '/broker/grant');
    // One showing of the device list's places: the bot's binding in, {proof, expires_in} out.
    const placesProof = (binding) => proved({ purpose: 'device-places', binding }, '/places/proof');
    // A page whose watches follow its data (the Overview's minute bars per open position) names
    // the new set; an open socket gets it at once, a later one when it opens.
    const rewatch = (watches) => {
      options.watches = watches;
      const names = new Set(watches.map((w) => (typeof w === 'string' ? w : w.watch)));
      if (docsNow) Object.keys(docsNow).forEach((k) => { if (!names.has(k)) delete docsNow[k]; });
      if (socket && socket.readyState === WebSocket.OPEN) sendWatches(socket);
    };
    // The bot's time as its beats tell it (this browser's clock until the first beat).
    const now = () => Date.now() + skew;
    return { words, send, ask, brokerGrant, placesProof, rewatch, now };
  }

  window.TickrLive = { start };
})();
