"""The account tour on Overview (specs p-tour, p-tipctl, p-tourbar): eight tips over the example
day, one bar of controls, the Demo data pill, and nothing of it shown without the script."""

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
    # The example day, the bar (with the pill), tip and scrim start hidden; tour.js shows them.
    html = _overview()
    for hook in ("data-demo", "data-tour", "data-tour-tip", "data-tour-scrim",
                 "data-tour-steps", "data-tour-toast"):
        tag = re.search(rf"<[a-z0-9]+ [^>]*\b{hook}(?![-\w])[^>]*>", html)
        assert tag and " hidden" in tag.group(0), hook
    assert "data-own" in html


def test_the_example_day_has_no_controls_so_the_tour_sends_nothing():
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


def test_only_read_only_pages_load_the_pull_to_refresh():
    # A pull swaps the page's content, so pages with typed fields or scripts bound at load
    # (security, password, passkeys, sessions) never load it, nor does the sign-in page.
    user = get_user_model().objects.create_user(username="m", email="member@example.com")
    client = Client()
    client.force_login(user)
    for name in ("cabinet", "bot", "apps"):
        assert "web/refresh.js" in client.get(reverse(name)).content.decode(), name
    for name in ("account_set_password", "mfa_index", "usersessions_list"):
        response = client.get(reverse(name))
        assert response.status_code == 200, name
        assert "web/refresh.js" not in response.content.decode(), name
    signin = Client().get(reverse("account_login")).content.decode()
    assert "web/refresh.js" not in signin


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
