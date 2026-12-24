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
Security page lists. tickr-auth signs in without allowCredentials, so only a discoverable
(resident) key works there. A key is written when its browser said it is discoverable (credProps
rk true), or when its browser said nothing (no credProps, as some browsers do) but the
authenticator set the backup-eligible flag (BE): a synced passkey (iCloud Keychain, Google
Password Manager) is always discoverable. The counts name which evidence each written key had. A
key is left out as a second factor when its browser said it is not discoverable (rk false), and
as undeclared when its browser said nothing and the key is not backup-eligible.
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


def export_rows(user, account_id: str) -> tuple[list[dict], dict[str, int]]:
    """One row per discoverable WebAuthn authenticator of `user`, in creation order, under
    tickr-auth's `account_id`, then the counts: keys written on the browser's word (`declared`),
    keys written on the backup-eligible flag (`synced`), and keys left out as second factors
    (`second_factor`) or with no evidence (`undeclared`)."""
    rows = []
    counts = dict.fromkeys(("declared", "synced", "second_factor", "undeclared"), 0)
    found = Authenticator.objects.filter(type=Authenticator.Type.WEBAUTHN, user=user)
    for authenticator in found.order_by("created_at", "id"):
        wrapped = WebAuthn(authenticator)
        if wrapped.is_passwordless is False:
            counts["second_factor"] += 1  # the browser said it is not discoverable
            continue
        data = wrapped.authenticator_data
        backup_eligible = bool(data.flags & AuthenticatorData.FLAG.BE)
        if wrapped.is_passwordless is True:
            counts["declared"] += 1
        elif backup_eligible:
            counts["synced"] += 1  # no credProps, but a synced passkey is always discoverable
        else:
            counts["undeclared"] += 1  # no evidence that it is discoverable
            continue
        credential = data.credential_data
        if credential is None:
            raise CommandError(f"passkey {authenticator.pk} has no credential data")
        rows.append({
            "account_id": account_id,
            "credential_id": b64url(credential.credential_id),
            "user_handle": b64url(user_pk_to_url_str(user).encode("utf8")),
            "public_key": b64url(cbor.encode(dict(credential.public_key))),
            "sign_count": data.counter,
            "backup_eligible": backup_eligible,
            "passwordless": True,
        })
    return rows, counts


class Command(BaseCommand):
    help = "Write the owner's login passkeys to a new 0600 JSON file for tickr-auth."

    def add_arguments(self, parser):
        parser.add_argument("--out", required=True, help="A new file; never overwritten.")
        parser.add_argument("--owner-account", required=True,
                            help="The owner's tickr-auth account id (its add-account --id).")

    def handle(self, *args, out, owner_account, **options):
        if not ACCOUNT_ID.fullmatch(owner_account):
            raise CommandError("--owner-account may hold only letters, digits, - and _")
        rows, counts = export_rows(owner(), owner_account)
        try:
            fd = os.open(out, os.O_CREAT | os.O_EXCL | os.O_WRONLY, EXPORT_FILE_MODE)
        except FileExistsError as error:
            raise CommandError(f"{out} exists; give a new file") from error
        with os.fdopen(fd, "w", encoding="ascii") as handle:
            json.dump(rows, handle, indent=1)
            handle.write("\n")
        self.stdout.write(f"wrote {len(rows)} passkeys to {out} (0600): {counts['declared']} "
                          "that their browser said are discoverable, "
                          f"{counts['synced']} synced passkeys (backup-eligible flag) whose "
                          "browser did not say")
        self.stdout.write(f"left out: {counts['second_factor']} second-factor keys, "
                          f"{counts['undeclared']} keys whose browser did not say they are "
                          "discoverable and that are not synced passkeys")
