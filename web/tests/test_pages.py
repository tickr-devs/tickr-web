"""Every page renders in the shared style, in English and Spanish, and the language switch works."""

import re
import time
from datetime import timedelta
from html.parser import HTMLParser
from pathlib import Path

import pytest
from allauth.mfa.models import Authenticator
from allauth.mfa.recovery_codes.internal.auth import RecoveryCodes
from allauth.mfa.totp.internal.auth import (
    TOTP,
    format_hotp_value,
    generate_totp_secret,
    hotp_value,
)
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.management import call_command
from django.test import Client, override_settings
from django.urls import reverse
from django.utils import timezone, translation

from tickrweb import views
from tickrweb.models import Subscriber
from tickrweb.templatetags.devices import device_name

pytestmark = pytest.mark.django_db

PASSWORD = "correct horse battery staple"
BASE = Path(__file__).resolve().parents[1]

ENTRANCE = [
    "/login",
    "/account/login/code/",
    "/account/password/reset/",
    "/account/password/reset/done/",
    "/account/password/reset/key/1-bad/",
]
SIGNED_IN = [
    "/app",
    "/app/bot",
    "/app/settings",
    "/app/broker",
    "/app/apps",
    "/account/2fa/",
    "/account/sessions/",
    "/account/logout/",
    "/app/people",
    "/app/early-access",
]


def _owner_client(lang, reauthenticated_at=None):
    call_command("invite", "owner@example.com", "--superuser")
    user = get_user_model().objects.get(email="owner@example.com")
    Authenticator.objects.create(user=user, type=Authenticator.Type.WEBAUTHN, data={"name": "Mac"})
    now = timezone.now()
    Subscriber.objects.create(
        email="eva@example.com", lang="es", signed_up_at=now, confirmed_at=now
    )
    client = Client(headers={"accept-language": lang})
    client.force_login(user)
    session = client.session
    session["account_authentication_methods_user"] = str(user.pk)
    session["account_authentication_methods"] = [{"at": 0, "method": "mfa", "type": "webauthn"}]
    if reauthenticated_at is not None:
        session["account_authentication_methods"].append(
            {"at": reauthenticated_at, "method": "mfa", "type": "webauthn", "reauthenticated": True}
        )
    session.save()
    return client


def _check(response, lang, status=200):
    assert response.status_code == status
    html = response.content.decode()
    assert "web/app.css" in html
    assert f'lang="{lang}"' in html
    assert 'action="/app/language"' in html


@pytest.mark.parametrize("lang", ["en", "es"])
@pytest.mark.parametrize("path", ENTRANCE)
def test_entrance_pages_render(path, lang):
    _check(Client(headers={"accept-language": lang}).get(path), lang)


@pytest.mark.parametrize("lang", ["en", "es"])
def test_expired_early_access_link_renders(lang):
    client = Client(headers={"accept-language": lang})
    _check(client.get("/api/waitlist/confirm?t=bad"), lang, status=400)


@pytest.mark.parametrize("lang", ["en", "es"])
@pytest.mark.parametrize("path", SIGNED_IN)
def test_signed_in_pages_render(path, lang):
    _check(_owner_client(lang).get(path), lang)


@pytest.mark.parametrize("lang", ["en", "es"])
def test_authenticator_setup_shows_a_scannable_qr_and_a_code_field(lang):
    # Turning it on asks for a recent sign-in, so this one is fresh.
    client = _owner_client(lang, reauthenticated_at=time.time())
    response = client.get("/account/2fa/totp/activate/")
    _check(response, lang)
    html = response.content.decode()
    qr = r'<img class="qr" src="data:image/svg\+xml;base64,[^"]+"[^>]* width="200" height="200"'
    assert re.search(qr, html)
    assert 'id="authenticator_secret"' in html and 'autocomplete="one-time-code"' in html


def test_language_switch_keeps_the_page():
    client = Client()
    response = client.post("/app/language", {"language": "es", "next": "/login"})
    assert response.status_code == 302 and response["Location"] == "/login"
    assert "Inicie sesión en tickr.bot" in client.get("/login").content.decode()


@pytest.mark.parametrize(
    ("agent", "name"),
    [
        (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
            "(KHTML, like Gecko) Version/26.1 Safari/605.1.15",
            "Safari on Mac",
        ),
        (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 "
            "(KHTML, like Gecko) CriOS/142.0 Mobile/15E148 Safari/604.1",
            "Chrome on iPhone",
        ),
        (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/142.0 Safari/537.36 Edg/142.0",
            "Edge on Windows",
        ),
        ("", "Unknown browser"),
    ],
)
def test_devices_show_a_readable_browser_name(agent, name):
    with translation.override("en"):
        assert device_name(agent) == name


class _Forms(HTMLParser):
    """The forms of a page: action plus the names and values of their inputs."""

    def __init__(self):
        super().__init__()
        self.forms = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "form":
            self.forms.append({"action": a.get("action") or "", "fields": {}})
        elif tag in ("input", "button") and self.forms and a.get("name"):
            self.forms[-1]["fields"][a["name"]] = a.get("value") or ""


def _form_with(response, field):
    """The page's form that has an input named field, as (action, its other fields)."""
    parser = _Forms()
    parser.feed(response.content.decode())
    form = next(f for f in parser.forms if field in f["fields"])
    return form["action"] or response.request["PATH_INFO"], form["fields"]


def _sign_in_lands_in_the_cabinet(client, response):
    assert response.status_code == 302 and response["Location"] == "/app"
    assert client.get("/app").status_code == 200


def test_emailed_code_sign_in_through_the_pages():
    call_command("invite", "eva@example.com")
    mail.outbox.clear()
    client = Client()
    action, fields = _form_with(client.get("/account/login/code/"), "email")
    response = client.post(action, {**fields, "email": "eva@example.com"}, follow=True)
    code = re.search(r"\b([A-Z0-9]{6})\b", mail.outbox[-1].body).group(1)
    action, fields = _form_with(response, "code")
    _sign_in_lands_in_the_cabinet(client, client.post(action, {**fields, "code": code}))


def test_authenticator_sign_in_through_the_pages():
    call_command("invite", "owner@example.com", "--superuser")
    user = get_user_model().objects.get(email="owner@example.com")
    user.set_password(PASSWORD)
    user.save()
    secret = generate_totp_secret()
    TOTP.activate(user, secret)
    client = Client()
    action, fields = _form_with(client.get("/login"), "password")
    response = client.post(
        action, {**fields, "login": "owner@example.com", "password": PASSWORD}, follow=True
    )
    action, fields = _form_with(response, "code")
    code = format_hotp_value(hotp_value(secret, int(time.time()) // 30))
    _sign_in_lands_in_the_cabinet(client, client.post(action, {**fields, "code": code}))


MANIFEST = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.ManifestStaticFilesStorage"},
}


@pytest.mark.parametrize("path", ENTRANCE + SIGNED_IN)
def test_pages_render_with_the_production_static_storage(path, tmp_path):
    """Hashed static names as in production: a name missing from the manifest would be a 500."""
    with override_settings(STATIC_ROOT=tmp_path, STORAGES=MANIFEST):
        call_command("collectstatic", interactive=False, verbosity=0)
        client = _owner_client("en") if path in SIGNED_IN else Client()
        html = client.get(path).content.decode()
    assert re.search(r'href="/static/web/app\.[0-9a-f]{12}\.css"', html), path


def test_the_bot_page_reads_the_bot_only_with_its_api_configured_and_only_for_an_admin():
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN=""):
        response = owner.get("/app/bot")
        assert b"data-bot-api" not in response.content and b"web/bot.js" not in response.content
        assert "connect-src 'self';" in response["Content-Security-Policy"]
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        response = owner.get("/app/bot")
        html = response.content.decode()
        assert 'data-bot-api="https://api.tickr.bot"' in html and "web/bot.js" in html
        assert ("connect-src 'self' https://api.tickr.bot wss://api.tickr.bot;"
                in response["Content-Security-Policy"])
        call_command("invite", "member@example.com")
        member = Client()
        member.force_login(get_user_model().objects.get(email="member@example.com"))
        assert b"data-bot-api" not in member.get("/app/bot").content


def test_the_bot_page_tiles_explain_their_numbers_and_never_guess():
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = owner.get("/app/bot").content.decode()
    # day.js loads before bot.js (bot.js returns without window.TickrDay).
    assert html.index("web/day.js") < html.index("web/bot.js")
    for part in ('data-f="net-sub"', 'data-f="trades-sub"', 'data-f="open-sub"',
                 'data-f="used-sub"', 'data-f="used-bar"'):
        assert part in html
    heads = html.split('<table class="tb', 1)[1].split("</thead>")[0]
    assert heads.count("<th>") + heads.count("<th ") == 8  # heads[1..7] index these columns
    # Every stop state the Open tile counts as in force has a word of its own on the page.
    assert 'data-k="verified"' in html and 'data-k="watched"' in html
    js = (BASE / "tickrweb/static/web/bot.js").read_text()
    # The net is never the gross; unknown fees read as —; the percent and meter need both numbers.
    assert "const net = s.result_today_net_usd;" in js and "?? s.result_today_gross_usd" not in js
    assert "fees === null || fees === undefined ? '—'" in js
    assert "const known = Number.isFinite(loss) && loss > 0 && Number.isFinite(used);" in js
    assert "f('used').textContent = known ?" in js and "f('used-bar').style.width = known ?" in js
    # Won and lost split by the sign of each closed trade's gross result.
    assert "Number(t.result_gross_usd) > 0" in js and "Number(t.result_gross_usd) < 0" in js


def test_the_live_pages_send_no_token_and_read_only_over_the_socket():
    static = BASE / "tickrweb" / "static" / "web"
    js = (static / "live.js").read_text()
    # The ceremony carries no cookie; only the session route sends the API's own.
    assert "credentials: 'omit'" in js and js.count("credentials: 'include'") == 1
    assert "Authorization" not in js and "localStorage" not in js and "sessionStorage" not in js
    # The ceremony and /web/session, never a read or an owner's action: those go on the socket.
    assert "new WebSocket(" in js and js.count("fetch(") == 2
    # Activity goes only with a socket that follows the owner's own action, or with that action.
    assert js.count("path: '/web/session/active'") == 2 and "if (active) {" in js
    assert "socket.send(JSON.stringify({ type: 'request', id, method, path" in js
    for page in ("bot.js", "devices.js", "overview.js", "settings.js"):
        own = (static / page).read_text()
        assert "fetch(" not in own and "new WebSocket(" not in own and "TickrLive.start(" in own
    overview = (static / "overview.js").read_text()
    mark = "{ watch: 'onboarding', path: '/account/onboarding' }"
    assert f"WATCHES = ['status', 'account', 'events', 'broker', {mark}, 'jobs'];" in overview
    assert "watches: WATCHES.slice()" in overview  # and each open position's bars (rewatch)
    # The Today ring: equal counts draw equal arcs, only a real overflow shortens the larger one.
    assert "const room = PERCENT - gaps;" in overview
    assert "(won / n) * room" in overview and "(lost / n) * room" in overview
    assert "if (over > 0 && w >= l) w -= over;" in overview
    # The tour's only write: the account's mark, once, when the account has none.
    sent = "if (marked === false) live.send('POST', '/account/onboarding/tour-seen', {})"
    assert overview.count("live.send(") == 1 and sent in overview
    assert "watches: ['status', 'account', 'jobs']" in (static / "settings.js").read_text()
    # The only write: sign-out, after a hold, once.
    devices = (static / "devices.js").read_text()
    assert devices.count("live.send('DELETE'") == 1 and devices.count("b-held") == 2
    # A settled sign-out leaves its button holdable again, and a socket's end fails only its own.
    assert "'b-reset'" in devices and "'b-reset'" in (static / "buttons.js").read_text()
    assert "waitingOn.get(socket)" in js and "waitingOn.set(ws, waiting)" in js


def test_city_and_ip_show_only_after_a_fresh_passkey_and_are_never_kept():
    static = BASE / "tickrweb" / "static" / "web"
    js = (static / "live.js").read_text()
    devices = (static / "devices.js").read_text()
    # tickr-auth's places proof for the bot's binding, the same ceremony as a broker grant.
    assert "proved({ purpose: 'device-places', binding }, '/places/proof')" in js
    assert "proved({ purpose: 'broker-key', request }, '/broker/grant')" in js
    # One binding, one passkey, one proof back on the socket; nothing stored in the browser.
    assert devices.count("live.ask('POST', '/devices/places/challenge', {})") == 1
    assert devices.count("live.placesProof(") == 1
    assert devices.count("live.ask('POST', '/devices/places', { proof })") == 1
    assert "localStorage" not in devices and "sessionStorage" not in devices
    # Dropped when the tab is hidden and when the session ends: a new look needs a new check.
    assert "if (document.hidden) forget();" in devices
    signin = devices[devices.index("addEventListener('tickr:signin'"):]
    assert signin.index("forget();") < signin.index("});")
    assert "placesFailed.hidden = true;" in signin[:signin.index("});")]
    # forget() empties the rows itself, so a refused last answer cannot leave a place behind.
    start = devices.index("const forget = () => {")
    forget = devices[start:devices.index("// A session that ended takes")]
    assert "render(" not in forget and "k('from-box').hidden = true;" in forget
    assert "k('when').textContent = el.dataset.when" in forget
    # No failure line over the sign-in card; an entry with nothing to name reads "Not known".
    assert "answer === false || !box.querySelector('[data-signin]').hidden" in devices
    assert ".filter(Boolean).join(' · ')) || words.unknown" in devices
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = owner.get("/app/apps").content.decode()
    assert "Show city and IP" in html and 'data-k="from-box" hidden' in html
    assert "Signed in from" in html and "Last used from" in html
    with translation.override("es"):
        assert translation.gettext("Show city and IP") == "Mostrar ciudad e IP"


def test_the_apps_page_lists_devices_only_with_the_api_configured_and_only_for_an_admin():
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN=""):
        html = owner.get("/app/apps").content.decode()
        assert "data-bot-api" not in html and "web/devices.js" not in html
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = owner.get("/app/apps").content.decode()
        assert 'data-bot-api="https://api.tickr.bot"' in html
        assert html.index("web/live.js") < html.index("web/devices.js")
        # Both holds come from the button library's settings, as buttons, never a form post.
        assert 'data-hold="1000"' in html and 'data-hold="2000"' in html
        assert html.count('class="b-act" type="button"') == 2
        assert "<form" not in html.split("data-bot-api")[1]
        call_command("invite", "member@example.com")
        member = Client()
        member.force_login(get_user_model().objects.get(email="member@example.com"))
        assert b"data-bot-api" not in member.get("/app/apps").content


def test_the_settings_page_reads_the_bot_only_with_the_api_configured_and_only_for_an_admin():
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN=""):
        html = owner.get("/app/settings").content.decode()
        assert "data-bot-api" not in html and "web/settings.js" not in html
        assert "A stop on every position" in html  # the platform's rules show without the bot
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = owner.get("/app/settings").content.decode()
        assert 'data-bot-api="https://api.tickr.bot"' in html
        assert html.index("web/live.js") < html.index("web/settings.js")
        assert 'aria-current="page"' in html.split("/app/settings")[1].split("</a>")[0]
        # Read only: no form, no input, no button but the sign-in (the frame's tab bar follows).
        live = html.split("data-bot-api")[1].split('<nav class="tabs"')[0]
        assert "<form" not in live and "<input" not in live and live.count("<button") == 1
        call_command("invite", "member@example.com")
        member = Client()
        member.force_login(get_user_model().objects.get(email="member@example.com"))
        assert b"data-bot-api" not in member.get("/app/settings").content


def test_the_overview_reads_the_bot_only_with_the_api_configured_and_only_for_an_admin():
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN=""):
        html = owner.get("/app").content.decode()
        assert "data-bot-api" not in html and "web/overview.js" not in html
        assert "data-journal" not in html
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = owner.get("/app").content.decode()
        assert 'data-bot-api="https://api.tickr.bot"' in html
        assert html.index("web/live.js") < html.index("web/overview.js")
        assert html.index("web/day.js") < html.index("web/overview.js")
        assert "data-journal hidden" in html  # shown by overview.js once the day's events came
        assert "data-positions hidden" in html and "data-limit hidden" in html
        # Today: net after fees in the ring, beside it the closed result, the fees and the open
        # positions at the broker; the tour's example day is drawn with the same parts.
        for part in ('data-f="won-arc"', 'data-f="lost-arc"', 'data-f="gross"', 'data-f="fees"',
                     'data-f="open"', 'class="opcs" data-f="pos-rows"', 'class="ogauge"',
                     'class="oday" data-f="day" hidden', 'data-f="seg-pre"', 'data-f="leg-aft"'):
            assert part in html, part
        demo = html.split("data-demo hidden>")[1]
        for part in ('class="oring"', 'class="osplit num"', 'class="opc pos"', 'class="ogauge"',
                     'class="oday"', 'class="ospark"'):
            assert part in demo, part
        # The Broker card (GET /broker) links to the Broker page and is shown by overview.js.
        card = html.split("<section class=\"card\" data-broker hidden>")[1].split("</section>")[0]
        assert 'href="/app/broker"' in card
        call_command("invite", "member@example.com")
        member = Client()
        member.force_login(get_user_model().objects.get(email="member@example.com"))
        assert b"data-bot-api" not in member.get("/app").content
    own = (BASE / "tickrweb" / "static" / "web" / "overview.js").read_text()
    assert "fetch(" not in own and "new WebSocket(" not in own and "TickrLive.start(" in own
    # Unknown fees or an unread broker read as —, never as zero; a trade closed flat is neither
    # won nor lost.
    assert "fees === null || fees === undefined ? '—'" in own
    assert "open.textContent = signed(unreal);" in own
    assert "Number(t.result_gross_usd) > 0" in own and "Number(t.result_gross_usd) < 0" in own
    # The day's hours come from GET /jobs and each open position's minute bars from GET /bars of
    # that day; the chart hides while the day is unknown, and the bars watches follow the positions.
    assert "'jobs'];" in own
    assert "if (!ss) { day.hidden = true; return; }" in own
    assert "const follow = window.TickrDay.follower(live, WATCHES);" in own
    day = (BASE / "tickrweb" / "static" / "web" / "day.js").read_text()
    assert "path: `/bars?symbol=${encodeURIComponent(sym)}&date=${ss.day}`" in day
    assert "live.rewatch(" in day and "if (key === watched) return;" in day
    # A day that is not a date reads no bars, the follower sends only when a bars watch changes,
    # and a refused rewatch goes back to the last set the bot accepted instead of failing.
    assert "/^\\d{4}-\\d{2}-\\d{2}$/.test(ss.day)" in day
    assert "const key = extra.map((w) => w.path).join('|');" in day
    live = (BASE / "tickrweb/static/web/live.js").read_text()
    back = "if (accepted && set !== accepted) { options.watches = accepted; sendWatches(ws);"
    assert "if (frame.id !== latest) return;" in live
    assert back in live
    # An unreadable /broker is said, never shown as no key; an unknown key state claims nothing.
    assert "if (envs === null) said = 'brk-unreadable';" in own
    assert "&& doc.environments.every(readableEnv) ? doc.environments : null;" in own
    assert "typeof e.real_money === 'boolean'" in own
    assert ("(typeof a.state === 'string' && words[`brk-state-${a.state}`])"
            " || words['brk-unknown']") in own
    # Live trading is On or Off only as the bot says it; the key's state shows for real money too.
    assert ("typeof e.live_on === 'boolean' ? words[e.live_on ? 'brk-on' : 'brk-off']"
            " : words['brk-unknown']") in own
    assert "row(e.real_money ? words['brk-live'] : words['brk-paper'], keyState(a))" in own


def test_the_policy_is_built_from_parts_and_the_api_origin_must_be_one_https_origin():
    import re as _re

    from tickrweb import security
    from tickrweb import settings as site_settings

    assert security.CONTENT_SECURITY_POLICY == (
        "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; "
        "img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; "
        "frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
    )
    ok = ["https://api.tickr.bot", "https://api.tickr.bot:8767"]
    bad = ["http://api.tickr.bot", "https://api.tickr.bot/", "https://a.b; script-src *",
           "https://a.b *", "https://a.b#x", "https://a.b?x", "https://A.b", "https://'a.b'"]
    assert all(_re.fullmatch(site_settings.BOT_ORIGIN_SHAPE, o) for o in ok)
    assert not any(_re.fullmatch(site_settings.BOT_ORIGIN_SHAPE, o) for o in bad)


def test_the_daily_loss_limit_in_force_is_one_rule_for_every_page():
    static = BASE / "tickrweb" / "static" / "web"
    limits = (static / "limits.js").read_text()
    # The three dollar limits that may follow the account, by their percent setting and amount.
    for key, pct, field in (
        ("risk.max_daily_loss_usd", "risk.max_daily_loss_percent", "max_daily_loss_usd"),
        ("risk.position_notional_cap_usd", "risk.position_notional_cap_percent",
         "position_notional_cap_usd"),
        ("risk.planned_loss_usd", "risk.planned_loss_percent", "planned_loss_usd"),
    ):
        assert f"'{key}': ['{pct}', '{field}']" in limits
    # Following the account, the amount is the account's or unknown, never the dollar setting.
    assert "pctSetting: null, pct: null, inForce: usd };" in limits
    assert "return { setting: s, usd, follows, pctSetting: p, pct, inForce: now };" in limits
    assert "&& !answer.cause" in limits.split("const accountOf = ")[1].split(";")[0]
    for page, script in (("index", "overview.js"), ("bot", "bot.js"), ("settings", "settings.js")):
        html = (BASE / "tickrweb" / "templates" / "cabinet" / f"{page}.html").read_text()
        assert html.index("'web/limits.js'") < html.index(f"'web/{script}'")
        js = (static / script).read_text()
        assert "window.TickrLimits.inForce(" in js and "'risk.max_daily_loss_usd'" in js
        # Each page hands over the /account answer as it came: only limits.js decides unreadable.
        assert "limits_in_force" not in js.split("(function")[1]
    # Settings: while the amount is unknown a dash, never the dollar setting as the limit.
    assert "value: now === null ? '—' : now" in (static / "settings.js").read_text()


def test_settings_show_the_use_of_each_limit_and_the_trading_day_from_the_bot():
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = owner.get("/app/settings").content.decode()
    assert 'class="card sday" data-f="day" hidden' in html and "template data-icons" in html
    js = (BASE / "tickrweb" / "static" / "web" / "settings.js").read_text()
    # The day hides without a session or its entry and flat times; a use it cannot measure is
    # left out, never shown as zero.
    hide = "if (!ss || !Number.isFinite(entry) || !Number.isFinite(flat)) { card.hidden = true;"
    assert hide in js
    assert "if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(used)) return null;" in js
    # The marks are drawn only inside the day, with the last entry no later than the flat time.
    assert "if (!(a <= entry && entry <= flat && flat <= z)) { card.hidden = true; return; }" in js
    # A blank, missing or negative loss, share count or price is unmeasured (limits.js), on every
    # page.
    limits = (BASE / "tickrweb" / "static" / "web" / "limits.js").read_text()
    assert "return Number.isFinite(n) && n >= 0 ? n : null;" in limits
    assert "window.TickrLimits = { inForce, amount };" in limits
    assert "const finite = (v) => window.TickrLimits.amount(v) ?? NaN;" in js
    for page in ("overview.js", "bot.js"):
        own = (BASE / "tickrweb" / "static" / "web" / page).read_text()
        assert "const used = window.TickrLimits.amount(raw) ?? NaN;" in own
        assert "raw === null || raw === undefined ? NaN : Number(raw)" not in own
    # One open position reads in the singular (Spanish agrees in number).
    assert "words[s.positions.length === 1 ? 'open-now-one' : 'open-now']" in js
    assert 'data-k="open-now-one"' in html


def test_the_frame_shows_the_bot_capsule_only_where_the_page_reads_the_bot():
    owner = _owner_client("en")
    with override_settings(BOT_API_ORIGIN=""):
        assert "data-cap" not in owner.get("/app").content.decode()
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        assert "data-cap hidden" in owner.get("/app").content.decode()
        assert "data-cap" not in owner.get("/account/2fa/").content.decode()  # reads no bot
        call_command("invite", "member@example.com")
        member = Client()
        member.force_login(get_user_model().objects.get(email="member@example.com"))
        assert "data-cap" not in member.get("/app").content.decode()
    js = (BASE / "tickrweb" / "static" / "web" / "live.js").read_text()
    # Its own /status watch only when the page has none; its doc never reaches the page's render.
    assert "if (cap && !watches.some((w) => w.path === '/status'))" in js
    own = js.index("if (frame.watch === CAP) { paintCap(")
    assert own < js.index("options.render(docs, frame.watch)")
    # Cleared when the bot stops answering or the session ends.
    assert "const fallen = () => { down.hidden = false; paintCap(null); };" in js
    assert "drop();\n      paintCap(null);" in js


def test_the_menus_current_page_is_a_tint_without_an_edge_stripe():
    css = (BASE / "tickrweb" / "static" / "web" / "app.css").read_text()
    rules = [r for r in css.split("}") if ".navi[aria-current=page]" in r]
    assert rules and all("box-shadow" not in r and "border-left" not in r for r in rules)


def test_the_phone_tab_bar_marks_the_page_and_more_for_the_menus_pages():
    owner = _owner_client("en")
    for path in ("/app", "/app/bot", "/app/settings", "/app/apps"):
        tabs = owner.get(path).content.decode().split('<nav class="tabs"')[1].split("</nav>")[0]
        assert f'<a href="{path}" aria-current="page">' in tabs, path
        assert tabs.count('aria-current="page"') == 1, path
    for path in ("/app/broker", "/account/2fa/", "/account/sessions/", "/app/people"):
        tabs = owner.get(path).content.decode().split('<nav class="tabs"')[1].split("</nav>")[0]
        assert 'data-more aria-current="page">' in tabs, path
        assert tabs.count('aria-current="page"') == 1, path
    css = (BASE / "tickrweb" / "static" / "web" / "app.css").read_text()
    assert "html:not(.js) .tabs [data-more]{display:none}" in css  # More needs app.js


def test_broker_cards_show_three_steps_lit_from_the_bot_and_devices_get_tones():
    root = BASE / "tickrweb"
    page = (root / "templates/cabinet/broker.html").read_text()
    for step in ("step-key", "step-account", "step-trading"):
        assert f'data-e="{step}"' in page
    js = (root / "static/web/broker.js").read_text()
    # The steps light as a prefix; trading needs a working key, no removal under way, and typed
    # fields: paper, or real money with live trading on in the app.
    assert "const accountFound = keySaved && typeof account === 'string'" in js
    assert "const trading = accountFound && state === 'working' && !removing" in js
    assert "(env.real_money === false || (real && env.live_on === true))" in js
    # Each step also says done / not yet to a screen reader.
    assert page.count(' <span class="sr"></span></li>') == 3
    assert "&& typeof env.real_money === 'boolean');" in js
    assert 'data-k="step-done"' in page and 'data-k="step-todo"' in page
    assert "k('icon').dataset.tone = iconKey(d);" in (root / "static/web/devices.js").read_text()


def test_security_sums_up_how_the_account_is_protected():
    html = _owner_client("en").get("/account/2fa/").content.decode()
    hero = html.split('class="card shero')[1].split("</section>")[0]
    # One passkey, no authenticator app, no recovery codes: protected with a passkey, one mark lit.
    assert "Your account is protected with a passkey" in hero and "1 passkey" in hero
    assert "authenticator app off" in hero and "recovery code" not in hero
    assert hero.count('class="on"') == 1


def _security_hero(client):
    html = client.get("/account/2fa/").content.decode()
    return html.split('class="card shero')[1].split("</section>")[0]


def test_security_summary_is_well_protected_with_every_factor_and_amber_without_a_passkey():
    client = _owner_client("en")
    user = get_user_model().objects.get(email="owner@example.com")
    TOTP.activate(user, generate_totp_secret())
    RecoveryCodes.activate(user)
    hero = _security_hero(client)
    assert "Your account is well protected" in hero and "authenticator app on" in hero
    assert re.search(r"\d+ recovery codes left", hero)
    assert hero.count('class="on"') == 3 and not hero.startswith(" weak")
    # Without a passkey: amber, the passkey mark dark, the other two still lit.
    Authenticator.objects.filter(user=user, type=Authenticator.Type.WEBAUTHN).delete()
    hero = _security_hero(client)
    assert hero.startswith(" weak") and "Add a passkey to protect your account" in hero
    assert "0 passkeys" in hero and hero.count('class="on"') == 2


def test_security_summary_counts_in_spanish_plurals():
    client = _owner_client("es")
    user = get_user_model().objects.get(email="owner@example.com")
    Authenticator.objects.create(
        user=user, type=Authenticator.Type.WEBAUTHN, data={"name": "iPhone"}
    )
    TOTP.activate(user, generate_totp_secret())
    RecoveryCodes.activate(user)
    hero = _security_hero(client)
    assert "2 llaves de acceso" in hero and "Su cuenta está bien protegida" in hero
    assert re.search(r"Quedan \d+ códigos de recuperación", hero)


def _tiles(html):
    tiles = html.split('class="bstats ptiles"')[1].split("</div>\n</div>")[0]
    pairs = re.findall(r'<span class="lbl">([^<]+)</span><b class="num[^"]*">(\d+)</b>', tiles)
    return {label: int(n) for label, n in pairs}


def test_people_and_early_access_count_what_their_lists_hold():
    owner = _owner_client("en")
    users = get_user_model().objects
    emails = ("week@example.com", "old@example.com", "never1@example.com", "never2@example.com",
              "never3@example.com", "gone@example.com")
    for email in emails:
        call_command("invite", email)
    now = timezone.now()
    users.filter(email="week@example.com").update(last_login=now - timedelta(days=1))
    users.filter(email="old@example.com").update(
        last_login=now - timedelta(days=views.RECENT_DAYS + 1)
    )
    users.filter(email__startswith="never").update(last_login=None)
    users.filter(email="gone@example.com").update(is_active=False)
    html = owner.get("/app/people").content.decode()
    # Active: the owner and week (this week), old (before it), three never; gone is inactive.
    assert _tiles(html) == {
        "Accounts": 6, "Admins": 1, "Signed in this week": 2, "Never signed in": 3,
    }
    assert '<span class="av" aria-hidden="true">O</span>owner@example.com' in html
    for email in ("wait1@example.com", "wait2@example.com"):
        Subscriber.objects.create(email=email, lang="en", signed_up_at=now)
    for email in ("week@example.com", "old@example.com", "never1@example.com"):
        Subscriber.objects.create(email=email, lang="en", signed_up_at=now, confirmed_at=now)
    html = owner.get("/app/early-access").content.decode()
    # Eva confirmed without an account, two waiting, three with an account: 6 in all.
    assert _tiles(html) == {
        "Sign-ups": 6, "Confirmed, not invited yet": 1, "Waiting for confirmation": 2,
        "With an account": 3,
    }
    assert '<span class="av" aria-hidden="true">E</span>eva@example.com' in html



def test_a_member_without_a_bot_sees_the_setup_with_its_server_being_prepared():
    call_command("invite", "member@example.com")
    member = Client()
    member.force_login(get_user_model().objects.get(email="member@example.com"))
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = member.get("/app").content.decode()
    card = html.split("data-setup>")[1].split("</section>")[0]  # shown, without scripts
    assert "0 of 4" in card and card.count("<li ") == 4
    assert 'data-step="server" class="now" aria-current="step"' in card
    assert "Being prepared." in card
    assert "<a " not in card  # nothing to press before the server is there
    with override_settings(BOT_API_ORIGIN=""):
        assert "data-setup" not in member.get("/app").content.decode()


def test_the_setup_steps_follow_what_the_bot_says_until_it_has_started():
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = _owner_client("en").get("/app").content.decode()
    card = html.split("data-setup hidden>")[1].split("</section>")[0]
    assert re.findall(r'data-step="(\w+)"', card) == ["server", "webull", "phone", "start"]
    assert 'href="/app/broker"' in card and 'action="/app/apps/get"' in card
    js = (BASE / "tickrweb" / "static" / "web" / "overview.js").read_text()
    # A phone counts only when the bot says it gets the alerts; an unread registration is not yes.
    assert "phone: setup.alert_phone === true, start: false" in js
    # A refused key is not connected; a first key is once its account is picked.
    assert "(active.state === 'working' || active.state === 'checking') ? active : first" in js
    # The first start brings the hidden cards back with what is already read.
    # An unreadable answer (null) comes back too, with the card's own words for it.
    assert "if ('broker' in docs) fillBroker(docs.broker);" in js
    assert "if ('events' in docs) fillJournal(docs.events);" in js
    # One rule says which /broker answers are readable, for the card and for the setup.
    assert js.count("environmentsOf(") == 2 and js.count(".every(readableEnv)") == 1
    # A key without its last four has words of its own.
    assert 'data-bare="Paper trading, no real money."' in card
    assert ": line.dataset.bare" in js
    # No status before the first start is not a silent bot; without a setup it is.
    assert "return 'status' in docs && 'onboarding' in docs ? false : null;" in js
    css = (BASE / "tickrweb" / "static" / "web" / "app.css").read_text()
    # A bot that stops answering during the setup is said above the steps: only its banner is left
    # of the bot's own card, which stands before them.
    assert (".setting-up>:not([data-down]),.setting-up:has(>[data-down][hidden]){display:none}"
            in css)
    assert html.index("data-down") < html.index("data-setup hidden>")
    assert ".card[hidden]{display:none}" in css  # the cards outside the bot's box hide too


def _site_grant_on(settings):
    settings.SITE_GRANT_AUDIENCE = "https://tickr.bot/site"
    settings.SITE_GRANT_ISSUER = "https://api.tickr.bot/auth"
    settings.BOT_API_ORIGIN = "https://api.tickr.bot"


@pytest.mark.parametrize("language,title", [
    ("en", "Sign-in has moved to tickr.bot’s own sign-in"),
    ("es", "El inicio de sesión se ha trasladado al de tickr.bot"),
])
def test_while_sign_in_is_tickr_auths_security_keeps_only_the_controls_that_revoke(
        settings, language, title):
    # The old credentials still sign in to the apps, so what removes or changes one stays.
    _site_grant_on(settings)
    client = _owner_client(language)
    user = get_user_model().objects.get(email="owner@example.com")
    passkey = Authenticator.objects.get(user=user, type=Authenticator.Type.WEBAUTHN)
    TOTP.activate(user, generate_totp_secret())
    RecoveryCodes.activate(user)
    user.set_password("a long enough test password 1")
    user.save()
    client.force_login(user)
    html = client.get("/account/2fa/").content.decode()
    assert title in html
    for kept in (reverse("mfa_remove_webauthn", kwargs={"pk": passkey.pk}),
                 reverse("account_change_password"), reverse("mfa_deactivate_totp"),
                 reverse("mfa_generate_recovery_codes")):
        assert f'href="{kept}"' in html, kept
    for gone in ('class="card shero', reverse("mfa_add_webauthn")):
        assert gone not in html, gone


def test_while_sign_in_is_tickr_auths_nothing_offers_to_add_an_old_credential(settings):
    _site_grant_on(settings)
    client = _owner_client("en")
    user = get_user_model().objects.get(email="owner@example.com")
    Authenticator.objects.filter(user=user).delete()
    user.set_unusable_password()
    user.save()
    client.force_login(user)
    security = client.get("/account/2fa/").content.decode()
    for gone in (reverse("mfa_add_webauthn"), reverse("account_set_password"),
                 reverse("mfa_activate_totp"), "Available after you set up an authenticator app",
                 "you sign in with a passkey or an emailed code"):
        assert gone not in security, gone
    overview = client.get("/app").content.decode()
    assert "Add a passkey." not in overview
    assert reverse("mfa_add_webauthn") not in overview
    assert "None yet" not in overview
    # The pages that add one lead back to Security by address too.
    for page in (reverse("mfa_add_webauthn"), reverse("account_set_password"),
                 reverse("mfa_activate_totp")):
        answer = client.get(page)
        assert answer.status_code == 302 and answer["Location"] == reverse("mfa_index"), page


@pytest.mark.parametrize("audience,origin", [("", "https://api.tickr.bot"),
                                             ("https://tickr.bot/site", "")])
def test_without_the_whole_switch_security_and_overview_are_as_before(settings, audience, origin):
    settings.SITE_GRANT_AUDIENCE = audience
    settings.SITE_GRANT_ISSUER = "https://api.tickr.bot/auth"
    settings.BOT_API_ORIGIN = origin
    client = _owner_client("en")
    user = get_user_model().objects.get(email="owner@example.com")
    Authenticator.objects.filter(user=user).delete()
    user.set_unusable_password()
    user.save()
    client.force_login(user)
    security = client.get("/account/2fa/").content.decode()
    assert "Sign-in has moved" not in security
    assert "you sign in with a passkey or an emailed code" in security
    for offered in ('class="card shero', reverse("mfa_add_webauthn"),
                    reverse("account_set_password"), reverse("mfa_activate_totp")):
        assert offered in security, offered
    assert "Add a passkey." in client.get("/app").content.decode()
    assert client.get(reverse("mfa_activate_totp")).get("Location") != reverse("mfa_index")


def _with_read(client, end_in=3600, token="r.e.ad"):
    session = client.session
    session["tickr_auth_sub"] = "2"
    session["tickr_account_read"] = token
    session["tickr_account_read_exp"] = int(time.time()) + end_in
    session.save()
    return client


@pytest.mark.parametrize("language", ["en", "es"])
def test_with_an_account_read_security_is_tickr_auths_page(settings, language):
    _site_grant_on(settings)
    client = _with_read(_owner_client(language))
    html = client.get("/account/2fa/").content.decode()
    assert 'data-read="r.e.ad"' in html and 'data-bot-api="https://api.tickr.bot"' in html
    assert "web/security.js" in html and "web/tickrauth.js" in html and "web/qr.js" in html
    for action in ("passkey-register", "password-set", "totp-enroll"):
        assert f'data-act="{action}"' in html
    assert 'href="?old=1"' in html
    assert 'data-k="revocation_pending"' in html  # a sign-in right after a change: try shortly
    assert reverse("mfa_add_webauthn") not in html and 'class="card shero weak' not in html
    if language == "en":
        # Every change but adding a passkey is said to sign out the apps before its button.
        assert "Saving it signs out your apps and the bot’s web pages." in html
        assert "Confirming signs out your apps and the bot’s web pages." in html
        assert "Adding a passkey signs out nothing." in html


def test_security_is_the_old_page_without_a_read_with_old_or_with_the_switch_off(settings):
    _site_grant_on(settings)
    client = _owner_client("en")
    no_read = client.get("/account/2fa/").content.decode()
    assert "Sign-in has moved" in no_read and 'href="?signin=1"' in no_read
    _with_read(client, end_in=-1)
    assert "web/security.js" not in client.get("/account/2fa/").content.decode()  # expired
    _with_read(client)
    assert "Sign-in has moved" in client.get("/account/2fa/?old=1").content.decode()
    settings.SITE_GRANT_AUDIENCE = ""
    off = client.get("/account/2fa/").content.decode()
    assert "web/security.js" not in off and "Sign-in has moved" not in off


def test_the_notices_sign_in_opens_the_page_with_no_read(settings):
    _site_grant_on(settings)
    html = _owner_client("en").get("/account/2fa/?signin=1").content.decode()
    assert 'data-read=""' in html and "data-signin" in html
