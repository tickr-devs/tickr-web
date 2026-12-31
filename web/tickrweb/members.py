"""People through tickr-auth while the site grant is on: the owner's browser makes the change at
tickr-auth with a passkey proof (web/members.js), then tells this site, which does its own part.

- invite: tickr-auth answered an invite token for an email; the site makes (or brings back) the
  person's account here, so their site grant has an account to open, and mails the link
  /account/welcome#<token>. The token is used for that one email and never stored or logged.
- invite again: tickr-auth started the person over with a new token; the site ends their sessions
  here and mails the new link.
- remove: tickr-auth closed the account; the site closes it here and ends its sessions.

Each answers 204, or {"error": cause}: 400 bad_request, 404 when the site grant is off or the
person is unknown, 409 is_you for one's own account, 502 mail_failed (nothing kept is undone: the
owner invites again).
"""

import json
import logging
import re

from allauth.account.models import EmailAddress
from allauth.usersessions.models import UserSession
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.http import HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import translation
from django.views.decorators.http import require_POST

from .invites import AlreadyHasAccount, create_invited_account
from .mail import failure_summary, styled_email
from .models import Subscriber
from .views import admin_only, members_on

log = logging.getLogger(__name__)

MAX_BODY = 4096  # bytes of a request body: an email, a token and a language
TOKEN = re.compile(r"[A-Za-z0-9_-]{16,256}")  # tickr-auth's invite token (base64url)
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")


def _refuse(code: str, status: int) -> JsonResponse:
    return JsonResponse({"error": code}, status=status)


def _body(request) -> dict | None:
    if len(request.body) > MAX_BODY:
        return None
    try:
        body = json.loads(request.body)
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


def _language(email: str, asked) -> str:
    """The invite email's language: the one asked for, else the person's early-access sign-up,
    else the owner's page."""
    languages = {code for code, _ in settings.LANGUAGES}
    if asked in languages:
        return asked
    sub = Subscriber.objects.filter(email__iexact=email).first()
    if sub and sub.lang in languages:
        return sub.lang
    return translation.get_language() if translation.get_language() in languages else "en"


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
    return get_object_or_404(get_user_model(), pk=pk)


@admin_only
@require_POST
def invite(request):
    if not members_on():
        return _refuse("not_found", 404)
    body = _body(request)
    if body is None:
        return _refuse("bad_request", 400)
    email, token = body.get("email"), body.get("invite")
    if not (isinstance(email, str) and EMAIL.fullmatch(email.strip())
            and isinstance(token, str) and TOKEN.fullmatch(token)):
        return _refuse("bad_request", 400)
    email = email.strip().lower()
    with transaction.atomic():
        try:
            create_invited_account(email)
        except AlreadyHasAccount:
            # A removed person invited anew: tickr-auth answered for the address, so open it here.
            address = EmailAddress.objects.select_related("user").get(email__iexact=email)
            address.user.is_active = True
            address.user.save(update_fields=["is_active"])
    return _send(email, token, _language(email, body.get("lang")))


@admin_only
@require_POST
def invite_again(request, pk):
    if not members_on():
        return _refuse("not_found", 404)
    person = _member(pk)
    if person == request.user:
        return _refuse("is_you", 409)
    body = _body(request)
    token = body.get("invite") if body else None
    if not (isinstance(token, str) and TOKEN.fullmatch(token)):
        return _refuse("bad_request", 400)
    _end_sessions(person)
    if not person.is_active:
        person.is_active = True
        person.save(update_fields=["is_active"])
    return _send(person.email, token, _language(person.email, body.get("lang")))


@admin_only
@require_POST
def remove(request, pk):
    if not members_on():
        return _refuse("not_found", 404)
    person = _member(pk)
    if person == request.user:
        return _refuse("is_you", 409)
    person.is_active = False
    person.save(update_fields=["is_active"])
    _end_sessions(person)
    return HttpResponse(status=204)
