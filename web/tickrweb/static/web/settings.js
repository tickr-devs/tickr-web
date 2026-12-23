// tickr.bot Settings, live (views.protection sets data-bot-api only for an admin when the site knows
// the bot's API origin; board Site2Settings). Sign-in and the socket are the shared live.js. This
// file watches /status and lists the protection in force (status.protection_in_force), one row per
// setting this page has words for; a setting it does not know is left out, never shown as its key.
// Read only: changing a setting stays in the apps. Words come from the page's <template data-words>.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive) return;
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`; // US formats in both languages, as the apps
  const f = (name) => box.querySelector(`[data-f="${name}"]`);
  const OFF = 0; // a limit of 0 is switched off (config/bot.toml: max_weekly_loss_usd, stop_out_streak_limit)
  const COOLDOWN = 'risk.symbol_cooldown_after_loss_enabled';
  const COOLDOWN_MINUTES = 'risk.symbol_cooldown_minutes_after_loss';
  // The rows in the board's order, and how each value reads.
  const ROWS = [
    ['risk.max_daily_loss_usd', 'usd'],
    ['risk.max_weekly_loss_usd', 'usd-or-off'],
    ['risk.position_notional_cap_usd', 'usd'],
    ['risk.planned_loss_usd', 'usd'],
    ['risk.max_open_positions', 'count'],
    ['risk.max_working_entries', 'count'],
    ['risk.stop_out_streak_limit', 'count-or-off'],
  ];
  let words = {};

  const usd = (n) => `$${n.toLocaleString(locale, { maximumFractionDigits: 2 })}`;
  const clock = (iso) => new Date(iso).toLocaleTimeString(locale, {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York',
  });
  const shown = (kind, raw) => {
    const n = Number(raw);
    if (Number.isNaN(n)) return null; // not a number: the page says nothing rather than guess
    if (kind.endsWith('-or-off') && n === OFF) return words.off;
    return kind.startsWith('usd') ? usd(n) : n.toLocaleString(locale);
  };
  const row = (key, value, adopted) => {
    const r = document.createElement('div');
    r.className = 'srow';
    const sl = document.createElement('div');
    sl.className = 'sl';
    const b = document.createElement('b');
    b.textContent = words[key];
    const note = document.createElement('span');
    note.textContent = words[`${key}-note`];
    sl.append(b, note);
    if (adopted) {
      const when = document.createElement('span');
      when.className = 'tight';
      when.textContent = words.tightened.replace('{time}', clock(adopted));
      sl.append(when);
    }
    const v = document.createElement('span');
    v.className = 'val num';
    v.textContent = value;
    r.append(sl, v);
    return r;
  };

  const render = (s) => {
    const live = new Map((s.protection_in_force || []).map((p) => [p.key, p]));
    const rows = [];
    for (const [key, kind] of ROWS) {
      const p = live.get(key);
      const value = p ? shown(kind, p.value) : null;
      if (value !== null) rows.push(row(key, value, p.adopted_at));
    }
    const on = live.get(COOLDOWN);
    const minutes = live.get(COOLDOWN_MINUTES);
    const pause = minutes ? shown('count', minutes.value) : null;
    if (on && on.value === 'false') rows.push(row('cooldown', words.off, on.adopted_at));
    else if (on && on.value === 'true' && pause !== null) {
      // The later of the two tightenings, when either was tightened in this run (ISO times sort).
      const adopted = [on.adopted_at, minutes.adopted_at].filter((x) => x).sort().pop() || null;
      rows.push(row('cooldown', words.minutes.replace('{n}', pause), adopted));
    }
    f('rows').replaceChildren(...rows);
    f('rows').hidden = rows.length === 0;
    f('none').hidden = rows.length > 0;
  };

  // The bot wrote no status, or not a readable one: the bot does not answer.
  ({ words } = window.TickrLive.start(box, {
    watches: ['status'],
    render: (docs) => {
      if (!docs.status || !docs.status.status) return false;
      render(docs.status.status);
      return true;
    },
  }));
})();
