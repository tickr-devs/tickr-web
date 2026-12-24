"""The Bot page's journal (board Site2Bot): every line of the day from GET /events, with the bot's
reason in the page's language, worded by the apps' own sentences (tickrweb/reason_words.json)."""

import json
import re
from pathlib import Path

import pytest
from django.test import override_settings

from tests.test_pages import _owner_client
from tickrweb.views import REASON_WORDS, _reason_words

pytestmark = pytest.mark.django_db

STATIC = Path(__file__).resolve().parents[1] / "tickrweb" / "static" / "web"
PARAM = re.compile(r"\{(\w+)(?:#[^}]*)?\}")


def test_every_sentence_names_exactly_its_values_in_both_languages():
    data = json.loads(REASON_WORDS.read_text(encoding="utf-8"))
    assert data["source"].startswith("tickr-ios apps/scripts/kit_reason_strings.py at ")
    assert data["codes"]
    for code, shapes in data["codes"].items():
        assert shapes, code
        for s in shapes:
            assert s["en"] and s["es"], code
            assert list(dict.fromkeys(PARAM.findall(s["en"]))) == s["names"], code
            assert set(PARAM.findall(s["es"])) == set(s["names"]), code


def test_the_page_gets_the_sentences_of_its_own_language():
    data = json.loads(REASON_WORDS.read_text(encoding="utf-8"))["codes"]
    code, shapes = next(iter(data.items()))
    assert _reason_words("es")[code][0]["text"] == shapes[0]["es"]
    assert _reason_words("en")[code][0]["text"] == shapes[0]["en"]
    # A language the list lacks reads English, never a code.
    assert _reason_words("de")[code][0]["text"] == shapes[0]["en"]


@pytest.mark.parametrize("lang", ["en", "es"])
def test_the_live_bot_page_carries_the_journal_and_its_reasons(lang):
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = _owner_client(lang).get("/app/bot").content.decode()
    assert html.index("web/live.js") < html.index("web/journal.js") < html.index("web/bot.js")
    tag = r'<script id="reason-words" type="application/json">(.+?)</script>'
    found = re.search(tag, html, re.S)
    assert found, lang
    shipped = json.loads(found.group(1))
    assert shipped == _reason_words(lang)
    # One filter button pressed, and the group words of journal.js on the others.
    seg = html.split('data-f="jfilter"')[1].split("</div>")[0]
    assert seg.count('aria-pressed="true"') == 1 and seg.count('aria-pressed="false"') == 3
    for group in ("entry", "exit", "check"):
        assert f'data-g="{group}"' in html
    assert 'data-k="j-more"' in html and 'data-k="j-none-here"' in html


def test_without_the_api_the_page_ships_no_sentences():
    with override_settings(BOT_API_ORIGIN=""):
        html = _owner_client("en").get("/app/bot").content.decode()
    assert 'id="reason-words"' not in html and "web/journal.js" not in html


def test_the_journal_reads_events_and_writes_only_text():
    js = (STATIC / "journal.js").read_text()
    bot = (STATIC / "bot.js").read_text()
    assert "innerHTML" not in js and "innerHTML" not in bot
    assert "watches: ['status', 'account', 'events']" in bot
    # The groups the filter offers are the groups journal.js gives each line.
    groups = set(re.findall(r"'(entry|exit|check)'\]", js))
    assert groups == {"entry", "exit", "check"}
    # The Overview shares the same lines, without reasons.
    overview = (STATIC / "overview.js").read_text()
    assert "TickrJournal.fill(" in overview and "reasons: null" in overview
