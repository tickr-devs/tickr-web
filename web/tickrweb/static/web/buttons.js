// tickr.bot button library: hold-to-confirm for every [data-hold] control (buttons.css).
// data-hold is the hold in milliseconds, written by the template from settings.BUTTON_HOLD_MS.
// - Pointer: press and hold; release early and the fill rolls back in 0.2 s.
// - Keyboard: hold Space or Return the same way.
// - A screen reader or switch activation (a click with no press before it): no hold; a short
//   confirmation with the same consequence text opens instead.
// When the hold completes, a submit button sends its form once (app.js then shows Loading);
// any other control (type=button, the tour's end button) never gets a click: listen for its
// "b-held" event instead. Done is shown by the next page, never guessed here. A page whose action
// settled without leaving it (a refused sign-out) sends "b-reset" on the control to make it
// holdable again.
// Without this file a hold button is a plain button.
(function () {
  const ROLLBACK_MS = 200; // the fill's roll back after an early release (ButtonLib)
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const progress = (el, p) => {
    el.style.setProperty('--p', String(p));
    el.classList.toggle('on', p > 0 && p < 1);
  };

  const reset = (el) => {
    delete el.dataset.held;
    progress(el, 0);
  };

  const complete = (el) => {
    el.dataset.held = '1';
    progress(el, 1);
    el.classList.remove('on');
    if (el.type === 'submit' && el.form) {
      el.form.requestSubmit(el);
    } else {
      el.dispatchEvent(new CustomEvent('b-held', { bubbles: true }));
    }
  };

  const confirmFirst = (el) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'b-confirm';
    const text = document.createElement('p');
    // The line under it, else the title alone (never the button's hidden Done and Loading texts).
    const note = el.getAttribute('aria-describedby');
    const said = (note && document.getElementById(note)) || el.querySelector('.t0');
    text.textContent = said ? said.textContent : (el.getAttribute('aria-label') || el.textContent.trim());
    const acts = document.createElement('div');
    acts.className = 'acts';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'b-sec sm';
    cancel.textContent = el.dataset.cancelLabel || '';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'b-pri sm';
    ok.textContent = el.dataset.confirmLabel || '';
    acts.append(cancel, ok);
    dialog.append(text, acts);
    document.body.append(dialog);
    const close = () => { dialog.close(); dialog.remove(); el.focus(); };
    cancel.addEventListener('click', close);
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    ok.addEventListener('click', () => { dialog.close(); dialog.remove(); complete(el); });
    dialog.showModal();
    cancel.focus();
  };

  // Binds every hold control under root: the page at load, and the part of it a pull to refresh
  // swaps in (refresh.js sends tickr:swap on the new part).
  const bind = (root) => root.querySelectorAll('[data-hold]').forEach((el) => {
    const ms = Number(el.dataset.hold);
    if (!(ms > 0)) return;
    let start = null; // when the press began (performance.now), null when not pressed
    let frame = 0;
    let pressed = false; // a pointer or key press preceded the next click

    const tick = (now) => {
      if (start === null) return;
      const p = Math.min(1, (now - start) / ms);
      progress(el, p);
      if (p >= 1) { start = null; complete(el); return; }
      frame = requestAnimationFrame(tick);
    };
    const begin = () => {
      if (el.disabled || el.dataset.held || el.getAttribute('aria-busy') === 'true') return;
      pressed = true;
      start = performance.now();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
    };
    const release = () => {
      if (start === null) return;
      start = null;
      cancelAnimationFrame(frame);
      const from = parseFloat(el.style.getPropertyValue('--p')) || 0;
      if (reduce || from === 0) { progress(el, 0); return; }
      const t0 = performance.now();
      const back = (now) => {
        const k = Math.min(1, (now - t0) / ROLLBACK_MS);
        progress(el, from * (1 - k));
        if (k < 1 && start === null) frame = requestAnimationFrame(back);
      };
      frame = requestAnimationFrame(back);
    };

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      begin();
    });
    // A pointer press is followed by its own click, which clears `pressed` (on iOS that click can
    // come well after pointerup, so no timer); a cancelled press gets no click. A key press sends
    // no click (prevented below), so keyup clears it. After that, a click with no press before it
    // is a screen reader's or a switch's.
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', () => { pressed = false; release(); });
    el.addEventListener('lostpointercapture', release);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('keydown', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (!e.repeat) begin();
    });
    el.addEventListener('keyup', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      pressed = false;
      release();
    });
    // A click never sends on its own: after a press it is the press's click (ignored); with no
    // press before it, it came from a screen reader or switch control: confirm instead of a hold.
    el.addEventListener('click', (e) => {
      e.preventDefault();
      if (pressed) { pressed = false; return; }
      if (el.dataset.held || el.disabled) return;
      // data-confirm="none": the activation itself is the answer (the tour's end button ends the
      // tour at once for a screen reader, as the apps do); nothing irreversible may use it.
      if (el.dataset.confirm === 'none') complete(el); else confirmFirst(el);
    });
  });

  bind(document);
  document.addEventListener('tickr:swap', (e) => bind(e.target));
  document.addEventListener('b-reset', (e) => reset(e.target));

  // Back with the browser's Back button: the page shows as it was left, so make it holdable again.
  window.addEventListener('pageshow', () => {
    document.querySelectorAll('[data-held]').forEach(reset);
  });
})();
