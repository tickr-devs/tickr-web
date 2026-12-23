"""The Broker page (board Site2Keys): the bot's broker keys per environment, read live from the
bot, and with the pinned worker key a form that seals a key in the browser."""

import base64

import pytest
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import Client, override_settings

from tests.test_pages import BASE, _owner_client

pytestmark = pytest.mark.django_db

API = "https://api.tickr.bot"
JS = (BASE / "tickrweb" / "static" / "web" / "broker.js").read_text()


@pytest.fixture
def worker_key(tmp_path):
    path = tmp_path / "worker.txt"
    path.write_text(base64.b64encode(b"spki der bytes").decode() + "\n", encoding="ascii")
    return path


def _page(client, key_file):
    with override_settings(BOT_API_ORIGIN=API, BROKER_WORKER_KEY_FILE=key_file):
        return client.get("/app/broker").content.decode()


def test_an_admin_reads_the_keys_live_and_gets_the_pinned_worker_key(worker_key):
    html = _page(_owner_client("en"), worker_key)
    assert f'data-bot-api="{API}"' in html
    assert f'data-worker-key="{base64.b64encode(b"spki der bytes").decode()}"' in html
    assert html.index("web/live.js") < html.index("web/broker.js")
    assert 'aria-current="page"' in html.split("/app/broker")[1].split("</a>")[0]


@pytest.mark.parametrize("content", [None, "", "not base64!", "YWJj\nZGVm"])
def test_without_a_readable_pinned_key_the_page_offers_no_form(tmp_path, content):
    path = tmp_path / "worker.txt"
    if content is not None:
        path.write_text(content, encoding="ascii")
    html = _page(_owner_client("en"), path)
    assert "data-worker-key" not in html
    assert "Adding or changing a key on this site is not switched on yet." in html


def test_without_the_api_or_for_a_member_the_page_is_in_development(worker_key):
    with override_settings(BOT_API_ORIGIN="", BROKER_WORKER_KEY_FILE=worker_key):
        html = _owner_client("en").get("/app/broker").content.decode()
    assert "data-bot-api" not in html and "web/broker.js" not in html
    call_command("invite", "member@example.com")
    member = Client()
    member.force_login(get_user_model().objects.get(email="member@example.com"))
    html = _page(member, worker_key)
    assert "data-bot-api" not in html and "data-worker-key" not in html


def test_removal_is_a_hold_followed_by_a_passkey(worker_key):
    html = _page(_owner_client("en"), worker_key)
    template = html[html.index("<template data-env>"):html.index("<template data-words>")]
    hold = settings.BUTTON_HOLD_MS["broker_remove"]
    assert template.count(f'data-hold="{hold}"') == 3  # when flat, now, and now instead of waiting
    assert template.count('class="b-act auth"') == 3


def test_the_page_watches_broker_and_sends_each_step_once_on_the_socket():
    assert "watches: ['broker']" in JS
    # Every step is one ask on the live socket, never fetch (the route is not served over HTTP).
    assert "fetch(" not in JS
    assert JS.count("live.ask('POST', '/broker/key'") == 4  # create, read, select, remove
    # The OAEP label and the grant's generation: "none" only in the label, null in the grant.
    assert "const LABEL = 'tickr-broker-key/v1';" in JS
    assert "generation === null ? NO_KEY : String(generation)" in JS
    assert "const shownGeneration = (env) => (env.active ? env.active.generation : null);" in JS
    # The typed key never stays in the page: both fields are emptied whatever the sealing did.
    assert "finally {\n      keyField.value = '';\n      secretField.value = '';" in JS
    # Without an answer a step is never sent again: the page reads what came of it.
    assert "never resend a step" in JS
