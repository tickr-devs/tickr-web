// tickr.bot journal lines (GET /events, day-events-v1), shared by the Overview and the Bot page:
// each event worded as the apps' journal, its group for the Bot page's filter, and its reason.
// Both pages name fences and commands by the apps' titles (with `reasons`); the Bot page also
// shows each event's cause and lists the day's refused signals (GET /skipped, skipped-v1) grouped
// as the apps group them.
// An event of a kind this page does not know has no line and is left out, never shown as its code.
// The reason is the bot's cause in the page's language, from the sentences the page holds (the
// apps' own, tickrweb/reason_words.json): every part must have a sentence with all its values, or
// the bot's own words show, so a cause never reads half translated. A cause that is one machine
// token (CODE_ONLY) shows only through its sentences, otherwise not at all. Words come from the page's <template data-words>
// (app/journal_words.html).
(function () {
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)
  const SEP = ' · '; // between the parts of a line (as the apps)
  const PART_SEP = '; '; // between the parts of a cause (as the bot joins them)
  const ONE = '1'; // the value that takes a counted word's "one" form
  const DAY = /^\d{4}-\d{2}-\d{2}$/; // a day the bot sends, shown as the apps write a day
  const DETAIL_SEP = ': '; // between a title and what it says (as the apps)
  const STEPS_SEP = ', '; // between command kinds, as the bot lists them
  const COMMAND_STEP = 'command_step'; // an emergency's step: params step, step_code and its values
  const FENCE_CAUSE = 'fence'; // a fence's own cause: params fence, fence_code and its values
  const SYMBOL_KEYED = ['foreign_position']; // fences keyed by a symbol, not a trade or order id
  // The bot's cause is either a sentence or one machine token with no space: an exit's cause
  // (stopped-out) or who cleared a fence (operator), as tickr-bot src/tickr/engine/core.py writes
  // them, or a broker status or code (REJECTED). A token is a code.
  const CODE_ONLY = /^\S+$/;

  const price = (v) => {
    const n = Number(v);
    return `$${n.toFixed(n < SMALL_PRICE ? 4 : 2)}`;
  };
  const joined = (...parts) => parts.filter((x) => x).join(SEP); // the present parts of a line
  // "ABCD 100 @ $4.12" when all three are known (the apps' wording), else the known ones.
  const at = (e, shown) => (e.symbol && e.quantity && shown !== null
    ? `${e.symbol} ${e.quantity} @ ${shown}` : joined(e.symbol, e.quantity, shown !== null ? `@ ${shown}` : null));
  const refused = { entry: 'j-entry-refused', stop: 'j-stop-refused', exit: 'j-exit-refused' };
  const filled = { entry: ['j-bought', 'teal2'], stop: ['j-stop-filled', 'mut'], exit: ['j-sold', 'blue2'] };

  // One event as [tag word, tone colour, text, group]; null for a kind or leg this page does not
  // know. Groups: entry (opening a position and its stop), exit (closing it), check (the bot, its
  // fences and commands).
  // With `reasons` (the Bot page and the live Overview), a fence and a command are named by their
  // titles.
  const line = (e, words, reasons) => {
    const say = (key, p) => words[key].replace('{price}', p);
    const p = e.price !== null ? price(e.price) : null;
    const stop = e.stop_price !== null ? price(e.stop_price) : null;
    switch (e.kind) {
      case 'bot-started': return ['j-bot-on', 'blue2', words['j-started'], 'check'];
      case 'bot-stopped': return ['j-bot-off', 'mut', words['j-stopped'], 'check'];
      case 'entry-sent': return ['j-enter', 'teal2', joined(at(e, p), stop !== null ? say('j-stop-at', stop) : null), 'entry'];
      case 'filled': {
        if (!filled[e.leg]) return null;
        const [tag, tone] = filled[e.leg];
        return [tag, tone, at(e, p), e.leg === 'entry' ? 'entry' : 'exit'];
      }
      case 'order-refused': return ['j-refused', e.leg === 'stop' ? 'red2' : 'amber2',
        joined(e.symbol, refused[e.leg] ? words[refused[e.leg]] : null), e.leg === 'exit' ? 'exit' : 'entry'];
      case 'stop-placed': return ['j-stop-set', 'green2', at(e, stop), 'entry'];
      case 'stop-moved': return ['j-stop-moved', 'green2', joined(e.symbol, stop !== null ? say('j-to', stop) : null), 'entry'];
      case 'exit-requested': return ['j-exit', 'blue2', joined(e.symbol), 'exit'];
      case 'trade-closed': return ['j-closed', 'mut', joined(e.symbol), 'exit'];
      case 'fence-set': return ['j-fence', 'amber2', joined(e.symbol, reasons && e.subject ? fenceTitle(e.subject, reasons, !e.symbol) : words['j-blocked']), 'check'];
      case 'fence-cleared': return ['j-cleared', 'green2', joined(e.symbol, reasons && e.subject ? fenceTitle(e.subject, reasons, !e.symbol) : words['j-unblocked']), 'check'];
      case 'command-done': return ['j-done', 'green2', command(e, reasons), 'check'];
      case 'command-refused': return ['j-refused', 'amber2', command(e, reasons), 'check'];
      default: return null;
    }
  };

  // A sentence with the values the bot sent ({name}, or {name#one|other} for a counted word);
  // null when one of its values was not sent. A brace pair that is not one of its values stays.
  const fillSentence = (text, names, params, locale) => {
    if (!names.every((n) => typeof params[n] === 'string')) return null;
    // A day only when it is a real one (it reads back the same); anything else shows as sent.
    const shown = (v) => {
      if (!DAY.test(v)) return v;
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return v;
      return d.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    };
    return text.replace(/\{(\w+)(?:#([^|}]*)\|([^}]*))?\}/g, (m, name, one, other) => {
      if (!names.includes(name)) return m;
      if (one === undefined) return shown(params[name]);
      return params[name] === ONE ? one : other;
    });
  };
  // The first of a code's sentences whose values all came, filled in; null when none fits.
  const sentence = (shapes, params, locale) => {
    if (!Array.isArray(shapes)) return null;
    for (const s of shapes) {
      const filledText = fillSentence(s.text, s.names, params, locale);
      if (filledText !== null) return filledText;
    }
    return null;
  };
  const own = (table, key) => (table && typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : null);
  // A fence as the bot names it ("foreign-position:EFGH") in words, as the apps: its kind's title,
  // with the key only when it is a symbol (a foreign position); a kind this page does not know
  // reads as "Other block".
  const fenceTitle = (kind, reasons, keyed = true) => {
    const [name, key] = String(kind).split(/:(.*)/s);
    const code = name.replaceAll('-', '_');
    const title = own(reasons.fence_titles, code);
    if (title === null) return reasons.other.fence;
    return keyed && key && SYMBOL_KEYED.includes(code) ? `${title}${SEP}${key}` : title;
  };
  // A command's kind in words; null for one this page does not know.
  const commandTitle = (kind, reasons) => own(reasons.command_titles, kind);
  // A command line's text: the command's title ("Other command" for a kind this page does not
  // know). Both pages that read the bot always carry the titles.
  const command = (e, reasons) => commandTitle(e.subject, reasons) ?? reasons.other.command;

  // The title a fence or command event's cause starts with, as part() writes it (a fence keyed by
  // its symbol); null for other events.
  const titleOf = (e, reasons) => {
    if (!reasons || typeof e.subject !== 'string' || !e.subject) return null;
    if (e.kind === 'fence-set' || e.kind === 'fence-cleared') return fenceTitle(e.subject, reasons);
    if (e.kind === 'command-done' || e.kind === 'command-refused') return commandTitle(e.subject, reasons);
    return null;
  };

  // One part of a cause, as the apps' ApiText.prosePart: a fence it names reads as the fence's
  // title, a list of commands as their titles, a command's step as the command's title and what
  // the step did, a fence's own cause as the fence's title and that cause. Null when a part has
  // no words here (the whole cause is then the bot's own).
  const part = (code, raw, reasons, locale) => {
    const params = { ...raw };
    if (typeof params.fence === 'string') params.fence = fenceTitle(params.fence, reasons);
    if (typeof params.steps === 'string') {
      const titles = params.steps.split(STEPS_SEP).map((k) => commandTitle(k, reasons));
      if (titles.some((t) => t === null)) return null;
      params.steps = titles.join(STEPS_SEP);
    }
    if (code === COMMAND_STEP) {
      const title = commandTitle(raw.step, reasons);
      if (title === null || raw.step_code === COMMAND_STEP) return null;
      const detail = part(raw.step_code, raw, reasons, locale);
      return detail === null ? null : `${title}${DETAIL_SEP}${detail}`;
    }
    if (code === FENCE_CAUSE) {
      const detail = sentence(own(reasons.fence_reasons, raw.fence_code), raw, locale);
      return typeof params.fence === 'string' && detail !== null ? `${params.fence}${DETAIL_SEP}${detail}` : null;
    }
    return sentence(own(reasons.prose, code), params, locale);
  };
  // The event's cause in the page's language; the bot's own words when a part has no words here,
  // unless they are one token; null when the event has no cause, or only a token with no sentence
  // here.
  const why = (e, reasons, locale) => {
    // The bot's own words, unless they are one token (CODE_ONLY): a code is never shown to a
    // person.
    const text = typeof e.cause === 'string' && e.cause && !CODE_ONLY.test(e.cause) ? e.cause : null;
    const codes = Array.isArray(e.cause_codes) ? e.cause_codes : [];
    if (!codes.length || !reasons) return text;
    const parts = codes.map((c) => (c && typeof c.code === 'string'
      ? part(c.code, c.params && typeof c.params === 'object' ? c.params : {}, reasons, locale) : null));
    return parts.every((x) => x !== null) ? parts.join(PART_SEP) : text;
  };

  const clock = (iso, locale) => new Date(iso).toLocaleTimeString(locale, {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York',
  });

  // The day's lines into `list`, newest first, and the card's note into `empty`. opts: words,
  // locale; most (lines shown, null for all); group (only that group, null for all);
  // reasons (views._reason_words in the page's language: prose, refusals, gates, fence_reasons as
  // {code: [{names, text}]}, refusal_titles, fence_titles, command_titles as {code: text}, other
  // as {refusal, fence, command}; with it a fence and a command are named by their titles and
  // each event's cause shows under its line; null for neither); why (false: titles only, no
  // causes, as the Overview). Returns the count of known lines per group and
  // in all, for the filter's counts (null when the day cannot be read or none of its events is
  // known), and how many lines are hidden.
  const fill = (list, empty, doc, opts) => {
    const { words } = opts;
    const known = (doc && Array.isArray(doc.events) ? doc.events : [])
      .map((e) => [e, line(e, words, opts.reasons)]).filter(([, l]) => l);
    const counts = { all: known.length, entry: 0, exit: 0, check: 0 };
    known.forEach(([, l]) => { counts[l[3]] += 1; });
    const picked = known.filter(([, l]) => !opts.group || l[3] === opts.group).reverse();
    const shown = opts.most === null ? picked : picked.slice(0, opts.most);
    list.replaceChildren(...shown.map(([e, [tag, tone, text]]) => {
      const li = document.createElement('li');
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = clock(e.at, opts.locale);
      const k = document.createElement('span');
      k.className = 'k';
      k.style.setProperty('--k', `var(--${tone})`);
      k.textContent = words[tag];
      const x = document.createElement('span');
      x.textContent = text;
      let said = opts.reasons && opts.why !== false ? why(e, opts.reasons, opts.locale) : null;
      // A cause that starts with the title it names on the line says the rest only (as the apps).
      const lead = said ? titleOf(e, opts.reasons) : null;
      if (lead && said.startsWith(`${lead}${DETAIL_SEP}`)) said = said.slice(lead.length + DETAIL_SEP.length);
      if (said) {
        const w = document.createElement('small');
        w.className = 'why';
        w.textContent = said;
        x.append(w);
      }
      li.append(t, k, x);
      return li;
    }));
    // No answer, or a day the bot could not read (doc.cause): said, never shown as an empty day or
    // as a complete one. Events all of kinds this page does not know are not an empty day either.
    let note = null;
    if (!doc || doc.cause || !Array.isArray(doc.events)) note = 'j-unreadable';
    else if (doc.events.length === 0) note = 'j-empty';
    else if (known.length === 0) note = 'j-unknown';
    else if (picked.length === 0) note = 'j-none-here';
    empty.textContent = note ? words[note] : '';
    empty.hidden = note === null;
    // An unreadable day, or one whose events this page does not know, has no counts to show.
    const counted = note !== 'j-unreadable' && note !== 'j-unknown';
    return { counts: counted ? counts : null, more: picked.length - shown.length };
  };

  // The refusals whose rule is a limit the owner sets (the rest are the bot's own rules); the
  // owner's own pause (ENTRY_STOP_SET) and a code this page does not know get no tag.
  const OWNER_LIMITS = ['POSITION_LIMIT_REACHED', 'NOTIONAL_OVER_CAP', 'PLANNED_LOSS_OVER_LIMIT',
    'DAILY_CEILING', 'WEEKLY_CEILING', 'STOP_OUT_STREAK'];
  const UNTAGGED = ['ENTRY_STOP_SET'];
  const GATE_CLOSED = 'GATE_CLOSED'; // names its gate's own code in params.gate
  // A refusal ({code, params}) in words: its rule's title ("Other reason" for a code this page does
  // not know), whose rule it is (mine, bot or null), and its detail with the bot's values (null
  // when none fits; never the bot's English message).
  const refusal = (r, reasons, locale) => {
    const code = r && typeof r.code === 'string' ? r.code : null;
    const params = r && r.params && typeof r.params === 'object' ? r.params : {};
    const title = own(reasons.refusal_titles, code);
    if (title === null) return { title: reasons.other.refusal, whose: null, detail: null };
    // The owner's own pause: its title is the whole cause.
    if (UNTAGGED.includes(code)) return { title, whose: null, detail: null };
    const detail = code === GATE_CLOSED
      ? sentence(own(reasons.gates, params.gate), params, locale)
      : sentence(own(reasons.refusals, code), params, locale);
    return { title, whose: OWNER_LIMITS.includes(code) ? 'mine' : 'bot', detail };
  };

  // The day's refused signals (GET /skipped, skipped-v1), as the apps group them: a signal joins its
  // symbol's previous group when it had the same strategy and refusal code, in time order; the
  // group refused last first.
  const refusedGroups = (doc) => {
    const time = (x) => Date.parse(x.at);
    const signals = (doc && Array.isArray(doc.signals) ? doc.signals : [])
      .filter((x) => x && x.admission === 'refused').sort((a, b) => time(a) - time(b));
    const groups = [];
    const last = new Map();
    const key = (x) => `${x.strategy && x.strategy.name}@${x.strategy && x.strategy.version}|${x.refusal && x.refusal.code}`;
    for (const x of signals) {
      const i = last.get(x.symbol);
      if (i !== undefined && key(groups[i][groups[i].length - 1]) === key(x)) groups[i].push(x);
      else { groups.push([x]); last.set(x.symbol, groups.length - 1); }
    }
    return groups.reverse().sort((a, b) => time(b[b.length - 1]) - time(a[a.length - 1]));
  };

  // The refused signals into `list` and the note into `empty`: per group its latest time, symbol
  // and count, rule, whose rule, and its first–last time and detail. Returns the count of refused signals
  // (null when the answer cannot be read) and how many groups are hidden.
  const fillRefused = (list, empty, doc, opts) => {
    const { words, reasons, locale } = opts;
    const readable = doc && Array.isArray(doc.signals) && !doc.cause;
    const groups = readable ? refusedGroups(doc) : [];
    const shown = opts.most === null ? groups : groups.slice(0, opts.most);
    list.replaceChildren(...shown.map((g) => {
      const latest = g[g.length - 1];
      const r = refusal(latest.refusal, reasons, locale);
      const li = document.createElement('li');
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = clock(latest.at, locale);
      // A run of refusals: from its first time, before the detail.
      const since = g.length > 1 ? `${clock(g[0].at, locale)}–${clock(latest.at, locale)}` : null;
      const k = document.createElement('span');
      k.className = 'k';
      k.style.setProperty('--k', 'var(--tx)');
      k.textContent = g.length > 1 ? `${latest.symbol} ×${g.length}` : latest.symbol;
      const x = document.createElement('span');
      x.append(r.title);
      if (r.whose) {
        const tag = document.createElement('span');
        tag.className = `rtag${r.whose === 'mine' ? ' mine' : ''}`;
        tag.textContent = words[r.whose === 'mine' ? 'j-your-limit' : 'j-bot-rule'];
        x.append(' ', tag);
      }
      const detail = [since, r.detail].filter((v) => v).join(SEP);
      if (detail) {
        const w = document.createElement('small');
        w.className = 'why';
        w.textContent = detail;
        x.append(w);
      }
      li.append(t, k, x);
      return li;
    }));
    let note = null;
    if (!readable) note = 'j-unreadable';
    else if (groups.length === 0) note = 'j-none-refused';
    empty.textContent = note ? words[note] : '';
    empty.hidden = note === null;
    const count = readable ? groups.reduce((n, g) => n + g.length, 0) : null;
    return { count, more: groups.length - shown.length };
  };

  window.TickrJournal = { line, why, fill, refusal, fillRefused };
})();
