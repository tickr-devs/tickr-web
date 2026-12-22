"""Security headers Django's SecurityMiddleware does not set."""

from django.conf import settings

# Scripts, styles, fonts and images come from this site only. allauth's passkey pages pass data
# in <script type="application/json">, which is never executed, so no inline script is allowed.
# Inline style attributes are allowed: allauth hides two forms with style="display: none".
_DIRECTIVES = (
    ("default-src", "'self'"),
    ("script-src", "'self'"),
    ("style-src", "'self'"),
    ("style-src-attr", "'unsafe-inline'"),
    ("img-src", "'self' data:"),
    ("font-src", "'self'"),
    ("connect-src", "'self'"),
    ("form-action", "'self'"),
    ("frame-ancestors", "'none'"),
    ("base-uri", "'none'"),
    ("object-src", "'none'"),
)


def _policy(connect_extra: str = "") -> str:
    parts = []
    for name, sources in _DIRECTIVES:
        if name == "connect-src" and connect_extra:
            sources = f"{sources} {connect_extra}"
        parts.append(f"{name} {sources}")
    return "; ".join(parts)


CONTENT_SECURITY_POLICY = _policy()


def content_security_policy() -> str:
    """The policy above; with the bot's API configured (settings checks it is one https origin),
    pages may also connect to that origin, and open its live socket (an https source does not cover
    wss)."""
    origin = settings.BOT_API_ORIGIN
    return _policy(f"{origin} {origin.replace('https:', 'wss:', 1)}" if origin else "")


class SecurityHeadersMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        response.setdefault("Content-Security-Policy", content_security_policy())
        # Nothing the app serves (sign-in, cabinet, API) belongs in a search index.
        response.setdefault("X-Robots-Tag", "noindex, nofollow")
        response.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        user = getattr(request, "user", None)
        if user is not None and user.is_authenticated:
            response.setdefault("Cache-Control", "no-store")
        return response
