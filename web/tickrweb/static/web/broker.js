// tickr.bot Broker page (views.broker sets data-bot-api only for an admin when the site knows the
// bot's API origin; board Site2Keys). Sign-in, the socket and the passkey check are the shared
// live.js. This file watches /broker (broker-v1: per environment the active key and the change
// under way) and shows one card per environment.
// With the pinned worker key (data-worker-key, base64 SPKI DER from the release, never from the
// API) and the owner GET /broker names, the page also changes a key, one step at a time
// (docs/broker-keys.md in tickr-bot):
// - New key: the App Key and Secret are sealed here with RSA-OAEP (SHA-256) to the worker key,
//   labelled with the owner, environment and the generation shown; the fields are emptied at once.
//   A fresh passkey grant names the envelope's digest; POST /broker/key `create` sends it once.
// - The check: `read` with the read grant every few seconds while the attempt waits for the
//   owner's approval in the Webull app, then the accounts the key reaches, one to pick.
// - Pick: a passkey grant for `select`, then `select` with the handle, once.
// - Remove: a hold (when flat, or now), a passkey grant for `remove` with that mode, then `remove`.
// While the paper environment has no key the page is "Connect Webull": a guide beside the open form,
// then the account to pick, then a card with what comes next; an empty live card stays away.
// No step is ever sent twice: without an answer the page reads what came of it, or shows what
// GET /broker says. Words come from the page's <template data-words>.
(function () {
  const box = document.querySelector('[data-bot-api]');
  if (!box || !window.TickrLive) return;
  const OK = 200;
  const SEC_MS = 1000;
  const READ_EVERY_MS = 3 * SEC_MS; // "asks with read every few seconds" (POST /broker/key)
  const LABEL = 'tickr-broker-key/v1'; // the envelope's OAEP label, first line (docs/broker-keys.md)
  const NO_KEY = 'none'; // the label's generation when no key is connected
  // The attempt states that end an attempt (broker-key-answer-v1); pending and valid go on.
  const SETTLED = new Set(['selected', 'expired', 'superseded', 'refused']);
  const workerKey = box.dataset.workerKey || '';
  const envTemplate = box.querySelector('template[data-env]');
  const f = (name) => box.querySelector(`[data-f="${name}"]`);
  const base = (document.documentElement.lang || 'en').split('-')[0];
  const locale = `${base}-US`; // US formats in both languages, as the apps
  const clock = (iso) => new Date(iso).toLocaleTimeString(locale, {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York',
  });
  const date = (iso) => new Date(iso).toLocaleString(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York',
  });
  const readable = (iso) => typeof iso === 'string' && !Number.isNaN(new Date(iso).getTime());
  const utf8 = (s) => new TextEncoder().encode(s);
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const b64u = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  let words = {};
  let live = null;
  let owner = null; // the tickr.bot account the key is sealed for (GET /broker `owner`)
  const cards = new Map(); // environment -> { el, env, flow }
  let paperName = null; // the paper environment in the last answer
  let first = false; // the paper environment had no key when this page began to connect one
  let connected = false; // that key's account was picked in this visit

  const e = (card, name) => card.el.querySelector(`[data-e="${name}"]`);
  const say = (card, key, kind = 'err') => {
    const err = e(card, 'err');
    const msg = e(card, 'msg');
    err.hidden = kind !== 'err';
    msg.hidden = kind !== 'msg';
    (kind === 'err' ? err : msg).textContent = words[key] || words['err-unknown'];
  };
  const quiet = (card) => { e(card, 'err').hidden = true; e(card, 'msg').hidden = true; };
  const busy = (card, on) => {
    if (on) card.el.setAttribute('aria-busy', 'true'); else card.el.removeAttribute('aria-busy');
    card.el.querySelectorAll('button, input').forEach((c) => { c.disabled = on; });
  };
  // The generation the page shows: a grant names it as an integer, or null with no key connected.
  const shownGeneration = (env) => (env.active ? env.active.generation : null);
  // Whether the environment still has the key this page connected: one that works or is being
  // checked, or a first one on its way.
  const holdsKey = (env) => (env.active ? env.active.state === 'working' || env.active.state === 'checking'
    : Boolean(env.change) && env.change.kind === 'replace' && env.change.state !== 'refused');
  const canChange = (env) => Boolean(workerKey && owner && !env.change);

  // A step's state: the bar's colour and, for screen readers, a hidden word (done / not yet).
  const step = (card, name, on) => {
    const li = e(card, name);
    li.classList.toggle('on', on);
    li.querySelector('.sr').textContent = on ? words['step-done'] : words['step-todo'];
  };
  // The page around the cards: "Connect Webull" while the first paper key is being connected.
  const layout = () => {
    const paper = cards.get(paperName);
    // A named card not made yet: render lays out once all are. With no paper environment the page
    // goes back to its usual look.
    if (paperName !== null && !paper) return;
    document.querySelectorAll('[data-head]').forEach((h) => { h.hidden = (h.dataset.head === 'first') !== first; });
    const guide = first && !connected && Boolean(paper) && !e(paper, 'form').hidden;
    f('guide').hidden = !guide;
    f('place').classList.toggle('brk-grid', guide);
    f('place').classList.toggle('brk-narrow', first && !guide);
    f('place').hidden = connected;
    const done = f('done');
    const appears = connected && done.hidden;
    done.hidden = !connected;
    if (!connected || !paper) return;
    const key = paper.env.active || paper.env.change;
    f('done-line').textContent = key && key.account_label && key.key_last4
      ? words['first-done'].replace('{account}', () => key.account_label).replace('{key}', () => `•••• ${key.key_last4}`)
      : words['first-done-bare'];
    if (appears) f('done-title').focus(); // the control just used is gone with its card
  };
  // The account was picked: the first key ends on the card with what comes next.
  const firstPicked = (card) => {
    if (first && card.env.real_money === false) connected = true;
    else say(card, 'done-key', 'msg');
  };

  // One card's facts from GET /broker; the boxes of a step under way are left as they are.
  const fill = (card) => {
    const { env } = card;
    const a = env.active;
    const c = env.change;
    const real = env.real_money === true; // render passes only environments with a boolean real_money
    const connecting = first && !real;
    e(card, 'title').textContent = real ? words.real : words.paper;
    card.el.classList.toggle('brk-real', real);
    const state = a ? a.state : (c && c.kind === 'replace' ? 'checking' : 'none');
    const pill = e(card, 'state');
    pill.textContent = words[`state-${state}`] || words['state-unknown']; // a state this page has no word for claims nothing
    pill.classList.toggle('on', state === 'working');
    pill.classList.toggle('off', state !== 'working');
    const last4 = a ? a.key_last4 : (c && c.key_last4);
    const account = a ? a.account_label : (c && c.account_label);
    e(card, 'account-row').hidden = !account;
    e(card, 'account').textContent = account || '';
    e(card, 'art-key').textContent = last4 ? `•••• ${last4}` : '';
    // Three steps lit as a prefix, as far as the bot reports: a key saved (active, or a replacement
    // under way), its account found, trading with it. Trading needs a working key, no removal under
    // way, and typed environment fields: paper, or real money with live trading on in the app.
    // The key's last four sit in the header.
    const removing = Boolean(c) && (c.kind === 'remove_when_flat' || c.kind === 'remove_now');
    const keySaved = Boolean(a) || (Boolean(c) && c.kind === 'replace');
    const accountFound = keySaved && typeof account === 'string' && account !== '';
    const trading = accountFound && state === 'working' && !removing
      && (env.real_money === false || (real && env.live_on === true));
    step(card, 'step-key', keySaved);
    step(card, 'step-account', accountFound);
    step(card, 'step-trading', trading);
    e(card, 'checked-row').hidden = !(a && readable(a.checked_at));
    e(card, 'checked').textContent = a && readable(a.checked_at) ? `${date(a.checked_at)} ET` : '';
    e(card, 'change-row').hidden = !c || connecting; // the page itself says what is under way
    e(card, 'change').textContent = c
      ? [words[`kind-${c.kind}`] || words['kind-other'], words[`change-${c.state}`]].filter((w) => w).join(' · ') : '';
    e(card, 'live-row').hidden = !real;
    e(card, 'live').textContent = env.live_on === true ? words['live-on'] : (env.live_ready === true ? words['live-ready'] : words['live-not-ready']);
    e(card, 'real').hidden = !real;
    e(card, 'facts').hidden = (!a && !c && !real) || (connecting && !a); // nothing to list for an empty paper card
    e(card, 'cancel').hidden = !a; // with no key the form is the card itself
    e(card, 'risk-row').hidden = !real;
    e(card, 'later').hidden = !connecting;
    e(card, 'sealed-first').hidden = !connecting;
    e(card, 'sealed').hidden = connecting;
    card.el.hidden = first && real && !a && !c;

    const stepping = card.flow !== null;
    if (connecting && !stepping && !a && canChange(env)) e(card, 'form').hidden = false; // also after a refused key
    const open = !e(card, 'form').hidden || !e(card, 'remove-box').hidden;
    e(card, 'acts').hidden = !canChange(env) || stepping || open;
    e(card, 'replace').textContent = a ? words.replace : words.connect;
    e(card, 'remove').hidden = !a;
    e(card, 'now-box').hidden = !(workerKey && owner && a && c && c.kind === 'remove_when_flat') || stepping;
    if (!canChange(env) && !stepping) {
      e(card, 'form').hidden = true;
      e(card, 'remove-box').hidden = true;
    }
    layout();
  };

  // --- One step's answer -------------------------------------------------------------------------
  const end = (card) => {
    if (card.flow && card.flow.timer) clearTimeout(card.flow.timer);
    card.flow = null;
    busy(card, false);
    // buttons.js resets a hold through its listener on document, so the event bubbles.
    card.el.querySelectorAll('[data-hold]').forEach((b) => {
      b.removeAttribute('aria-busy');
      b.dispatchEvent(new CustomEvent('b-reset', { bubbles: true }));
    });
    fill(card);
  };
  // A refusal or a cause names a code the page has words for; any other code (or none) says only
  // that the bot refused for a cause this page does not know, nothing about what changed.
  const refusedBy = (r) => (r && typeof r === 'object' && typeof r.code === 'string' && words[`err-${r.code}`]
    ? `err-${r.code}` : 'err-unknown');
  const answered = (r) => r.status === OK && r.body && typeof r.body === 'object';

  const showAttempt = (card, att) => {
    const flow = card.flow;
    e(card, 'attempt').hidden = false;
    const waiting = att.state === 'pending';
    e(card, 'wait').hidden = !waiting;
    if (waiting && readable(att.deadline)) e(card, 'wait-text').textContent = words['wait-text'].replace('{time}', clock(att.deadline));
    const choices = att.state === 'valid' && Array.isArray(att.choices) ? att.choices : [];
    const list = e(card, 'choice-list');
    if (choices.length && !flow.shown) {
      flow.shown = true;
      list.replaceChildren(...choices.filter((ch) => ch && typeof ch.handle === 'string').map((ch, i) => {
        const row = document.createElement('label');
        row.className = 'brk-choice';
        const r = document.createElement('input');
        r.type = 'radio';
        r.name = `bk-${card.env.environment}`;
        r.value = ch.handle;
        r.checked = i === 0;
        const t = document.createElement('span');
        t.textContent = ch.label;
        row.append(r, t);
        return row;
      }));
      quiet(card); // "Checking the key" is over; what a pick says later stays
    }
    e(card, 'choices').hidden = choices.length === 0;
    if (waiting) quiet(card);
    if (att.state === 'pending' || att.state === 'valid') { flow.attempt = att.attempt_id; return true; }
    if (!SETTLED.has(att.state)) { say(card, 'att-unknown', 'msg'); return true; } // follow on until the read grant ends
    e(card, 'attempt').hidden = true;
    if (att.state === 'selected') firstPicked(card);
    else if (att.state === 'expired') say(card, 'err-expired');
    else if (att.state === 'superseded') say(card, 'err-replaced');
    else say(card, refusedBy(att.cause));
    return false;
  };

  // Reads what came of the attempt with the read grant, every few seconds, until it is settled or
  // the grant runs out; then GET /broker alone tells the rest.
  const follow = (card) => {
    const flow = card.flow;
    if (flow && flow.choosing) return; // a select step is under way: it settles the flow itself
    if (!flow || !flow.read || Date.now() >= flow.readUntil) { end(card); return; }
    flow.timer = setTimeout(async () => {
      if (card.flow !== flow || flow.choosing) return;
      const r = await live.ask('POST', '/broker/key', { action: 'read', environment: card.env.environment, grant: flow.read });
      if (card.flow !== flow || flow.choosing) return; // a read already on its way when the select began
      if (answered(r) && r.body.refused) { say(card, refusedBy(r.body.refused)); end(card); return; }
      if (answered(r) && r.body.attempt && typeof r.body.attempt === 'object') {
        if (!showAttempt(card, r.body.attempt)) { end(card); return; }
      }
      follow(card); // no answer or nothing new: read again at the next turn, never resend a step
    }, READ_EVERY_MS);
  };

  // The answer to a step that was sent once: a refusal, an attempt to follow, or nothing heard.
  const settle = (card, r, done) => {
    if (answered(r) && r.body.refused) { say(card, refusedBy(r.body.refused)); end(card); return; }
    if (answered(r)) { done(r.body); return; }
    // No answer, a 503 or any status the contract does not give for this step: the step may or may
    // not have been carried out, so the page only reads what came of it.
    say(card, 'err-lost');
    if (card.flow && card.flow.read) { busy(card, false); follow(card); } else end(card);
  };

  // The passkey check for one step; null when it did not give a grant (the words are said, the
  // caller decides what goes on). Nothing was sent to the bot in that case.
  const grantFor = async (card, request) => {
    try {
      return await live.brokerGrant(request);
    } catch (x) {
      say(card, x && x.cancelled ? 'err-passkey' : 'err-grant');
      return null;
    }
  };
  // The read grant counts only with a lifetime in seconds above 0; without one the step ends on
  // what GET /broker says.
  const keepReading = (flow, g) => {
    const life = Number(g.read_expires_in);
    if (typeof g.read_grant === 'string' && Number.isFinite(life) && life > 0) {
      flow.read = g.read_grant;
      flow.readUntil = Date.now() + life * SEC_MS;
    }
  };

  // --- New key -----------------------------------------------------------------------------------
  const seal = async (env, appKey, appSecret) => {
    const generation = shownGeneration(env);
    const label = [LABEL, owner, env.environment, generation === null ? NO_KEY : String(generation)].join('\n');
    const key = await crypto.subtle.importKey('spki', unb64(workerKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const sealed = await crypto.subtle.encrypt({ name: 'RSA-OAEP', label: utf8(label) },
      key, utf8(JSON.stringify({ app_key: appKey, app_secret: appSecret })));
    const envelope = b64(sealed);
    return { envelope, digest: b64u(await crypto.subtle.digest('SHA-256', utf8(envelope))), generation };
  };

  const connect = async (card) => {
    const { env } = card;
    const keyField = e(card, 'app-key');
    const secretField = e(card, 'app-secret');
    const appKey = keyField.value.trim();
    const appSecret = secretField.value.trim();
    if (!appKey || !appSecret) { say(card, 'err-fields'); return; }
    if (env.real_money === true && !e(card, 'risk').checked) { say(card, 'err-risk'); return; }
    quiet(card);
    card.flow = { timer: null, read: null, readUntil: 0, attempt: null, shown: false, generation: shownGeneration(env) };
    busy(card, true);
    let sealed;
    try {
      sealed = await seal(env, appKey, appSecret);
    } catch (x) {
      say(card, 'err-other');
      end(card);
      return;
    } finally {
      keyField.value = '';
      secretField.value = ''; // the page keeps nothing it was given
      e(card, 'risk').checked = false; // a later live key is confirmed again
    }
    const flow = card.flow;
    const g = await grantFor(card, { action: 'create', environment: env.environment, generation: sealed.generation, envelope: sealed.digest });
    if (card.flow !== flow) return;
    if (!g) { end(card); return; }
    keepReading(flow, g);
    e(card, 'form').hidden = true;
    layout();
    say(card, 'pending', 'msg');
    const r = await live.ask('POST', '/broker/key', { action: 'create', environment: env.environment, envelope: sealed.envelope, grant: g.grant });
    settle(card, r, (body) => {
      if (body.attempt && typeof body.attempt === 'object' && showAttempt(card, body.attempt)) { busy(card, false); follow(card); return; }
      end(card);
    });
  };

  const choose = async (card) => {
    const flow = card.flow;
    const picked = card.el.querySelector(`input[name="bk-${card.env.environment}"]:checked`);
    if (!flow || !flow.attempt || !picked || flow.choosing) return;
    flow.choosing = true; // follow() neither reads on nor ends the flow while this step runs
    clearTimeout(flow.timer);
    busy(card, true);
    quiet(card);
    const g = await grantFor(card, { action: 'select', environment: card.env.environment, generation: flow.generation, attempt: flow.attempt });
    if (card.flow !== flow) return;
    if (!g) { flow.choosing = false; busy(card, false); follow(card); return; } // pick again while the attempt lasts
    keepReading(flow, g);
    const r = await live.ask('POST', '/broker/key', { action: 'select', environment: card.env.environment, handle: picked.value, grant: g.grant });
    if (card.flow !== flow) return;
    flow.choosing = false; // from here a lost select answer reads what came of it (settle)
    settle(card, r, () => {
      e(card, 'attempt').hidden = true;
      firstPicked(card);
      end(card);
    });
  };

  // --- Remove ------------------------------------------------------------------------------------
  const remove = async (card, mode, button) => {
    const { env } = card;
    if (!env.active) return;
    quiet(card);
    card.flow = { timer: null, read: null, readUntil: 0, attempt: null, shown: false, generation: env.active.generation };
    busy(card, true);
    button.disabled = false;
    button.setAttribute('aria-busy', 'true'); // buttons.css: "Sent once · waiting" until end()
    const flow = card.flow;
    const g = await grantFor(card, { action: 'remove', environment: env.environment, generation: env.active.generation, mode });
    if (card.flow !== flow) return;
    if (!g) { end(card); return; }
    const r = await live.ask('POST', '/broker/key', { action: 'remove', environment: env.environment, grant: g.grant });
    settle(card, r, () => {
      e(card, 'remove-box').hidden = true;
      say(card, 'done-remove', 'msg');
      end(card);
    });
  };

  // --- Cards -------------------------------------------------------------------------------------
  const make = (env) => {
    const el = envTemplate.content.firstElementChild.cloneNode(true);
    // Ids are per card: the template's notes would otherwise repeat on the page.
    el.querySelectorAll('[id]').forEach((n) => { n.id = `${n.id}-${env.environment}`; });
    el.querySelectorAll('[aria-describedby]').forEach((n) => { n.setAttribute('aria-describedby', `${n.getAttribute('aria-describedby')}-${env.environment}`); });
    const card = { el, env, flow: null };
    e(card, 'replace').addEventListener('click', () => {
      quiet(card);
      e(card, 'form').hidden = false;
      fill(card);
      e(card, 'app-key').focus();
    });
    e(card, 'remove').addEventListener('click', () => {
      quiet(card);
      e(card, 'remove-title').textContent = card.env.real_money === true ? words['remove-real'] : words['remove-paper'];
      e(card, 'remove-box').hidden = false;
      fill(card);
    });
    const close = (name) => { e(card, name).hidden = true; quiet(card); fill(card); };
    e(card, 'keep').addEventListener('click', () => close('remove-box'));
    e(card, 'cancel').addEventListener('click', () => {
      e(card, 'app-key').value = '';
      e(card, 'app-secret').value = '';
      e(card, 'risk').checked = false;
      close('form');
    });
    e(card, 'form').addEventListener('submit', (ev) => { ev.preventDefault(); if (!card.flow) connect(card); });
    e(card, 'choose').addEventListener('click', () => choose(card));
    const holds = card.el.querySelectorAll('[data-e="remove-box"] [data-hold]');
    holds[0].addEventListener('b-held', () => { if (!card.flow) remove(card, 'remove_when_flat', holds[0]); });
    holds[1].addEventListener('b-held', () => { if (!card.flow) remove(card, 'remove_now', holds[1]); });
    const instead = card.el.querySelector('[data-e="now-box"] [data-hold]');
    instead.addEventListener('b-held', () => { if (!card.flow) remove(card, 'remove_now', instead); });
    // A form shows at once for an environment with no key and no change.
    e(card, 'form').hidden = Boolean(env.active || env.change) || !workerKey;
    return card;
  };

  const render = (doc) => {
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.environments)) return false;
    owner = typeof doc.owner === 'string' && doc.owner !== '' ? doc.owner : null;
    // An environment without a typed real_money claims neither paper nor real money: skipped.
    const envs = doc.environments.filter((env) => env && typeof env === 'object'
      && typeof env.environment === 'string' && typeof env.real_money === 'boolean');
    const paper = envs.find((env) => !env.real_money);
    paperName = paper ? paper.environment : null;
    const held = cards.get(paperName);
    if (!paper || !holdsKey(paper)) connected = false; // refused, removed or unknown since: said by its card
    if (!workerKey || !owner || !paper) first = false;
    else if (!paper.active && !paper.change) first = true;
    else if (!connected && !(held && held.flow)) first = false;
    if (!first) connected = false;
    const shown = [];
    const added = [];
    for (const env of envs) {
      let card = cards.get(env.environment);
      if (!card) {
        card = make(env);
        cards.set(env.environment, card);
        added.push(card.el);
      }
      card.env = env;
      fill(card);
      shown.push(card.el);
    }
    layout();
    // Only a card that is new or out of place moves, and only a card that is gone leaves: moving a
    // card would take the focus out of a key field or end a hold under way.
    const list = f('envs');
    shown.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null); });
    [...list.children].slice(shown.length).forEach((el) => el.remove());
    // buttons.js binds the holds of new cards only (binding one twice would double its events).
    added.forEach((el) => el.dispatchEvent(new CustomEvent('tickr:swap', { bubbles: true })));
    f('none').hidden = shown.length > 0;
    return true;
  };

  live = window.TickrLive.start(box, {
    watches: ['broker'],
    render: (docs) => render(docs.broker),
  });
  ({ words } = live);
})();
