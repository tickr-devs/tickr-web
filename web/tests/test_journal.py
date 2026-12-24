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


SENTENCES = ("prose", "refusals", "gates", "fence_reasons")
TITLES = ("refusal_titles", "fence_titles", "command_titles", "other")


def test_every_sentence_names_exactly_its_values_in_both_languages():
    data = json.loads(REASON_WORDS.read_text(encoding="utf-8"))
    assert data["source"].startswith("tickr-ios at ")
    for part in SENTENCES:
        assert data[part], part
        for code, shapes in data[part].items():
            assert shapes, code
            for s in shapes:
                assert s["en"] and s["es"], code
                assert list(dict.fromkeys(PARAM.findall(s["en"]))) == s["names"], code
                assert set(PARAM.findall(s["es"])) == set(s["names"]), code
    for part in TITLES:
        assert data[part], part
        for code, word in data[part].items():
            assert word["en"] and word["es"], code
    assert set(data["other"]) == {"refusal", "fence", "command"}
    # Every refusal code whose rule is the owner's limit (journal.js) has a title.
    js = (STATIC / "journal.js").read_text()
    owner = re.search(r"OWNER_LIMITS = \[([^\]]+)\]", js).group(1)
    for code in re.findall(r"'([A-Z_]+)'", owner):
        assert code in data["refusal_titles"], code


def test_the_page_gets_the_sentences_of_its_own_language():
    data = json.loads(REASON_WORDS.read_text(encoding="utf-8"))
    code, shapes = next(iter(data["prose"].items()))
    assert _reason_words("es")["prose"][code][0]["text"] == shapes[0]["es"]
    assert _reason_words("en")["prose"][code][0]["text"] == shapes[0]["en"]
    assert _reason_words("es")["fence_titles"]["market_feed_down"] == (
        data["fence_titles"]["market_feed_down"]["es"])
    # A language the list lacks reads English, never a code.
    assert _reason_words("de")["prose"][code][0]["text"] == shapes[0]["en"]
    assert _reason_words("de")["other"]["refusal"] == data["other"]["refusal"]["en"]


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
    assert seg.count('aria-pressed="true"') == 1 and seg.count('aria-pressed="false"') == 4
    for group in ("entry", "exit", "check", "skipped"):
        assert f'data-g="{group}"' in html
    for key in ("j-more", "j-none-here", "j-your-limit", "j-bot-rule", "j-none-refused"):
        assert f'data-k="{key}"' in html, key


def test_without_the_api_the_page_ships_no_sentences():
    with override_settings(BOT_API_ORIGIN=""):
        html = _owner_client("en").get("/app/bot").content.decode()
    assert 'id="reason-words"' not in html and "web/journal.js" not in html


def test_the_journal_reads_events_and_writes_only_text():
    js = (STATIC / "journal.js").read_text()
    bot = (STATIC / "bot.js").read_text()
    assert "innerHTML" not in js and "innerHTML" not in bot
    assert "WATCHES = ['status', 'account', 'events', 'skipped', 'jobs'];" in bot
    assert "watches: WATCHES.slice()" in bot  # and each open position's bars (day.js)
    # The groups the filter offers are the groups journal.js gives each line.
    groups = set(re.findall(r"'(entry|exit|check)'\]", js))
    assert groups == {"entry", "exit", "check"}
    # The Overview shares the same lines, with the titles but without reasons.
    overview = (STATIC / "overview.js").read_text()
    assert "TickrJournal.fill(" in overview and "reasons: titles, why: false" in overview


def test_a_cause_that_is_one_token_never_shows():
    js = (STATIC / "journal.js").read_text()
    rule = re.search(r"const CODE_ONLY = /(.+)/;", js).group(1)
    # The bot's tokens are codes (an exit's cause and who cleared a fence, as tickr-bot
    # src/tickr/engine/core.py writes them, and a broker status); a sentence is shown.
    for token in ("operator", "stopped-out", "REJECTED", "ORDER_REFUSED", "fence:market-feed-down"):
        assert re.fullmatch(rule, token), token
    assert not re.fullmatch(rule, "read after stop-bot cmd-7: the bot is stopping")
    assert "!CODE_ONLY.test(e.cause)" in js


def test_the_live_overview_carries_the_titles_only():
    with override_settings(BOT_API_ORIGIN="https://api.tickr.bot"):
        html = _owner_client("es").get("/app").content.decode()
    tag = r'<script id="reason-words" type="application/json">(.+?)</script>'
    shipped = json.loads(re.search(tag, html, re.S).group(1))
    assert set(shipped) == {"fence_titles", "command_titles", "other"}
    assert shipped["fence_titles"] == _reason_words("es")["fence_titles"]


def test_without_the_api_the_overview_ships_no_titles():
    with override_settings(BOT_API_ORIGIN=""):
        html = _owner_client("en").get("/app").content.decode()
    assert 'id="reason-words"' not in html
