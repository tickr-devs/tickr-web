"""The iPhone and iPad app comes through TestFlight while it is in private testing: the site mails
the TestFlight link to the signed-in person's own address, and nowhere else.

When it was sent is kept in the session, so a new sign-in may send it once more; nothing about it
is stored with the account."""

import time

from django.conf import settings

from .mail import styled_email

SENT_AT = "app_invite_sent_at"  # session key: Unix seconds of the last mail


def sent(request) -> bool:
    return SENT_AT in request.session


def may_send(request) -> bool:
    """A link is configured, and none was sent yet or the last is old enough to send again."""
    if not settings.TESTFLIGHT_URL:
        return False
    waited = time.time() - request.session.get(SENT_AT, 0)
    return waited >= settings.APP_INVITE_RESEND_SECONDS


def send(request) -> None:
    """Mails the link; the session says so only once the mail is out."""
    styled_email("app_invite/subject.txt", "app_invite/body.txt",
                 {"testflight_url": settings.TESTFLIGHT_URL}, to=[request.user.email]).send()
    request.session[SENT_AT] = int(time.time())
