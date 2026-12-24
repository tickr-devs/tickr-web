// tickr.bot Bot page, live (views.bot sets data-bot-api only for an admin when the site knows the bot's
// API origin; board PSiteLook). Sign-in, the socket and its rules are the shared live.js. This file
// watches /status and /account for the tiles and the positions table (each position's minute line
// of the day from /bars, the day from /jobs: the shared day.js), /events for the Journal card (every
// line of the day, from journal.js, with the bot's reason in the page's language, filtered by group)
// and /skipped for its Not taken filter (the day's refused signals, grouped). Words come from the
// page's <template data-words>; the reason sentences and the titles of refusals, fences and commands
// come from the page's #reason-words.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive || !window.TickrJournal || !window.TickrDay) return;
  const LINES = 20; // journal lines shown before "Show all"
  const SKIPPED = 'skipped'; // the filter of the signals not taken (GET /skipped)
  const journal = document.querySelector('[data-journal]');
  const reasonsEl = document.getElementById('reason-words');
  if (!reasonsEl) return; // cabinet/bot.html always carries the apps' words when it reads the bot
  const reasons = JSON.parse(reasonsEl.textContent);
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)

  // US formats in both languages (English and US Spanish), as the apps.
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`;
  let words = {};
  let seen = {}; // the socket's last answers (the Today column reads each position's bars)
  const f = (name) => document.querySelector(`[data-f="${name}"]`); // the state pill and badge sit in the page header

  const money = (v) => {
    if (v === null || v === undefined) return '—';
    const n = Number(v);
    const abs = Math.abs(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${n < 0 ? '−\u2060' : ''}$${abs}`; // the word joiner keeps the sign on the amount's line
  };
  const price = (v) => {
    const n = Number(v);
    return `$${n.toFixed(n < SMALL_PRICE ? 4 : 2)}`;
  };
  const signed = (v) => (v !== null && v !== undefined && Number(v) > 0 ? `+${money(v)}` : money(v)); // a result: gains carry +
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
  const sign = (el, v) => {
    el.classList.toggle('neg', Number(v) < 0);
    el.classList.toggle('pos', Number(v) > 0);
  };
  const time = (iso) => new Date(iso).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });

  const PERCENT = 100;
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

  const heads = [...document.querySelectorAll('[data-live] thead th')].map((th) => th.textContent);
  const render = (st, ac) => {
    const s = st.status;
    const run = s.bot_state === 'running';
    const pill = f('state');
    pill.classList.toggle('on', run);
    pill.classList.toggle('off', !run);
    // The state alone: /status does not report which part of the day it is, so the page says nothing of it.
    f('state-word').textContent = words[s.bot_state] || words.unknown;
    pill.hidden = false;
    const env = f('env');
    env.textContent = words[`env-${s.environment}`] || s.environment;
    env.className = `badge ${s.environment === 'production' ? 'amber' : 'blue'}`;
    env.hidden = false;
    const net = s.result_today_net_usd; // null when the fees are not known: shown as —, never the gross
    f('net').textContent = signed(net);
    sign(f('net'), net);
    const fees = s.fees_today_usd;
    f('net-sub').textContent = fill(words['net-sub'], {
      gross: signed(s.result_today_gross_usd), fees: fees === null || fees === undefined ? '—' : money(-Number(fees)),
    });
    f('trades').textContent = String(s.trades_today.length);
    f('trades-sub').textContent = fill(words['trades-sub'], {
      won: s.trades_today.filter((t) => Number(t.result_gross_usd) > 0).length,
      lost: s.trades_today.filter((t) => Number(t.result_gross_usd) < 0).length,
    });
    f('open').textContent = String(s.positions.length);
    const most = limit(s, 'risk.max_open_positions');
    f('open-of').textContent = most !== null ? `${words.of} ${most}` : '';
    const safe = s.positions.filter((p) => p.stop.state === 'verified' || p.stop.state === 'watched').length;
    f('open-sub').textContent = s.positions.length ? fill(words['open-sub'], { safe }) : '';
    // The daily loss limit in force (limits.js): the account's amount when it follows the account;
    // — when the limit or the day's loss cannot be read.
    const loss = window.TickrLimits.inForce(s, ac || null, 'risk.max_daily_loss_usd').inForce;
    const raw = s.realized_loss_today_usd;
    const used = window.TickrLimits.amount(raw) ?? NaN; // blank, missing or negative: unknown
    const known = Number.isFinite(loss) && loss > 0 && Number.isFinite(used);
    f('used').textContent = known ? `${Math.round(used / loss * PERCENT)}%` : '—';
    f('used-bar').style.width = known ? `${Math.min(PERCENT, Math.max(0, used / loss * PERCENT))}%` : '0%';
    f('used-sub').textContent = known ? fill(words['used-sub'], { used: money(raw), limit: money(loss) }) : '';
    const held = ac ? new Map(ac.account.positions.map((p) => [p.symbol, p])) : new Map();
    const rows = s.positions.map((p) => {
      const tr = document.createElement('tr');
      const sym = document.createElement('b');
      sym.textContent = p.symbol;
      const chip = document.createElement('span');
      chip.className = `badge ${p.stop.state === 'verified' || p.stop.state === 'watched' ? 'green' : 'amber'}`;
      const said = words[p.stop.state] || words.unknown; // a state from a newer bot reads as unknown
      chip.textContent = p.stop.price !== null ? `${price(p.stop.price)} · ${said}` : said;
      // On a phone a row is a block: each value carries its column's name (app.css .tb td[data-l]).
      const named = (content, col, cls) => { const td = cell(content, cls); td.dataset.l = heads[col]; return td; };
      const b = held.get(p.symbol);
      const res = named(b ? signed(b.unrealized_pl_usd) : '—', 7, 'num r');
      if (b) sign(res, b.unrealized_pl_usd);
      const last = b && b.last_price !== null && b.last_price !== undefined ? price(b.last_price) : '—';
      const line = window.TickrDay.spark(seen[window.TickrDay.bars(p.symbol)], p, 'bspark');
      const today = named(line || '—', 6, 'spk');
      if (b) sign(today, b.unrealized_pl_usd);
      tr.append(cell(sym), named(p.quantity, 1, 'num'), named(price(p.entry_price), 2, 'num'), named(last, 3, 'num'),
        named(chip, 4), named(time(p.opened_at), 5, 'num'), today, res);
      return tr;
    });
    f('positions').replaceChildren(...rows);
    f('flat').hidden = rows.length > 0;
    f('read').textContent = s.freshness.last_broker_read_at ? `${words.read} ${time(s.freshness.last_broker_read_at)}` : '';
  };

  // The Journal card: the day's events (all, or one group) or its signals not taken, and whether
  // every line was asked for. Each filter button shows its count, whichever is picked.
  let events; // undefined until /events answered, then its document or null
  let skipped; // undefined until /skipped answered, then its document or null
  let group = null;
  let all = false;
  const fillJournal = () => {
    const j = (name) => journal.querySelector(`[data-f="${name}"]`);
    const T = window.TickrJournal;
    const opts = { words, locale, most: all ? null : LINES, group, reasons };
    const aside = () => [document.createElement('ol'), document.createElement('p')];
    const refusedHere = group === SKIPPED;
    const ev = T.fill(...(refusedHere ? aside() : [j('journal'), j('journal-empty')]), events, opts);
    const sk = skipped === undefined ? { count: null, more: 0 }
      : T.fillRefused(...(refusedHere ? [j('journal'), j('journal-empty')] : aside()), skipped, opts);
    if (refusedHere ? skipped === undefined : events === undefined) {
      // No answer to the picked watch yet: nothing is said until it comes.
      j('journal').replaceChildren();
      j('journal-empty').hidden = true;
    }
    journal.querySelectorAll('[data-n]').forEach((n) => {
      const v = n.dataset.n === SKIPPED ? sk.count : ev.counts && ev.counts[n.dataset.n];
      n.textContent = v === null || v === undefined ? '' : String(v);
    });
    const more = refusedHere ? sk.more : ev.more;
    const btn = j('journal-more');
    btn.textContent = words['j-more'].replace('{count}', String(more + LINES));
    btn.hidden = more <= 0;
  };
  journal.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => {
    group = b.dataset.g || null;
    all = false;
    journal.querySelectorAll('[data-g]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    fillJournal();
  }));
  journal.querySelector('[data-f="journal-more"]').addEventListener('click', () => { all = true; fillJournal(); });

  // The pill and badge sit in the page header, outside [data-live]: hide them when the session ends.
  box.addEventListener('tickr:signin', () => { f('state').hidden = true; f('env').hidden = true; });
  // The bot wrote no status, or not a readable one: the bot does not answer (said once its status
  // came; an account answer before it waits).
  const WATCHES = ['status', 'account', 'events', 'skipped', 'jobs'];
  const live = window.TickrLive.start(box, {
    watches: WATCHES.slice(),
    render: (docs, watch) => {
      seen = docs;
      if (!docs.status || !docs.status.status) return watch === 'status' ? false : null;
      follow(docs.status.status, docs.jobs);
      render(docs.status, docs.account);
      // Until an answer came, the card says nothing of it; then its lines, or that it can't be read.
      if ('events' in docs || 'skipped' in docs) {
        events = 'events' in docs ? docs.events : undefined;
        skipped = 'skipped' in docs ? docs.skipped : undefined;
        fillJournal();
      }
      return true;
    },
  });
  ({ words } = live);
  // Each open position's minute bars of the bot's day (GET /bars, day from GET /jobs), watched
  // while it is open (the shared day.js).
  const follow = window.TickrDay.follower(live, WATCHES);
})();
