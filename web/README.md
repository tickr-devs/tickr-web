# tickr.bot web app

Django + Postgres app behind the public site. It runs on its **own server**, never beside the
trading bot: a break-in through the website must not reach the broker
keys. It imports nothing from `src/tickr`.

## What lives where on tickr.bot

| Path | Served by |
|---|---|
| `/`, `/how-it-works/`, … | Static marketing pages (built separately), served by Caddy |
| `/static/` | This app's CSS and allauth's scripts (`collectstatic`), served by Caddy |
| `/login` | Sign-in: password, passkey, or a code emailed to you; while the site grant is on, the passkey or the backup password and authenticator code at tickr-auth (`/account/login/` then only leads here), and `?setup` finishes a setup even with a session open |
| `/account/…` | allauth: passkeys, password, emailed codes, signed-in devices; while the site grant is on, `/account/2fa/` (Security) is tickr-auth's (below) |
| `/app` | The cabinet (signed in only): Overview, Security, Devices |
| `/app/early-access`, `/app/people` | Admin sections of the cabinet (admins only) |
| `/api/auth/app/v1/…`, `/api/app/…`, `/.well-known/apple-app-site-association` | The apps' native sign-in (below) |
| `/api/…` | JSON endpoints; `/api/healthz` answers `ok` |

Public pages must not use `/login`, `/account`, `/app`, `/api` or `/static`.

## Behind the proxy

Exactly one proxy, Caddy, sits in front of gunicorn (`ALLAUTH_TRUSTED_PROXY_COUNT = 1`), and
allauth's per-IP sign-in limits take the last `X-Forwarded-For` entry as the visitor. That holds
only if:
- gunicorn is reachable by Caddy alone (loopback, a unix socket, or a container network with
  no published port), so nobody can call it directly with a made-up header;
- Caddy overwrites `X-Forwarded-For` with the address it saw and never passes on one the client
  sent.

## Accounts

Public sign-up is closed. People join the beta list on the site. An admin opens
**Early access** in the cabinet, taps the confirmed rows and presses **Invite N**: each
gets an account and an email that says to sign in at `/login` (an address that already has an
account, or is not confirmed, is skipped; if the email fails, no account is left).

An admin is an account with `is_staff` and `is_superuser`; everyone else is a member. Admins see
two more sections in the same cabinet, **Early access** and **People**, and they open only in a
session signed in with a passkey or an authenticator app (members and other sessions get 403).
On **People** an admin makes another account an admin or removes the role (`tickrweb/roles.py`);
only an account that already has a passkey or an authenticator app can be made admin.
The last admin cannot be removed, and every change is emailed to all admins and the person.

The first admin, who has nobody to invite them, is made with
`python manage.py invite you@example.com --superuser`, which creates an account with a verified
address and no password and sends no email. Its owner signs in at `/login` with an emailed code,
then adds a passkey under Security.

`python manage.py export_passkeys --out <new file> --owner-account <tickr-auth id>` writes the
owner's (the one admin's) discoverable login passkeys (the browser said so, or it said nothing
and the key is a synced, backup-eligible passkey) under the owner's tickr-auth account id
(public data only: credential id, public key, user handle, counter) to a new 0600 JSON file
in the form tickr-bot's `python -m tickr.auth import-passkeys` reads, so moving sign-in to the bot
API keeps the passkeys the owner already has. From the Mac,
`web/deploy/export-passkeys.sh <tickr-auth id> <new local file>` runs it on the server over SSM and
saves the file locally (0600) for the import on the bot server.

## The apps' sign-in

The Mac and iPhone apps sign in with their own screens through allauth's headless JSON API for the
"app" client (`/api/auth/app/v1/…`, session in the `X-Session-Token` header): passkey, email +
password, or a code by email, then an authenticator code or a passkey when the account asks for a
second step. Then `POST /api/app/bot-grant` (`tickrweb/grants.py`) gives a 60-second RS256 JWT,
the bot grant (`iss` https://tickr.bot, `aud` [https://api.tickr.bot], `sub` = account id,
`client_id` tickr-ios or tickr-mac, `jti`), which the app hands to the bot once. Only an admin
whose session was signed in with a passkey or an authenticator app gets one. The bot checks it
offline with the public key from `/api/app/grant-key.pem`, pinned in its config; tickr.bot never
calls the bot. `/.well-known/apple-app-site-association` names the apps (team id in settings) so
they can use passkeys for tickr.bot.

The signing key is made by the app container at its first start (`deploy/entrypoint.sh`,
`tickrweb/grant_key.py`) in the `grant-key` volume and never leaves the server. It is not in the
database backups: a rebuilt server (or a lost `grant-key` volume) makes a new key at the next
start, and the bot then refuses every app sign-in until its pinned PEM is replaced with the new
`/api/app/grant-key.pem`. Every grant is emailed to all admins.

## One passkey for the site (tickr-auth's site grant)

While `TICKR_WEB_SITE_GRANT_AUDIENCE` is set (with `TICKR_WEB_SITE_GRANT_ISSUER`), a sign-in at
tickr-auth for the site's client also answers a site grant (`typ` tickr-site-grant+jwt, `token_use`
site-session, `aud` that audience). The sign-in page (`/login`, `static/web/signin.js`) posts it to `POST /api/site/session {"site_grant"}`
(`tickrweb/sitegrant.py`), which checks it offline with tickr-auth's public key pinned in
`tickrweb/keys/tickr-auth.pem` (the same file as tickr-bot's `config/signin/tickr-auth.pem`), the
issuer, the audience and a lifetime of at most 60 seconds, refuses a grant whose `jti` it has seen
(`UsedSiteGrant`, kept until the grant's end), and signs in the one active account whose verified
address is the grant's email. Refusals are `{"error": cause}` (`malformed` 400; `wrong_type`, `invalid`, `expired`,
`lifetime`, `used` 401; `no_account` 403). Unset, the route answers 404. The grant opens nothing at
the bot.

### Security through tickr-auth

While the site grant is on, a site sign-in also answers an account read (`typ`
tickr-account-read+jwt), which `/api/site/session` keeps in the session after checking it with the
pinned key and that its `sub` is the site grant's (`sitegrant.keep_read`). With one, `/account/2fa/`
(`views.security`, `account/security.html`, `web/security.js`) reads tickr-auth's
`account/factors` with it and offers: add a passkey, remove one (never the last), a new password, a
new authenticator, each proved with a passkey asked for that change (`passkey-register`,
`passkey-remove`, `password-set`, `totp-enroll`). All but adding end the account's other sign-ins
and answer a new account read, kept through `POST /api/site/account-read`. Without a read (a
session from before, or tickr-auth without these routes) the page is allauth's old one with a
notice; `?signin` runs a passkey sign-in that brings a read, and `?old` shows the old page. allauth's
pages that add an old credential lead back to Security meanwhile (`views._old_add`).

### Invites and setup

The owner's invite mails a link `/account/welcome#<token>` (`views.welcome`, 404 while the site grant
or `TICKR_WEB_BOT_API_ORIGIN` is unset). The token stays in the fragment, so no request, log or
Referer carries it; the page also sends `Referrer-Policy: no-referrer`. `web/welcome.js` shows the
invited email from tickr-auth's `invite/register/start` (it spends nothing), creates the passkey and
finishes at `invite/register/finish`, which answers a setup token. `web/setup.js` then asks for the
backup password (`setup/password`) and an authenticator (`setup/totp/enroll`, confirmed at
`totp/enroll/confirm`), and the last step signs in with the passkey and opens `/app?tour=1`. The
authenticator's QR is drawn in the browser (`web/qr.js`), so its secret never reaches this server.
The setup token lives only in the page's memory: a person who stops half way signs in at `/login`
with the passkey, tickr-auth answers a new setup token, and the same steps go on there. tickr-auth
answers a setup token to the passkey sign-in of any account that lacks a password or an
authenticator (also one made before setups existed), so such an account sets both at its next
sign-in. The bot pages' sign-in card (`web/live.js`) sends such an answer to `/login?setup=1`,
which shows the sign-in page with a notice even to a person whose site session is open; without
`?setup` a signed-in person goes to Overview. While the site grant is off the card says the
passkey cannot open the bot instead.

### People through tickr-auth

While the site grant is on, the owner invites, invites again and removes people at tickr-auth with
a passkey proof made for that one change (`web/members.js`: `invite/create`, `invite/again`,
`member/remove`), from People and from Early access. The site then does its part
(`tickrweb/members.py`): `POST /app/people/invite {email, invite, lang}` makes or reopens the
person's account here and mails the link; `POST /app/people/<id>/invite-again {invite, lang}` ends
the person's sessions here and mails the new link; `POST /app/people/<id>/remove` closes the account
and ends its sessions (a removed admin loses the role). The invite token is used for that one
email and never stored or logged. Early access no longer creates accounts by its own form then
(405).

Each of these requests carries `receipt`, tickr-auth's signed answer to that change (`typ`
tickr-member-receipt+jwt, `token_use` member-change, `aud` the site; claims `change` invite,
invite-again or remove, `email` the person, `by` the admin who made it, and for an invite
`invite_sha256`, the hex SHA-256 of the token). The site checks it with the pinned key and spends
its `jti` once (`sitegrant.receipt`); without one it changes nothing, so an admin session alone
cannot remove, reopen or mail anyone.

A person who owns a bot is removed in steps (`member/remove` answers `closing`): tickr-auth has the
bot stop buying, close its positions and delete the Webull key, and only then closes the account.
The page shows the steps (`cabinet/_removing.html`) from `member/removal`, read with the token of
the answer, which it keeps in the browser's localStorage (`tickr-removal-<id>`) and nowhere else.
At the end it gets the receipt there and the site does its part. Until then the person still signs
in, here and in the apps, to see and sell what is held. tickr-auth ends the bot and the apps'
sign-ins without this page; the site's account and sessions end when the owner next has People
open, as step 4 says. An open site session reads nothing of the bot by then: that takes a grant
tickr-auth no longer signs.

The token is only a shortcut. Without it (another browser, cleared site data) the person is still
listed as open: holding Remove goes on with the same removal and answers a new token, and once
tickr-auth has closed the account, `ok` with a new receipt, which closes the site's. Each
`member/remove` replaces the token, and inviting the person again ends it at tickr-auth (401), so an
old one cannot close an account opened anew; the page also drops it for a person already removed.

### Ways back in through tickr-auth

While the site grant is on: `/account/help` (what did you lose), `/account/forgot` (a reset link,
`password/reset/request`), `/account/reset#<token>` (authenticator code, new password, sign-in;
`revocation_pending` is asked again with the same token), `/account/noauth`, `/account/recover`
(the start link by email, `recovery/link`; with `#<token>` the script opens the recovery after the
page loads and shows the wait with Cancel), `/account/recover/cancel#<token>` (cancels once the
page has loaded) and `/account/recover/setup#<token>` (the new passkey, then the same setup as an
invite). Mail tokens are in the fragment and every page sends `Referrer-Policy: no-referrer`. A
way that tickr-auth's `methods` does not list (`password_reset`, `account_recovery`) is shown as
not available; the sign-in page shows "Forgot password?" only when it is listed.

## Configuration

`tickrweb/settings.py` is the configuration; every number in it has a comment. Per-server values
and secrets come from environment variables, read by name; a missing one refuses the start and
names the variable:

| Variable | What |
|---|---|
| `TICKR_WEB_HOST` | Public host, e.g. `tickr.bot` |
| `TICKR_WEB_SECRET_KEY` | Django secret key (secret) |
| `TICKR_WEB_DB_NAME`, `TICKR_WEB_DB_USER`, `TICKR_WEB_DB_HOST`, `TICKR_WEB_DB_PORT` | Postgres |
| `TICKR_WEB_DB_PASSWORD` | Postgres password (secret; optional with peer/trust auth) |
| `TICKR_WEB_FROM_EMAIL` | Sender, e.g. `tickr.bot <hello@tickr.bot>` |
| `TICKR_WEB_SES_REGION` | Amazon SES region, e.g. `us-east-1`; mail is sent with the server's instance role |
| `TICKR_WEB_TESTFLIGHT_URL` | Public TestFlight link "Get the app" mails; without it the page says the invitation is not ready |
| `TICKR_WEB_DEBUG` | `1` only on a developer machine |

## Tests

```sh
cd web
uv sync
export TICKR_WEB_DB_NAME=tickrweb TICKR_WEB_DB_USER=postgres TICKR_WEB_DB_HOST=127.0.0.1 TICKR_WEB_DB_PORT=5432
uv run pytest -q
```

CI runs the same in the `web-tests` job against a Postgres 16 service.

Emails: each one is a plain-text template plus an `.html` beside it that extends
`tickrweb/templates/mail/base.html` (the approved mail design); `tickrweb.mail.styled_email` sends
the pair, and allauth picks up `account/email/*_message.html` itself. Email clients don't show SVG,
so the wordmark and symbols are PNGs in `tickrweb/static/web/mail/`, drawn by
`node tools/mail-images.cjs` (Node with Playwright); re-run it after changing `brand.svg` or a symbol.

Spanish texts: `locale/es/LC_MESSAGES/django.po`; after editing it run
`uv run python manage.py compilemessages --settings tickrweb.settings_test -i .venv`. The public
site's Spanish is `site/pages/<page>.es.json` (shared parts in `site/build.py`); the build writes
every page twice, English at `/<page>/` and Spanish at `/es/<page>/`, and refuses a key without
Spanish.
