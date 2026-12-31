"""People through tickr-auth (tickrweb/members.py): the site's part after the owner's change."""

import json

import pytest
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.management import call_command
from django.test import Client, override_settings

pytestmark = pytest.mark.django_db

ON = {
    "SITE_GRANT_AUDIENCE": "https://tickr.bot/site",
    "SITE_GRANT_ISSUER": "https://api.tickr.bot/auth",
    "BOT_API_ORIGIN": "https://api.tickr.bot",
}
STRONG = {"method": "tickr-auth"}
TOKEN = "k7Qm2xYz_Abc-def0123456789"


def _account(email, *flags):
    call_command("invite", email, *flags)
    mail.outbox.clear()
    return get_user_model().objects.get(email=email)


def _client(user):
    client = Client()
    client.force_login(user)
    session = client.session
    session["account_authentication_methods_user"] = str(user.pk)
    session["account_authentication_methods"] = [{"at": 0, **STRONG}]
    session.save()
    return client


def _post(client, url, body):
    return client.post(url, json.dumps(body), content_type="application/json")


@pytest.fixture
def owner():
    return _account("owner@example.com", "--superuser")


@override_settings(**ON)
def test_invite_makes_the_account_and_mails_the_link_with_the_token_in_the_fragment(owner):
    r = _post(_client(owner), "/app/people/invite",
              {"email": "Anna@Example.com", "invite": TOKEN, "lang": "es"})
    assert r.status_code == 204
    anna = get_user_model().objects.get(email="anna@example.com")
    assert anna.is_active and not anna.has_usable_password()
    [message] = mail.outbox
    assert message.to == ["anna@example.com"]
    assert f"/account/welcome#{TOKEN}" in message.body
    assert message.subject == "Está invitado a tickr.bot"


@override_settings(**ON)
def test_invite_brings_back_a_removed_person(owner):
    anna = _account("anna@example.com")
    anna.is_active = False
    anna.save()
    assert _post(_client(owner), "/app/people/invite",
                 {"email": "anna@example.com", "invite": TOKEN}).status_code == 204
    anna.refresh_from_db()
    assert anna.is_active


@override_settings(**ON)
@pytest.mark.parametrize("body", [{"email": "anna@example.com"}, {"email": "nope", "invite": TOKEN},
                                  {"email": "anna@example.com", "invite": "short"}, []])
def test_invite_refuses_a_bad_body(owner, body):
    r = _post(_client(owner), "/app/people/invite", body)
    assert r.status_code == 400 and r.json() == {"error": "bad_request"}
    assert not mail.outbox


@override_settings(**ON)
def test_remove_closes_the_account_and_ends_its_sessions(owner):
    anna = _account("anna@example.com")
    member = _client(anna)
    assert member.get("/app").status_code == 200
    assert _post(_client(owner), f"/app/people/{anna.pk}/remove", {}).status_code == 204
    anna.refresh_from_db()
    assert not anna.is_active
    assert member.get("/app").status_code == 302


@override_settings(**ON)
def test_invite_again_ends_the_sessions_and_mails_a_new_link(owner):
    anna = _account("anna@example.com")
    member = _client(anna)
    assert member.get("/app").status_code == 200
    r = _post(_client(owner), f"/app/people/{anna.pk}/invite-again", {"invite": TOKEN})
    assert r.status_code == 204
    assert member.get("/app").status_code == 302
    [message] = mail.outbox
    assert f"/account/welcome#{TOKEN}" in message.body


@override_settings(**ON)
def test_nobody_removes_themselves(owner):
    r = _post(_client(owner), f"/app/people/{owner.pk}/remove", {})
    assert r.status_code == 409 and r.json() == {"error": "is_you"}


@override_settings(**ON)
def test_a_member_cannot_call_them():
    anna = _account("anna@example.com")
    assert _post(_client(anna), "/app/people/invite",
                 {"email": "max@example.com", "invite": TOKEN}).status_code == 403


@override_settings(**ON)
def test_the_people_page_runs_the_changes_through_tickr_auth(owner):
    removed = _account("max@example.com")
    removed.is_active = False
    removed.save()
    html = _client(owner).get("/app/people").content.decode()
    assert "web/members.js" in html and 'data-invite="/app/people/invite"' in html
    assert f'data-url="/app/people/{removed.pk}/invite-again"' in html
    assert f'data-url="/app/people/{removed.pk}/remove"' not in html
    assert "Removed" in html


@override_settings(**ON)
def test_early_access_invites_only_through_tickr_auth(owner):
    client = _client(owner)
    assert "web/members.js" in client.get("/app/early-access").content.decode()
    assert client.post("/app/early-access", {"invite": ["1"]}).status_code == 405


def test_off_the_routes_answer_404(owner):
    client = _client(owner)
    r = _post(client, "/app/people/invite", {"email": "a@example.com", "invite": TOKEN})
    assert r.status_code == 404
    assert "web/members.js" not in client.get("/app/people").content.decode()
