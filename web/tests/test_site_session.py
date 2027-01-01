"""tickr-auth's site grant opens this site's own session (tickrweb/sitegrant.py)."""

import json
import time

import jwt
import pytest
from allauth.account.models import EmailAddress
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import Client, override_settings

from tickrweb import sitegrant
from tickrweb.models import UsedSiteGrant

pytestmark = pytest.mark.django_db

AUD = "https://tickr.bot/site"
ISS = "https://api.tickr.bot/auth"


def _keypair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return key, pem


KEY, PUBLIC = _keypair()
OTHER, _ = _keypair()


@pytest.fixture(autouse=True)
def site_grant_on(tmp_path, settings):
    path = tmp_path / "tickr-auth.pem"
    path.write_bytes(PUBLIC)
    settings.SITE_GRANT_AUDIENCE = AUD
    settings.SITE_GRANT_ISSUER = ISS
    settings.SITE_GRANT_KEY_FILE = path
    sitegrant._key.cache_clear()
    yield
    sitegrant._key.cache_clear()


def grant(key=KEY, typ=sitegrant.TYPE, lifetime=60, **change):
    now = int(time.time())
    claims = {
        "iss": ISS,
        "aud": AUD,
        "sub": "2",
        "email": "anna@example.com",
        "client_id": "tickr-web",
        "token_use": "site-session",
        "iat": now,
        "exp": now + lifetime,
        "jti": f"j{time.time_ns()}",
        "sv": 0,
    }
    claims.update(change)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, key, algorithm="RS256", headers={"typ": typ, "kid": "k"})


def post(client, token):
    return client.post(
        "/api/site/session", json.dumps({"site_grant": token}), content_type="application/json"
    )


def member():
    call_command("invite", "anna@example.com")
    return get_user_model().objects.get(email="anna@example.com")


def test_a_valid_grant_opens_the_session_once():
    user = member()
    c = Client()
    token = grant()
    r = post(c, token)
    assert r.status_code == 204
    assert c.session["_auth_user_id"] == str(user.pk)
    assert c.session["account_authentication_methods"][-1]["method"] == "tickr-auth"
    again = post(Client(), token)
    assert again.status_code == 401 and again.json() == {"error": "used"}
    assert UsedSiteGrant.objects.count() == 1


def test_the_email_matches_without_case():
    member()
    assert post(Client(), grant(email="Anna@Example.com")).status_code == 204


@pytest.mark.parametrize(
    "token, code",
    [
        (lambda: grant(key=OTHER), "invalid"),
        (lambda: grant(typ="JWT"), "wrong_type"),
        (lambda: grant(token_use="web-session"), "wrong_type"),
        (lambda: grant(aud="https://api.tickr.bot"), "invalid"),
        (lambda: grant(iss="https://evil.example/auth"), "invalid"),
        (lambda: grant(lifetime=-30), "expired"),
        (lambda: grant(lifetime=3600), "lifetime"),
        (lambda: grant(jti=None), "invalid"),
        (lambda: grant(email=None), "invalid"),
        (lambda: grant(email=""), "invalid"),
        (lambda: grant(jti=""), "invalid"),
        (lambda: grant(jti="j" * 129), "invalid"),
        (lambda: grant(jti="j\x00"), "invalid"),
        (lambda: grant(email="a\x00@example.com"), "invalid"),
        (lambda: grant(jti="j\ud800"), "invalid"),
        (lambda: grant(email="a\ud800@example.com"), "invalid"),
        (lambda: "not.a.token", "malformed"),
    ],
)
def test_a_wrong_grant_is_refused_with_one_cause(token, code):
    member()
    c = Client()
    r = post(c, token())
    assert r.json() == {"error": code}
    assert r.status_code in (400, 401)
    assert "_auth_user_id" not in c.session
    assert UsedSiteGrant.objects.count() == 0


def test_an_unknown_or_inactive_account_is_refused():
    assert post(Client(), grant()).json() == {"error": "no_account"}
    user = member()
    user.is_active = False
    user.save()
    r = post(Client(), grant())
    assert r.status_code == 403 and r.json() == {"error": "no_account"}
    assert UsedSiteGrant.objects.count() == 0


def test_an_unverified_address_on_another_account_neither_blocks_nor_opens_it():
    anna = member()
    call_command("invite", "max@example.com")
    max_ = get_user_model().objects.get(email="max@example.com")
    # max adds anna's address, unverified: anna still signs in, as herself.
    EmailAddress.objects.create(user=max_, email="anna@example.com", verified=False)
    c = Client()
    assert post(c, grant()).status_code == 204
    assert c.session["_auth_user_id"] == str(anna.pk)
    # max adds an address no account has: its holder at tickr-auth is not signed in as max.
    EmailAddress.objects.create(user=max_, email="eve@example.com", verified=False)
    r = post(Client(), grant(email="eve@example.com"))
    assert r.status_code == 403 and r.json() == {"error": "no_account"}


def test_an_account_field_alone_is_not_an_address():
    get_user_model().objects.create(username="bare", email="bare@example.com")
    r = post(Client(), grant(email="bare@example.com"))
    assert r.status_code == 403 and r.json() == {"error": "no_account"}


def test_a_site_grant_session_opens_the_admin_sections_for_an_admin_only():
    call_command("invite", "owner@example.com", "--superuser")
    admin = Client()
    assert post(admin, grant(email="owner@example.com")).status_code == 204
    assert admin.get("/app/people").status_code == 200
    member()
    plain = Client()
    assert post(plain, grant()).status_code == 204
    assert plain.get("/app/people").status_code == 403


def test_an_emailed_code_session_still_does_not_open_them():
    call_command("invite", "owner@example.com", "--superuser")
    c = Client()
    c.force_login(get_user_model().objects.get(email="owner@example.com"))
    session = c.session
    session["account_authentication_methods_user"] = c.session["_auth_user_id"]
    session["account_authentication_methods"] = [{"at": 0, "method": "code"}]
    session.save()
    assert c.get("/app/people").status_code == 403


def test_bodies_out_of_shape_are_refused():
    c = Client()
    for body in ("[]", "{}", '{"site_grant": 1}', "x" * 9000, "\xff"):
        r = c.post("/api/site/session", body, content_type="application/json")
        assert r.status_code == 400 and r.json() == {"error": "malformed"}


def test_only_post():
    assert Client().get("/api/site/session").status_code == 405


@override_settings(SITE_GRANT_AUDIENCE="")
def test_off_answers_404():
    member()
    assert post(Client(), grant()).status_code == 404


def test_the_pinned_key_is_tickr_auths():
    from django.conf import settings

    with open(settings.BASE_DIR / "tickrweb" / "keys" / "tickr-auth.pem", "rb") as f:
        assert serialization.load_pem_public_key(f.read()).key_size >= 2048


def read(key=KEY, typ=sitegrant.READ_TYPE, sub="2", lifetime=604800, **change):
    now = int(time.time())
    claims = {"iss": ISS, "aud": ISS, "sub": sub, "token_use": "account-read", "iat": now,
              "exp": now + lifetime, "sv": 0}
    claims.update(change)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, key, algorithm="RS256", headers={"typ": typ})


def sign_in_with(client, account_read):
    return client.post("/api/site/session",
                       json.dumps({"site_grant": grant(), "account_read": account_read}),
                       content_type="application/json")


def keep(client, account_read):
    return client.post("/api/site/account-read", json.dumps({"account_read": account_read}),
                       content_type="application/json")


def test_a_sign_in_keeps_the_account_read_of_its_own_account():
    member()
    c = Client()
    token = read()
    assert sign_in_with(c, token).status_code == 204
    assert c.session[sitegrant.SUB_KEY] == "2"
    assert c.session[sitegrant.READ_KEY] == token


@pytest.mark.parametrize("bad", [
    read(sub="3"),  # another account's
    read(key=OTHER),  # not signed with the pinned key
    read(typ=sitegrant.TYPE),  # another token type
    read(aud=AUD),  # meant for the site, not for tickr-auth
    read(token_use="site-session"),
    read(lifetime=-120),  # expired
    "not a token",
    17,
])
def test_a_refused_account_read_leaves_the_sign_in_as_it_is(bad):
    member()
    c = Client()
    assert sign_in_with(c, bad).status_code == 204
    assert c.session["_auth_user_id"]
    assert sitegrant.READ_KEY not in c.session


def test_a_newer_account_read_is_kept_only_for_the_signed_in_account():
    member()
    c = Client()
    assert sign_in_with(c, read()).status_code == 204
    newer = read(sv=1)
    assert keep(c, newer).status_code == 204
    assert c.session[sitegrant.READ_KEY] == newer
    other = keep(c, read(sub="3"))
    assert other.status_code == 403 and other.json() == {"error": "wrong_account"}
    assert c.session[sitegrant.READ_KEY] == newer
    assert keep(Client(), read()).status_code == 401  # no session
    # A session the site opened otherwise names no tickr-auth account: nothing is kept.
    c2 = Client()
    c2.force_login(get_user_model().objects.get(email="anna@example.com"))
    refused = keep(c2, read())
    assert refused.status_code == 403 and sitegrant.READ_KEY not in c2.session


def test_the_account_read_route_is_gone_while_the_site_grant_is_off(settings):
    settings.SITE_GRANT_AUDIENCE = ""
    assert keep(Client(), read()).status_code == 404


@pytest.mark.parametrize("second", [None, read(sub="3"), read(key=OTHER)])
def test_a_new_sign_in_without_a_good_read_drops_the_earlier_one(second):
    member()
    c = Client()
    assert sign_in_with(c, read()).status_code == 204
    assert sitegrant.READ_KEY in c.session
    assert sign_in_with(c, second).status_code == 204
    assert sitegrant.READ_KEY not in c.session and sitegrant.READ_END_KEY not in c.session
