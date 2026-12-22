// tickr.bot Overview, the bot's card (views.cabinet sets data-bot-api only for an admin when the site
// knows the bot's API origin). Sign-in and the socket are the shared live.js; this file watches
// /status and fills the card: state, environment, net today, trades, open positions of the most
// allowed, and how much of the daily loss limit is used. The Bot page shows the rest. It also
// watches /events (the day's readable journal) and fills the Journal card with the newest lines,
// worded as the apps' journal; an event of a kind this page does not know is left out, never shown
// as its code. Words come from the card's <template data-words>.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive) return;
  const PERCENT = 100;
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)
  const LINES = 6; // journal lines shown, newest first (board Site2Overview)
  const SEP = ' · '; // between the parts of a journal line (as the apps)
  const journal = document.querySelector('[data-journal]');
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
  const clock = (iso) => new Date(iso).toLocaleTimeString(locale, {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York',
  });
  const limit = (s, key) => {
    const p = (s.protection_in_force || []).find((x) => x.key === key);
    return p ? Number(p.value) : null;
  };

  const joined = (...parts) => parts.filter((x) => x).join(SEP); // the present parts of a line
  // "ABCD 100 @ $4.12" when all three are known (the apps' wording), else the known ones.
  const at = (e, shown) => (e.symbol && e.quantity && shown !== null
    ? `${e.symbol} ${e.quantity} @ ${shown}` : joined(e.symbol, e.quantity, shown !== null ? `@ ${shown}` : null));
  const say = (key, p) => words[key].replace('{price}', p);
  const refused = { entry: 'j-entry-refused', stop: 'j-stop-refused', exit: 'j-exit-refused' };
  const filled = { entry: ['j-bought', 'teal2'], stop: ['j-stop-filled', 'mut'], exit: ['j-sold', 'blue2'] };
  // One event as [tag word, tone colour, text]; null for a kind or leg this page does not know.
  const line = (e) => {
    const p = e.price !== null ? price(e.price) : null;
    const stop = e.stop_price !== null ? price(e.stop_price) : null;
    switch (e.kind) {
      case 'bot-started': return ['j-bot-on', 'blue2', words['j-started']];
      case 'bot-stopped': return ['j-bot-off', 'mut', words['j-stopped']];
      case 'entry-sent': return ['j-enter', 'teal2', joined(at(e, p), stop !== null ? say('j-stop-at', stop) : null)];
      case 'filled': {
        if (!filled[e.leg]) return null;
        const [tag, tone] = filled[e.leg];
        return [tag, tone, at(e, p)];
      }
      case 'order-refused': return ['j-refused', e.leg === 'stop' ? 'red2' : 'amber2', joined(e.symbol, refused[e.leg] ? words[refused[e.leg]] : null)];
      case 'stop-placed': return ['j-stop-set', 'green2', at(e, stop)];
      case 'stop-moved': return ['j-stop-moved', 'green2', joined(e.symbol, stop !== null ? say('j-to', stop) : null)];
      case 'exit-requested': return ['j-exit', 'blue2', joined(e.symbol)];
      case 'trade-closed': return ['j-closed', 'mut', joined(e.symbol)];
      case 'fence-set': return ['j-fence', 'amber2', joined(e.symbol, words['j-blocked'])];
      case 'fence-cleared': return ['j-cleared', 'green2', joined(e.symbol, words['j-unblocked'])];
      case 'command-done': return ['j-done', 'green2', words['j-command']];
      case 'command-refused': return ['j-refused', 'amber2', words['j-command']];
      default: return null;
    }
  };
  const fillJournal = (doc) => {
    const list = journal.querySelector('[data-f="journal"]');
    const shown = (doc ? doc.events : []).map((e) => [e, line(e)]).filter(([, l]) => l).slice(-LINES).reverse();
    list.replaceChildren(...shown.map(([e, [tag, tone, text]]) => {
      const li = document.createElement('li');
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = clock(e.at);
      const k = document.createElement('span');
      k.className = 'k';
      k.style.setProperty('--k', `var(--${tone})`);
      k.textContent = words[tag];
      const x = document.createElement('span');
      x.textContent = text;
      li.append(t, k, x);
      return li;
    }));
    const empty = journal.querySelector('[data-f="journal-empty"]');
    // No answer, or a day the bot could not read (doc.cause): said, never shown as an empty day or
    // as a complete one. Events all of kinds this page does not know are not an empty day either.
    let note = null;
    if (!doc || doc.cause) note = 'j-unreadable';
    else if (doc.events.length === 0) note = 'j-empty';
    else if (shown.length === 0) note = 'j-unknown';
    empty.textContent = note ? words[note] : '';
    empty.hidden = note === null;
    journal.hidden = false;
  };

  const render = (docs, watch) => {
    if (watch === 'events') {
      fillJournal(docs.events);
      return docs.status && docs.status.status ? true : null; // the bot's card says whether the bot answers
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
    const net = s.result_today_net_usd ?? s.result_today_gross_usd;
    const netEl = f('net');
    netEl.textContent = money(net);
    netEl.classList.toggle('neg', Number(net) < 0);
    netEl.classList.toggle('pos', Number(net) > 0);
    f('trades').textContent = String(s.trades_today.length);
    f('open').textContent = String(s.positions.length);
    const most = limit(s, 'risk.max_open_positions');
    f('open-of').textContent = most !== null ? `${words.of} ${most}` : '';
    const loss = limit(s, 'risk.max_daily_loss_usd');
    f('used').textContent = loss ? `${Math.round(Number(s.realized_loss_today_usd) / loss * PERCENT)}%` : '—';
    return true;
  };

  // The pill and badge sit in the card header, outside [data-live], and the Journal is its own card:
  // hide them when the session ends.
  box.addEventListener('tickr:signin', () => { f('state').hidden = true; f('env').hidden = true; journal.hidden = true; });
  ({ words } = window.TickrLive.start(box, { watches: ['status', 'events'], render }));
})();
