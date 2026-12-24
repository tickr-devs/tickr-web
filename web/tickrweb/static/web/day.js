// tickr.bot pages that draw the bot's day (Overview, Bot): its session times from GET /jobs, each
// open position's minute closes from GET /bars, and the watches that follow the open positions.
// window.TickrDay:
// - session(jobs): {day, t: [premarket_open, regular_open, regular_close, extended_close] in ms},
//   or null when /jobs is not read, has no session today (a weekend, a holiday), its day is not
//   YYYY-MM-DD or its times are not in order. The bot owns the day; the page only draws what it sends.
// - bars(name): the watch name of a symbol's minute bars.
// - follower(live, base): a function (status, jobs) that names the page's watches, base plus one
//   GET /bars?symbol=…&date=<session day> per open position, and sends them (live.rewatch) only
//   when the set changed.
// - spark(doc, position, cls): an <svg> of the day's minute closes with the entry dashed, or null
//   when the bars are not read or hold fewer than two closes.
(function () {
  const BARS = 'bars:'; // watch names of the minute bars, one per open position's symbol
  const SPARK_W = 200; // a sparkline's drawing width (viewBox units; it stretches to its box)
  const SPARK_H = 40; // a sparkline's drawing height (viewBox units)
  const EDGE = 4; // a sparkline's room above and below the line (viewBox units)
  const SVG = 'http://www.w3.org/2000/svg';
  const HOURS = ['premarket_open', 'regular_open', 'regular_close', 'extended_close'];

  const svgEl = (tag, attrs) => {
    const e = document.createElementNS(SVG, tag);
    Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
    return e;
  };
  const session = (jobs) => {
    const ss = jobs && typeof jobs === 'object' && jobs.session && typeof jobs.session === 'object' ? jobs.session : null;
    if (!ss || typeof ss.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ss.day)) return null; // a day that is not a date reads no bars
    const t = HOURS.map((k) => Date.parse(ss[k]));
    return t.every(Number.isFinite) && t[0] < t[1] && t[1] < t[2] && t[2] <= t[3] ? { day: ss.day, t } : null;
  };
  const bars = (symbol) => `${BARS}${symbol}`;
  const follower = (live, base) => {
    // The key is the bars paths it sends (sorted; empty with no session or no positions), starting
    // at the base set's, so a frame goes out only when a bars watch is added or dropped.
    let watched = '';
    return (status, jobs) => {
      const ss = session(jobs);
      const syms = ss ? [...new Set(status.positions.map((p) => p.symbol))].sort() : [];
      const extra = syms.map((sym) => ({
        watch: bars(sym), path: `/bars?symbol=${encodeURIComponent(sym)}&date=${ss.day}`,
      }));
      const key = extra.map((w) => w.path).join('|');
      if (key === watched) return;
      watched = key;
      live.rewatch([...base, ...extra]);
    };
  };
  const spark = (doc, p, cls) => {
    const closes = doc && typeof doc === 'object' && doc.symbol === p.symbol && Array.isArray(doc.bars)
      ? doc.bars.map((b) => Number(b.close)).filter(Number.isFinite) : [];
    if (closes.length < 2) return null;
    const entry = Number(p.entry_price);
    const lo = Math.min(entry, ...closes);
    const hi = Math.max(entry, ...closes);
    const y = (v) => SPARK_H - EDGE - (hi === lo ? 0 : (v - lo) / (hi - lo)) * (SPARK_H - 2 * EDGE);
    const d = closes.map((v, i) => `${i ? 'L' : 'M'}${(i / (closes.length - 1) * SPARK_W).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
    const svg = svgEl('svg', { class: cls, viewBox: `0 0 ${SPARK_W} ${SPARK_H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' });
    svg.append(svgEl('line', { class: 'en', x1: 0, x2: SPARK_W, y1: y(entry).toFixed(1), y2: y(entry).toFixed(1) }),
      svgEl('path', { class: 'ln', d }));
    return svg;
  };
  window.TickrDay = { session, bars, follower, spark };
})();
