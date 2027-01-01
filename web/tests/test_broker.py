"""The Broker page (board Site2Keys): the bot's broker keys per environment, read live from the
bot, and with the pinned worker key a form that seals a key in the browser."""

import base64
import logging
import re

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import Client, override_settings

from tests.test_pages import BASE, _owner_client
from tickrweb.views import WorkerKeyBroken, _worker_key

pytestmark = pytest.mark.django_db

API = "https://api.tickr.bot"
JS = (BASE / "tickrweb" / "static" / "web" / "broker.js").read_text()


def _spki(key):
    der = key.public_key().public_bytes(serialization.Encoding.DER,
                                        serialization.PublicFormat.SubjectPublicKeyInfo)
    return base64.b64encode(der).decode()


@pytest.fixture(scope="module")
def worker_text():
    return _spki(rsa.generate_private_key(public_exponent=65537, key_size=3072))


@pytest.fixture
def worker_keys(tmp_path, worker_text):
    (tmp_path / "api.tickr.bot.txt").write_text(worker_text + "\n", encoding="ascii")
    return tmp_path


def _body(name):
    """The text of broker.js's `const name = ... => {` function, up to its closing line."""
    start = re.search(rf"\n  const {name} = (async )?\(", JS).start()
    return JS[start:JS.index("\n  };", start)]


def _page(client, key_dir):
    with override_settings(BOT_API_ORIGIN=API, BROKER_WORKER_KEY_DIR=key_dir):
        return client.get("/app/broker").content.decode()


def test_an_admin_reads_the_keys_live_and_gets_the_pinned_worker_key(worker_keys, worker_text):
    html = _page(_owner_client("en"), worker_keys)
    assert f'data-bot-api="{API}"' in html
    assert f'data-worker-key="{worker_text}"' in html
    assert html.index("web/live.js") < html.index("web/broker.js")
    assert 'aria-current="page"' in html.split("/app/broker")[1].split("</a>")[0]


def test_without_the_file_adding_a_key_is_off(tmp_path):
    html = _page(_owner_client("en"), tmp_path)
    assert "data-worker-key" not in html
    assert "Adding or changing a key on this site is not switched on yet." in html


def test_another_bots_worker_key_is_never_used(worker_keys):
    (worker_keys / "api.tickr.bot.txt").rename(worker_keys / "second.tickr.bot.txt")
    html = _page(_owner_client("en"), worker_keys)
    assert "data-worker-key" not in html
    assert "Adding or changing a key on this site is not switched on yet." in html


def test_two_bots_on_one_host_have_a_key_each(worker_keys, worker_text):
    with override_settings(BROKER_WORKER_KEY_DIR=worker_keys):
        assert _worker_key(API) == worker_text
        assert _worker_key(f"{API}:8443") == ""
        (worker_keys / "api.tickr.bot.txt").rename(worker_keys / "api.tickr.bot_8443.txt")
        assert _worker_key(f"{API}:8443") == worker_text
        assert _worker_key(API) == ""


@pytest.mark.parametrize("address", ["", "api.tickr.bot", "https://", "https://:443",
                                     "http://api.tickr.bot", "https://api.tickr.bot/../x"])
def test_an_address_that_names_no_bot_is_refused(worker_keys, worker_text, address):
    for name in ("None", "", "_443"):
        (worker_keys / f"{name}.txt").write_text(worker_text, encoding="ascii")
    with override_settings(BROKER_WORKER_KEY_DIR=worker_keys), \
            pytest.raises(WorkerKeyBroken, match="address is not https"):
        _worker_key(address)


@pytest.mark.parametrize("content", [
    "", "not base64!", "YWJj\nZGVm", base64.b64encode(b"spki der bytes").decode(),
    _spki(rsa.generate_private_key(public_exponent=65537, key_size=2048)),
    _spki(ec.generate_private_key(ec.SECP256R1())),
    # A well-formed SPKI whose algorithm (OID 1.2.3.4) the library does not know.
    base64.b64encode(bytes.fromhex("300b300506032a030403020001")).decode(),
])
def test_a_pinned_key_file_that_holds_no_usable_key_is_said_and_logged(tmp_path, content, caplog):
    (tmp_path / "api.tickr.bot.txt").write_text(content, encoding="ascii")
    with caplog.at_level(logging.ERROR, logger="tickrweb.views"):
        html = _page(_owner_client("en"), tmp_path)
    assert "data-worker-key" not in html
    assert "pinned key for sealing broker keys cannot be read" in html
    assert "not switched on yet" not in html
    [record] = [r for r in caplog.records if "broker worker key refused" in r.getMessage()]
    assert content.strip() == "" or content.strip() not in record.getMessage()


def test_without_the_api_or_for_a_member_the_page_is_in_development(worker_keys):
    with override_settings(BOT_API_ORIGIN="", BROKER_WORKER_KEY_DIR=worker_keys):
        html = _owner_client("en").get("/app/broker").content.decode()
    assert "data-bot-api" not in html and "web/broker.js" not in html
    call_command("invite", "member@example.com")
    member = Client()
    member.force_login(get_user_model().objects.get(email="member@example.com"))
    html = _page(member, worker_keys)
    assert "data-bot-api" not in html and "data-worker-key" not in html


def test_removal_is_a_hold_followed_by_a_passkey(worker_keys):
    html = _page(_owner_client("en"), worker_keys)
    template = html[html.index("<template data-env>"):html.index("<template data-words>")]
    hold = settings.BUTTON_HOLD_MS["broker_remove"]
    assert template.count(f'data-hold="{hold}"') == 3  # when flat, now, and now instead of waiting
    assert template.count('class="b-act auth"') == 3


def test_the_page_watches_broker_and_sends_each_step_once_on_the_socket():
    assert "watches: ['broker']" in JS
    # Every step is one ask on the live socket, never fetch (the route is not served over HTTP).
    assert "fetch(" not in JS
    asks = re.findall(r"live\.ask\('POST', '/broker/key', \{ action: '(\w+)'", JS)
    assert sorted(asks) == ["create", "read", "remove", "select"]  # each step in one call only
    # Each step is sent from its own function; only follow() repeats, and it only reads.
    for step, fn in (("create", "connect"), ("select", "choose"), ("remove", "remove")):
        assert f"action: '{step}', environment" in _body(fn).split("live.ask(")[1]
    assert re.findall(r"action: '(\w+)'", _body("follow")) == ["read"]
    # A step with a lost answer goes on reading, never sends again.
    settle = _body("settle")
    assert "live.ask" not in settle and "follow(card)" in settle
    # The OAEP label and the grant's generation: "none" only in the label, null in the grant.
    assert "const LABEL = 'tickr-broker-key/v1';" in JS
    assert "generation === null ? NO_KEY : String(generation)" in JS
    assert "const shownGeneration = (env) => (env.active ? env.active.generation : null);" in JS
    # The typed key never stays in the page: both fields are emptied whatever the sealing did, and
    # the real-money tick is taken back with them and on Cancel.
    assert ("finally {\n      keyField.value = '';\n      secretField.value = '';"
            in _body("connect"))
    assert _body("connect").count("e(card, 'risk').checked = false;") == 1
    assert "e(card, 'risk').checked = false;" in _body("make").split("'cancel'")[1]


def test_a_step_under_way_keeps_its_holds_focus_and_flow():
    # buttons.js resets a hold through its listener on document: the event must bubble.
    assert "new Event('b-reset')" not in JS
    assert "new CustomEvent('b-reset', { bubbles: true })" in _body("end")
    assert "b.removeAttribute('aria-busy')" in _body("end")
    assert "button.setAttribute('aria-busy', 'true')" in _body("remove")
    # A new GET /broker answer moves no card that is in place (focus and holds stay).
    render = _body("render")
    assert "replaceChildren" not in render and "list.insertBefore(el" in render
    # A read already on its way when a select begins neither reads on nor ends the flow.
    assert "if (flow && flow.choosing) return;" in _body("follow")
    assert _body("follow").count("flow.choosing) return") == 3
    choose = _body("choose")
    assert choose.index("flow.choosing = true;") < choose.index("grantFor(")
    assert choose.count("if (card.flow !== flow) return;") == 2
    # The read grant counts only with a finite lifetime above 0.
    assert "Number.isFinite(life) && life > 0" in _body("keepReading")


def test_what_the_page_has_no_word_for_claims_nothing(worker_keys):
    html = _page(_owner_client("en"), worker_keys)
    words = html[html.index("<template data-words>"):]
    for key in ("state-unknown", "att-unknown", "err-unknown"):
        assert f'data-k="{key}"' in words
    assert "words['state-unknown']" in _body("fill")
    assert "say(card, 'att-unknown', 'msg'); return true;" in _body("showAttempt")
    # A refusal or an attempt's cause whose code has no words says only that the bot refused.
    assert "? `err-${r.code}` : 'err-unknown');" in JS
    assert "refused this step for a cause this page does not know" in words
    assert "say(card, refusedBy(att.cause));" in _body("showAttempt")
    assert "say(card, refusedBy(r.body.refused));" in _body("settle")


def test_without_a_paper_key_the_page_guides_to_one(worker_keys):
    html = _page(_owner_client("en"), worker_keys)
    first = html[html.index('data-head="first"'):]
    assert first.split("</div>")[0].startswith('data-head="first" hidden>')
    assert "Connect Webull</h1>" in first
    guide = html[html.index('data-f="guide"'):html.index('data-f="envs"')]
    assert guide.count("<li>") == 5 and "Generate Key" in guide
    assert 'href="https://www.webull.com" target="_blank" rel="noopener"' in guide
    # The guide starts only with a paper environment that has neither a key nor a change, and ends
    # with a key there, unless this visit connected it.
    render = _body("render")
    assert "const paper = envs.find((env) => !env.real_money);" in render
    assert "typeof env.environment === 'string' && typeof env.real_money === 'boolean'" in render
    assert "else if (!paper.active && !paper.change) first = true;" in render
    assert "if (!workerKey || !owner || !paper) first = false;" in render


def test_the_first_key_is_called_connected_only_when_its_account_was_picked(worker_keys):
    assert re.findall(r"connected = (\w+);", JS) == ["false", "true", "false", "false"]
    assert "connected = true;" in _body("firstPicked")
    assert "firstPicked(card);" in _body("choose")
    assert "if (att.state === 'selected') firstPicked(card);" in _body("showAttempt")
    # A key refused or removed afterwards, or in a state this page does not know, is not called so.
    assert "if (!paper || !holdsKey(paper)) connected = false;" in _body("render")
    assert "env.active.state === 'working' || env.active.state === 'checking'" in JS
    assert "env.change.kind === 'replace' && env.change.state !== 'refused'" in JS
    done = _page(_owner_client("en"), worker_keys)
    done = done[done.index('data-f="done"'):done.index("</section>", done.index('data-f="done"'))]
    assert 'action="/app/apps/get"' in done and 'href="/app"' in done


def test_the_look_waits_for_the_paper_card_and_a_picks_error_stays():
    # Live may be listed before paper: the layout runs again once every card is made.
    assert "if (paperName !== null && !paper) return;" in _body("layout")
    # An answer without a paper environment puts the usual look back.
    assert "first && !connected && Boolean(paper) && " in _body("layout")
    render = _body("render")
    assert render.index("cards.set(env.environment, card);") < render.index("    layout();")
    # The accounts clear the "checking" line once, when they first show; a later read does not wipe
    # what a cancelled passkey or a lost answer said.
    shown = _body("showAttempt")
    assert shown.count("quiet(card)") == 2 and "if (waiting) quiet(card);" in shown
    assert shown.index("quiet(card); //") < shown.index("e(card, 'choices').hidden")
