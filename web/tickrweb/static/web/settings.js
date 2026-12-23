// tickr.bot Settings, live (views.protection sets data-bot-api only for an admin when the site knows
// the bot's API origin; board Site2Settings). Sign-in and the socket are the shared live.js. This
// file watches /status and lists the protection in force (status.protection_in_force), one row per
// setting this page has words for; the three dollar limits that may also follow the account (a
// percent above 0) show the amount that counts now (account.limits_in_force from /account) with the
// dollar setting and the percent under it, or the dollar setting alone while that amount is unknown; a setting it does not know is left out, never shown as its key.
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
  // The dollar limits that may follow the account: the percent setting and the amount in force.
  const SHARE = {
    'risk.max_daily_loss_usd': ['risk.max_daily_loss_percent', 'max_daily_loss_usd'],
    'risk.position_notional_cap_usd': ['risk.position_notional_cap_percent', 'position_notional_cap_usd'],
    'risk.planned_loss_usd': ['risk.planned_loss_percent', 'planned_loss_usd'],
  };
  let words = {};

  // Whole dollars as they are ("$500"), any other amount with cents ("$12.50").
  const usd = (n) => `$${n.toLocaleString(locale, { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
  // An ISO time the page can read, else null (the line is then left out).
  const readable = (iso) => (typeof iso === 'string' && !Number.isNaN(new Date(iso).getTime()) ? iso : null);
  const clock = (iso) => new Date(iso).toLocaleTimeString(locale, {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York',
  });
  const shown = (kind, raw) => {
    // Only a non-blank text or a number that reads as a finite amount of zero or more; anything
    // else (null, blank, negative, infinite) is left out rather than shown as 0 or "Off".
    const ok = (typeof raw === 'string' && raw.trim() !== '') || typeof raw === 'number';
    const n = ok ? Number(raw) : NaN;
    if (!Number.isFinite(n) || n < 0) return null;
    if (kind.endsWith('-or-off') && n === OFF) return words.off;
    return kind.startsWith('usd') ? usd(n) : n.toLocaleString(locale);
  };
  const row = (key, value, adopted, rule = null) => {
    const r = document.createElement('div');
    r.className = 'srow';
    const sl = document.createElement('div');
    sl.className = 'sl';
    const b = document.createElement('b');
    b.textContent = words[key];
    const note = document.createElement('span');
    note.textContent = words[`${key}-note`];
    sl.append(b, note);
    if (rule) {
      const how = document.createElement('span');
      how.className = 'rule';
      how.textContent = rule;
      sl.append(how);
    }
    if (readable(adopted)) {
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

  // A dollar limit that follows the account: the amount in force with "$5,000 or 5% of account"
  // under it. While the amount is unknown (null, or an older bot without it) the dollar setting alone.
  const shared = (key, setting, live, limits) => {
    const [pctKey, field] = SHARE[key] || [];
    const pctSetting = pctKey ? live.get(pctKey) : null;
    // A readable percent (as shown() reads amounts); 0, missing or unreadable is "does not follow".
    const pct = pctSetting && shown('count', pctSetting.value) !== null ? Number(pctSetting.value) : OFF;
    if (pct === OFF) return { value: setting, rule: null, adopted: null };
    const now = limits && Object.hasOwn(limits, field) ? shown('usd', limits[field]) : null;
    if (now === null) return { value: setting, rule: null, adopted: null };
    const rule = words['or-share'].replace('{usd}', setting).replace('{pct}', `${pct.toLocaleString(locale)}%`);
    return { value: now, rule, adopted: readable(pctSetting.adopted_at) };
  };

  const render = (s, account) => {
    const live = new Map((s.protection_in_force || []).map((p) => [p.key, p]));
    const raw = account && typeof account === 'object' ? account.limits_in_force : null;
    const limits = raw && typeof raw === 'object' ? raw : null;
    const rows = [];
    for (const [key, kind] of ROWS) {
      const p = live.get(key);
      const value = p ? shown(kind, p.value) : null;
      if (value === null) continue;
      const both = shared(key, value, live, limits);
      // The later tightening of the two settings, when either was tightened in this run.
      const times = [p.adopted_at, both.adopted].map(readable).filter((x) => x);
      const adopted = times.sort((a, b) => new Date(a) - new Date(b)).pop() || null;
      rows.push(row(key, both.value, adopted, both.rule));
    }
    const on = live.get(COOLDOWN);
    const minutes = live.get(COOLDOWN_MINUTES);
    const pause = minutes ? shown('count', minutes.value) : null;
    if (on && on.value === 'false') rows.push(row('cooldown', words.off, readable(on.adopted_at)));
    else if (on && on.value === 'true' && pause !== null) {
      // The later of the two tightenings, when either was tightened in this run (ISO times sort).
      const times = [on.adopted_at, minutes.adopted_at].map(readable).filter((x) => x);
      const adopted = times.sort((a, b) => new Date(a) - new Date(b)).pop() || null;
      rows.push(row('cooldown', words.minutes.replace('{n}', pause), adopted));
    }
    f('rows').replaceChildren(...rows);
    f('rows').hidden = rows.length === 0;
    f('none').hidden = rows.length > 0;
  };

  // The bot wrote no status, or not a readable one: the bot does not answer.
  // /account only adds the amounts in force: unreadable, the rows fall back to the dollar settings.
  ({ words } = window.TickrLive.start(box, {
    watches: ['status', 'account'],
    render: (docs, watch) => {
      const s = docs.status && docs.status.status;
      const account = docs.account && !docs.account.cause ? docs.account.account : null;
      if (watch === 'account') {
        if (s) render(s, account);
        return s ? true : null;
      }
      if (!s) return false;
      render(s, account);
      return true;
    },
  }));
})();
