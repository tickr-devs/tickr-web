"""The account tour on Overview (specs p-tour, p-tipctl, p-tourbar, p-demobar): eight tips over the
example day, one bar of controls, one Demo badge in the page header, and nothing of it shown
without the script."""

import pathlib
import re

import pytest
from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import Client
from django.urls import reverse

pytestmark = pytest.mark.django_db

STEPS = ["today", "positions", "journal", "model", "limits", "broker", "apps", "security"]


def _overview(language="en"):
    user = get_user_model().objects.create_user(username="m", email="member@example.com")
    client = Client()
    client.force_login(user)
    return client.get(reverse("cabinet"), HTTP_ACCEPT_LANGUAGE=language).content.decode()


def test_eight_tips_each_light_a_card_of_the_example_day_in_order():
    html = _overview()
    tips = re.findall(r'<li data-for="([a-z]+)">', html)
    assert tips == STEPS
    cards = re.findall(r'data-step="([a-z]+)"', html)
    assert sorted(cards) == sorted(STEPS)


def test_without_the_script_the_page_is_the_users_own():
    # The example day, the header badge, the bar, tip and scrim start hidden; tour.js shows them.
    html = _overview()
    for hook in ("data-demo", "data-demo-head", "data-tour", "data-tour-tip", "data-tour-scrim",
                 "data-tour-steps", "data-tour-toast"):
        tag = re.search(rf"<[a-z0-9]+ [^>]*\b{hook}(?![-\w])[^>]*>", html)
        assert tag and " hidden" in tag.group(0), hook
    assert "data-own" in html


def test_one_demo_badge_in_the_header_and_nothing_on_the_bar():
    html = _overview()
    head = re.search(r"<div class=\"ph\">.*?</div></div>", html, re.S).group(0)
    assert head.count('class="badge amber"') == 1 and "dpill" not in head
    assert 'aria-label="Demo data: an example day for the tour"' in head
    bar = re.search(r"<div class=\"tbar\".*?</div>\n<div class=\"ttoast\"", html, re.S).group(0)
    assert "dpill" not in bar and "badge" not in bar
    demo = html[html.index("data-demo hidden"):html.index("data-tour-steps")]
    assert "Demo</span>" not in demo


def test_the_example_day_has_no_controls_so_the_tour_sends_no_command():
    html = _overview()
    demo = html[html.index("data-demo hidden"):html.index("data-tour-steps")]
    assert "<a " not in demo and "<button" not in demo and "<form" not in demo


def test_ending_the_tour_is_a_hold_from_settings_and_is_immediate_for_a_screen_reader():
    html = _overview()
    end = re.search(r"<button [^>]*data-tour-end[^>]*>", html).group(0)
    assert f'data-hold="{settings.BUTTON_HOLD_MS["tour_end"]}"' in end
    assert 'data-confirm="none"' in end
    assert 'aria-label="End tour"' in end


def test_the_account_menu_replays_the_tour():
    assert f'href="{reverse("cabinet")}?tour=1"' in _overview()


@pytest.mark.parametrize("language,said", [
    ("en", "During the tour it reads Demo:"),
    ("es", "Durante la guía dice Demo:"),
])
def test_the_first_tip_says_the_data_is_an_example_in_both_languages(language, said):
    html = _overview(language)
    assert said in html
    assert ("Demo data" if language == "en" else "Datos de ejemplo") in html


def test_every_page_and_the_public_site_load_the_pull_to_refresh():
    # One pull with the ring everywhere: account pages, form pages (typed fields are kept by
    # refresh.js), the sign-in page and every page of the public site.
    from tests.test_site import _build

    user = get_user_model().objects.create_user(username="m", email="member@example.com")
    client = Client()
    client.force_login(user)
    pages = ("cabinet", "bot", "apps", "account_set_password", "mfa_index", "usersessions_list")
    for name in pages:
        html = client.get(reverse(name)).content.decode()
        assert "web/refresh.js" in html and "web/refresh.css" in html, name
    signin = Client().get(reverse("account_login")).content.decode()
    assert "web/refresh.js" in signin
    out = _build()
    static = pathlib.Path(settings.BASE_DIR) / "tickrweb" / "static" / "web"
    for name in ("refresh.js", "refresh.css"):
        assert (out / "assets" / name).read_bytes() == (static / name).read_bytes()
    for page in out.rglob("*.html"):
        text = page.read_text()
        assert re.search(r'src="/assets/refresh\.js\?v=[0-9a-f]{10}"', text), page
        assert re.search(r'href="/assets/refresh\.css\?v=[0-9a-f]{10}"', text), page


@pytest.mark.parametrize("language,mac,phone", [
    ("en", "tickr.bot for Mac", "tickr.bot for iPhone and iPad"),
    ("es", "tickr.bot para Mac", "tickr.bot para iPhone y iPad"),
])
def test_the_apps_carry_the_tickr_bot_name(language, mac, phone):
    user = get_user_model().objects.create_user(username="m", email="member@example.com")
    client = Client()
    client.force_login(user)
    for name in ("cabinet", "apps"):
        html = client.get(reverse(name), HTTP_ACCEPT_LANGUAGE=language).content.decode()
        assert mac in html and phone in html and "Tickr " not in html, name


def test_where_the_page_reads_the_bot_the_tour_is_once_per_account():
    js = (pathlib.Path(settings.BASE_DIR) / "tickrweb/static/web/tour.js").read_text()
    # It waits for the account's mark; the browser flag only carries an old "seen" over, once.
    assert "document.addEventListener('tickr:tour-mark', (e) => {" in js
    listener = js[js.index("addEventListener('tickr:tour-mark'"):js.index("{ once: true }")]
    # The flag is read and cleared on the first readable mark, before a set mark returns.
    assert listener.index("forget();") < listener.index("if (e.detail.seen) return;")
    assert "const carried = flag() === true;" in listener and "if (carried) markSeen();" in listener
    # Unreadable storage is not "seen": the account's mark decides.
    assert "catch (e) { return null; }" in js
    # On such a page the flag is cleared, never written, and the account's mark is set instead.
    begin = js.index("if (perAccount) {")
    per_account = js[begin:js.index("return;", begin)]
    assert "forget();" in per_account and "setItem" not in per_account
    assert "localStorage.removeItem(SEEN_KEY)" in js
    assert "new Event('tickr:tour-seen')" in per_account
