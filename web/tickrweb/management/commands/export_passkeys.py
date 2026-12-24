"""Write the owner's passwordless login passkeys to a new JSON file, for tickr-auth's
`import-passkeys` (tickr-bot `src/tickr/auth/__main__.py`), so the owner keeps signing in with the
passkeys he already has once sign-in moves to the bot API.

Only the owner's keys are written: the site's one admin (active, staff and superuser), under
the tickr-auth account id given with `--owner-account` (the id `add-account` gave the owner, the
bot's grant `sub`, letters, digits, - and _ only), since the site's own primary keys are not
tickr-auth's. No admin, or more than one, stops the command.
No address is needed, so none goes into the server's command history.

Each entry is {account_id, credential_id, user_handle, public_key, sign_count, backup_eligible,
passwordless}: bytes as unpadded base64url, `public_key` the COSE key the authenticator
registered, `user_handle` the WebAuthn user id this site gave the passkey (allauth's encoding of
the account's primary key), `sign_count` the counter at registration (allauth keeps no later
one). Only public data: no private key, password, TOTP secret or session leaves the site. The
file is created owner-only (0600) and never overwritten; nothing is printed but counts: the keys
written and, apart, the keys left out, so the move can be checked against the passkeys the
Security page lists. A key is left out as a second factor when its browser said it is not
discoverable (credProps rk false), and as undeclared when its browser said nothing (no
credProps): tickr-auth cannot tell either from a login passkey, so neither is moved.
"""

import base64
import json
import os
import re

from allauth.account.utils import user_pk_to_url_str
from allauth.mfa.models import Authenticator
from allauth.mfa.webauthn.internal.auth import WebAuthn
from django.core.management.base import BaseCommand, CommandError
from fido2 import cbor
from fido2.webauthn import AuthenticatorData

from tickrweb import roles

EXPORT_FILE_MODE = 0o600  # public keys only, still the owner's account data
ACCOUNT_ID = re.compile(r"[A-Za-z0-9_-]+")  # a tickr-auth account id, as add-account --id takes it


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def owner():
    """The site's one admin (active, staff and superuser, as the People page counts them)."""
    found = list(roles.admins()[:2])
    if len(found) != 1:
        raise CommandError("the site needs exactly one admin: the owner must be the only one")
    return found[0]


def export_rows(user, account_id: str) -> tuple[list[dict], int, int]:
    """One row per passwordless WebAuthn authenticator of `user`, in creation order, under
    tickr-auth's `account_id`, then how many keys were left out as second factors and how many
    as undeclared."""
    rows, second_factor, undeclared = [], 0, 0
    found = Authenticator.objects.filter(type=Authenticator.Type.WEBAUTHN, user=user)
    for authenticator in found.order_by("created_at", "id"):
        wrapped = WebAuthn(authenticator)
        if wrapped.is_passwordless is False:
            second_factor += 1  # a second factor only; tickr-auth signs in with login passkeys
            continue
        if wrapped.is_passwordless is not True:
            undeclared += 1  # the browser never said whether the key is discoverable
            continue
        data = wrapped.authenticator_data
        credential = data.credential_data
        if credential is None:
            raise CommandError(f"passkey {authenticator.pk} has no credential data")
        rows.append({
            "account_id": account_id,
            "credential_id": b64url(credential.credential_id),
            "user_handle": b64url(user_pk_to_url_str(user).encode("utf8")),
            "public_key": b64url(cbor.encode(dict(credential.public_key))),
            "sign_count": data.counter,
            "backup_eligible": bool(data.flags & AuthenticatorData.FLAG.BE),
            "passwordless": True,
        })
    return rows, second_factor, undeclared


class Command(BaseCommand):
    help = "Write the owner's login passkeys to a new 0600 JSON file for tickr-auth."

    def add_arguments(self, parser):
        parser.add_argument("--out", required=True, help="A new file; never overwritten.")
        parser.add_argument("--owner-account", required=True,
                            help="The owner's tickr-auth account id (its add-account --id).")

    def handle(self, *args, out, owner_account, **options):
        if not ACCOUNT_ID.fullmatch(owner_account):
            raise CommandError("--owner-account may hold only letters, digits, - and _")
        rows, second_factor, undeclared = export_rows(owner(), owner_account)
        try:
            fd = os.open(out, os.O_CREAT | os.O_EXCL | os.O_WRONLY, EXPORT_FILE_MODE)
        except FileExistsError as error:
            raise CommandError(f"{out} exists; give a new file") from error
        with os.fdopen(fd, "w", encoding="ascii") as handle:
            json.dump(rows, handle, indent=1)
            handle.write("\n")
        self.stdout.write(f"wrote {len(rows)} passkeys to {out} (0600)")
        self.stdout.write(f"left out: {second_factor} second-factor keys, {undeclared} keys "
                          "whose browser did not say they are discoverable")
