// tickr.bot Overview, the bot's card (views.cabinet sets data-bot-api only for an admin when the site
// knows the bot's API origin). Sign-in and the socket are the shared live.js; this file watches
// /status and fills the card: state, environment, net today, trades, open positions of the most
// allowed, and how much of the daily loss limit is used. The Bot page shows the rest. Words come
// from the card's <template data-words>.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive) return;
  const PERCENT = 100;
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
  const limit = (s, key) => {
    const p = (s.protection_in_force || []).find((x) => x.key === key);
    return p ? Number(p.value) : null;
  };

  const render = (docs) => {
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

  // The pill and badge sit in the card header, outside [data-live]: hide them when the session ends.
  box.addEventListener('tickr:signin', () => { f('state').hidden = true; f('env').hidden = true; });
  ({ words } = window.TickrLive.start(box, { watches: ['status'], render }));
})();
