"""tickr-auth's site grant opens this site's own session (tickrweb/sitegrant.py)."""

import json
import time

import jwt
import pytest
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
