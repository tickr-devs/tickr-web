"""URLs. Public marketing pages are static files served by Caddy; Django owns only
/login, /account/, /app, /api/ and /.well-known/apple-app-site-association (see web/README.md)."""

from django.urls import include, path
from django.views.i18n import set_language

from . import grants, members, sitegrant, views, waitlist

urlpatterns = [
    # Before allauth's URLs: its own sign-in page only leads to /login while the site grant is on.
    path("account/login/", views.account_login),
    # Before allauth's URLs: its pages that add a credential only lead to Security while the site
    # grant is on (views._old_add).
    path("account/2fa/webauthn/add/", views.old_add_webauthn),
    path("account/password/set/", views.old_password_set),
    path("account/2fa/totp/activate/", views.old_activate_totp),
    # An invite's link; the token is in its fragment (views.welcome). Before allauth's URLs.
    path("account/welcome", views.welcome, name="welcome"),
    # The ways back in through tickr-auth (views.auth_page); a mail link's token is in its fragment.
    path("account/help", views.auth_page, {"page": "help"}, name="signin_help"),
    path("account/forgot", views.auth_page, {"page": "forgot"}, name="forgot"),
    path("account/reset", views.auth_page, {"page": "reset"}, name="reset"),
    path("account/noauth", views.auth_page, {"page": "noauth"}, name="noauth"),
    path("account/recover", views.auth_page, {"page": "recover"}, name="recover"),
    path(
        "account/recover/cancel", views.auth_page, {"page": "recover_cancel"}, name="recover_cancel"
    ),
    path("account/recover/setup", views.auth_page, {"page": "recover_setup"}, name="recover_setup"),
    # Security: tickr-auth's page while the session holds an account read (views.security).
    path("account/2fa/", views.security, name="security"),
    path("account/", include("allauth.urls")),
    # After allauth's URLs, so that reverse("account_login") gives /login.
    path("login", views.login_page, name="account_login"),
    path("app", views.cabinet, name="cabinet"),
    path("app/bot", views.bot, name="bot"),
    path("app/settings", views.protection, name="settings"),
    path("app/broker", views.broker, name="broker"),
    path("app/apps", views.apps, name="apps"),
    path("app/apps/get", views.get_app, name="get_app"),
    path("app/early-access", views.early_access, name="early_access"),
    path("app/people", views.people, name="people"),
    path("app/people/<int:pk>/role", views.set_role, name="set_role"),
    # People through tickr-auth (tickrweb/members.py): the site's part after the owner's change.
    path("app/people/invite", members.invite, name="member_invite"),
    path("app/people/<int:pk>/invite-again", members.invite_again, name="member_invite_again"),
    path("app/people/<int:pk>/remove", members.remove, name="member_remove"),
    # The EN/ES switch on every page (a POST form; under /app so the proxy sends it here).
    path("app/language", set_language, name="set_language"),
    path("api/healthz", views.healthz, name="healthz"),
    path("api/waitlist", waitlist.join, name="waitlist_join"),
    path("api/waitlist/confirm", waitlist.confirm, name="waitlist_confirm"),
    path("api/waitlist/unsubscribe", waitlist.unsubscribe, name="waitlist_unsubscribe"),
    # The apps' native sign-in (tickrweb/grants.py): allauth's headless API, then a bot grant.
    path("api/auth/", include("allauth.headless.urls")),
    # One passkey opens the site: tickr-auth's site grant becomes a session (tickrweb/sitegrant.py).
    path("api/site/session", sitegrant.session, name="site_session"),
    # A newer account read after a change on Security (tickrweb/sitegrant.py).
    path("api/site/account-read", sitegrant.account_read, name="site_account_read"),
    path("api/app/bot-grant", grants.bot_grant, name="bot_grant"),
    path("api/app/grant-key.pem", grants.grant_key, name="grant_key"),
    path(
        ".well-known/apple-app-site-association",
        grants.apple_app_site_association,
        name="apple_app_site_association",
    ),
]
