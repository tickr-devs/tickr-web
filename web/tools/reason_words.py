"""Writes tickrweb/reason_words.json: the apps' own words for the bot's codes, in English and
Spanish, so the site and the apps word a cause alike. Read from a tickr-ios clone at one commit:

    python3 web/tools/reason_words.py <tickr-ios clone> <commit>

- prose: the causes the bot writes itself (`<field>` with `<field>_codes`, api/reasons.py in
  tickr-bot), group ProseReason of apps/scripts/kit_reason_strings.py. A code may have several
  sentences, one per shape the bot writes it in; the page uses the first whose values all came.
- refusals, gates: a refused entry's detail (`refusal.params`), groups RefusalReason and GateReason
  (a GATE_CLOSED refusal names its gate's code in params.gate); fence_reasons: a fence's own cause
  (group FenceReason), which a `fence` prose code names in params.fence_code.
- refusal_titles: each refusal code's rule (the iPhone app's `L10n.Cause.title`, by the case names
  of `RefusalCode`); fence_titles: each fence kind (`kit.fence.<kind>`); command_titles: each
  command kind (`Board.commandTitle`); other: the words for a code this list does not know.

Run it again after any of those change in tickr-ios, and commit the JSON.
"""

import importlib.util
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "tickrweb" / "reason_words.json"
PARAM = re.compile(r"\{(\w+)(?:#[^}]*)?\}")
KIT = "apps/shared/Sources/TickrKit"
IOS = "apps/ios/Tickr"
UNTITLED_KINDS = {"other"}  # CommandKind's case for a kind the app does not know: "Other command"


def show(repo, commit, path):
    return subprocess.run(["git", "-C", repo, "show", f"{commit}:{path}"], check=True,
                          capture_output=True, text=True).stdout


def catalog(text):
    """key -> (english, spanish) of a String Catalog; a missing language is None."""
    out = {}
    for key, entry in json.loads(text)["strings"].items():
        loc = entry.get("localizations", {})
        out[key] = tuple(loc.get(lang, {}).get("stringUnit", {}).get("value") or None
                         for lang in ("en", "es"))
    return out


def sentences(items):
    codes = {}
    for code, en, es, *_variant in items:
        names = list(dict.fromkeys(PARAM.findall(en)))
        assert set(PARAM.findall(es)) == set(names), code
        codes.setdefault(code, []).append({"names": names, "en": en, "es": es})
    return codes


def enum_cases(swift, name):
    """case name -> raw value of `enum <name>: String` (a case without `=` is its own raw value)."""
    body = swift[swift.index(f"enum {name}: String"):]
    body = body[:body.index("\n}\n")]
    found = {}
    for case, raw in re.findall(r"^\s*case (\w+)(?: = \"([^\"]+)\")?\s*(?://.*)?$", body, re.M):
        found[case] = raw or case
    return found


def word(words, key):
    """A title in both languages; a key missing, or missing a language, stops the tool."""
    assert key in words, f"{key} is not in the catalog"
    en, es = words[key]
    assert en and es, f"{key} lacks English or Spanish"
    return {"en": en, "es": es}


def main(repo, commit):
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "kit_reason_strings.py"
        script.write_text(show(repo, commit, "apps/scripts/kit_reason_strings.py"))
        spec = importlib.util.spec_from_file_location("kit_reason_strings", script)
        kit = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(kit)
    group = {g[0]: g[3] for g in kit.GROUPS}
    kit_words = catalog(show(repo, commit, f"{KIT}/Resources/Localizable.xcstrings"))
    ios_words = catalog(show(repo, commit, f"{IOS}/Localizable.xcstrings"))

    refusal = enum_cases(show(repo, commit, f"{KIT}/SkippedGroups.swift"), "RefusalCode")
    l10n = show(repo, commit, f"{IOS}/L10n.swift")
    titles = l10n[l10n.index("static func title(_ code: RefusalCode)"):]
    titles = titles[:titles.index("\n      }\n")]
    title_case = r"case \.(\w+): LocalizedStringResource\(\"(cause\.\w+)\""
    refusal_titles = {refusal[case]: word(ios_words, key)
                      for case, key in re.findall(title_case, titles)}
    assert set(refusal_titles) == set(refusal.values()), "a refusal code without a title"

    fence_titles = {key.split(".", 2)[2]: word(kit_words, key) for key in kit_words
                    if key.startswith("kit.fence.") and key.count(".") == 2}

    kinds = enum_cases(show(repo, commit, f"{KIT}/Contract.swift"), "CommandKind")
    board = show(repo, commit, f"{KIT}/Board.swift")
    board = board[board.index("static func commandTitle(_ kind: CommandKind)"):]
    board = board[:board.index("\n    ]")]
    swift_keys = {name: key for name, key in re.findall(
        r"static var (\w+): LocalizedStringResource \{\s*LocalizedStringResource\(\"([\w.]+)\"",
        show(repo, commit, f"{KIT}/L10n.swift"))}
    command_titles = {kinds[case]: word(kit_words, swift_keys[name])
                      for case, name in re.findall(r"\.(\w+): L10n\.(\w+)", board)}
    assert set(command_titles) == set(kinds.values()) - UNTITLED_KINDS, \
        "a command kind without a title"

    data = {
        "source": f"tickr-ios at {commit}",
        "prose": sentences(group["ProseReason"]),
        "refusals": sentences(group["RefusalReason"]),
        "gates": sentences(group["GateReason"]),
        "fence_reasons": sentences(group["FenceReason"]),
        "refusal_titles": refusal_titles,
        "fence_titles": fence_titles,
        "command_titles": command_titles,
        "other": {"refusal": word(ios_words, "cause.other"),
                  "fence": word(kit_words, "kit.fenceKind.other"),
                  "command": word(kit_words, "kit.command.other")},
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1, sort_keys=True) + "\n",
                   encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
