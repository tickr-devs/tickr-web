"""The ways back in through tickr-auth (views.auth_page): reset, recovery and their help pages."""

import pytest
from django.conf import settings
from django.test import Client, override_settings

pytestmark = pytest.mark.django_db

ON = {
    "SITE_GRANT_AUDIENCE": "https://tickr.bot/site",
    "SITE_GRANT_ISSUER": "https://api.tickr.bot/auth",
    "BOT_API_ORIGIN": "https://api.tickr.bot",
}
PAGES = ["help", "forgot", "reset", "noauth", "recover", "recover/cancel", "recover/setup"]


@override_settings(**ON)
@pytest.mark.parametrize("page", PAGES)
def test_on_each_page_answers_with_no_referrer(page):
    r = Client().get(f"/account/{page}")
    assert r.status_code == 200 and r["Referrer-Policy"] == "no-referrer"


@override_settings(**ON)
@pytest.mark.parametrize("page", PAGES)
def test_each_page_takes_no_post(page):
    assert Client().post(f"/account/{page}").status_code == 405


@pytest.mark.parametrize("page", PAGES)
def test_off_there_are_no_pages(page):
    assert Client().get(f"/account/{page}").status_code == 404


@override_settings(**ON)
def test_the_link_pages_run_the_script_and_ask_tickr_auth_only_where_it_lists_the_way():
    for page, method in (("forgot", "password_reset"), ("recover", "account_recovery")):
        html = Client().get(f"/account/{page}").content.decode()
        assert "web/recovery.js" in html and f'data-method="{method}"' in html
    for page in ("reset", "recover/cancel"):
        assert "web/recovery.js" in Client().get(f"/account/{page}").content.decode()


@override_settings(**ON)
def test_the_setup_link_creates_the_passkey_through_the_recovery_routes():
    html = Client().get("/account/recover/setup").content.decode()
    assert 'data-start="/recovery/setup/start"' in html
    assert 'data-finish="/recovery/setup/finish"' in html
    assert 'data-field="setup"' in html and 'data-refused="recovery_refused"' in html
    assert "Set up your account again" in html
    # A recovery has no invite: no step names one as the source of the address.
    assert "From your invite" not in html and "check your invite" not in html
    invite = Client().get("/account/welcome").content.decode()
    assert 'data-start="/invite/register/start"' in invite and 'data-field="invite"' in invite


@override_settings(**ON)
def test_the_sign_in_page_links_the_ways_back():
    html = Client().get("/login").content.decode()
    assert 'href="/account/help"' in html and 'href="/account/noauth"' in html
    assert 'data-method="password_reset" hidden' in html and 'href="/account/forgot"' in html


def test_a_failure_without_a_refusal_code_never_reads_as_a_spent_link():
    # A proxy's error page has no JSON body, so its code is null: only a named refusal is "gone".
    with open(settings.BASE_DIR / "tickrweb" / "static" / "web" / "recovery.js") as f:
        script = f.read()
    assert "refused && e.code === refused" in script and "fail(e, null)" not in script


@override_settings(**ON)
def test_the_start_link_has_its_own_working_and_retry_states():
    html = Client().get("/account/recover").content.decode()
    assert 'data-state="working"' in html and 'data-state="retry"' in html and "data-retry" in html
