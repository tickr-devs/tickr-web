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
  const RING_GAP = 2; // Today ring: gap between the won and lost arcs, in hundredths of the circle
  const MIN_ARC = 3; // Today ring: the shortest arc drawn for a count above zero, in hundredths
  const LINE_PAD = 6; // a position's stop line: margin at each end, as a share (1/6) of its span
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
  const signed = (v) => (v !== null && v !== undefined && Number(v) > 0 ? `+${money(v)}` : money(v)); // a result: gains carry +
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
      doc, { words, locale, most: LINES, group: null, reasons: null });
    journal.hidden = false;
  };

  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  // Today: net after fees in the ring, which shows the day's closed trades as won (green) and lost
  // (pink) shares; beside it the closed result before fees, the fees, and what the open positions
  // stand at with the broker (GET /account), which is not in the day's result until they close.
  // A trade that closed flat counts as neither. Unknown amounts read as —, never as zero.
  const fillToday = (s, account) => {
    const net = s.result_today_net_usd; // null when the fees are not known: shown as —, never the gross
    const netEl = f('net');
    netEl.textContent = signed(net);
    tone(netEl, net);
    const won = s.trades_today.filter((t) => Number(t.result_gross_usd) > 0).length;
    const lost = s.trades_today.filter((t) => Number(t.result_gross_usd) < 0).length;
    const n = s.trades_today.length;
    f('net-note').textContent = n === 0 ? words['net-none']
      : fill(words[n === 1 ? 'net-line-one' : 'net-line'], { trades: n, won, lost });
    const arc = (name, share, from) => {
      const a = f(name);
      a.style.strokeDasharray = `${share} ${PERCENT}`;
      a.style.strokeDashoffset = `${-from}`;
      a.style.visibility = share > 0 ? '' : 'hidden'; // a round cap paints a dot even for an empty dash
    };
    // The arcs share the ring less the gaps between them (two when both show), each by its count's
    // share of all trades (flat ones leave room empty). An arc with a count above zero keeps at
    // least MIN_ARC, and only a real overflow comes out of the larger arc, so equal counts draw
    // equal arcs and a single won or lost trade among many still shows.
    const both = won > 0 && lost > 0;
    const gaps = both ? 2 * RING_GAP : 0;
    const room = PERCENT - gaps;
    let w = won ? Math.max(MIN_ARC, (won / n) * room) : 0;
    let l = lost ? Math.max(MIN_ARC, (lost / n) * room) : 0;
    const over = w + l + gaps - PERCENT;
    if (over > 0 && w >= l) w -= over;
    else if (over > 0) l -= over;
    arc('won-arc', w, 0);
    arc('lost-arc', l, w + (both ? RING_GAP : 0));
    const gross = f('gross');
    gross.textContent = signed(s.result_today_gross_usd);
    tone(gross, s.result_today_gross_usd);
    const fees = s.fees_today_usd;
    f('fees').textContent = fees === null || fees === undefined ? '—' : money(-Number(fees)); // a cost: the bot reports it as a positive amount
    const open = f('open');
    const unreal = account ? account.unrealized_pl_usd : null;
    open.textContent = signed(unreal);
    tone(open, unreal);
    const safe = s.positions.filter((p) => p.stop.state === 'verified' || p.stop.state === 'watched').length;
    f('guard').textContent = s.positions.length === 0 ? words['guard-none']
      : fill(words.guard, { open: s.positions.length, safe });
  };
  const tone = (node, v) => {
    const n = v === null || v === undefined ? NaN : Number(v);
    node.classList.toggle('neg', n < 0);
    node.classList.toggle('pos', n > 0);
  };
  // Open positions, one card each: symbol and the broker's unrealized result (GET /account), the
  // stop's state and price, and a line from the stop to the last price with the entry marked, so
  // the room left above the stop shows at a glance. What the broker did not report reads as —
  // and draws no line.
  const fillPositions = (s, account) => {
    const most = limit(s, 'risk.max_open_positions');
    positions.querySelector('[data-f="pos-title"]').textContent = most !== null
      ? fill(words['pos-title-of'], { open: s.positions.length, most })
      : fill(words['pos-title'], { open: s.positions.length });
    const held = account ? new Map(account.positions.map((p) => [p.symbol, p])) : new Map();
    positions.querySelector('[data-f="pos-rows"]').replaceChildren(...s.positions.map((p) => {
      const b = held.get(p.symbol);
      const pl = b ? b.unrealized_pl_usd : null;
      const card = el('div', 'opc');
      tone(card, pl);
      const head = el('div', 'h');
      head.append(el('b', 'sym', p.symbol), el('span', 'pl num', signed(pl)));
      const chip = el('span', `badge ${p.stop.state === 'verified' ? 'green' : 'amber'}`,
        words[`stop-${p.stop.state}`] || words['stop-unknown']); // a state from a newer bot reads as unknown
      const mid = el('div', 'm');
      mid.append(chip);
      if (p.stop.price !== null) mid.append(el('span', 'num dim', fill(words['pos-stop'], { stop: price(p.stop.price) })));
      card.append(head, mid);
      const stop = p.stop.price === null ? NaN : Number(p.stop.price);
      const entry = Number(p.entry_price);
      const last = b && b.last_price !== null && b.last_price !== undefined ? Number(b.last_price) : NaN;
      if (Number.isFinite(stop) && Number.isFinite(last) && Number.isFinite(entry)) {
        // The line spans from the lowest to the highest of stop, entry and last price (a price
        // below the stop starts it), with a margin of the same share at both ends so no mark sits
        // on the edge.
        const lo = Math.min(stop, last, entry);
        const hi = Math.max(stop, last, entry);
        const pad = (hi - lo) / LINE_PAD || entry / PERCENT;
        const at = (v) => `${((v - lo + pad) / (hi - lo + 2 * pad)) * PERCENT}%`;
        const line = el('div', 'oline');
        line.setAttribute('aria-hidden', 'true');
        const room = el('b');
        room.style.left = at(Math.min(stop, last));
        room.style.right = `calc(100% - ${at(Math.max(stop, last))})`;
        const mark = (v, cls) => { const m = el('i', cls); m.style.left = at(v); return m; };
        line.append(room, mark(stop, 'st'), mark(entry, 'en'), mark(last, 'nw'));
        card.append(line);
      }
      const foot = el('div', 'f num');
      foot.append(el('span', '', fill(words['pos-at'], { qty: p.quantity, entry: price(p.entry_price) })),
        el('span', '', Number.isFinite(last) ? fill(words.now, { price: price(last) }) : ''));
      card.append(foot);
      return card;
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
        fillToday(docs.status.status, docs.account ? docs.account.account : null);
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
    fillToday(s, docs.account ? docs.account.account : null);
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
