"""People through tickr-auth while the site grant is on: the owner's browser makes the change at
tickr-auth with a passkey proof (web/members.js), then tells this site, which does its own part.

- invite: tickr-auth answered an invite token for an email; the site makes (or brings back) the
  person's account here, so their site grant has an account to open, and mails the link
  /account/welcome#<token>. The token is used for that one email and never stored or logged.
- invite again: tickr-auth started the person over with a new token; the site ends their sessions
  here and mails the new link.
- remove: tickr-auth closed the account; the site closes it here and ends its sessions.

Each request carries tickr-auth's signed receipt for that change (sitegrant.receipt): the site does
its part only for a change tickr-auth made with the owner's passkey, never on an admin session
alone. Each answers 204, or {"error": cause}: 400 bad_request, 401/403 receipt_<cause>, 404 when
the site grant is off or the person is unknown, 409 is_you for one's own account, 502 mail_failed
(nothing kept is undone: the owner invites again).
"""

import json
import logging
import re

from allauth.usersessions.models import UserSession
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import transaction
from django.http import HttpResponse, JsonResponse
from django.utils import translation
from django.views.decorators.http import require_POST

from . import sitegrant
from .invites import AlreadyHasAccount, create_invited_account
from .mail import failure_summary, styled_email
from .models import Subscriber
from .roles import is_admin, set_admin
from .views import admin_only, members_on

log = logging.getLogger(__name__)

MAX_BODY = 8192  # bytes of a request body: an email, a token, a language and a receipt
TOKEN = re.compile(r"[A-Za-z0-9_-]{16,256}")  # tickr-auth's invite token (base64url)
EMAIL_LENGTH = get_user_model()._meta.get_field("username").max_length  # the account keeps it


class _Refused(Exception):
    def __init__(self, code: str, status: int):
        super().__init__(code)
        self.code, self.status = code, status


def _refuse(code: str, status: int) -> JsonResponse:
    return JsonResponse({"error": code}, status=status)


def _body(request) -> dict:
    if len(request.body) > MAX_BODY:
        raise _Refused("bad_request", 400)
    try:
        body = json.loads(request.body)
    except (ValueError, UnicodeDecodeError):
        raise _Refused("bad_request", 400) from None
    if not isinstance(body, dict):
        raise _Refused("bad_request", 400)
    return body


def _token(body: dict) -> str:
    token = body.get("invite")
    if not (isinstance(token, str) and TOKEN.fullmatch(token)):
        raise _Refused("bad_request", 400)
    return token


def _email(body: dict) -> str:
    email = body.get("email")
    if not isinstance(email, str):
        raise _Refused("bad_request", 400)
    email = email.strip().lower()
    try:
        validate_email(email)
    except ValidationError:
        raise _Refused("bad_request", 400) from None
    if len(email) > EMAIL_LENGTH:
        raise _Refused("bad_request", 400)
    return email


def _language(email: str, body: dict) -> str:
    """The invite email's language: the one asked for (refused when it is not one of the site's),
    else the person's early-access sign-up, else the owner's page."""
    languages = {code for code, _ in settings.LANGUAGES}
    if "lang" in body:
        if not isinstance(body["lang"], str) or body["lang"] not in languages:
            raise _Refused("bad_request", 400)
        return body["lang"]
    sub = Subscriber.objects.filter(email__iexact=email).first()
    if sub and sub.lang in languages:
        return sub.lang
    return translation.get_language() if translation.get_language() in languages else "en"


def _receipt(request, body: dict, change: tuple[str, ...], email: str,
             invite: str | None = None) -> None:
    """tickr-auth's receipt for this very change, made by the signed-in admin (sitegrant.receipt):
    without one the site changes nothing."""
    try:
        sitegrant.receipt(body.get("receipt"), change=change, email=email,
                          by=request.user.email, invite=invite)
    except sitegrant.Refused as refused:
        log.info("member receipt refused: %s", refused.code)
        raise _Refused("receipt_" + refused.code, refused.status) from None


def _end_sessions(user) -> None:
    for session in UserSession.objects.filter(user=user):
        session.end()


def _mail(email: str, token: str, lang: str) -> None:
    context = {"url": f"https://{settings.SITE_HOST}/account/welcome#{token}", "email": email}
    with translation.override(lang):
        styled_email("invites/welcome_subject.txt", "invites/welcome_body.txt", context,
                     to=[email]).send()


def _send(email: str, token: str, lang: str) -> HttpResponse:
    try:
        _mail(email, token, lang)
    except Exception as error:
        log.error("invite email not sent: %s", failure_summary(error))
        return _refuse("mail_failed", 502)
    return HttpResponse(status=204)


def _member(pk: int):
    person = get_user_model().objects.filter(pk=pk).first()
    if person is None:
        raise _Refused("not_found", 404)
    return person


def _reopen(person) -> None:
    """A person set up anew: the account is open again and reads "Invite sent" until their next
    sign-in (people.html reads last_login). A closed account comes back as a member: role flags
    left on it by a closing outside `remove` do not return with it."""
    fields = ["is_active", "last_login"]
    if not person.is_active:
        person.is_staff = person.is_superuser = False
        fields += ["is_staff", "is_superuser"]
    person.is_active = True
    person.last_login = None
    person.save(update_fields=fields)


def _refusals(view):
    def wrapper(request, *args, **kwargs):
        if not members_on():
            return _refuse("not_found", 404)
        try:
            return view(request, *args, **kwargs)
        except _Refused as refused:
            return _refuse(refused.code, refused.status)
    wrapper.__name__ = view.__name__
    return wrapper


@admin_only
@require_POST
@_refusals
def invite(request):
    body = _body(request)
    email, token = _email(body), _token(body)
    lang = _language(email, body)
    # An invite whose answer was lost is made again at tickr-auth as invite-again (it answers
    # account_exists to a second invite/create) for a person this site does not have yet.
    _receipt(request, body, ("invite", "invite-again"), email, token)
    with transaction.atomic():
        try:
            create_invited_account(email)
        except AlreadyHasAccount:
            # A removed person invited anew: the one account whose verified address this is.
            person = (get_user_model().objects
                      .filter(emailaddress__email__iexact=email, emailaddress__verified=True)
                      .distinct().get())
            # tickr-auth has started the person over, so any session here ends too.
            _end_sessions(person)
            _reopen(person)
    return _send(email, token, lang)


@admin_only
@require_POST
@_refusals
def invite_again(request, pk):
    person = _member(pk)
    if person == request.user:
        raise _Refused("is_you", 409)
    body = _body(request)
    token = _token(body)
    lang = _language(person.email, body)
    _receipt(request, body, ("invite-again",), person.email, token)
    _end_sessions(person)
    _reopen(person)
    return _send(person.email, token, lang)


@admin_only
@require_POST
@_refusals
def remove(request, pk):
    person = _member(pk)
    if person == request.user:
        raise _Refused("is_you", 409)
    body = _body(request)
    _receipt(request, body, ("remove",), person.email)
    if is_admin(person):
        # A removed admin comes back, if invited anew, as a member; the admins hear of it.
        set_admin(person, False, by=request.user)
    person.refresh_from_db()
    person.is_active = False
    person.save(update_fields=["is_active"])
    _end_sessions(person)
    return HttpResponse(status=204)
