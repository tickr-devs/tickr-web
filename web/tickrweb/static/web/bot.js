// tickr.bot Bot page, live (views.bot sets data-bot-api only for an admin when the site knows the bot's
// API origin). Sign-in, the socket and its rules are the shared live.js; this file watches /status
// and /account and fills the cards, /events for the Journal card (every line of the day, from
// journal.js, with the bot's reason in the page's language, filtered by group) and /skipped for its
// Not taken filter (the day's refused signals, grouped). Words come from the page's
// <template data-words>; the reason sentences and the titles of refusals, fences and commands come
// from the page's #reason-words.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive || !window.TickrJournal) return;
  const LINES = 20; // journal lines shown before "Show all"
  const SKIPPED = 'skipped'; // the filter of the signals not taken (GET /skipped)
  const journal = document.querySelector('[data-journal]');
  const reasonsEl = document.getElementById('reason-words');
  const reasons = reasonsEl ? JSON.parse(reasonsEl.textContent) : null; // null: the bot's own words
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)

  // US formats in both languages (English and US Spanish), as the apps.
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`;
  let words = {};
  const f = (name) => document.querySelector(`[data-f="${name}"]`); // the state pill and badge sit in the page header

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
    const net = s.result_today_net_usd ?? s.result_today_gross_usd;
    f('net').textContent = money(net);
    sign(f('net'), net);
    f('trades').textContent = String(s.trades_today.length);
    f('open').textContent = String(s.positions.length);
    const most = limit(s, 'risk.max_open_positions');
    f('open-of').textContent = most !== null ? `${words.of} ${most}` : '';
    // The daily loss limit in force (limits.js): the account's amount when it follows the account.
    const loss = window.TickrLimits.inForce(s, ac || null, 'risk.max_daily_loss_usd').inForce;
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
      // On a phone a row is a block: each value carries its column's name (app.css .tb td[data-l]).
      const named = (content, col, cls) => { const td = cell(content, cls); td.dataset.l = heads[col]; return td; };
      const b = held.get(p.symbol);
      const res = named(b ? money(b.unrealized_pl_usd) : '—', 5, 'num r');
      if (b) sign(res, b.unrealized_pl_usd);
      tr.append(cell(sym), named(p.quantity, 1, 'num'), named(price(p.entry_price), 2, 'num'), named(chip, 3), named(time(p.opened_at), 4, 'num'), res);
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
  ({ words } = window.TickrLive.start(box, {
    watches: ['status', 'account', 'events', 'skipped'],
    render: (docs, watch) => {
      if (!docs.status || !docs.status.status) return watch === 'status' ? false : null;
      render(docs.status, docs.account);
      // Until an answer came, the card says nothing of it; then its lines, or that it can't be read.
      if ('events' in docs || 'skipped' in docs) {
        events = 'events' in docs ? docs.events : undefined;
        skipped = 'skipped' in docs ? docs.skipped : undefined;
        fillJournal();
      }
      return true;
    },
  }));
})();
