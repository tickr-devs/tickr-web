// tickr.bot Overview, live (views.cabinet sets data-bot-api only for an admin when the site knows the
// bot's API origin; board Site2Overview). Sign-in and the socket are the shared live.js. This file
// watches /status for the Today card (state, environment, net after fees, trades, open positions),
// the Open positions card (with the broker's unrealized result from /account) and the daily loss
// ring, /events for the Journal card: the newest lines (the shared journal.js). /broker (broker-v1)
// fills the Broker card: per environment its key's state, and for real money whether live trading
// is on. Words come from the card's <template data-words>.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive || !window.TickrJournal) return;
  const PERCENT = 100;
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)
  const LINES = 6; // journal lines shown, newest first (board Site2Overview)
  // The apps' titles of fences and commands (views.cabinet, always on the live Overview), so a line
  // names them.
  const titlesEl = document.getElementById('reason-words');
  if (!titlesEl) return;
  const titles = JSON.parse(titlesEl.textContent);
  const journal = document.querySelector('[data-journal]');
  const positions = document.querySelector('[data-positions]');
  const lim = document.querySelector('[data-limit]');
  const brk = document.querySelector('[data-broker]');
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`; // US formats in both languages, as the apps
  const f = (name) => box.querySelector(`[data-f="${name}"]`);
  let words = {};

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
  const limit = (s, key) => {
    const p = (s.protection_in_force || []).find((x) => x.key === key);
    return p ? Number(p.value) : null;
  };

  const fillJournal = (doc) => {
    window.TickrJournal.fill(journal.querySelector('[data-f="journal"]'), journal.querySelector('[data-f="journal-empty"]'),
      doc, { words, locale, most: LINES, group: null, reasons: titles, why: false });
    journal.hidden = false;
  };

  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  // Open positions: symbol, its stop's state, size and prices, and the broker's unrealized result
  // (GET /account) when the broker reported the symbol; — otherwise.
  const fillPositions = (s, account) => {
    const most = limit(s, 'risk.max_open_positions');
    positions.querySelector('[data-f="pos-title"]').textContent = most !== null
      ? fill(words['pos-title-of'], { open: s.positions.length, most })
      : fill(words['pos-title'], { open: s.positions.length });
    const held = account ? new Map(account.positions.map((p) => [p.symbol, p])) : new Map();
    positions.querySelector('[data-f="pos-rows"]').replaceChildren(...s.positions.map((p) => {
      const row = el('div', 'dpos');
      const chip = el('span', `badge ${p.stop.state === 'verified' ? 'green' : 'amber'}`,
        words[`stop-${p.stop.state}`] || words['stop-unknown']); // a state from a newer bot reads as unknown
      const line = p.stop.price !== null
        ? fill(words['pos-line'], { qty: p.quantity, entry: price(p.entry_price), stop: price(p.stop.price) })
        : fill(words['pos-line-nostop'], { qty: p.quantity, entry: price(p.entry_price) });
      const b = held.get(p.symbol);
      const pnl = el('span', 'pnl num', b ? money(b.unrealized_pl_usd) : '—');
      if (b) {
        pnl.classList.toggle('neg', Number(b.unrealized_pl_usd) < 0);
        pnl.classList.toggle('pos', Number(b.unrealized_pl_usd) > 0);
      }
      row.append(el('b', 'sym', p.symbol), chip, el('span', 'num dim', line), pnl);
      return row;
    }));
    positions.querySelector('[data-f="flat"]').hidden = s.positions.length > 0;
    positions.hidden = false;
  };
  // The day's realized loss against the daily loss limit in force (limits.js: the account's amount
  // when the limit follows the account, unknown until it is read). The arc is hidden when nothing
  // is used or nothing can be measured (a round cap paints a dot even for an empty dash); "no limit"
  // is said only when the bot reports no daily loss limit at all.
  const fillLimit = (s, answer) => {
    const daily = window.TickrLimits.inForce(s, answer, 'risk.max_daily_loss_usd');
    const loss = daily.setting === null ? null : (daily.inForce ?? NaN);
    const ring = lim.querySelector('[data-f="ring"]');
    const text = lim.querySelector('[data-f="ring-text"]');
    const note = lim.querySelector('[data-f="used-note"]');
    const raw = s.realized_loss_today_usd;
    const used = raw === null || raw === undefined ? NaN : Number(raw);
    const share = Number.isFinite(loss) && loss > 0 && Number.isFinite(used)
      ? Math.min(PERCENT, Math.max(0, used / loss * PERCENT)) : null;
    ring.style.strokeDasharray = `${share ?? 0} ${PERCENT}`;
    ring.style.visibility = share ? '' : 'hidden';
    text.textContent = share === null ? '—' : `${Math.round(used / loss * PERCENT)}%`;
    if (loss === null) note.textContent = words['no-limit'];
    else if (Number.isFinite(loss) && loss > 0) {
      note.textContent = fill(words['used-line'], { used: Number.isFinite(used) ? money(raw) : '—', limit: money(loss) });
    } else note.textContent = ''; // a limit is in force but not one this page can read: say nothing of it
    lim.hidden = false;
  };

  // Broker: per environment (paper first) its key's state as GET /broker says, a change under way,
  // a paper key's account, and for real money whether live trading is on. A state or a live flag
  // this page cannot read claims nothing; an answer with an entry it cannot read is unreadable as a
  // whole, never shown as fewer environments or as paper.
  const readableEnv = (e) => e && typeof e === 'object' && typeof e.environment === 'string'
    && typeof e.real_money === 'boolean';
  const fillBroker = (doc) => {
    const rows = brk.querySelector('[data-f="broker-rows"]');
    const note = brk.querySelector('[data-f="broker-note"]');
    const envs = doc && typeof doc === 'object' && !doc.cause && Array.isArray(doc.environments)
      && doc.environments.every(readableEnv) ? doc.environments : null;
    const row = (label, value) => {
      const d = el('div');
      d.append(el('dt', '', label), el('dd', '', value));
      return d;
    };
    const keyState = (a) => {
      if (!a) return words['brk-none'];
      return (typeof a.state === 'string' && words[`brk-state-${a.state}`]) || words['brk-unknown'];
    };
    const shown = [];
    (envs || []).slice().sort((x, y) => Number(x.real_money) - Number(y.real_money)).forEach((e) => {
      const a = e.active && typeof e.active === 'object' ? e.active : null;
      shown.push(row(e.real_money ? words['brk-live'] : words['brk-paper'], keyState(a)));
      if (!e.real_money && a && typeof a.account_label === 'string' && a.account_label) shown.push(row(words['brk-account'], a.account_label));
      if (e.change) shown.push(row(words['brk-change'], words['brk-under-way']));
      if (e.real_money) {
        const on = typeof e.live_on === 'boolean' ? words[e.live_on ? 'brk-on' : 'brk-off'] : words['brk-unknown'];
        shown.push(row(words['brk-live-trading'], on));
      }
    });
    rows.replaceChildren(...shown);
    let said = null;
    if (envs === null) said = 'brk-unreadable';
    else if (envs.length === 0) said = 'brk-empty';
    note.textContent = said ? words[said] : '';
    note.hidden = said === null;
    rows.hidden = shown.length === 0;
    brk.hidden = false;
  };

  // The first-run tour's mark is the account's (GET /account/onboarding): tell tour.js whether the
  // account has seen it, and when tour.js ends a tour, set the mark once on this socket.
  let marked = null; // the account's mark as last read: true seen, false not yet, null unknown
  const tellTour = (doc) => {
    if (!doc || typeof doc !== 'object' || doc.cause || !('tour_seen_at' in doc)) return; // unreadable: tour.js keeps waiting
    marked = doc.tour_seen_at !== null;
    document.dispatchEvent(new CustomEvent('tickr:tour-mark', { detail: { seen: marked } }));
  };
  document.addEventListener('tickr:tour-seen', () => {
    if (marked === false) live.send('POST', '/account/onboarding/tour-seen', {});
  });

  const render = (docs, watch) => {
    if (watch === 'onboarding') {
      tellTour(docs.onboarding);
      return docs.status && docs.status.status ? true : null; // the bot's card says whether the bot answers
    }
    if (watch === 'broker') {
      fillBroker(docs.broker);
      return docs.status && docs.status.status ? true : null; // the bot's card says whether the bot answers
    }
    if (watch === 'events') {
      fillJournal(docs.events);
      return docs.status && docs.status.status ? true : null; // the bot's card says whether the bot answers
    }
    if (watch === 'account') {
      if (docs.status && docs.status.status) {
        fillPositions(docs.status.status, docs.account ? docs.account.account : null);
        fillLimit(docs.status.status, docs.account || null);
      }
      return docs.status && docs.status.status ? true : null;
    }
    if (!docs.status || !docs.status.status) return false; // no readable status: the bot does not answer
    const s = docs.status.status;
    const run = s.bot_state === 'running';
    const pill = f('state');
    pill.classList.toggle('on', run);
    pill.classList.toggle('off', !run);
    f('state-word').textContent = words[s.bot_state] || words.unknown; // a state from a newer bot reads as unknown
    pill.hidden = false;
    const env = f('env');
    env.textContent = words[`env-${s.environment}`] || s.environment;
    env.className = `badge ${s.environment === 'production' ? 'amber' : 'blue'}`;
    env.hidden = false;
    const net = s.result_today_net_usd; // null when the fees are not known: shown as —, never the gross
    const netEl = f('net');
    netEl.textContent = money(net);
    netEl.classList.toggle('neg', net !== null && Number(net) < 0);
    netEl.classList.toggle('flat', net === null || Number(net) === 0);
    f('net-note').textContent = fill(words[s.trades_today.length === 1 ? 'net-line-one' : 'net-line'], { trades: s.trades_today.length, open: s.positions.length });
    fillPositions(s, docs.account ? docs.account.account : null);
    fillLimit(s, docs.account || null);
    return true;
  };

  // The pill and badge sit in the card header, outside [data-live], and the Journal, Open positions
  // and Daily loss limit are cards of their own: hide them all when the session ends.
  box.addEventListener('tickr:signin', () => { f('state').hidden = true; f('env').hidden = true; journal.hidden = true; positions.hidden = true; lim.hidden = true; brk.hidden = true; });
  const live = window.TickrLive.start(box, {
    watches: ['status', 'account', 'events', 'broker', { watch: 'onboarding', path: '/account/onboarding' }], render,
  });
  ({ words } = live);
})();
