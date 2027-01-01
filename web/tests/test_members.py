"""People through tickr-auth (tickrweb/members.py): the site's part after the owner's change."""

import hashlib
import json
import re
import time
from pathlib import Path

import jwt
import pytest
from allauth.account.models import EmailAddress
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.management import call_command
from django.test import Client
from django.utils import timezone

from tickrweb import sitegrant

BASE = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.django_db

AUD = "https://tickr.bot/site"
ISS = "https://api.tickr.bot/auth"
STRONG = {"method": "tickr-auth"}
TOKEN = "k7Qm2xYz_Abc-def0123456789"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER = rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture(autouse=True)
def on(tmp_path, settings):
    path = tmp_path / "tickr-auth.pem"
    path.write_bytes(KEY.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))
    settings.SITE_GRANT_AUDIENCE = AUD
    settings.SITE_GRANT_ISSUER = ISS
    settings.SITE_GRANT_KEY_FILE = path
    settings.BOT_API_ORIGIN = "https://api.tickr.bot"
    sitegrant._key.cache_clear()
    yield settings
    sitegrant._key.cache_clear()


def receipt(change, email, invite=None, by="owner@example.com", key=KEY, **extra):
    now = int(time.time())
    claims = {"iss": ISS, "aud": AUD, "sub": "2", "email": email, "by": by, "change": change,
              "token_use": sitegrant.RECEIPT_USE, "iat": now, "exp": now + 60,
              "jti": f"r{time.time_ns()}"}
    if invite is not None:
        claims["invite_sha256"] = hashlib.sha256(invite.encode()).hexdigest()
    claims.update(extra)
    return jwt.encode(claims, key, algorithm="RS256", headers={"typ": sitegrant.RECEIPT_TYPE})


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


def _invite(client, email, **extra):
    body = {"email": email, "invite": TOKEN,
            "receipt": receipt("invite", email.strip().lower(), TOKEN), **extra}
    return _post(client, "/app/people/invite", body)


def _again(client, person, **extra):
    body = {"invite": TOKEN, "receipt": receipt("invite-again", person.email, TOKEN), **extra}
    return _post(client, f"/app/people/{person.pk}/invite-again", body)


def _remove(client, person):
    return _post(client, f"/app/people/{person.pk}/remove",
                 {"receipt": receipt("remove", person.email)})


@pytest.fixture
def owner():
    return _account("owner@example.com", "--superuser")


def test_invite_makes_the_account_and_mails_the_link_with_the_token_in_the_fragment(owner):
    assert _invite(_client(owner), "Anna@Example.com", lang="es").status_code == 204
    anna = get_user_model().objects.get(email="anna@example.com")
    assert anna.is_active and not anna.has_usable_password()
    [message] = mail.outbox
    assert message.to == ["anna@example.com"]
    assert f"/account/welcome#{TOKEN}" in message.body
    assert message.subject == "Está invitado a tickr.bot"


def test_invite_brings_back_a_removed_person_as_not_yet_set_up(owner):
    anna = _account("anna@example.com")
    _client(anna)
    get_user_model().objects.filter(pk=anna.pk).update(is_active=False, last_login=timezone.now())
    assert _invite(_client(owner), "anna@example.com").status_code == 204
    anna.refresh_from_db()
    assert anna.is_active and anna.last_login is None


@pytest.mark.parametrize("body", [
    {"email": "anna@example.com"}, {"email": "nope", "invite": TOKEN},
    {"email": "a@b..c", "invite": TOKEN}, {"email": "a" * 140 + "@example.com", "invite": TOKEN},
    {"email": "anna@example.com", "invite": "short"},
    {"email": "anna@example.com", "invite": TOKEN, "lang": "fr"},
    {"email": "anna@example.com", "invite": TOKEN, "lang": 5},
    {"email": "anna@example.com", "invite": TOKEN, "lang": []}, []])
def test_invite_refuses_a_bad_body(owner, body):
    r = _post(_client(owner), "/app/people/invite", body)
    assert r.status_code == 400 and r.json() == {"error": "bad_request"}
    assert not mail.outbox and not EmailAddress.objects.filter(email="anna@example.com").exists()


@pytest.mark.parametrize("bad, code", [
    (None, "receipt_malformed"),
    (receipt("invite", "anna@example.com", TOKEN, key=OTHER), "receipt_invalid"),
    (receipt("remove", "anna@example.com"), "receipt_wrong_change"),
    (receipt("invite", "max@example.com", TOKEN), "receipt_wrong_change"),
    (receipt("invite", "anna@example.com", "another-token-0123456"), "receipt_wrong_change"),
    (receipt("invite", "anna@example.com", TOKEN, by="max@example.com"), "receipt_wrong_change"),
    (receipt("invite", "anna@example.com", TOKEN, token_use="site-session"), "receipt_wrong_type"),
])
def test_nothing_changes_here_without_tickr_auths_receipt_for_that_change(owner, bad, code):
    body = {"email": "anna@example.com", "invite": TOKEN}
    if bad is not None:
        body["receipt"] = bad
    r = _post(_client(owner), "/app/people/invite", body)
    assert r.json() == {"error": code} and r.status_code in (400, 401, 403)
    assert not mail.outbox and not EmailAddress.objects.filter(email="anna@example.com").exists()


def test_an_invite_made_again_at_tickr_auth_opens_the_account_here(owner):
    body = {"email": "anna@example.com", "invite": TOKEN,
            "receipt": receipt("invite-again", "anna@example.com", TOKEN)}
    assert _post(_client(owner), "/app/people/invite", body).status_code == 204
    assert get_user_model().objects.get(email="anna@example.com").is_active


def test_a_receipt_is_used_once(owner):
    client = _client(owner)
    body = {"email": "anna@example.com", "invite": TOKEN,
            "receipt": receipt("invite", "anna@example.com", TOKEN)}
    assert _post(client, "/app/people/invite", body).status_code == 204
    r = _post(client, "/app/people/invite", body)
    assert r.json() == {"error": "receipt_used"}
    assert len(mail.outbox) == 1


def test_a_direct_remove_or_invite_again_without_a_receipt_changes_nothing(owner):
    anna = _account("anna@example.com")
    member = _client(anna)
    client = _client(owner)
    assert _post(client, f"/app/people/{anna.pk}/remove", {}).status_code == 400
    assert _post(client, f"/app/people/{anna.pk}/invite-again",
                 {"invite": TOKEN}).status_code == 400
    anna.refresh_from_db()
    assert anna.is_active and member.get("/app").status_code == 200 and not mail.outbox


def test_an_unverified_copy_of_the_address_neither_blocks_the_invite_nor_is_reopened(owner):
    max_ = _account("max@example.com")
    EmailAddress.objects.create(user=max_, email="eve@example.com", verified=False)
    max_.is_active = False
    max_.save()
    assert _invite(_client(owner), "eve@example.com").status_code == 204
    eve = EmailAddress.objects.get(email="eve@example.com", verified=True).user
    assert eve != max_ and eve.is_active
    max_.refresh_from_db()
    assert not max_.is_active


def test_remove_closes_the_account_and_ends_its_sessions(owner):
    anna = _account("anna@example.com")
    member = _client(anna)
    assert member.get("/app").status_code == 200
    assert _remove(_client(owner), anna).status_code == 204
    anna.refresh_from_db()
    assert not anna.is_active
    assert member.get("/app").status_code == 302


def test_a_removed_admin_loses_the_role_and_comes_back_a_member(
        owner, django_capture_on_commit_callbacks):
    anna = _account("anna@example.com", "--superuser")
    client = _client(owner)
    with django_capture_on_commit_callbacks(execute=True):
        assert _remove(client, anna).status_code == 204
    anna.refresh_from_db()
    assert not anna.is_active and not anna.is_staff and not anna.is_superuser
    assert any("anna@example.com" in m.body for m in mail.outbox)  # the admins' notice
    assert _invite(client, "anna@example.com").status_code == 204
    anna.refresh_from_db()
    assert anna.is_active and not anna.is_staff and not anna.is_superuser


def test_invite_again_ends_the_sessions_and_mails_a_new_link(owner):
    anna = _account("anna@example.com")
    member = _client(anna)
    assert member.get("/app").status_code == 200
    assert _again(_client(owner), anna).status_code == 204
    assert member.get("/app").status_code == 302
    [message] = mail.outbox
    assert f"/account/welcome#{TOKEN}" in message.body
    html = _client(owner).get("/app/people").content.decode()
    assert "Invite sent" in html


def test_invite_again_refuses_an_unknown_language(owner):
    anna = _account("anna@example.com")
    r = _again(_client(owner), anna, lang="fr")
    assert r.status_code == 400 and r.json() == {"error": "bad_request"} and not mail.outbox


def test_an_unknown_person_is_not_found_as_json(owner):
    client = _client(owner)
    for url in ("/app/people/9999/remove", "/app/people/9999/invite-again"):
        r = _post(client, url, {"invite": TOKEN})
        assert r.status_code == 404 and r.json() == {"error": "not_found"}


def test_nobody_removes_or_invites_themselves_again(owner):
    client = _client(owner)
    for url in (f"/app/people/{owner.pk}/remove", f"/app/people/{owner.pk}/invite-again"):
        r = _post(client, url, {"invite": TOKEN})
        assert r.status_code == 409 and r.json() == {"error": "is_you"}


def test_a_mail_that_fails_answers_mail_failed(owner, on):
    on.EMAIL_BACKEND = "tests.test_members.Failing"
    r = _invite(_client(owner), "anna@example.com")
    assert r.status_code == 502 and r.json() == {"error": "mail_failed"}


class Failing:
    def __init__(self, *args, **kwargs):
        pass

    def send_messages(self, messages):
        raise OSError("refused")


def test_a_member_cannot_call_them():
    anna = _account("anna@example.com")
    assert _invite(_client(anna), "max@example.com").status_code == 403


def test_the_people_page_runs_the_changes_through_tickr_auth(owner):
    removed = _account("max@example.com")
    removed.is_active = False
    removed.save()
    html = _client(owner).get("/app/people").content.decode()
    assert "web/members.js" in html and 'data-invite="/app/people/invite"' in html
    assert f'data-url="/app/people/{removed.pk}/invite-again"' in html
    assert f'data-url="/app/people/{removed.pk}/remove"' not in html
    assert "Removed" in html
    assert f'id="{removed.pk}-member-again"' in html
    assert 'data-page="people"' in html and '<tr data-email="max@example.com">' in html


def test_remove_says_what_happens_with_and_without_a_bot_and_has_its_steps(owner):
    anna, max_ = _account("anna@example.com"), _account("max@example.com")
    get_user_model().objects.filter(pk=anna.pk).update(last_login=timezone.now())
    # Invite again resets last_login, so "never signed in" says nothing of a bot.
    get_user_model().objects.filter(pk=max_.pk).update(last_login=None)
    gone = _account("gone@example.com")
    get_user_model().objects.filter(pk=gone.pk).update(is_active=False)
    html = _client(owner).get("/app/people").content.decode()

    def card(person):
        return html.split(f'data-person="{person.pk}"')[1].split("</section>")[0]

    for person in (anna, max_):
        assert "If they have a bot, it stops buying at once" in card(person)
        steps = card(person).split("data-removing")[1]
        assert f'data-url="/app/people/{person.pk}/remove" hidden' in steps
        assert [s.split('"')[0] for s in steps.split('data-step="')[1:]] == [
            "waiting", "closing_positions", "deleting_key", "closed"]  # tickr-auth's states
        assert "on the site, when you next open this page" in steps
    assert "data-removing" not in card(gone)  # named, so the script drops a token left for them
    assert f'data-person="{owner.pk}"' not in html
    for word in ("has_bot", "removal_under_way", "watch_ended", "unreadable"):
        assert f'data-k="{word}"' in html


def test_the_script_follows_a_removal_to_its_receipt_and_guesses_nothing():
    js = (BASE / "tickrweb" / "static" / "web" / "members.js").read_text()
    # The token is in this browser only, and goes at the end, on a refusal and after the removal.
    assert "`tickr-removal-${card.dataset.person}`" in js and js.count("localStorage.") == 3
    assert "sessionStorage" not in js and js.count("forget(card);") == 3
    assert "if (failed.status === 401) forget(card);" in js
    assert "if (!card.querySelector('[data-removing]')) { forget(card); return; }" in js
    # Both answers are checked before anything is shown, kept or sent on.
    assert "answer('remove', await A.call(api, '/member/removal', { watch: token }))" in js
    assert "const made = answer(kind, done);" in js and "receipt: done.receipt" not in js
    assert "throw failure(0, 'unreadable');" in js
    # A removal that only started never reaches the site; its end does, with the receipt.
    change = js[js.index("const change = async"):js.index("const say = ")]
    assert change.index("return false;") < change.index("await site(url, body);")
    look = js[js.index("const look = async"):js.index("const change = async")]
    assert "{ receipt: told.receipt }" in look
    # It ends only while no other change runs, and lets none start before it is done.
    assert look.index("if (running || ") < look.index("busy(true);") < look.index("await site(")
    # One watcher per card, checked again after the answer; only no answer is asked again.
    assert look.count("if (watching.get(card) !== token) return;") == 2
    assert "e.status === 429 || e.status >= 500" in js
    # A look takes down only its own banner, and shows one only where no other stands.
    assert "if (says === card) quiet();" in look and "says === null" in look
    assert "banner." not in look and js.count("banner.hide()") == 1
    assert "new CustomEvent('b-reset'" in js[:js.index("const look = async")]


def test_early_access_invites_only_through_tickr_auth(owner):
    client = _client(owner)
    assert "web/members.js" in client.get("/app/early-access").content.decode()
    assert client.post("/app/early-access", {"invite": ["1"]}).status_code == 405


def test_off_the_routes_answer_404(owner, on):
    on.SITE_GRANT_AUDIENCE = ""
    client = _client(owner)
    assert _invite(client, "a@example.com").status_code == 404
    assert "web/members.js" not in client.get("/app/people").content.decode()


def test_an_address_still_held_as_another_accounts_username_is_invited(owner):
    max_ = _account("max@example.com")
    EmailAddress.objects.filter(user=max_).update(email="max2@example.com")
    assert _invite(_client(owner), "max@example.com").status_code == 204
    new = EmailAddress.objects.get(email="max@example.com", verified=True).user
    assert new != max_ and new.username != "max@example.com"


def test_early_access_still_offers_a_sign_up_another_account_lists_unverified(owner):
    from tickrweb.models import Subscriber
    Subscriber.objects.create(email="eve@example.com", lang="en", signed_up_at=timezone.now(),
                              confirmed_at=timezone.now())
    EmailAddress.objects.create(user=owner, email="eve@example.com", verified=False)
    client = _client(owner)
    assert 'data-email="eve@example.com"' in client.get("/app/early-access").content.decode()
    assert client.get("/app").context["waiting_count"] == 1


def test_an_invite_made_again_for_a_signed_in_person_ends_their_sessions(owner):
    # A stale People tab: the person is active and signed in here, tickr-auth started them over.
    anna = _account("anna@example.com")
    member = _client(anna)
    assert member.get("/app").status_code == 200
    body = {"email": "anna@example.com", "invite": TOKEN,
            "receipt": receipt("invite-again", "anna@example.com", TOKEN)}
    assert _post(_client(owner), "/app/people/invite", body).status_code == 204
    assert member.get("/app").status_code == 302
    anna.refresh_from_db()
    assert anna.is_active and anna.last_login is None


@pytest.mark.parametrize("again", [False, True])
def test_a_closed_account_that_kept_its_role_flags_comes_back_a_member(owner, again):
    gone = _account("gone@example.com", "--superuser")
    get_user_model().objects.filter(pk=gone.pk).update(is_active=False)
    client = _client(owner)
    answer = _again(client, gone) if again else _invite(client, "gone@example.com")
    assert answer.status_code == 204
    gone.refresh_from_db()
    assert gone.is_active and not gone.is_staff and not gone.is_superuser


def test_a_removed_person_is_listed_but_not_counted(owner):
    removed = _account("max@example.com")
    removed.is_active = False
    removed.save()
    html = _client(owner).get("/app/people").content.decode()
    assert '<tr data-email="max@example.com">' in html
    tiles = re.findall(r'<span class="lbl">([^<]+)</span><b class="num[^"]*">(\d+)</b>', html)
    assert ("Accounts", "1") in tiles and ("Never signed in", "0") in tiles
