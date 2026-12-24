// tickr.bot Settings, live (views.protection sets data-bot-api only for an admin when the site knows
// the bot's API origin; board PSiteLook). Sign-in and the socket are the shared live.js. This file
// watches /status and lists the protection in force (status.protection_in_force), one row per
// setting this page has words for, each with its icon and, where /status measures it, how much is
// in use now; the three dollar limits that may also follow the account (a percent above 0,
// limits.js) show the amount that counts now (account.limits_in_force from /account), or a dash
// while it is unknown, with the dollar setting and the percent under it; a setting it does not
// know is left out, never shown as its key. /jobs draws the trading day (day.js).
// Read only: changing a setting stays in the apps. Words come from the page's <template data-words>.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive || !window.TickrDay) return;
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`; // US formats in both languages, as the apps
  const f = (name) => box.querySelector(`[data-f="${name}"]`);
  const OFF = 0; // a limit of 0 is switched off (config/bot.toml: max_weekly_loss_usd, stop_out_streak_limit)
  const COOLDOWN = 'risk.symbol_cooldown_after_loss_enabled';
  const COOLDOWN_MINUTES = 'risk.symbol_cooldown_minutes_after_loss';
  // The rows in the board's order, and how each value reads.
  // Each row's icon and tone (as the apps' settings), and the cooldown's.
  const ROWS = [
    ['risk.max_daily_loss_usd', 'usd', 'stop', 'pink'],
    ['risk.max_weekly_loss_usd', 'usd-or-off', 'stop', 'pink'],
    ['risk.position_notional_cap_usd', 'usd', 'scale', 'blue'],
    ['risk.planned_loss_usd', 'usd', 'alert', 'amber'],
    ['risk.max_open_positions', 'count', 'list', 'violet'],
    ['risk.max_working_entries', 'count', 'send', 'teal'],
    ['risk.stop_out_streak_limit', 'count-or-off', 'alert', 'pink'],
  ];
  const COOLDOWN_LOOK = ['clock', 'blue'];
  const PERCENT = 100;
  const icons = {};
  document.querySelector('template[data-icons]').content.querySelectorAll('[data-i]')
    .forEach((i) => { icons[i.dataset.i] = i.innerHTML; });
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
  const row = (key, value, adopted, rule = null, look = null, use = null) => {
    const r = document.createElement('div');
    r.className = 'srow';
    if (look) {
      const ic = document.createElement('span');
      ic.className = 'sic';
      ic.style.setProperty('--c', `var(--${look[1]})`);
      ic.innerHTML = icons[look[0]]; // the page's own icon markup, from its template
      r.append(ic);
    }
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
    if (use) {
      // How much of the limit is in use now: a bar when it is a share, and the words.
      if (use.share !== null) {
        const m = document.createElement('span');
        m.className = 'smeter';
        m.setAttribute('aria-hidden', 'true');
        const i = document.createElement('i');
        i.style.width = `${Math.min(PERCENT, Math.max(0, use.share))}%`;
        i.style.background = `var(--${look[1]})`;
        m.append(i);
        sl.append(m);
      }
    }
    const v = document.createElement('span');
    v.className = 'val num';
    v.textContent = value;
    if (use) {
      const small = document.createElement('small');
      small.textContent = use.text;
      v.append(small);
    }
    r.append(sl, v);
    return r;
  };
  // What is in use of a limit now, from /status: the day's loss against the daily limit in force,
  // the largest open position's cost (shares × entry) against the size cap, open positions and
  // working entries against their counts. null when the page cannot measure it.
  const inUse = (s, answer, key, p) => {
    // A blank, missing or negative value is unmeasured (NaN), never 0 or a negative use.
    const finite = (v) => window.TickrLimits.amount(v) ?? NaN;
    if (key === 'risk.max_daily_loss_usd') {
      const limit = window.TickrLimits.inForce(s, answer, key).inForce;
      const used = finite(s.realized_loss_today_usd);
      if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(used)) return null;
      const share = used / limit * PERCENT;
      return { share, text: words['used-today'].replace('{pct}', `${Math.round(share)}%`) };
    }
    if (key === 'risk.position_notional_cap_usd') {
      if (!s.positions.length) return null;
      const cap = window.TickrLimits.inForce(s, answer, key).inForce;
      const largest = Math.max(...s.positions.map((x) => finite(x.quantity) * finite(x.entry_price)));
      if (!Number.isFinite(largest)) return null;
      return { share: Number.isFinite(cap) && cap > 0 ? largest / cap * PERCENT : null, text: words.largest.replace('{usd}', usd(Math.round(largest))) };
    }
    const most = finite(p.value);
    if (key === 'risk.max_open_positions') {
      return { share: most > 0 ? s.positions.length / most * PERCENT : null, text: words[s.positions.length === 1 ? 'open-now-one' : 'open-now'].replace('{n}', s.positions.length) };
    }
    if (key === 'risk.max_working_entries' && Array.isArray(s.working_entries)) {
      return { share: most > 0 ? s.working_entries.length / most * PERCENT : null, text: words['working-now'].replace('{n}', s.working_entries.length) };
    }
    return null;
  };

  // The trading day from GET /jobs (day.js): its sessions as a bar, the last entry and the flat
  // time marked, the bot's now, and which stop protects in each session. Hidden while the day is
  // unknown (a weekend, a holiday, /jobs not read).
  const fillDay = (jobs) => {
    const card = f('day');
    const ss = window.TickrDay.session(jobs);
    const at = (k) => Date.parse(jobs && jobs.session ? jobs.session[k] : null);
    const entry = at('last_entry_at');
    const flat = at('flatten_at');
    if (!ss || !Number.isFinite(entry) || !Number.isFinite(flat)) { card.hidden = true; return; }
    const [a, ro, rc, z] = ss.t;
    // The marks are drawn only where they are: a last entry or flat time outside the day, or an
    // entry after the flat time, makes the day unknown rather than a mark clipped to the bar's edge.
    if (!(a <= entry && entry <= flat && flat <= z)) { card.hidden = true; return; }
    const x = (ms) => `${Math.min(1, Math.max(0, (ms - a) / (z - a))) * PERCENT}%`;
    f('seg-pre').style.flexGrow = String(ro - a);
    f('seg-reg').style.flexGrow = String(rc - ro);
    f('seg-aft').style.flexGrow = String(z - rc);
    f('seg-aft').hidden = z === rc;
    f('leg-aft').hidden = z === rc;
    f('mk-entry').style.left = x(entry);
    f('mk-flat').style.left = x(flat);
    const now = live.now();
    f('now').style.left = x(now);
    f('now').hidden = now < a || now > z;
    const hm = (ms) => clock(new Date(ms).toISOString());
    const ticks = [[a, hm(a)], [ro, hm(ro)]];
    if (z > rc) ticks.push([rc, hm(rc)]);
    ticks.push([z, words.close.replace('{time}', hm(z))]);
    f('ticks').replaceChildren(...ticks.map(([ms, text]) => {
      const t = document.createElement('span');
      t.textContent = text;
      t.style.left = x(ms);
      return t;
    }));
    f('day-note').textContent = words['day-note'].replace('{entry}', hm(entry)).replace('{flat}', hm(flat));
    card.hidden = false;
  };

  // A dollar limit that follows the account (limits.js): the amount in force, or — while it is
  // unknown, and "$5,000 or 5% of account" under it whenever both settings read.
  const FOLLOWING = new Set(['risk.max_daily_loss_usd', 'risk.position_notional_cap_usd', 'risk.planned_loss_usd']);
  const followed = (s, answer, key, value) => {
    const l = window.TickrLimits.inForce(s, answer, key);
    if (!l.follows) return { value, rule: null, adopted: null };
    const now = l.inForce === null ? null : shown('usd', l.inForce);
    const rule = l.pct === null ? null
      : words['or-share'].replace('{usd}', value).replace('{pct}', `${l.pct.toLocaleString(locale)}%`);
    return { value: now === null ? '—' : now, rule, adopted: readable(l.pctSetting.adopted_at) };
  };

  const render = (s, answer) => {
    const live = new Map((s.protection_in_force || []).map((p) => [p.key, p]));
    const rows = [];
    for (const [key, kind, icon, tone] of ROWS) {
      const p = live.get(key);
      const value = p ? shown(kind, p.value) : null;
      if (value === null) continue;
      const both = FOLLOWING.has(key) ? followed(s, answer, key, value) : { value, rule: null, adopted: null };
      // The later tightening of the two settings, when either was tightened in this run.
      const times = [p.adopted_at, both.adopted].map(readable).filter((x) => x);
      const adopted = times.sort((a, b) => new Date(a) - new Date(b)).pop() || null;
      rows.push(row(key, both.value, adopted, both.rule, [icon, tone], inUse(s, answer, key, p)));
    }
    const on = live.get(COOLDOWN);
    const minutes = live.get(COOLDOWN_MINUTES);
    const pause = minutes ? shown('count', minutes.value) : null;
    if (on && on.value === 'false') rows.push(row('cooldown', words.off, readable(on.adopted_at), null, COOLDOWN_LOOK));
    else if (on && on.value === 'true' && pause !== null) {
      // The later of the two tightenings, when either was tightened in this run (ISO times sort).
      const times = [on.adopted_at, minutes.adopted_at].map(readable).filter((x) => x);
      const adopted = times.sort((a, b) => new Date(a) - new Date(b)).pop() || null;
      rows.push(row('cooldown', words.minutes.replace('{n}', pause), adopted, null, COOLDOWN_LOOK));
    }
    f('rows').replaceChildren(...rows);
    f('rows').hidden = rows.length === 0;
    f('none').hidden = rows.length > 0;
  };

  // The bot wrote no status, or not a readable one: the bot does not answer.
  // /account only adds the amounts in force: unreadable, a limit that follows the account shows a
  // dash; the other rows do not depend on it.
  let seen = {};
  const live = window.TickrLive.start(box, {
    watches: ['status', 'account', 'jobs'],
    render: (docs, watch) => {
      seen = docs;
      const s = docs.status && docs.status.status;
      const account = docs.account || null; // the /account answer as it came; limits.js reads it
      if (watch === 'jobs') {
        fillDay(docs.jobs);
        return s ? true : null;
      }
      if (watch === 'account') {
        if (s) render(s, account);
        return s ? true : null;
      }
      if (!s) return false;
      render(s, account);
      return true;
    },
  });
  ({ words } = live);
  box.addEventListener('tickr:beat', () => fillDay(seen.jobs)); // the bot's now moves
})();
