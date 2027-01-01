"""An invite's page and the setup after the first passkey (views.welcome, account/_setup.html)."""

import re

import pytest
from django.test import Client, override_settings

pytestmark = pytest.mark.django_db

ON = {
    "SITE_GRANT_AUDIENCE": "https://tickr.bot/site",
    "SITE_GRANT_ISSUER": "https://api.tickr.bot/auth",
    "BOT_API_ORIGIN": "https://api.tickr.bot",
}


def _words(html):
    body = re.search(r"<template data-words>(.*?)</template>", html, re.S).group(1)
    return {k: [t, x] for k, t, x in re.findall(
        r'<p data-k="(\w+)"><b>(.*?)</b><span>(.*?)</span></p>', body, re.S)}


@override_settings(**ON)
def test_on_the_invite_page_sends_no_referrer_and_runs_the_setup():
    r = Client().get("/account/welcome")
    html = r.content.decode()
    assert r.status_code == 200
    assert r["Referrer-Policy"] == "no-referrer"
    assert '<meta name="referrer" content="no-referrer">' in html
    assert 'data-bot-api="https://api.tickr.bot"' in html
    for script in ("web/tickrauth.js", "web/qr.js", "web/setup.js", "web/welcome.js"):
        assert script in html
    for part in ('data-part="password"', 'data-part="totp"', 'data-part="done"',
                 'data-part="again"'):
        assert part in html
    assert 'minlength="15"' in html


@override_settings(**ON)
def test_on_the_pages_words_carry_every_setup_reason():
    keys = {"mismatch", "password_length", "password_breached", "password_invalid", "code_refused",
            "setupgone", "busy", "down", "cancel", "refused", "signin_cancel"}
    for page in ("/account/welcome", "/login"):
        words = _words(Client().get(page).content.decode())
        assert keys <= set(words), page
        assert all(len(v) == 2 and all(v) for v in words.values()), page


@override_settings(**ON)
def test_on_the_sign_in_page_carries_the_setup_for_an_unfinished_account():
    html = Client().get("/login").content.decode()
    assert 'data-part="totp"' in html and "web/setup.js" in html
    assert html.count("data-signin") == 3


@override_settings(**ON)
def test_the_invite_page_takes_no_post():
    assert Client().post("/account/welcome").status_code == 405


@pytest.mark.parametrize("off", [{"SITE_GRANT_AUDIENCE": ""}, {"BOT_API_ORIGIN": ""}])
def test_off_there_is_no_invite_page(off):
    with override_settings(**{**ON, **off}):
        assert Client().get("/account/welcome").status_code == 404
