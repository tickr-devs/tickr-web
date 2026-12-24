// tickr.bot journal lines (GET /events, day-events-v1), shared by the Overview and the Bot page:
// each event worded as the apps' journal, its group for the Bot page's filter, and its reason.
// An event of a kind this page does not know has no line and is left out, never shown as its code.
// The reason is the bot's cause in the page's language, from the sentences the page holds (the
// apps' own, tickrweb/reason_words.json): every part must have a sentence with all its values, or the bot's own words
// show, so a cause never reads half translated. Words come from the page's <template data-words>
// (app/journal_words.html).
(function () {
  const SMALL_PRICE = 1; // prices below $1 show 4 decimals, others 2 (as the apps)
  const SEP = ' · '; // between the parts of a line (as the apps)
  const PART_SEP = '; '; // between the parts of a cause (as the bot joins them)
  const ONE = '1'; // the value that takes a counted word's "one" form
  const DAY = /^\d{4}-\d{2}-\d{2}$/; // a day the bot sends, shown as the apps write a day
  const TITLED = ['fence', 'steps']; // values the apps show as a fence's or command's title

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
  const line = (e, words) => {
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
      case 'fence-set': return ['j-fence', 'amber2', joined(e.symbol, words['j-blocked']), 'check'];
      case 'fence-cleared': return ['j-cleared', 'green2', joined(e.symbol, words['j-unblocked']), 'check'];
      case 'command-done': return ['j-done', 'green2', words['j-command'], 'check'];
      case 'command-refused': return ['j-refused', 'amber2', words['j-command'], 'check'];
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
  // The event's cause in the page's language, the bot's own words when a part has no sentence
  // here, or null when the event has no cause.
  const why = (e, reasons, locale) => {
    const text = typeof e.cause === 'string' && e.cause ? e.cause : null;
    const codes = Array.isArray(e.cause_codes) ? e.cause_codes : [];
    if (!codes.length || !reasons) return text;
    const parts = codes.map((c) => {
      const shapes = c && typeof c.code === 'string' && Object.hasOwn(reasons, c.code) ? reasons[c.code] : null;
      if (!Array.isArray(shapes)) return null;
      const params = c.params && typeof c.params === 'object' ? c.params : {};
      // A fence or command the apps name by its title: this page has no titles, so the bot's words.
      if (TITLED.some((n) => Object.hasOwn(params, n))) return null;
      for (const s of shapes) {
        const filledText = fillSentence(s.text, s.names, params, locale);
        if (filledText !== null) return filledText;
      }
      return null;
    });
    return parts.every((x) => x !== null) ? parts.join(PART_SEP) : text;
  };

  const clock = (iso, locale) => new Date(iso).toLocaleTimeString(locale, {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York',
  });

  // The day's lines into `list`, newest first, and the card's note into `empty`. opts: words,
  // locale; most (lines shown, null for all); group (only that group, null for all);
  // reasons (views._reason_words: {code: [{names, text}]} in the page's language, to show each
  // event's cause under its line; null for none). Returns the count of known lines per group and
  // in all, for the filter's counts (null when the day cannot be read or none of its events is
  // known), and how many lines are hidden.
  const fill = (list, empty, doc, opts) => {
    const { words } = opts;
    const known = (doc && Array.isArray(doc.events) ? doc.events : [])
      .map((e) => [e, line(e, words)]).filter(([, l]) => l);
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
      const said = opts.reasons ? why(e, opts.reasons, opts.locale) : null;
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

  window.TickrJournal = { line, why, fill };
})();
