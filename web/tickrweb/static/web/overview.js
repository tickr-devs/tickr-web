// tickr.bot Overview, live (views.cabinet sets data-bot-api only for an admin when the site knows the
// bot's API origin; board PSiteLook). Sign-in and the socket are the shared live.js. This file
// watches /status for the Today card (state, environment, net after fees in the ring of won and lost
// trades, the result before fees, the fees), /account for the open positions at the broker, /jobs
// for the day's chart and sessions bar and, per open position, /bars for its card's minute line
// (the shared day.js); the daily loss gauge, /events for the Journal card (the shared journal.js),
// and /broker (broker-v1) for the Broker card: per environment its key's state, and for real money
// whether live trading is on. Until a new user's bot has started once, the setup card stands in for
// the bot's cards: /account/onboarding says so and whether a phone gets the alerts, /broker whether
// the paper key is connected. Words come from the card's <template data-words>.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive || !window.TickrJournal || !window.TickrDay) return;
  const PERCENT = 100;
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)
  const LINES = 6; // journal lines shown, newest first (board Site2Overview)
  const RING_GAP = 2; // Today ring: gap between the won and lost arcs, in hundredths of the circle
  const VIEW_W = 1000; // the day chart's drawing width (viewBox units; the chart stretches to its card)
  const VIEW_H = 120; // the day chart's drawing height (viewBox units)
  const EDGE = 8; // the day chart: room left above and below the line, in viewBox units
  const MIN_ARC = 3; // Today ring: the shortest arc drawn for a count above zero, in hundredths
  const LINE_PAD = 6; // a position's stop line: margin at each end, as a share (1/6) of its span
  // The apps' titles of fences and commands (views.cabinet, always on the live Overview), so a line
  // names them.
  const titlesEl = document.getElementById('reason-words');
  if (!titlesEl) return;
  const titles = JSON.parse(titlesEl.textContent);
  const journal = document.querySelector('[data-journal]');
  const positions = document.querySelector('[data-positions]');
  const lim = document.querySelector('[data-limit]');
  const brk = document.querySelector('[data-broker]');
  const steps = document.querySelector('[data-setup]');
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`; // US formats in both languages, as the apps
  const f = (name) => box.querySelector(`[data-f="${name}"]`);
  let words = {};
  let seen = {}; // the socket's last answers, for the cards that draw from several watches

  const money = (v) => {
    if (v === null || v === undefined) return '—';
    const n = Number(v);
    const abs = Math.abs(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${n < 0 ? '−\u2060' : ''}$${abs}`; // the word joiner keeps the sign on the amount's line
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
  const clock = (ms) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' });
  const session = () => window.TickrDay.session(seen.jobs);
  // The day under the Today numbers: the closed result before fees as a step line over the bot's
  // day (each closed trade adds its gross result when it closed), the day's sessions as a bar
  // under it on the same time axis, with the bot's now, and which stop protects in each session.
  // A half day has no after-hours part. Hidden while the bot's day is unknown.
  const fillDay = (s) => {
    const day = f('day');
    const ss = session();
    if (!ss) { day.hidden = true; return; }
    const [a, ro, rc, z] = ss.t;
    const span = z - a;
    const x = (ms) => Math.min(1, Math.max(0, (ms - a) / span));
    const pct = (v) => `${v * PERCENT}%`;
    f('seg-pre').style.flexGrow = String(ro - a);
    f('seg-reg').style.flexGrow = String(rc - ro);
    f('seg-aft').style.flexGrow = String(z - rc);
    f('seg-aft').hidden = z === rc;
    f('leg-aft').hidden = z === rc;
    const now = live.now();
    const mark = f('now');
    mark.style.left = pct(x(now));
    mark.hidden = now < a || now > z;
    const ticks = [[a, clock(a)], [ro, clock(ro)]];
    if (z > rc) ticks.push([rc, clock(rc)]);
    ticks.push([z, fill(words.close, { time: clock(z) })]);
    f('ticks').replaceChildren(...ticks.map(([ms, text]) => {
      const t = el('span', '', text);
      t.style.left = pct(x(ms));
      return t;
    }));
    const closed = s.trades_today.filter((t) => Number.isFinite(Date.parse(t.closed_at)) && Number.isFinite(Number(t.result_gross_usd)))
      .sort((p, q) => Date.parse(p.closed_at) - Date.parse(q.closed_at));
    const end = Math.max(a, Math.min(now, z));
    let sum = 0;
    const pts = [[a, 0]];
    closed.forEach((t) => {
      const at = Math.min(Date.parse(t.closed_at), end);
      pts.push([at, sum]);
      sum += Number(t.result_gross_usd);
      pts.push([at, sum]);
    });
    pts.push([end, sum]);
    const vals = pts.map((p) => p[1]);
    const lo = Math.min(0, ...vals);
    const hi = Math.max(0, ...vals);
    const y = (v) => VIEW_H - EDGE - (hi === lo ? 0 : (v - lo) / (hi - lo)) * (VIEW_H - 2 * EDGE);
    const d = pts.map(([ms, v], i) => `${i ? 'L' : 'M'}${(x(ms) * VIEW_W).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
    f('curve').setAttribute('d', d);
    f('area').setAttribute('d', `${d} L${(x(end) * VIEW_W).toFixed(1)} ${y(0).toFixed(1)} Z`); // between the line and zero
    const zero = f('zero');
    zero.setAttribute('y1', y(0).toFixed(1));
    zero.setAttribute('y2', y(0).toFixed(1));
    day.querySelector('.ocurve').classList.toggle('neg', sum < 0);
    day.hidden = false;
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
      const chart = window.TickrDay.spark(seen[window.TickrDay.bars(p.symbol)], p, 'ospark');
      if (chart) card.append(chart);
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
    const used = window.TickrLimits.amount(raw) ?? NaN; // blank, missing or negative: unknown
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
  const environmentsOf = (doc) => {
    return doc && typeof doc === 'object' && !doc.cause && Array.isArray(doc.environments)
      && doc.environments.every(readableEnv) ? doc.environments : null;
  };
  const fillBroker = (doc) => {
    const rows = brk.querySelector('[data-f="broker-rows"]');
    const note = brk.querySelector('[data-f="broker-note"]');
    const envs = environmentsOf(doc);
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

  // The setup card (cabinet/setup.html) while the bot reports a setup: each step is done by what the
  // bot says of it, the first one left is lit with its button. The start itself ends the setup.
  const setupOf = (docs) => {
    const o = docs.onboarding;
    return o && typeof o === 'object' && o.setup && typeof o.setup === 'object' ? o.setup : null;
  };
  // Whether the Broker and Journal cards wait: during a setup, and before a connection has said
  // whether there is one, unless the bot runs already.
  const held = (docs) => setupOf(docs) !== null
    || (!('onboarding' in docs) && !(docs.status && docs.status.status));
  const fillSetup = (docs) => {
    const setup = setupOf(docs);
    steps.hidden = setup === null;
    // The bot's own card then shows only its "does not answer" banner, while that is up (app.css).
    box.classList.toggle('setting-up', setup !== null);
    if (setup === null) {
      // null = answered and not readable, which each card says itself
      if ('broker' in docs) fillBroker(docs.broker);
      if ('events' in docs) fillJournal(docs.events);
      return;
    }
    brk.hidden = true;
    journal.hidden = true;
    const paper = (environmentsOf(docs.broker) || []).find((e) => !e.real_money);
    // Connected: a key that works or is being checked, or a first one whose account is already picked.
    const active = paper && paper.active;
    const first = paper && !active && paper.change && paper.change.kind === 'replace' && paper.change.state !== 'refused' && paper.change.account_label ? paper.change : null;
    const key = active && (active.state === 'working' || active.state === 'checking') ? active : first;
    const done = { server: true, webull: Boolean(key), phone: setup.alert_phone === true, start: false };
    if (key) {
      const line = steps.querySelector('[data-with-key]');
      line.textContent = typeof key.key_last4 === 'string' && key.key_last4 !== ''
        ? fill(line.dataset.withKey, { key: `•••• ${key.key_last4}` }) : line.dataset.bare;
    }
    const list = [...steps.querySelectorAll('[data-step]')];
    const now = list.find((li) => !done[li.dataset.step]);
    list.forEach((li) => {
      li.classList.toggle('done', done[li.dataset.step]);
      li.classList.toggle('now', li === now);
      if (li === now) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
    const count = steps.querySelector('[data-setup-count]');
    count.textContent = fill(count.dataset.of, { n: list.filter((li) => done[li.dataset.step]).length, total: list.length });
  };
  // Whether the page has something to show: a status, or a setup before the first start (the bot
  // writes no status until then); false once both came without either, null while one is awaited.
  const answers = (docs) => {
    if ((docs.status && docs.status.status) || setupOf(docs)) return true;
    return 'status' in docs && 'onboarding' in docs ? false : null;
  };

  const render = (docs, watch) => {
    seen = docs;
    if (watch === 'jobs' || watch.startsWith(window.TickrDay.bars(''))) {
      if (docs.status && docs.status.status) {
        if (watch === 'jobs') { follow(docs.status.status, docs.jobs); fillDay(docs.status.status); }
        else fillPositions(docs.status.status, docs.account ? docs.account.account : null);
      }
      return docs.status && docs.status.status ? true : null; // the bot's card says whether the bot answers
    }
    if (watch === 'onboarding') {
      tellTour(docs.onboarding);
      fillSetup(docs);
      return answers(docs);
    }
    if (watch === 'broker') {
      if (setupOf(docs)) { fillSetup(docs); return true; }
      if (!held(docs)) fillBroker(docs.broker);
      return docs.status && docs.status.status ? true : null; // the bot's card says whether the bot answers
    }
    if (watch === 'events') {
      if (!held(docs)) fillJournal(docs.events);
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
    if (!docs.status || !docs.status.status) return answers(docs); // no readable status: the bot does not answer, unless it is being set up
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
    fillDay(s);
    follow(s, docs.jobs);
    fillPositions(s, docs.account ? docs.account.account : null);
    fillLimit(s, docs.account || null);
    return true;
  };

  // The pill and badge sit in the card header, outside [data-live], and the Journal, Open positions
  // and Daily loss limit are cards of their own: hide them all when the session ends.
  box.addEventListener('tickr:signin', () => { box.classList.remove('setting-up'); steps.hidden = true; f('state').hidden = true; f('env').hidden = true; journal.hidden = true; positions.hidden = true; lim.hidden = true; brk.hidden = true; });
  const WATCHES = ['status', 'account', 'events', 'broker', { watch: 'onboarding', path: '/account/onboarding' }, 'jobs'];
  const live = window.TickrLive.start(box, { watches: WATCHES.slice(), render });
  // Each open position's minute bars of the bot's day (GET /bars), watched while it is open.
  const follow = window.TickrDay.follower(live, WATCHES);
  box.addEventListener('tickr:beat', () => { if (seen.status && seen.status.status) fillDay(seen.status.status); });
  ({ words } = live);
})();
