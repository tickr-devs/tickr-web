"""One passkey opens the site: a tickr-auth site grant becomes this site's own session.

For the site's client tickr-auth answers, beside the bot's web grant, a site grant (`typ`
tickr-site-grant+jwt, `token_use` site-session, `aud` the site). The sign-in page
(account/login_auth.html, static/web/signin.js) posts it to POST /api/site/session, which checks
it with the pinned key, refuses a used one, and signs in the active account whose verified address
is its email. The grant opens nothing at the bot, and the site never holds anything that does.

The same sign-in answers an account read (`typ` tickr-account-read+jwt), which only lists at
tickr-auth what the account signs in with (its passkeys, whether it has a password and an
authenticator) for the Security page (account/security.html, static/web/security.js). The site
keeps it in the session, checked with the pinned key and bound to the account the site grant
named, and hands it back to that page; a change on that page answers a new one.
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
# An account read: tickr-auth's token for its own /account/factors (aud is its issuer).
READ_TYPE = "tickr-account-read+jwt"  # tickr-auth grant.ACCOUNT_READ_TYPE
READ_USE = "account-read"  # tickr-auth grant.ACCOUNT_READ_USE
READ_REQUIRED = ["iss", "aud", "sub", "iat", "exp", "token_use"]
# Session keys: tickr-auth's account id from the site grant, and the account read with its end.
SUB_KEY = "tickr_auth_sub"
READ_KEY = "tickr_account_read"
READ_END_KEY = "tickr_account_read_exp"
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


def _read_claims(token) -> dict:
    """The claims of an account read tickr-auth signed with the pinned key; Refused otherwise."""
    if not isinstance(token, str) or len(token) > LONGEST_BODY:
        raise Refused("malformed", 400)
    try:
        header = jwt.get_unverified_header(token)
    except jwt.InvalidTokenError:
        raise Refused("malformed", 400) from None
    if header.get("typ") != READ_TYPE or header.get("alg") != ALGORITHM:
        raise Refused("wrong_type", 401)
    try:
        claims = jwt.decode(
            token,
            _key(),
            algorithms=[ALGORITHM],
            audience=settings.SITE_GRANT_ISSUER,
            issuer=settings.SITE_GRANT_ISSUER,
            leeway=settings.SITE_GRANT_LEEWAY_SECONDS,
            options={"require": READ_REQUIRED},
        )
    except jwt.ExpiredSignatureError:
        raise Refused("expired", 401) from None
    except jwt.InvalidTokenError:
        raise Refused("invalid", 401) from None
    if claims["token_use"] != READ_USE or not isinstance(claims["exp"], int):
        raise Refused("wrong_type", 401)
    return claims


def keep_read(request, token) -> None:
    """Keeps an account read of the account this session's site grant named; Refused otherwise."""
    claims = _read_claims(token)
    sub = request.session.get(SUB_KEY)
    if not sub or claims["sub"] != sub:
        raise Refused("wrong_account", 403)
    request.session[READ_KEY] = token
    request.session[READ_END_KEY] = claims["exp"]


def current_read(request) -> str | None:
    """The session's account read while it has not expired, else None."""
    token, end = request.session.get(READ_KEY), request.session.get(READ_END_KEY)
    if not isinstance(token, str) or not isinstance(end, int):
        return None
    return token if datetime.now(UTC).timestamp() < end else None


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
    """POST /api/site/session {"site_grant", "account_read"?}: 204 and a session for the grant's
    account, or {"error": cause} with 400, 401 or 403. 404 while the site grant is off. An account
    read that is missing or refused leaves the sign-in as it is: only Security asks for one."""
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
    request.session[SUB_KEY] = claims["sub"]
    # Only a read that came with this grant (or after it) stays: an earlier one may be revoked or
    # of another tickr-auth account.
    request.session.pop(READ_KEY, None)
    request.session.pop(READ_END_KEY, None)
    if body.get("account_read") is not None:
        try:
            keep_read(request, body["account_read"])
        except Refused as refused:
            log.info("account read refused: %s", refused.code)
    return HttpResponse(status=204)


@require_POST
def account_read(request):
    """POST /api/site/account-read {"account_read"}: keeps the newer account read a change on
    Security answered (204), or {"error": cause} with 400, 401 or 403. 404 while the site grant is
    off."""
    if not settings.SITE_GRANT_AUDIENCE:
        raise Http404
    if not request.user.is_authenticated:
        return JsonResponse({"error": "signed_out"}, status=401)
    try:
        if len(request.body) > LONGEST_BODY:
            raise Refused("malformed", 400)
        try:
            body = json.loads(request.body)
        except (ValueError, UnicodeDecodeError):
            raise Refused("malformed", 400) from None
        keep_read(request, body.get("account_read") if isinstance(body, dict) else None)
    except Refused as refused:
        log.info("account read refused: %s", refused.code)
        return JsonResponse({"error": refused.code}, status=refused.status)
    return HttpResponse(status=204)
