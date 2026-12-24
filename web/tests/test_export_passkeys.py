"""export_passkeys writes the login passkeys in the form tickr-auth import-passkeys reads."""

import base64
import hashlib
import json
import os
import stat

import pytest
from allauth.mfa.adapter import get_adapter
from allauth.mfa.models import Authenticator
from allauth.mfa.webauthn.internal.auth import WebAuthn
from cryptography.hazmat.primitives.asymmetric import ec
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from fido2 import cbor
from fido2.cose import ES256
from fido2.webauthn import (
    AttestationObject,
    AttestedCredentialData,
    AuthenticatorData,
)

from tickrweb.management.commands.export_passkeys import b64url


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def registration(credential_id, *, resident, backed_up):
    """A registration response as allauth stores it (attestation "none"); resident None is a
    browser that sent no credProps."""
    key = ES256.from_cryptography_key(ec.generate_private_key(ec.SECP256R1()).public_key())
    flags = AuthenticatorData.FLAG.UP | AuthenticatorData.FLAG.UV | AuthenticatorData.FLAG.AT
    if backed_up:
        flags |= AuthenticatorData.FLAG.BE | AuthenticatorData.FLAG.BS
    data = AuthenticatorData.create(
        hashlib.sha256(b"tickr.bot").digest(), flags, 0,
        AttestedCredentialData.create(bytes(16), credential_id, key))
    attestation = AttestationObject.create("none", data, {})
    client = json.dumps({"type": "webauthn.create", "challenge": "AA",
                         "origin": "https://tickr.bot"}).encode()
    return key, {
        "id": b64url(credential_id), "rawId": b64url(credential_id), "type": "public-key",
        "authenticatorAttachment": "platform",
        "response": {"clientDataJSON": b64url(client),
                     "attestationObject": b64url(bytes(attestation))},
        "clientExtensionResults": {} if resident is None else {"credProps": {"rk": resident}},
    }


@pytest.mark.django_db
def test_login_passkeys_are_exported_for_tickr_auth(tmp_path, capsys):
    owner = get_user_model().objects.create_superuser("owner", "owner@example.com")
    login_key, login = registration(b"login-key", resident=True, backed_up=True)
    WebAuthn.add(owner, "iPhone", login)
    _, second = registration(b"second-factor", resident=False, backed_up=False)
    WebAuthn.add(owner, "YubiKey", second)
    synced_key, synced = registration(b"synced-no-cred-props", resident=None, backed_up=True)
    WebAuthn.add(owner, "Safari", synced)
    _, undeclared = registration(b"no-cred-props", resident=None, backed_up=False)
    WebAuthn.add(owner, "Old browser", undeclared)
    Authenticator.objects.create(user=owner, type=Authenticator.Type.TOTP, data={})
    out = tmp_path / "passkeys.json"
    # A member's key is not written: only the owner moves.
    member = get_user_model().objects.create_user("member", "member@example.com")
    WebAuthn.add(member, "Mac", registration(b"member-key", resident=True, backed_up=True)[1])
    call_command("export_passkeys", "--out", str(out), "--owner-account", "1")
    rows = json.loads(out.read_text("ascii"))
    assert stat.S_IMODE(os.stat(out).st_mode) == 0o600
    # The second-factor key, the device-bound key with no credProps and the TOTP stay.
    assert [unb64(r["credential_id"]) for r in rows] == [b"login-key", b"synced-no-cred-props"]
    printed = capsys.readouterr().out.splitlines()
    assert printed[0].endswith(": 1 that their browser said are discoverable, 1 synced passkeys "
                               "(backup-eligible flag) whose browser did not say")
    assert printed[1] == ("left out: 1 second-factor keys, 1 keys whose browser did not say "
                          "they are discoverable and that are not synced passkeys")
    # A synced passkey with no credProps is written as a login passkey, on the BE flag.
    assert cbor.decode(unb64(rows[1]["public_key"])) == dict(synced_key)
    assert rows[1]["backup_eligible"] is True and rows[1]["passwordless"] is True
    row = rows[0]
    assert set(row) == {"account_id", "credential_id", "user_handle", "public_key",
                        "sign_count", "backup_eligible", "passwordless"}
    assert row["account_id"] == "1"  # tickr-auth's id, not the site's primary key
    assert unb64(row["credential_id"]) == b"login-key"
    # The user id this site gave the passkey at registration, which it returns at sign-in.
    assert unb64(row["user_handle"]) == get_adapter().get_public_key_credential_user_entity(
        owner)["id"]
    assert cbor.decode(unb64(row["public_key"])) == dict(login_key)
    assert row["sign_count"] == 0 and row["backup_eligible"] is True
    assert row["passwordless"] is True


@pytest.mark.django_db
def test_an_existing_file_is_never_overwritten(tmp_path):
    out = tmp_path / "passkeys.json"
    out.write_text("keep")
    get_user_model().objects.create_superuser("owner", "owner@example.com")
    with pytest.raises(CommandError, match="exists"):
        call_command("export_passkeys", "--out", str(out), "--owner-account", "1")
    assert out.read_text() == "keep"


@pytest.mark.django_db
@pytest.mark.parametrize("admins", [0, 2])
def test_without_exactly_one_admin_nothing_is_written(tmp_path, admins):
    for n in range(admins):
        get_user_model().objects.create_superuser(f"admin{n}", f"admin{n}@example.com")
    out = tmp_path / "passkeys.json"
    with pytest.raises(CommandError, match="the owner must be the only one"):
        call_command("export_passkeys", "--out", str(out), "--owner-account", "1")
    assert not out.exists()


@pytest.mark.django_db
def test_the_owner_is_the_one_active_admin(tmp_path):
    """A deactivated or non-staff superuser is not an admin: it neither blocks the owner nor is
    taken for the owner."""
    model = get_user_model()
    owner = model.objects.create_superuser("owner", "owner@example.com")
    WebAuthn.add(owner, "iPhone", registration(b"owner-key", resident=True, backed_up=True)[1])
    gone = model.objects.create_superuser("gone", "gone@example.com", is_active=False)
    WebAuthn.add(gone, "Mac", registration(b"gone-key", resident=True, backed_up=True)[1])
    tool = model.objects.create_superuser("tool", "tool@example.com")
    model.objects.filter(pk=tool.pk).update(is_staff=False)
    out = tmp_path / "passkeys.json"
    call_command("export_passkeys", "--out", str(out), "--owner-account", "1")
    rows = json.loads(out.read_text("ascii"))
    assert [unb64(row["credential_id"]) for row in rows] == [b"owner-key"]


@pytest.mark.django_db
def test_only_a_deactivated_superuser_is_no_owner(tmp_path):
    get_user_model().objects.create_superuser("gone", "gone@example.com", is_active=False)
    out = tmp_path / "passkeys.json"
    with pytest.raises(CommandError, match="the owner must be the only one"):
        call_command("export_passkeys", "--out", str(out), "--owner-account", "1")
    assert not out.exists()


@pytest.mark.django_db
@pytest.mark.parametrize("account", ["", " 1", "1\n", "a/b", "1 2"])
def test_an_account_id_outside_its_alphabet_writes_nothing(tmp_path, account):
    get_user_model().objects.create_superuser("owner", "owner@example.com")
    out = tmp_path / "passkeys.json"
    with pytest.raises(CommandError, match="only letters, digits"):
        call_command("export_passkeys", "--out", str(out), "--owner-account", account)
    assert not out.exists()
