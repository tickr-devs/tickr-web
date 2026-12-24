// tickr.bot: the dollar limits in force, shared by the Overview, Bot and Settings pages. The daily
// loss limit, the position size and the planned loss per trade may follow the account: with its
// percent setting above 0 (risk.*_percent in status.protection_in_force, 0 = off) the amount a new
// entry meets now is the bot's account.limits_in_force.<field> (the smaller of the dollar setting
// and that percent of the equity), unknown (null) while the bot has read no equity, the field is
// missing (an older bot) or /account is unreadable. Never the dollar setting in its place.
(function () {
  const OFF = 0;
  const FOLLOWS = {
    'risk.max_daily_loss_usd': ['risk.max_daily_loss_percent', 'max_daily_loss_usd'],
    'risk.position_notional_cap_usd': ['risk.position_notional_cap_percent', 'position_notional_cap_usd'],
    'risk.planned_loss_usd': ['risk.planned_loss_percent', 'planned_loss_usd'],
  };
  const setting = (status, key) => (status.protection_in_force || []).find((x) => x && x.key === key) || null;
  // A non-blank text or a number that reads as a finite amount of zero or more, else null.
  // A number, or a non-blank text that reads as a finite number, else NaN (a blank is never 0).
  const reading = (raw) => {
    const ok = (typeof raw === 'string' && raw.trim() !== '') || typeof raw === 'number';
    return ok ? Number(raw) : NaN;
  };
  const amount = (raw) => {
    const n = reading(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  // The account object of a GET /account answer (account-response-v1), or null when there is no
  // answer, it carries a cause, or it has no account: the one place that decides "unreadable".
  const accountOf = (answer) => (answer && typeof answer === 'object' && !answer.cause
    && answer.account && typeof answer.account === 'object' ? answer.account : null);
  // key: a dollar setting; answer: the page's latest GET /account answer, as it came. Answers { setting, usd, follows, pctSetting, pct, inForce }:
  // - setting/usd: the dollar setting and its amount (null when not reported or unreadable);
  // - follows: its percent setting is present and not read as 0 (an unreadable one counts as on);
  // - pct: the percent when readable, else null;
  // - inForce: the amount in force: usd when it does not follow, else the account's amount or null.
  const inForce = (status, answer, key) => {
    const s = setting(status, key);
    const usd = s ? amount(s.value) : null;
    const [pctKey, field] = FOLLOWS[key] || [];
    const p = pctKey ? setting(status, pctKey) : null;
    const pct = p ? amount(p.value) : null;
    const follows = p !== null && pct !== OFF;
    if (!follows) return { setting: s, usd, follows, pctSetting: null, pct: null, inForce: usd };
    const account = accountOf(answer);
    const limits = account && account.limits_in_force && typeof account.limits_in_force === 'object'
      ? account.limits_in_force : null;
    const now = limits && Object.hasOwn(limits, field) ? amount(limits[field]) : null;
    return { setting: s, usd, follows, pctSetting: p, pct, inForce: now };
  };
  window.TickrLimits = { inForce, reading };
})();
