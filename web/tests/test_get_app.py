"""Get the app: the TestFlight link goes to the signed-in person's own address, once by itself."""

import re

import pytest
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.management import call_command
from django.test import Client, override_settings

from tests.test_mail import _check_design, _html

pytestmark = pytest.mark.django_db

LINK = "https://testflight.apple.com/join/AbCd1234"
PAGE = "/app/apps/get"


@pytest.fixture
def member():
    call_command("invite", "member@example.com")
    client = Client()
    client.force_login(get_user_model().objects.get(email="member@example.com"))
    mail.outbox.clear()
    return client


def test_get_the_app_mails_the_link_once_to_the_persons_own_address(member):
    with override_settings(TESTFLIGHT_URL=LINK):
        page = member.post(PAGE, {"email": "other@example.com"}, follow=True).content.decode()
        [message] = mail.outbox
        assert message.to == ["member@example.com"] and LINK in message.body
        html = _html(message)
        _check_design(html)
        assert f'href="{LINK}"' in html
        assert "We sent it to <b>member@example.com</b>" in page
        assert "Send the invitation again" in page
        member.post(PAGE)  # "Get the app" pressed again: the page only
        assert len(mail.outbox) == 1


def test_again_waits_a_few_minutes(member):
    with override_settings(TESTFLIGHT_URL=LINK):
        member.post(PAGE)
        page = member.post(PAGE, {"again": "1"}, follow=True).content.decode()
        assert len(mail.outbox) == 1 and "It was sent a moment ago." in page
        with override_settings(APP_INVITE_RESEND_SECONDS=0):
            page = member.post(PAGE, {"again": "1"}, follow=True).content.decode()
        assert len(mail.outbox) == 2 and "Invitation sent." in page


def test_a_mail_that_failed_is_said_and_not_called_sent(member, monkeypatch, caplog):
    def refuse(*args, **kwargs):
        raise OSError("mail server gone: member@example.com")

    monkeypatch.setattr("django.core.mail.EmailMultiAlternatives.send", refuse)
    with override_settings(TESTFLIGHT_URL=LINK):
        page = member.post(PAGE, follow=True).content.decode()
    assert "The invitation could not be sent." in page and "We sent it to" not in page
    assert "app invitation not sent: OSError" in caplog.text
    assert "member@example.com" not in caplog.text


def test_without_a_link_nothing_is_sent_and_the_page_says_so(member):
    page = member.post(PAGE, {"again": "1"}, follow=True).content.decode()
    assert mail.outbox == [] and "It is not ready yet." in page
    assert "Send the invitation" not in page


def test_the_page_needs_a_sign_in_and_belongs_to_apps(member):
    assert Client().get(PAGE).status_code == 302 and Client().post(PAGE).status_code == 302
    page = member.get(PAGE).content.decode()
    assert re.search(r'href="/app/apps"[^>]*aria-current="page"', page)
    assert mail.outbox == []  # opening the page sends nothing
