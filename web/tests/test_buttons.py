"""The button library (static/web/buttons.css, buttons.js): every button on the site and in the
account area is one of its types, and every hold duration comes from settings."""

import pathlib
import re

import pytest
from django.conf import settings
from django.core import mail

from tests.test_site import _build
from tests.test_waitlist import _join, _links

pytestmark = pytest.mark.django_db
WEB = pathlib.Path(__file__).resolve().parents[1]
TEMPLATES = WEB / "tickrweb" / "templates"
STATIC = WEB / "tickrweb" / "static" / "web"
LIBRARY = {"b-pri", "b-sec", "b-act", "b-ico", "b-lnk"}
OLD = re.compile(r'class="(?:[^"]* )?(?:bp|bs|lk|bk|btn)(?: [^"]*)?"')


def _sources():
    """Every page's markup; emails are not pages (their buttons are the mail design's)."""
    yield from (p for p in TEMPLATES.rglob("*.html")
                if "mail" not in p.relative_to(TEMPLATES).parts
                and "email" not in p.relative_to(TEMPLATES).parts)
    yield WEB / "site" / "build.py"
    yield from (WEB / "site" / "pages").glob("*.html")


# Buttons that are rows or segments of other approved components, not buttons of the library:
# the card footer row, the sign-in list row, the phone tab bar's More tab, and the segments (no
# class) of the language switch, of the Bot page's journal filter and of the invite email's
# language on People (data-v).
NOT_BUTTONS = {"cfoot", "rw", "tab"}


def test_no_template_or_page_uses_a_button_class_outside_the_library():
    for path in _sources():
        text = path.read_text()
        assert not OLD.search(text), path
        for button in re.findall(r"<button\b[^>]*>", text):
            found = re.search(r'class="([^"]*)"', button)
            if found is None:
                marks = ('name="language"', "data-g=", "data-v=")
                assert any(m in button for m in marks), (path, button)
                continue
            classes = set(found.group(1).split())
            assert classes & (LIBRARY | NOT_BUTTONS) or "{%" in found.group(1), (path, button)


def test_hold_durations_come_from_settings_never_a_literal():
    for path in _sources():
        assert not re.search(r'data-hold="\d', path.read_text()), path
    assert settings.BUTTON_HOLD_MS["destructive"] > 0
    assert settings.BUTTON_HOLD_MS["broker_remove"] > 0
    js = (STATIC / "buttons.js").read_text()
    assert "dataset.hold" in js


def test_leaving_the_list_is_held_with_its_consequence_under_it(client):
    _join(client)
    _, leave = _links(mail.outbox[0])
    html = client.get(leave).content.decode()
    hold = settings.BUTTON_HOLD_MS["destructive"]
    card = re.search(r'<button class="b-act"[^>]*>', html).group(0)
    assert f'data-hold="{hold}"' in card and 'data-tone="red"' in card
    assert 'type="submit"' in card
    note = re.search(r'aria-describedby="([^"]+)"', card).group(1)
    line = re.search(rf'<span class="b-note" id="{note}">([^<]*)</span>', html).group(1)
    assert "deleted from the list" in line
    assert 'data-confirm-label="Confirm"' in card and 'data-cancel-label="Cancel"' in card


def test_a_commands_state_stands_inside_its_button():
    """Hold, Keep holding and the wait are lines of the words, so the button keeps its height."""
    for path in ("app/action.html", "allauth/elements/button.html"):
        inside = (TEMPLATES / path).read_text().split('<span class="tt">', 1)[1]
        words = inside.split("</button>")[0]
        assert all(f'<span class="{part}"' in words for part in ("t0", "hl", "kh", "ld")), path


def test_every_page_loads_the_library():
    base = (TEMPLATES / "base.html").read_text()
    assert "web/buttons.css" in base and "web/buttons.js" in base
    out = _build()
    assert (out / "assets" / "buttons.css").read_bytes() == (STATIC / "buttons.css").read_bytes()
    for page in out.rglob("*.html"):
        assert re.search(r'href="/assets/buttons\.css\?v=[0-9a-f]{10}"', page.read_text()), page
