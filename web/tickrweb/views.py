"""Pages of the web app that are not allauth's: the cabinet and its admin sections."""

import base64
import binascii
import json
import logging
import re
from datetime import timedelta
from functools import cache, wraps
from pathlib import Path

from allauth.account.views import login as allauth_login
from allauth.account.views import password_set as allauth_password_set
from allauth.mfa.base.views import index as allauth_security
from allauth.mfa.models import Authenticator
from allauth.mfa.totp.views import activate_totp as allauth_activate_totp
from allauth.mfa.webauthn.views import add_webauthn as allauth_add_webauthn
from allauth.usersessions.models import UserSession
from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.conf import settings
from django.contrib import messages
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.db.models import Count, Q
from django.http import Http404, HttpResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.utils.http import url_has_allowed_host_and_scheme, urlencode
from django.utils.translation import get_language, ngettext
from django.utils.translation import gettext as _
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from . import app_invite, sitegrant
from .invites import account_addresses, invite
from .mail import failure_summary
from .models import Subscriber
from .roles import (
    STRONG_FACTORS,
    LastAdmin,
    NoStrongFactor,
    admin_session,
    admins,
    is_admin,
    set_admin,
)

log = logging.getLogger(__name__)


@require_GET
def healthz(request):
    """For Caddy and the uptime check: the process answers. Says nothing else."""
    return HttpResponse("ok", content_type="text/plain")


def _passkeys(user):
    return Authenticator.objects.filter(user=user, type=Authenticator.Type.WEBAUTHN)


@login_required
@require_GET
def cabinet(request):
    """Overview: what is real today. With the bot's API configured, an admin's browser fills the
    bot's cards there, or its setup steps until the first start (overview.js), and a member sees
    those steps with the server still being prepared. Without the API the card stays empty."""
    user = request.user
    live = bool(settings.BOT_API_ORIGIN) and is_admin(user)
    context = {
        "bot_api": settings.BOT_API_ORIGIN if live else "",
        # A member whose bot has no address yet: the page says its server is being prepared.
        "bot_wait": bool(settings.BOT_API_ORIGIN) and not live,
        "device_count": UserSession.objects.filter(user=user).count(),
        "passkey_count": _passkeys(user).count(),
        "has_totp": Authenticator.objects.filter(user=user, type=Authenticator.Type.TOTP).exists(),
    }
    if is_admin(user):
        context["waiting_count"] = (
            Subscriber.objects.filter(confirmed_at__isnull=False)
            .exclude(email__in=account_addresses().values("email"))
            .count()
        )
        context["people_count"] = get_user_model().objects.filter(is_active=True).count()
    if live:
        # The journal card names fences and commands as the Bot page does; it shows no reasons.
        words = _reason_words((get_language() or "en").split("-")[0])
        titles = ("fence_titles", "command_titles", "other")
        context["reason_titles"] = {k: words[k] for k in titles}
    return render(request, "cabinet/index.html", context)


@login_required
@require_GET
def bot(request):
    """The bot's live status, read only. With the bot's API configured, an admin's browser reads it
    there (bot.js); otherwise, and for members, the page is in development."""
    live = bool(settings.BOT_API_ORIGIN) and is_admin(request.user)
    context = {"bot_api": settings.BOT_API_ORIGIN if live else ""}
    if live:
        context["reason_words"] = _reason_words((get_language() or "en").split("-")[0])
    return render(request, "cabinet/bot.html", context)


RECENT_DAYS = 7  # People's "Signed in this week" tile: sign-ins in the last this many days
REASON_WORDS = Path(__file__).with_name("reason_words.json")  # web/tools/reason_words.py writes it


@cache
def _reason_words(lang):
    """The apps' words for the bot's codes in one language (English for a language they lack):
    sentences as {code: [{"names": [...], "text": "..."}]}, each code's shapes in the bot's order,
    and titles as {code: "..."}."""
    data = json.loads(REASON_WORDS.read_text(encoding="utf-8"))

    def text(word):
        return word.get(lang) or word["en"]

    out = {}
    for part in ("prose", "refusals", "gates", "fence_reasons"):
        out[part] = {code: [{"names": s["names"], "text": text(s)} for s in shapes]
                     for code, shapes in data[part].items()}
    for part in ("refusal_titles", "fence_titles", "command_titles", "other"):
        out[part] = {code: text(word) for code, word in data[part].items()}
    return out


@login_required
@require_GET
def protection(request):
    """Settings: the protection the bot has in force, read only (loosening stays in the apps). With
    the bot's API configured, an admin's browser reads it there (settings.js); otherwise the page
    shows only the rules that never change."""
    live = bool(settings.BOT_API_ORIGIN) and is_admin(request.user)
    bot_api = settings.BOT_API_ORIGIN if live else ""
    return render(request, "cabinet/settings.html", {"bot_api": bot_api})


# The worker seals with RSA-OAEP SHA-256 and takes keys of at least this many bits
# (docs/broker-keys.md in tickr-bot).
WORKER_KEY_MIN_BITS = 3072


class WorkerKeyBroken(Exception):
    """There is no telling the bot's worker key: its address is not one, or its file holds no usable
    key. The text is the one cause."""


def _worker_key(bot_api):
    """The pinned key of the worker beside the bot at `bot_api` (base64 SPKI DER of an RSA key, one
    line), or "" when the release has no file for that bot: the page then offers no form, and never
    another bot's key. An address that is not https://host[:port], and a file that is there but
    unreadable or not such a key, raise WorkerKeyBroken: the page says so instead of acting as if
    the key were off."""
    if not re.fullmatch(settings.BOT_ORIGIN_SHAPE, bot_api):
        raise WorkerKeyBroken("the bot's address is not https://host[:port]")
    name = bot_api.removeprefix("https://").replace(":", "_")
    file = settings.BROKER_WORKER_KEY_DIR / f"{name}.txt"
    try:
        text = file.read_text(encoding="ascii").strip()
    except FileNotFoundError:
        return ""
    except (OSError, UnicodeDecodeError) as e:
        raise WorkerKeyBroken(f"unreadable: {type(e).__name__}") from e
    if not text or "\n" in text:
        raise WorkerKeyBroken("not one line")
    try:
        key = serialization.load_der_public_key(base64.b64decode(text, validate=True))
    except (binascii.Error, ValueError, UnsupportedAlgorithm) as e:
        raise WorkerKeyBroken("not base64 of an SPKI DER public key") from e
    if not isinstance(key, rsa.RSAPublicKey) or key.key_size < WORKER_KEY_MIN_BITS:
        raise WorkerKeyBroken(f"not an RSA key of at least {WORKER_KEY_MIN_BITS} bits")
    return text


@login_required
@require_GET
def broker(request):
    """Broker: the bot's broker keys per environment (GET /broker on the page's live socket). An
    admin's browser adds, replaces and removes a key there (broker.js): it seals the key to the
    pinned worker key, confirms each step with a fresh passkey and sends it once as POST
    /broker/key. Neither this server nor the page's later reads ever hold the key."""
    live = bool(settings.BOT_API_ORIGIN) and is_admin(request.user)
    worker_key, broken = "", False
    if live:
        try:
            worker_key = _worker_key(settings.BOT_API_ORIGIN)
        except WorkerKeyBroken as e:
            log.error("broker worker key refused: %s", e)  # the cause only, never the content
            broken = True
    return render(request, "cabinet/broker.html", {
        "bot_api": settings.BOT_API_ORIGIN if live else "",
        "worker_key": worker_key,
        "worker_key_broken": broken,
    })


@login_required
@require_GET
def apps(request):
    """The Mac and iPhone/iPad apps (private testing) and the devices signed in to the bot. With
    the bot's API configured, an admin's browser reads the list there and signs devices out
    (devices.js); otherwise the list is in development."""
    live = bool(settings.BOT_API_ORIGIN) and is_admin(request.user)
    bot_api = settings.BOT_API_ORIGIN if live else ""
    return render(request, "cabinet/apps.html", {"bot_api": bot_api})


@login_required
@require_http_methods(["GET", "POST"])
def get_app(request):
    """How to get the iPhone and iPad app. A POST mails its TestFlight link to the person's own
    address: once per session, then only when asked `again`, and not at once."""
    if request.method == "POST":
        if not app_invite.sent(request) or "again" in request.POST:
            if app_invite.may_send(request):
                try:
                    app_invite.send(request)
                except Exception as error:
                    log.error("app invitation not sent: %s", failure_summary(error))
                    messages.error(request, _("The invitation could not be sent. Try again later."))
                else:
                    if "again" in request.POST:
                        messages.success(request, _("Invitation sent."))
            elif settings.TESTFLIGHT_URL:
                messages.warning(
                    request, _("It was sent a moment ago. Try again in a few minutes.")
                )
        return redirect("get_app")
    return render(request, "cabinet/get_app.html", {
        "ready": bool(settings.TESTFLIGHT_URL), "sent": app_invite.sent(request),
    })


def members_on() -> bool:
    """Sign-in, invites and people go through tickr-auth: the site grant and the bot's API are
    both set."""
    return bool(settings.SITE_GRANT_AUDIENCE and settings.BOT_API_ORIGIN)


def admin_only(view):
    """An admin section: an admin in a session signed in with a passkey or authenticator app."""

    @wraps(view)
    @login_required
    def wrapper(request, *args, **kwargs):
        if not admin_session(request):
            return render(request, "cabinet/admin_refused.html", status=403)
        return view(request, *args, **kwargs)

    return wrapper


@admin_only
@require_http_methods(["GET", "POST"])
def early_access(request):
    """The early-access list; confirmed addresses without an account can be invited."""
    registered = {e.lower() for e in account_addresses().values_list("email", flat=True)}
    if request.method == "POST" and members_on():
        # Invites go through tickr-auth there (web/members.js, tickrweb/members.py).
        return HttpResponse(status=405, headers={"Allow": "GET"})
    if request.method == "POST":
        chosen = Subscriber.objects.filter(
            pk__in=request.POST.getlist("invite"), confirmed_at__isnull=False
        )
        sent = failed = 0
        for subscriber in chosen:
            if subscriber.email.lower() in registered:
                continue
            try:
                invite(subscriber.email, subscriber.lang)
            except Exception as error:
                log.error("invitation not sent, no account created: %s", failure_summary(error))
                failed += 1
            else:
                sent += 1
        if sent:
            messages.success(
                request, ngettext("Invited %d person.", "Invited %d people.", sent) % sent
            )
        if failed:
            messages.error(
                request,
                ngettext(
                    "%d invitation could not be sent; no account was created.",
                    "%d invitations could not be sent; no accounts were created.",
                    failed,
                )
                % failed,
            )
        return redirect("early_access")
    rows = []
    for s in Subscriber.objects.order_by("-confirmed_at", "-signed_up_at"):
        state = (
            "member"
            if s.email.lower() in registered
            else "confirmed"
            if s.confirmed_at
            else "waiting"
        )
        rows.append({"s": s, "state": state})
    invitable = sum(r["state"] == "confirmed" for r in rows)
    counts = {
        "all": len(rows),
        "waiting": sum(r["state"] == "waiting" for r in rows),
        "member": sum(r["state"] == "member" for r in rows),
    }
    return render(
        request,
        "cabinet/early_access.html",
        {
            "rows": rows,
            "invitable": invitable,
            "counts": counts,
            "members_on": members_on(),
            "bot_api": settings.BOT_API_ORIGIN,
        },
    )


@admin_only
@require_GET
def people(request):
    on = members_on()
    users = (
        get_user_model()
        # Through tickr-auth a removed person stays listed: Invite again brings them back.
        .objects.filter(**({} if on else {"is_active": True}))
        .annotate(
            passkeys=Count(
                "authenticator", filter=Q(authenticator__type=Authenticator.Type.WEBAUTHN)
            ),
            strong=Count("authenticator", filter=Q(authenticator__type__in=STRONG_FACTORS)),
        )
        .order_by("-is_active", "-is_superuser", "email")
    )
    since = timezone.now() - timedelta(days=RECENT_DAYS)
    # The tiles count open accounts, as the Overview's "Accounts" does; removed people are only
    # listed.
    active = [u for u in users if u.is_active]
    counts = {
        "all": len(active),
        "recent": sum(1 for u in active if u.last_login and u.last_login >= since),
        "never": sum(1 for u in active if not u.last_login),
    }
    return render(
        request,
        "cabinet/people.html",
        {
            "people": users,
            "admin_count": admins().count(),
            "counts": counts,
            "members_on": on,
            "bot_api": settings.BOT_API_ORIGIN,
        },
    )


@admin_only
@require_POST
def set_role(request, pk):
    target = get_object_or_404(get_user_model(), pk=pk, is_active=True)
    role = request.POST.get("role")
    if role not in {"admin", "member"}:
        return HttpResponse(status=400)
    make_admin = role == "admin"
    try:
        outcome = set_admin(target, make_admin, by=request.user)
    except LastAdmin:
        messages.error(request, _("tickr.bot needs at least one admin."))
        return redirect("people")
    except NoStrongFactor:
        messages.error(
            request,
            _("%(email)s needs a passkey or an authenticator app before becoming an admin.")
            % {"email": target.email},
        )
        return redirect("people")
    if outcome.changed and not outcome.notified:
        messages.warning(request, _("The role changed, but the notice email could not be sent."))
    if outcome.changed:
        text = (
            _("%(email)s is now an admin.") if make_admin else _("%(email)s is no longer an admin.")
        )
        messages.success(request, text % {"email": target.email})
    if target == request.user and not make_admin:
        return redirect("cabinet")
    return redirect("people")


def safe_next(request) -> str:
    """The `next` of a sign-in link when it is a path on this site, else empty: a crafted link
    (another host, a scheme, a backslash or a control character) never redirects anywhere."""
    nxt = request.GET.get("next", "")
    ok = (
        nxt.startswith("/")
        and not any(c in nxt for c in "\\\t\r\n")
        and url_has_allowed_host_and_scheme(
            nxt, allowed_hosts={request.get_host()}, require_https=request.is_secure()
        )
    )
    return nxt if ok else ""


def account_login(request):
    """/account/login/, allauth's own sign-in: while the site grant is on it only leads to /login
    (allauth's password form must not sign in beside it); otherwise allauth's page."""
    if not (settings.SITE_GRANT_AUDIENCE and settings.BOT_API_ORIGIN):
        return allauth_login(request)
    nxt = safe_next(request)
    if not nxt:
        return redirect("account_login")
    return redirect(f"{reverse('account_login')}?{urlencode({'next': nxt})}")


def _old_add(view):
    """One of allauth's pages that adds a sign-in credential (a passkey, a password, an
    authenticator app): while sign-in is tickr-auth's (members_on) it only leads back to Security,
    since a credential added there would not open /login; otherwise allauth's page. Its pages that
    remove or change an existing credential stay open, so what still signs in can be revoked."""

    def page(request, *args, **kwargs):
        if members_on():
            return redirect("mfa_index")
        return view(request, *args, **kwargs)

    return page


old_add_webauthn = _old_add(allauth_add_webauthn)
old_password_set = _old_add(allauth_password_set)
old_activate_totp = _old_add(allauth_activate_totp)


def security(request):
    """/account/2fa/, Security: while sign-in is tickr-auth's and the session holds an account
    read, tickr-auth's page (account/security.html, web/security.js) lists and changes what the
    account signs in with; otherwise, and with ?old, allauth's page of the old sign-in
    (mfa/index.html), whose notice links ?signin: this page with no read, which starts with the
    passkey sign-in that answers one."""
    on = members_on() and request.user.is_authenticated and "old" not in request.GET
    read = sitegrant.current_read(request) if on else None
    if not on or (read is None and "signin" not in request.GET):
        return allauth_security(request)
    return render(request, "account/security.html", {
        "bot_api": settings.BOT_API_ORIGIN,
        "account_read": read or "",
        "password_min": settings.SETUP_PASSWORD_MIN,
    })


def login_page(request):
    """/login: while the site grant is on (and the bot's API is configured), the sign-in through
    tickr-auth (account/login_auth.html, web/signin.js); otherwise allauth's sign-in."""
    if not members_on():
        return allauth_login(request)
    if request.method != "GET":
        return HttpResponse(status=405, headers={"Allow": "GET"})
    # ?setup: a bot sign-in elsewhere on the site answered a setup (web/live.js), so a person with
    # an open session still gets this page to finish it.
    if request.user.is_authenticated and "setup" not in request.GET:
        return redirect("cabinet")
    return render(
        request,
        "account/login_auth.html",
        {
            "bot_api": settings.BOT_API_ORIGIN,
            "next": safe_next(request),
            "password_min": settings.SETUP_PASSWORD_MIN,
        },
    )


AUTH_PAGES = {
    "help": "account/help.html",
    "forgot": "account/forgot.html",
    "reset": "account/reset.html",
    "noauth": "account/noauth.html",
    "recover": "account/recover.html",
    "recover_cancel": "account/recover_cancel.html",
    "recover_setup": "account/welcome.html",
}


@require_GET
def auth_page(request, page):
    """The ways back in at tickr-auth while the site grant is on (AUTH_PAGES; 404 otherwise). A
    link's token is in its fragment, so it never reaches this server; no-referrer keeps the
    page's address out of any request it makes."""
    if not members_on():
        raise Http404
    response = render(
        request,
        AUTH_PAGES[page],
        {
            "bot_api": settings.BOT_API_ORIGIN,
            "password_min": settings.SETUP_PASSWORD_MIN,
            "recover": page == "recover_setup",
        },
    )
    response["Referrer-Policy"] = "no-referrer"
    return response


@require_GET
def welcome(request):
    """/account/welcome#<token>: an invite's link while the site grant is on (account/welcome.html,
    web/welcome.js); 404 otherwise. The token is in the fragment, so it never reaches this server;
    no-referrer keeps the page's address out of any request it makes."""
    if not members_on():
        raise Http404
    response = render(
        request,
        "account/welcome.html",
        {"bot_api": settings.BOT_API_ORIGIN, "password_min": settings.SETUP_PASSWORD_MIN},
    )
    response["Referrer-Policy"] = "no-referrer"
    return response
