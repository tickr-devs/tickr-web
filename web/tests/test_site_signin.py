"""/login: the sign-in through tickr-auth while the site grant is on (views.login_page)."""

import pathlib
import re

import pytest
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import Client, override_settings

pytestmark = pytest.mark.django_db

ON = {
    "SITE_GRANT_AUDIENCE": "https://tickr.bot/site",
    "SITE_GRANT_ISSUER": "https://api.tickr.bot/auth",
    "BOT_API_ORIGIN": "https://api.tickr.bot",
}


@override_settings(**ON)
def test_on_the_page_signs_in_at_tickr_auth():
    r = Client().get("/login?next=/app/bot")
    html = r.content.decode()
    assert r.status_code == 200
    assert 'data-bot-api="https://api.tickr.bot"' in html
    assert 'data-next="/app/bot"' in html
    assert "web/signin.js" in html
    assert "Sign in with passkey" in html
    assert "Email me a sign-in code" not in html
    assert 'data-csrf="' in html and "csrftoken" in r.cookies


@override_settings(**ON)
def test_on_a_signed_in_person_goes_to_the_overview():
    call_command("invite", "anna@example.com")
    c = Client()
    c.force_login(get_user_model().objects.get(email="anna@example.com"))
    r = c.get("/login")
    assert r.status_code == 302 and r["Location"] == "/app"


@override_settings(**ON)
def test_on_the_page_takes_no_form_post():
    assert Client().post("/login", {"login": "a@example.com", "password": "x"}).status_code == 405


@pytest.mark.parametrize("off", [{"SITE_GRANT_AUDIENCE": ""}, {"BOT_API_ORIGIN": ""}])
def test_off_it_is_allauths_sign_in(off):
    with override_settings(**{**ON, **off}):
        html = Client().get("/login").content.decode()
    assert "web/signin.js" not in html
    assert 'name="login"' in html


@override_settings(**ON)
@pytest.mark.parametrize(
    "nxt", ["/\\evil.example", "/%09/evil.example", "//evil.example", "https://evil.example"]
)
def test_on_a_next_off_this_site_is_dropped(nxt):
    html = Client().get(f"/login?next={nxt}").content.decode()
    assert 'data-next=""' in html


@override_settings(**ON)
def test_on_a_next_on_this_site_is_kept():
    html = Client().get("/login?next=/app/bot%3Fx%3D1").content.decode()
    assert 'data-next="/app/bot?x=1"' in html


@override_settings(**ON)
def test_on_allauths_sign_in_page_only_leads_to_login():
    r = Client().get("/account/login/?next=/app/bot")
    assert r.status_code == 302 and r["Location"] == "/login?next=%2Fapp%2Fbot"
    call_command("invite", "anna@example.com")
    anna = get_user_model().objects.get(email="anna@example.com")
    anna.set_password("correct horse battery staple")
    anna.save()
    c = Client()
    r = c.post(
        "/account/login/",
        {"login": "anna@example.com", "password": "correct horse battery staple"},
    )
    assert r.status_code == 302 and r["Location"] == "/login"
    assert "_auth_user_id" not in c.session


def test_off_allauths_sign_in_page_is_served():
    assert 'name="login"' in Client().get("/account/login/").content.decode()


@override_settings(**ON)
def test_a_signed_in_person_sent_to_finish_a_setup_gets_the_page():
    # web/live.js sends a person whose bot sign-in answered a setup to /login?setup=1.
    call_command("invite", "anna@example.com")
    c = Client()
    c.force_login(get_user_model().objects.get(email="anna@example.com"))
    r = c.get("/login?setup=1")
    assert r.status_code == 200 and "data-passkey" in r.content.decode()
    static = pathlib.Path(settings.BASE_DIR) / "tickrweb/static/web"
    live = (static / "live.js").read_text()
    overview = c.get("/app").content.decode()
    assert '<html lang="en" data-setup-at="/login?setup=1">' in overview
    # [data-setup] is the Overview's setup card alone (web/overview.js finds it by that).
    assert not re.search(r"<[a-z]+ [^>]*data-setup[ =>]", overview.split("<body", 1)[0])
    assert "if (at) { window.location.assign(at); return; }" in live
    assert "failed('err-refused');" in live[live.index("done.setup"):]
    assert live.index("done.setup") < live.index("grant: done.grant")
    signin = (static / "signin.js").read_text()
    assert "has('setup')) banner.show('setup');" in signin


@override_settings(SITE_GRANT_AUDIENCE="", BOT_API_ORIGIN="https://api.tickr.bot")
def test_with_the_site_grant_off_the_bot_sign_in_card_has_no_setup_page():
    # /login is allauth's then, which sends a signed-in person back to /app: no redirect loop.
    call_command("invite", "owner@example.com", "--superuser")
    c = Client()
    c.force_login(get_user_model().objects.get(email="owner@example.com"))
    html = c.get("/app").content.decode()
    assert "data-bot-api=" in html and "data-setup-at=" not in html


@override_settings(**ON)
def test_with_the_site_grant_on_the_first_data_setup_is_the_overviews_setup_card():
    call_command("invite", "owner@example.com", "--superuser")
    c = Client()
    c.force_login(get_user_model().objects.get(email="owner@example.com"))
    html = c.get("/app").content.decode()
    first = re.search(r"<([a-z]+) [^>]*\bdata-setup(?=[ =>])[^>]*>", html)
    assert first and first.group(1) == "section" and "card setup" in first.group(0)
