// tickr.bot Bot page, live (views.bot sets data-bot-api only for an admin when the site knows the bot's
// API origin). The browser talks to the bot's API itself; the site's server never sees a token:
// - Sign-in: a passkey ceremony at the API's tickr-auth (/auth/v1, client "tickr-web", no cookie),
//   whose grant the API trades at POST /web/session for its own HttpOnly cookie session.
// - Reads: GET /status and /account with that cookie and X-Tickr-Web: 1 (the only routes a browser
//   session may read). 401 shows the sign-in card and stops reading; any other failure shows that
//   the bot does not answer and tries again later.
// - X-Tickr-Activity: 1 goes only with the first read after the owner opens the page or signs in,
//   never with the timed reads, so an open tab does not keep the session alive.
// Words come from the page's <template data-words>; this file holds none.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box) return;
  const api = box.dataset.botApi;
  const CLIENT = 'tickr-web'; // tickr-auth [grant] web_clients: the site's client id
  const RETRY_MS = 60 * 1000; // after a failed read: the banner says "tries again in a minute"
  const SEC_MS = 1000;
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)

  // US formats in both languages (English and US Spanish), as the apps.
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`;
  const words = {};
  box.querySelector('template[data-words]').content.querySelectorAll('[data-k]')
    .forEach((w) => { words[w.dataset.k] = w.textContent; });
  const f = (name) => document.querySelector(`[data-f="${name}"]`); // the state pill and badge sit in the page header
  const signin = box.querySelector('[data-signin]');
  const live = box.querySelector('[data-live]');
  const down = box.querySelector('[data-down]');
  const err = box.querySelector('[data-signin-err]');
  const go = box.querySelector('[data-signin-go]');

  const money = (v) => {
    if (v === null || v === undefined) return '—';
    const n = Number(v);
    const abs = Math.abs(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${n < 0 ? '−' : ''}$${abs}`;
  };
  const price = (v) => {
    const n = Number(v);
    return `$${n.toFixed(n < SMALL_PRICE ? 4 : 2)}`;
  };
  const sign = (el, v) => {
    el.classList.toggle('neg', Number(v) < 0);
    el.classList.toggle('pos', Number(v) > 0);
  };
  const time = (iso) => new Date(iso).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });

  // The trading day's parts in New York time (the bot trades 4:00 to 20:00 ET).
  const PRE_MIN = 4 * 60;
  const REG_MIN = 9 * 60 + 30;
  const AFT_MIN = 16 * 60;
  const END_MIN = 20 * 60;
  const PERCENT = 100;
  const part = () => {
    const t = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date()).map((x) => [x.type, x.value]));
    const m = Number(t.hour) * 60 + Number(t.minute);
    if (m >= PRE_MIN && m < REG_MIN) return words.pre;
    if (m >= REG_MIN && m < AFT_MIN) return words.reg;
    if (m >= AFT_MIN && m < END_MIN) return words.aft;
    return '';
  };
  const limit = (s, key) => {
    const p = (s.protection_in_force || []).find((x) => x.key === key);
    return p ? Number(p.value) : null;
  };
  const cell = (text, cls) => {
    const td = document.createElement('td');
    if (cls) td.className = cls;
    if (text instanceof Node) td.append(text); else td.textContent = text;
    return td;
  };

  const render = (st, ac) => {
    const s = st.status;
    const run = s.bot_state === 'running';
    const pill = f('state');
    pill.classList.toggle('on', run);
    pill.classList.toggle('off', !run);
    const when = run ? part() : '';
    f('state-word').textContent = when ? `${words[s.bot_state]} · ${when}` : (words[s.bot_state] || words.unknown);
    pill.hidden = false;
    const env = f('env');
    env.textContent = words[`env-${s.environment}`] || s.environment;
    env.className = `badge ${s.environment === 'production' ? 'amber' : 'blue'}`;
    env.hidden = false;
    const net = s.result_today_net_usd ?? s.result_today_gross_usd;
    f('net').textContent = money(net);
    sign(f('net'), net);
    f('trades').textContent = String(s.trades_today.length);
    f('open').textContent = String(s.positions.length);
    const most = limit(s, 'risk.max_open_positions');
    f('open-of').textContent = most !== null ? `${words.of} ${most}` : '';
    const loss = limit(s, 'risk.max_daily_loss_usd');
    f('used').textContent = loss ? `${Math.round(Number(s.realized_loss_today_usd) / loss * PERCENT)}%` : '—';
    const held = ac ? new Map(ac.account.positions.map((p) => [p.symbol, p])) : new Map();
    const rows = s.positions.map((p) => {
      const tr = document.createElement('tr');
      const sym = document.createElement('b');
      sym.textContent = p.symbol;
      const chip = document.createElement('span');
      chip.className = `badge ${p.stop.state === 'verified' ? 'green' : 'amber'}`;
      const said = words[p.stop.state] || words.unknown; // a state from a newer bot reads as unknown
      chip.textContent = p.stop.price !== null ? `${price(p.stop.price)} · ${said}` : said;
      const b = held.get(p.symbol);
      const res = cell(b ? money(b.unrealized_pl_usd) : '—', 'num r');
      if (b) sign(res, b.unrealized_pl_usd);
      tr.append(cell(sym), cell(p.quantity, 'num'), cell(price(p.entry_price), 'num'), cell(chip), cell(time(p.opened_at), 'num'), res);
      return tr;
    });
    f('positions').replaceChildren(...rows);
    f('flat').hidden = rows.length > 0;
    f('read').textContent = s.freshness.last_broker_read_at ? `${words.read} ${time(s.freshness.last_broker_read_at)}` : '';
    live.removeAttribute('aria-busy');
  };

  let timer = null;
  const later = (ms) => { clearTimeout(timer); timer = setTimeout(read, ms); };
  const get = (path, active) => fetch(api + path, {
    credentials: 'include',
    headers: active ? { 'X-Tickr-Web': '1', 'X-Tickr-Activity': '1' } : { 'X-Tickr-Web': '1' },
  });

  let active = true; // the next read follows the owner's own action
  let busy = false; // one read at a time: a tab shown mid-read does not start another
  async function read() {
    if (document.hidden || busy) return; // read again when the tab shows (visibilitychange)
    busy = true;
    try { await once(); } finally { busy = false; }
  }
  async function once() {
    const was = active;
    active = false;
    let st;
    let ac = null;
    try {
      const r = await get('/status', was);
      if (r.status === 401) { showSignin(); return; }
      if (!r.ok) throw new Error(String(r.status));
      st = await r.json();
      const a = await get('/account', false);
      if (a.status === 401) { showSignin(); return; }
      if (a.ok) ac = await a.json();
    } catch (e) {
      down.hidden = false;
      later(RETRY_MS);
      return;
    }
    down.hidden = true;
    signin.hidden = true;
    live.hidden = false;
    render(st, ac);
    later(st.poll_seconds * SEC_MS);
  }

  const showSignin = () => {
    clearTimeout(timer);
    down.hidden = true;
    live.hidden = true;
    signin.hidden = false;
  };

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
  const auth = async (path, body) => {
    const r = await fetch(`${api}/auth/v1${path}`, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
    return r.json();
  };

  const fail = (key) => {
    err.textContent = words[key];
    err.hidden = false;
    go.removeAttribute('aria-busy');
    go.disabled = false;
  };
  go.addEventListener('click', async () => {
    err.hidden = true;
    go.setAttribute('aria-busy', 'true');
    go.disabled = true;
    let cred;
    try {
      const ch = await auth('/passkey/challenge', { client: CLIENT });
      cred = await navigator.credentials.get({
        publicKey: { challenge: bytes(ch.challenge), rpId: ch.rp_id, timeout: ch.timeout_ms, userVerification: ch.user_verification },
      });
    } catch (e) {
      fail(e && e.status ? 'err-down' : 'err-cancel');
      return;
    }
    try {
      const done = await auth('/passkey/sign-in', { credential: json(cred) });
      const r = await fetch(`${api}/web/session`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Tickr-Web': '1' },
        body: JSON.stringify({ grant: done.grant }),
      });
      if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
    } catch (e) {
      fail(e && (e.status === 401 || e.status === 403) ? 'err-refused' : 'err-down');
      return;
    }
    go.removeAttribute('aria-busy');
    go.disabled = false;
    active = true;
    read();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && signin.hidden) { active = true; read(); }
  });
  read();
})();
