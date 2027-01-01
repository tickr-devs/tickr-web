"""One passkey opens the site: a tickr-auth site grant becomes this site's own session.

For the site's client tickr-auth answers, beside the bot's web grant, a site grant (`typ`
tickr-site-grant+jwt, `token_use` site-session, `aud` the site). The sign-in page
(account/login_auth.html, static/web/signin.js) posts it to POST /api/site/session, which checks
it with the pinned key, refuses a used one, and signs in the active account whose verified address
is its email. The grant opens nothing at the bot, and the site never holds anything that does.
"""

import hashlib
import json
import logging
from datetime import UTC, datetime
from functools import cache

import jwt
from allauth.account.internal.flows.login import record_authentication
from cryptography.hazmat.primitives import serialization
from django.conf import settings
from django.contrib.auth import get_user_model, login
from django.db import IntegrityError, transaction
from django.http import Http404, HttpResponse, JsonResponse
from django.views.decorators.http import require_POST

from .models import UsedSiteGrant
from .roles import SITE_GRANT_METHOD

log = logging.getLogger(__name__)
JTI_LENGTH = UsedSiteGrant._meta.get_field("jti").max_length  # longest jti the store keeps

TYPE = "tickr-site-grant+jwt"  # tickr-auth grant.SITE_TYPE
USE = "site-session"  # tickr-auth grant.SITE_USE
ALGORITHM = "RS256"  # tickr-auth grant.ALGORITHM
REQUIRED = ["iss", "aud", "sub", "email", "iat", "exp", "jti", "token_use"]
# A member receipt: tickr-auth's answer to a people change (invite, invite again, remove) made
# with the owner's passkey proof, for the site's part of it (members.py).
RECEIPT_TYPE = "tickr-member-receipt+jwt"  # tickr-auth grant.MEMBER_RECEIPT_TYPE
RECEIPT_USE = "member-change"  # tickr-auth grant.MEMBER_RECEIPT_USE
RECEIPT_REQUIRED = [*REQUIRED, "change", "by"]
# The session record a site grant leaves (allauth's authentication records; roles.py).
METHOD = SITE_GRANT_METHOD
LONGEST_BODY = 8192  # bytes; a site grant is well under it


class Refused(Exception):
    """A site grant this site does not accept; `code` is the one recorded cause."""

    def __init__(self, code: str, status: int):
        super().__init__(code)
        self.code = code
        self.status = status


@cache
def _key():
    with open(settings.SITE_GRANT_KEY_FILE, "rb") as f:
        return serialization.load_pem_public_key(f.read())


def _verify(token, typ: str, use: str, required: list[str]) -> dict:
    """The claims of a token tickr-auth signed with the pinned key for this site; Refused
    otherwise. Its jti is not spent here."""
    if not isinstance(token, str):
        raise Refused("malformed", 400)
    try:
        header = jwt.get_unverified_header(token)
    except jwt.InvalidTokenError:
        raise Refused("malformed", 400) from None
    if header.get("typ") != typ or header.get("alg") != ALGORITHM:
        raise Refused("wrong_type", 401)
    try:
        claims = jwt.decode(
            token,
            _key(),
            algorithms=[ALGORITHM],
            audience=settings.SITE_GRANT_AUDIENCE,
            issuer=settings.SITE_GRANT_ISSUER,
            leeway=settings.SITE_GRANT_LEEWAY_SECONDS,
            options={"require": required},
        )
    except jwt.ExpiredSignatureError:
        raise Refused("expired", 401) from None
    except jwt.InvalidTokenError:
        raise Refused("invalid", 401) from None
    if claims["token_use"] != use:
        raise Refused("wrong_type", 401)
    if not all(isinstance(claims[k], int) for k in ("iat", "exp")) or (
        claims["exp"] - claims["iat"] > settings.SITE_GRANT_MAX_SECONDS
    ):
        raise Refused("lifetime", 401)
    email, jti = claims["email"], claims["jti"]
    if not (_storable(email) and email.strip() and _storable(jti) and len(jti) <= JTI_LENGTH):
        raise Refused("invalid", 401)
    return claims


def check(token: str) -> dict:
    """The claims of a valid, unused-so-far site grant; Refused otherwise."""
    return _verify(token, TYPE, USE, REQUIRED)


def receipt(token, *, change: tuple[str, ...], email: str, by: str,
            invite: str | None = None) -> None:
    """Spends a tickr-auth member receipt that names one of these changes, this person's email, the
    signed-in admin's email as the one who made it and, for an invite, the hash of the token the
    site mails; Refused otherwise. The site does its part of a people change only with one, so a
    change exists here only once tickr-auth made it with the owner's passkey."""
    claims = _verify(token, RECEIPT_TYPE, RECEIPT_USE, RECEIPT_REQUIRED)
    named = claims["change"] in change and all(
        isinstance(claims[k], str) and claims[k].lower() == v.lower()
        for k, v in (("email", email), ("by", by))
    )
    if invite is not None:
        named = named and claims.get("invite_sha256") == hashlib.sha256(
            invite.encode()).hexdigest()
    if not named:
        raise Refused("wrong_change", 403)
    _spend(claims)


def _storable(value) -> bool:
    """A non-empty string the database takes as text: no NUL, and valid UTF-8 (no lone
    surrogate)."""
    if not isinstance(value, str) or not value or "\x00" in value:
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _spend(claims: dict) -> None:
    """Records the grant's jti; a second use of one grant is refused."""
    now = datetime.now(UTC)
    UsedSiteGrant.objects.filter(expires_at__lt=now).delete()
    expires = datetime.fromtimestamp(claims["exp"] + settings.SITE_GRANT_LEEWAY_SECONDS, UTC)
    try:
        with transaction.atomic():
            UsedSiteGrant.objects.create(jti=claims["jti"], expires_at=expires)
    except IntegrityError:
        raise Refused("used", 401) from None


def _account(email: str):
    """The one active account whose verified address is this email: an unverified address proves
    nothing (any signed-in person can add one), as on the site's own sign-in."""
    found = list(
        get_user_model()
        .objects.filter(
            is_active=True, emailaddress__email__iexact=email, emailaddress__verified=True
        )
        .distinct()
    )
    if len(found) != 1:
        raise Refused("no_account", 403)
    return found[0]


@require_POST
def session(request):
    """POST /api/site/session {"site_grant"}: 204 and a session for the grant's account, or
    {"error": cause} with 400, 401 or 403. 404 while the site grant is off."""
    if not settings.SITE_GRANT_AUDIENCE:
        raise Http404
    try:
        if len(request.body) > LONGEST_BODY:
            raise Refused("malformed", 400)
        try:
            body = json.loads(request.body)
        except (ValueError, UnicodeDecodeError):
            raise Refused("malformed", 400) from None
        claims = check(body.get("site_grant") if isinstance(body, dict) else None)
        user = _account(claims["email"])
        _spend(claims)
    except Refused as refused:
        log.info("site grant refused: %s", refused.code)
        return JsonResponse({"error": refused.code}, status=refused.status)
    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    record_authentication(request, user, METHOD)
    return HttpResponse(status=204)
