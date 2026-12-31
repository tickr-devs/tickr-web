// An invite's page (account/welcome.html): the token from the link's fragment, taken off the address
// at once; tickr-auth's invite/register/start shows the invited email (spends nothing, so a mail
// scanner opening the link changes nothing), the passkey is created, invite/register/finish answers
// the setup token and the rest goes on in web/setup.js. Each passkey attempt asks for fresh options.
(function () {
  const box = document.getElementById('wl');
  if (!box) return;
  const A = window.TickrAuth;
  const api = box.dataset.botApi;
  const banner = A.banner(box);
  const create = box.querySelector('[data-create]');
  const token = decodeURIComponent(window.location.hash.slice(1));
  if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
  const gone = () => {
    banner.hide();
    box.querySelectorAll('[data-welcome]').forEach((el) => { el.hidden = true; });
    box.querySelectorAll('[data-gone]').forEach((el) => { el.hidden = false; });
    box.querySelector('[data-steps]').hidden = true;
  };
  const fail = (e) => {
    create.disabled = false;
    if (e && e.code === 'invite_refused') return gone();
    if (e && e.status === 429) return banner.show('busy');
    if (e && (e.status === 401 || e.status === 403)) return banner.show('refused');
    return banner.show('down');
  };
  const begin = () => A.call(api, '/invite/register/start', { invite: token });
  if (!token) { gone(); return; }
  if (!A.canPasskey()) { banner.show('unsupported'); }
  let ready = null; // the first options, used by the first attempt; each later one asks again
  begin().then((r) => {
    ready = r;
    box.querySelector('[data-invite-email]').textContent = r.email;
    create.disabled = !A.canPasskey();
  }, fail);

  create.addEventListener('click', async () => {
    banner.hide();
    create.disabled = true;
    let start;
    try { start = ready || await begin(); } catch (e) { fail(e); return; }
    ready = null;
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: A.creationOptions(start.options) });
    } catch (e) { cred = null; }
    if (!cred) { create.disabled = false; banner.show('cancel'); return; }
    let done;
    try {
      done = await A.call(api, '/invite/register/finish', { registration: start.registration, credential: A.credentialJSON(cred) });
    } catch (e) { fail(e); return; }
    box.querySelectorAll('[data-welcome]').forEach((el) => { el.hidden = true; });
    window.TickrSetup.start({ api, csrf: box.dataset.csrf, box, banner, answer: done });
  });
})();
